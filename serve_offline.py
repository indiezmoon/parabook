#!/usr/bin/env python3
"""
Standalone static + Google Drive sync bridge server for Para Book Offline PWA.
- Serves the PWA directly from this project directory.
- Provides POST /_offline_host/gdrive/sync using scripts/gdrive_sync.py when online.
"""
import json
import os
import sys
import threading
import urllib.parse
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
_SYNC_LOCK = threading.Lock()
_SYNC_MOD = None


def _get_sync_helpers():
    global _SYNC_MOD
    if _SYNC_MOD is not None:
        return _SYNC_MOD
    if PROJECT_DIR not in sys.path:
        sys.path.insert(0, PROJECT_DIR)
    from scripts.gdrive_sync import sync_gdrive_epubs_to_shop, get_db
    _SYNC_MOD = (sync_gdrive_epubs_to_shop, get_db)
    return _SYNC_MOD


class ParaBookOfflineHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.webmanifest': 'application/manifest+json',
        '.wasm': 'application/wasm',
        '.mjs': 'text/javascript',
        '.woff2': 'font/woff2',
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PROJECT_DIR, **kwargs)

    def guess_type(self, path):
        if os.path.basename(path) == 'manifest.json':
            return 'application/manifest+json; charset=utf-8'
        return super().guess_type(path)

    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        try:
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        pathname = urllib.parse.urlsplit(self.path).path
        if pathname != '/_offline_host/gdrive/sync':
            self.send_error(404)
            return

        try:
            length = min(int(self.headers.get('Content-Length', '0') or '0'), 1024 * 1024)
            raw = self.rfile.read(length) if length > 0 else b'{}'
            data = json.loads(raw.decode('utf-8')) if raw else {}
            if not isinstance(data, dict):
                data = {}
        except Exception:
            data = {}

        try:
            sync_gdrive_epubs_to_shop, get_db = _get_sync_helpers()
        except Exception as e:
            self._send_json({'success': False, 'offline': True, 'message': f'호스트 동기화 모듈을 불러올 수 없습니다: {e}'}, 503)
            return

        with _SYNC_LOCK:
            try:
                folder_id = str(data.get('folder_id') or '').strip()
                api_key = str(data.get('api_key') or '').strip()
                access_token = str(data.get('access_token') or '').strip()
                default_price = int(data.get('default_price') or 0)
                default_category = str(data.get('default_category') or '소설').strip() or '소설'
                refresh_existing_info = bool(data.get('refresh_existing_info', False))

                if not folder_id or not api_key:
                    conn = get_db()
                    try:
                        if not folder_id:
                            r = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_folder_id'").fetchone()
                            if r and r['value']:
                                folder_id = r['value']
                        if not api_key:
                            r = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_api_key'").fetchone()
                            if r and r['value']:
                                api_key = r['value']
                    finally:
                        conn.close()

                result = sync_gdrive_epubs_to_shop(
                    folder_id=folder_id,
                    api_key=api_key if api_key else None,
                    access_token=access_token if access_token else None,
                    default_price=default_price,
                    default_category=default_category,
                    refresh_existing_info=refresh_existing_info,
                )

                if result.get('success'):
                    conn = get_db()
                    try:
                        rows = conn.execute(
                            """
                            SELECT gdrive_file_id, title, author, file_type, file_path, content,
                                   cover_color, cover_emoji, description, category, price, rating,
                                   page_count, gdrive_folder_name, book_info_raw, book_info_json, created_at
                            FROM ebook_books
                            WHERE gdrive_file_id IS NOT NULL
                            ORDER BY id ASC
                            """
                        ).fetchall()
                        result['synced_rows'] = [dict(r) for r in rows]
                        f_row = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_folder_id'").fetchone()
                        s_row = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_last_sync'").fetchone()
                        result['folder_id'] = f_row['value'] if f_row and f_row['value'] else folder_id
                        result['last_sync'] = s_row['value'] if s_row and s_row['value'] else ''
                    finally:
                        conn.close()

                self._send_json(result, 200)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:
                self._send_json({'success': False, 'message': str(e)}, 502)

    def end_headers(self):
        clean = urllib.parse.urlsplit(self.path).path
        if (
            clean in ('/sw.js', '/precache_list.js', '/offline-client.js', '/offline-ebook-pdf.js', '/index.html', '/manifest.json')
            or clean.startswith('/backend/')
        ):
            self.send_header('Cache-Control', 'no-cache')
        if clean == '/sw.js':
            self.send_header('Service-Worker-Allowed', '/')
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    server = ThreadingHTTPServer(('0.0.0.0', port), ParaBookOfflineHandler)
    print(f'Serving Para Book Offline PWA on http://0.0.0.0:{port}/ (root: {PROJECT_DIR})', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
