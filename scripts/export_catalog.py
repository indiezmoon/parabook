#!/usr/bin/env python3
"""
GitHub Actions-safe Google Drive catalog exporter for Para Book.
- Runs scripts/gdrive_sync.py against a temporary SQLite DB so secrets (API key / folder ID)
  are NEVER written into data/parabook.db or committed to Git.
- Seeds the temp DB from the existing data/gdrive_catalog.json so already-synced EPUBs
  are not re-downloaded on every run.
- Writes sanitized metadata to data/gdrive_catalog.json.
"""
import argparse
import datetime
import json
import os
import shutil
import sqlite3
import sys
import tempfile

PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PROJECT_DIR not in sys.path:
    sys.path.insert(0, PROJECT_DIR)

from scripts import gdrive_sync

STARTER_DB = os.path.join(PROJECT_DIR, 'data', 'parabook.db')
CATALOG_PATH = os.path.join(PROJECT_DIR, 'data', 'gdrive_catalog.json')
EBOOKS_DIR = os.path.join(PROJECT_DIR, 'static', 'files', 'ebooks')


def seed_temp_db(temp_db_path, require_local_file=True):
    shutil.copy2(STARTER_DB, temp_db_path)
    if not os.path.exists(CATALOG_PATH):
        return
    try:
        with open(CATALOG_PATH, 'r', encoding='utf-8') as f:
            existing = json.load(f)
    except Exception:
        return

    rows = existing.get('books') or []
    if not rows:
        return

    conn = sqlite3.connect(temp_db_path)
    gdrive_sync.ensure_ebook_info_columns(conn)
    for row in rows:
        fid = str(row.get('gdrive_file_id') or '').strip()
        if not fid:
            continue
        rel_path = row.get('file_path') or f'/static/files/ebooks/gdrive_{fid}.epub'
        if require_local_file:
            abs_epub = os.path.join(PROJECT_DIR, rel_path.lstrip('/'))
            if not os.path.isfile(abs_epub):
                continue
        conn.execute(
            """
            INSERT INTO ebook_books (
                title, author, file_type, file_path, content,
                cover_color, cover_emoji, description, category,
                price, is_downloaded, rating, page_count,
                last_read_percent, gdrive_file_id, gdrive_folder_name,
                book_info_raw, book_info_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0.0, ?, ?, ?, ?, ?)
            """,
            (
                row.get('title') or '제목 없음',
                row.get('author') or 'Google Drive',
                row.get('file_type') or 'epub',
                rel_path,
                row.get('content') or '',
                row.get('cover_color') or '#3b82f6',
                row.get('cover_emoji') or '📖',
                row.get('description') or '',
                row.get('category') or '소설',
                int(row.get('price') or 0),
                float(row.get('rating') or 5.0),
                max(1, int(row.get('page_count') or 1)),
                fid,
                row.get('gdrive_folder_name'),
                row.get('book_info_raw'),
                row.get('book_info_json'),
                row.get('created_at') or datetime.date.today().strftime('%Y-%m-%d 00:00'),
            ),
        )
    conn.commit()
    conn.close()


def main():
    parser = argparse.ArgumentParser(description='Export sanitized Google Drive catalog JSON for GitHub Pages')
    parser.add_argument('--folder', default='', help='Google Drive folder URL or ID (or GDRIVE_FOLDER_ID env)')
    parser.add_argument('--price', type=int, default=0, help='Default price in Paracoins')
    parser.add_argument('--category', default='소설', help='Default category')
    parser.add_argument('--refresh-info', action='store_true', help='Refresh existing book_info.txt metadata')
    parser.add_argument('--no-commit-epubs', action='store_true', help='Do not keep downloaded EPUB files on disk')
    args = parser.parse_args()

    folder_id = (args.folder or os.environ.get('GDRIVE_FOLDER_ID', '')).strip()
    api_key = os.environ.get('GDRIVE_API_KEY', '').strip() or None
    commit_epubs = not args.no_commit_epubs

    if not folder_id:
        print('GDRIVE_FOLDER_ID is not set; skipping sync.')
        return 0

    os.makedirs(EBOOKS_DIR, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='parabook_sync_') as tmpdir:
        temp_db = os.path.join(tmpdir, 'parabook.db')
        seed_temp_db(temp_db, require_local_file=commit_epubs)

        orig_db_path = gdrive_sync.DB_PATH
        orig_ebooks_dir = gdrive_sync.EBOOKS_DIR
        gdrive_sync.DB_PATH = temp_db
        gdrive_sync.EBOOKS_DIR = EBOOKS_DIR if commit_epubs else os.path.join(tmpdir, 'ebooks')
        try:
            result = gdrive_sync.sync_gdrive_epubs_to_shop(
                folder_id=folder_id,
                api_key=api_key,
                default_price=args.price,
                default_category=args.category,
                refresh_existing_info=args.refresh_info,
            )
        finally:
            gdrive_sync.DB_PATH = orig_db_path
            gdrive_sync.EBOOKS_DIR = orig_ebooks_dir

        if not result.get('success'):
            print('Sync failed:', result.get('message', 'unknown error'), file=sys.stderr)
            return 1

        conn = sqlite3.connect(temp_db)
        conn.row_factory = sqlite3.Row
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
        s_row = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_last_sync'").fetchone()
        conn.close()

        books = [dict(r) for r in rows]
        payload = {
            'updated_at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
            'last_sync': s_row['value'] if s_row and s_row['value'] else datetime.date.today().strftime('%Y-%m-%d 00:00'),
            'epubs_committed': commit_epubs,
            'books': books,
        }

        os.makedirs(os.path.dirname(CATALOG_PATH), exist_ok=True)
        with open(CATALOG_PATH, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)

        print(json.dumps({
            'success': True,
            'message': result.get('message', ''),
            'total_found': result.get('total_found', 0),
            'added': result.get('added', 0),
            'updated_info': result.get('updated_info', 0),
            'catalog_books': len(books),
            'epubs_committed': commit_epubs,
        }, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
