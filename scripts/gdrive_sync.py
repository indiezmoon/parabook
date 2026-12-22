#!/usr/bin/env python3
"""
Standalone Google Drive EPUB sync for SimPhone OS Offline Edition.
Saves downloaded .epub files into static/files/ebooks/ and updates data/smartphone.db.
Requires `requests` (optional dependency; only needed for server-side sync).
"""
import argparse
import datetime
import hashlib
import html as html_lib
import io
import json
import os
import posixpath
import re
import sqlite3
import zipfile
from urllib.parse import unquote

import requests

PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(PROJECT_DIR, 'data', 'parabook.db')
EBOOKS_DIR = os.path.join(PROJECT_DIR, 'static', 'files', 'ebooks')

DOMESTIC_CATEGORY_NAMES = {
    '소설', '시/에세이', '경제/경영', '자기계발', '인문', '역사/문화',
    '정치/사회', '자연과학', '컴퓨터/IT', '기술/공학', '건강/의학',
    '예술/대중문화', '종교/역학', '가정/살림/요리', '여행/취미/스포츠',
    '외국어/수험서/대학교재', '어린이/동화/청소년', '만화/웹툰', '잡지/정기간행물',
}


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON;')
    return conn


def ensure_ebook_info_columns(conn):
    cols = {r['name'] for r in conn.execute('PRAGMA table_info(ebook_books)').fetchall()}
    extras = [
        ('book_info_raw', 'TEXT'),
        ('book_info_json', 'TEXT'),
        ('gdrive_file_id', 'TEXT'),
        ('gdrive_folder_name', 'TEXT'),
        ('last_read_percent', 'REAL DEFAULT 0.0'),
        ('last_read_chapter', 'INTEGER DEFAULT 0'),
        ('last_read_page', 'INTEGER DEFAULT 0'),
        ('last_read_total_pages', 'INTEGER DEFAULT 0'),
        ('last_read_at', 'TEXT'),
    ]
    for col, col_def in extras:
        if col not in cols:
            conn.execute(f'ALTER TABLE ebook_books ADD COLUMN {col} {col_def}')


def get_sim_date_str(conn):
    row = conn.execute("SELECT value FROM system_settings WHERE key = 'current_sim_date'").fetchone()
    if row and row['value']:
        m = re.match(r'^(\d{4}-\d{2}-\d{2})', str(row['value']))
        if m:
            return f'{m.group(1)} 00:00'
    return datetime.date.today().strftime('%Y-%m-%d 00:00')


def extract_gdrive_folder_id(folder_str):
    if not folder_str:
        return ''
    s = str(folder_str).strip()
    m = re.search(r'folders/([a-zA-Z0-9_-]+)', s)
    if m:
        return m.group(1)
    m2 = re.search(r'id=([a-zA-Z0-9_-]+)', s)
    if m2:
        return m2.group(1)
    return s


def map_to_domestic_category(raw_category='', title='', genre='', folder_name='', description=''):
    cat = str(raw_category or '').strip()
    if cat in DOMESTIC_CATEGORY_NAMES:
        return cat
    combined = f'{cat} {title or ""} {genre or ""} {folder_name or ""} {description or ""}'.lower()
    has = lambda keys: any(k in combined for k in keys)
    if has(['파라뷰', '사유록', '보안일지', '모놀로그', '비망록', '수첩', '일지', '에세이', '시집', 'essay', 'poetry', 'diary']):
        return '시/에세이'
    if has(['동화', '어린이', '토끼의 모험', '청소년', '그림책', 'children']):
        return '어린이/동화/청소년'
    if has(['거시경제', '경제', '경영', '투자', '재테크', '창업', 'macro', 'economics', 'business']):
        return '경제/경영'
    if has(['잡지', '창간호', '창간 특대호', '정기간행물', '문예지', 'magazine', 'horizons']):
        return '잡지/정기간행물'
    if has(['신경망', '프로그래밍', '컴퓨터', '해킹', '보안', '인공지능', '알고리즘', 'software', 'computer']):
        return '컴퓨터/IT'
    if has(['외계생물학', 'bestiary', '불가능한 존재', '확률 총람', '자연과학', '물리학', '천문학', '생물학', '과학', 'science']):
        return '자연과학'
    if has(['만화', '웹툰', '그래픽노블', 'comic', 'webtoon']):
        return '만화/웹툰'
    if has(['정치', '사회', '외교', '지정학', '언론', '인권', 'politics', 'society']):
        return '정치/사회'
    if has(['역사', '한국사', '세계사', '문명사', 'history']):
        return '역사/문화'
    if has(['인문', '철학', '심리', '신화', 'humanities', 'philosophy']):
        return '인문'
    if has(['자기계발', '습관', '생산성', '리더십', 'self-help']):
        return '자기계발'
    if has(['공학', '로봇', '건축', '반도체', 'engineering']):
        return '기술/공학'
    if has(['의학', '건강', '간호', '의료', 'medicine', 'health']):
        return '건강/의학'
    if has(['예술', '미술', '음악', '영화', '디자인', 'art', 'music', 'film']):
        return '예술/대중문화'
    if has(['종교', '명상', '역학', 'religion']):
        return '종교/역학'
    if has(['요리', '육아', '인테리어', '살림', 'cooking']):
        return '가정/살림/요리'
    if has(['여행', '캠핑', '스포츠', '취미', 'travel', 'sports']):
        return '여행/취미/스포츠'
    if has(['외국어', '수험서', '자격증', '대학교재', '토익']):
        return '외국어/수험서/대학교재'
    return '소설'


def parse_book_info_txt(raw_text):
    if not raw_text:
        return None
    text = raw_text.replace('\r\n', '\n').replace('\r', '\n').strip()
    if not text:
        return None
    lines = text.split('\n')
    idx = 0
    title = ''
    if idx < len(lines) and re.match(r'^={4,}$', lines[idx].strip()):
        idx += 1
        t_lines = []
        while idx < len(lines) and not re.match(r'^={4,}$', lines[idx].strip()):
            if lines[idx].strip():
                t_lines.append(lines[idx].strip())
            idx += 1
        title = ' '.join(t_lines).strip()
        if idx < len(lines) and re.match(r'^={4,}$', lines[idx].strip()):
            idx += 1

    meta = {}
    sections = {}
    cur_sec = None
    buf = []

    def _flush():
        nonlocal buf
        if cur_sec:
            sections[cur_sec] = '\n'.join(buf).strip()
        buf = []

    while idx < len(lines):
        line = lines[idx]
        s = line.strip()
        if re.match(r'^-{4,}$', s) and idx + 2 < len(lines) and re.match(r'^-{4,}$', lines[idx + 2].strip()):
            _flush()
            cur_sec = lines[idx + 1].strip()
            idx += 3
            continue
        if cur_sec is None:
            m = re.match(r'^([A-Za-z가-힣0-9 _/\-]+?)\s*:\s*(.+)$', s)
            if m:
                meta[m.group(1).strip()] = m.group(2).strip()
        else:
            buf.append(line)
        idx += 1
    _flush()

    short_desc = ''
    toc_raw = ''
    extra_sections = []
    for k, v in sections.items():
        low = k.lower()
        if '작품 소개' in k or 'description' in low or 'synopsis' in low:
            short_desc = v
        elif '목차' in k or 'table of contents' in low or 'index' in low:
            toc_raw = v
        else:
            extra_sections.append({'heading': k, 'body': v})

    toc_parts = []
    cur_part = None
    for raw_line in toc_raw.split('\n'):
        s = raw_line.strip()
        if not s:
            continue
        m_ch = re.match(r'^(\d+)\.\s*(.+)$', s)
        if m_ch:
            if cur_part is None:
                cur_part = {'part': '', 'chapters': []}
                toc_parts.append(cur_part)
            cur_part['chapters'].append({'num': int(m_ch.group(1)), 'title': m_ch.group(2).strip()})
        else:
            cur_part = {'part': s, 'chapters': []}
            toc_parts.append(cur_part)

    raw_cat = meta.get('Category') or meta.get('카테고리') or ''
    return {
        'title': title,
        'ai_model': meta.get('AI Model', ''),
        'created': meta.get('Created', ''),
        'language': meta.get('Language', ''),
        'translated_from': meta.get('Translated From', ''),
        'category_full': raw_cat,
        'primary_category': raw_cat.split('/')[0].strip() if raw_cat else '',
        'genre': meta.get('Genre') or meta.get('장르') or '',
        'meta': meta,
        'short_description': short_desc,
        'description_paragraphs': [p.strip() for p in short_desc.split('\n') if p.strip()],
        'toc_raw': toc_raw,
        'toc_parts': toc_parts,
        'extra_sections': extra_sections,
    }


def parse_epub_metadata(epub_bytes):
    """Lightweight EPUB metadata + chapter preview extractor for catalog indexing."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(epub_bytes))
    except Exception:
        return {'title': '제목 없음', 'author': '미상', 'chapters': []}

    names = zf.namelist()
    lower_map = {n.lower(): n for n in names}

    def _find(path):
        if path in zf.namelist():
            return path
        return lower_map.get(path.lower())

    opf_path = ''
    cont = _find('META-INF/container.xml')
    if cont:
        xml = zf.read(cont).decode('utf-8', errors='replace')
        m = re.search(r'full-path=["\']([^"\']+)["\']', xml, re.I)
        if m:
            opf_path = m.group(1)
    if not opf_path:
        opf_path = next((n for n in names if n.lower().endswith('.opf')), '')
    opf_entry = _find(opf_path) if opf_path else None
    if not opf_entry:
        return {'title': '제목 없음', 'author': '미상', 'chapters': []}

    opf_xml = zf.read(opf_entry).decode('utf-8', errors='replace')
    opf_dir = posixpath.dirname(opf_entry)
    t_m = re.search(r'<dc:title[^>]*>([\s\S]*?)</dc:title>', opf_xml, re.I)
    a_m = re.search(r'<dc:creator[^>]*>([\s\S]*?)</dc:creator>', opf_xml, re.I)
    title = html_lib.unescape(re.sub(r'<[^>]+>', '', t_m.group(1))).strip() if t_m else '제목 없음'
    author = html_lib.unescape(re.sub(r'<[^>]+>', '', a_m.group(1))).strip() if a_m else '미상'

    manifest = {}
    for m in re.finditer(r'<item\b([^>]+)/?>', opf_xml, re.I):
        attrs = m.group(1)
        id_m = re.search(r'\bid=["\']([^"\']+)["\']', attrs, re.I)
        href_m = re.search(r'\bhref=["\']([^"\']+)["\']', attrs, re.I)
        if id_m and href_m:
            manifest[id_m.group(1)] = unquote(href_m.group(1))

    chapters = []
    for m in re.finditer(r'<itemref\b[^>]*\bidref=["\']([^"\']+)["\'][^>]*/?>', opf_xml, re.I):
        href = manifest.get(m.group(1))
        if not href:
            continue
        full = posixpath.normpath(posixpath.join(opf_dir, href)).lstrip('/')
        entry = _find(full)
        if not entry:
            continue
        content = ''
        if not chapters:
            raw_html = zf.read(entry).decode('utf-8', errors='replace')
            body_m = re.search(r'<body[^>]*>([\s\S]*?)</body>', raw_html, re.I)
            content = body_m.group(1) if body_m else raw_html
        chapters.append({'content': content})

    return {'title': title or '제목 없음', 'author': author or '미상', 'chapters': chapters}


def list_gdrive_folder_epubs(root_folder_id, api_key=None, access_token=None):
    root_folder_id = extract_gdrive_folder_id(root_folder_id)
    if not root_folder_id:
        raise ValueError('폴더 ID 또는 링크가 올바르지 않습니다.')

    files = []
    seen_file_ids = set()
    folder_queue = [(root_folder_id, '')]
    visited_folders = set()
    max_folders = 50

    if api_key or access_token:
        headers = {'Authorization': f'Bearer {access_token}'} if access_token else {}
        while folder_queue and len(visited_folders) < max_folders:
            curr_id, curr_name = folder_queue.pop(0)
            if curr_id in visited_folders:
                continue
            visited_folders.add(curr_id)
            params = {
                'q': f"'{curr_id}' in parents and trashed = false",
                'fields': 'nextPageToken, files(id, name, mimeType, size, description)',
                'pageSize': 100,
            }
            if api_key and not access_token:
                params['key'] = api_key
            page_token = None
            folder_book_info_id = None
            while True:
                if page_token:
                    params['pageToken'] = page_token
                resp = requests.get('https://www.googleapis.com/drive/v3/files', params=params, headers=headers, timeout=25)
                if resp.status_code != 200:
                    err_msg = resp.text
                    try:
                        err_msg = resp.json().get('error', {}).get('message', resp.text)
                    except Exception:
                        pass
                    raise Exception(f'Google Drive API 오류 ({resp.status_code}): {err_msg}')
                data = resp.json()
                for item in data.get('files', []):
                    name = item.get('name', '')
                    mime = item.get('mimeType', '')
                    item_id = item.get('id', '')
                    if mime == 'application/vnd.google-apps.folder':
                        if item_id not in visited_folders:
                            folder_queue.append((item_id, name))
                    elif name.lower() == 'book_info.txt':
                        folder_book_info_id = item_id
                    elif name.lower().endswith('.epub') or mime == 'application/epub+zip':
                        if item_id not in seen_file_ids:
                            seen_file_ids.add(item_id)
                            item['folder_name'] = curr_name
                            item['folder_id'] = curr_id
                            files.append(item)
                if folder_book_info_id:
                    for ep in files:
                        if ep.get('folder_id') == curr_id:
                            ep['book_info_file_id'] = folder_book_info_id
                page_token = data.get('nextPageToken')
                if not page_token:
                    break
        return files

    q_quote = re.escape(r'\x22')
    b_open = re.escape(r'\x5b')
    c_close = re.escape(r'\x5d')
    pat_all = rf'{q_quote}([a-zA-Z0-9_-]{{25,}}){q_quote},{b_open}{q_quote}[a-zA-Z0-9_-]+{q_quote}{c_close},{q_quote}([^<"]+?){q_quote}(?:,{q_quote}([^<"]+?){q_quote})?'
    pat_encoded = rf'{q_quote}([a-zA-Z0-9_-]{{25,}}){q_quote},{b_open}{q_quote}[a-zA-Z0-9_-]+{q_quote}{c_close},{q_quote}([^\\<">]+?\.epub)'

    while folder_queue and len(visited_folders) < max_folders:
        curr_id, curr_name = folder_queue.pop(0)
        if curr_id in visited_folders:
            continue
        visited_folders.add(curr_id)
        try:
            resp = requests.get(
                f'https://drive.google.com/drive/folders/{curr_id}',
                headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'},
                timeout=20,
            )
        except Exception:
            continue
        if resp.status_code != 200:
            if curr_id == root_folder_id:
                raise Exception('Google Drive API Key가 필요합니다. 폴더에 접근하려면 Google Drive API Key를 입력해주세요.')
            continue
        page_html = resp.text
        folder_book_info_id = None
        for mid, mname, mmime in re.findall(pat_all, page_html):
            if 'vnd.google-apps.folder' in mmime:
                if mid not in visited_folders:
                    folder_queue.append((mid, mname))
            elif mname.lower() == 'book_info.txt':
                folder_book_info_id = mid
            elif mname.lower().endswith('.epub') or 'epub' in mmime.lower():
                if mid not in seen_file_ids:
                    seen_file_ids.add(mid)
                    files.append({
                        'id': mid,
                        'name': mname,
                        'mimeType': 'application/epub+zip',
                        'folder_name': curr_name,
                        'folder_id': curr_id,
                    })
        if folder_book_info_id:
            for ep in files:
                if ep.get('folder_id') == curr_id:
                    ep['book_info_file_id'] = folder_book_info_id
        if not files and curr_id == root_folder_id:
            for fid, fname in re.findall(pat_encoded, page_html, re.IGNORECASE):
                if fid not in seen_file_ids:
                    seen_file_ids.add(fid)
                    files.append({
                        'id': fid,
                        'name': fname,
                        'mimeType': 'application/epub+zip',
                        'folder_name': curr_name,
                        'folder_id': curr_id,
                    })

    if not files:
        raise Exception("공개 웹 페이지에서 EPUB 목록을 가져올 수 없습니다. 'Google Drive API Key'를 입력해주세요.")
    return files


def download_gdrive_file(file_id, api_key=None, access_token=None, min_bytes=100):
    headers = {'Authorization': f'Bearer {access_token}'} if access_token else {}
    if api_key or access_token:
        params = {'alt': 'media'}
        if api_key and not access_token:
            params['key'] = api_key
        try:
            resp = requests.get(f'https://www.googleapis.com/drive/v3/files/{file_id}', params=params, headers=headers, timeout=60)
            if resp.status_code == 200 and len(resp.content) >= min_bytes:
                return resp.content
        except Exception:
            pass
    try:
        resp = requests.get(f'https://drive.usercontent.google.com/download?id={file_id}&export=download', timeout=60)
        if resp.status_code == 200 and len(resp.content) >= min_bytes:
            return resp.content
    except Exception:
        pass
    try:
        uc_url = f'https://docs.google.com/uc?export=download&id={file_id}'
        session = requests.Session()
        resp = session.get(uc_url, timeout=60)
        for key, val in resp.cookies.items():
            if key.startswith('download_warning'):
                resp = session.get(f'{uc_url}&confirm={val}', timeout=60)
                break
        if resp.status_code == 200 and len(resp.content) >= min_bytes:
            return resp.content
    except Exception:
        pass
    raise Exception(f'Google Drive 파일(ID: {file_id}) 다운로드에 실패했습니다.')


def sync_gdrive_epubs_to_shop(folder_id, api_key=None, access_token=None, default_price=0, default_category='소설', refresh_existing_info=False):
    folder_id = extract_gdrive_folder_id(folder_id)
    if not folder_id:
        return {'success': False, 'message': '유효한 Google Drive 폴더 링크 또는 Folder ID를 입력해주세요.'}

    files = list_gdrive_folder_epubs(folder_id, api_key=api_key, access_token=access_token)
    if not files:
        return {'success': True, 'message': '해당 폴더에서 .epub 파일을 찾을 수 없습니다.', 'total_found': 0, 'added': 0, 'updated_info': 0, 'skipped': 0, 'books': []}

    os.makedirs(EBOOKS_DIR, exist_ok=True)
    colors = ['#3b82f6', '#6366f1', '#8b5cf6', '#ec4899', '#06b6d4', '#10b981', '#f59e0b', '#0284c7']
    emojis = ['📖', '📚', '📘', '📕', '📗', '📙', '🌌', '✨', '🔮', '💫', '🌿', '💡']

    conn = get_db()
    ensure_ebook_info_columns(conn)
    existing_map = {
        r['gdrive_file_id']: dict(r)
        for r in conn.execute(
            'SELECT id, gdrive_file_id, book_info_raw, gdrive_folder_name, category, description '
            'FROM ebook_books WHERE gdrive_file_id IS NOT NULL'
        ).fetchall()
    }

    info_cache = {}

    def _fetch_info(info_fid):
        if not info_fid:
            return None, None
        if info_fid in info_cache:
            return info_cache[info_fid]
        try:
            raw_str = download_gdrive_file(info_fid, api_key=api_key, access_token=access_token, min_bytes=10).decode('utf-8', errors='replace')
            parsed = parse_book_info_txt(raw_str)
            info_cache[info_fid] = (raw_str, parsed)
            return raw_str, parsed
        except Exception:
            info_cache[info_fid] = (None, None)
            return None, None

    added_books = []
    updated_info_count = 0
    skipped_count = 0
    date_str = get_sim_date_str(conn)

    for f in files:
        f_id = f['id']
        f_name = f.get('name', 'untitled.epub')
        folder_n = f.get('folder_name', '').strip()
        info_fid = f.get('book_info_file_id')

        if f_id in existing_map:
            existing = existing_map[f_id]
            if info_fid and (refresh_existing_info or not existing.get('book_info_raw')):
                info_raw, info_parsed = _fetch_info(info_fid)
                if info_parsed and info_raw:
                    upd_cat = map_to_domestic_category(
                        raw_category=info_parsed.get('category_full') or info_parsed.get('primary_category') or '',
                        title=info_parsed.get('title') or f_name,
                        genre=info_parsed.get('genre') or '',
                        folder_name=folder_n,
                    )
                    upd_desc = info_parsed.get('short_description') or None
                    upd_desc_trim = (upd_desc[:220] + '...') if upd_desc and len(upd_desc) > 220 else upd_desc
                    new_folder = folder_n or existing.get('gdrive_folder_name')
                    new_desc = upd_desc_trim if upd_desc_trim is not None else existing.get('description')
                    if (
                        info_raw != existing.get('book_info_raw')
                        or new_folder != existing.get('gdrive_folder_name')
                        or upd_cat != existing.get('category')
                        or new_desc != existing.get('description')
                    ):
                        conn.execute(
                            'UPDATE ebook_books SET book_info_raw = ?, book_info_json = ?, '
                            'gdrive_folder_name = COALESCE(?, gdrive_folder_name), category = ?, '
                            'description = COALESCE(?, description) WHERE gdrive_file_id = ?',
                            (info_raw, json.dumps(info_parsed, ensure_ascii=False), folder_n or None, upd_cat, upd_desc_trim, f_id),
                        )
                        existing['book_info_raw'] = info_raw
                        existing['gdrive_folder_name'] = new_folder
                        existing['category'] = upd_cat
                        existing['description'] = new_desc
                        updated_info_count += 1
            skipped_count += 1
            continue

        info_raw, info_parsed = _fetch_info(info_fid)
        try:
            epub_bytes = download_gdrive_file(f_id, api_key=api_key, access_token=access_token)
            safe_fname = f'gdrive_{f_id}.epub'
            with open(os.path.join(EBOOKS_DIR, safe_fname), 'wb') as fp:
                fp.write(epub_bytes)
            rel_path = f'/static/files/ebooks/{safe_fname}'

            parsed = parse_epub_metadata(epub_bytes)
            stem = os.path.splitext(f_name)[0]
            title = (info_parsed.get('title') if info_parsed else '') or parsed.get('title') or stem
            if title == '제목 없음':
                title = stem
            author = parsed.get('author') or '미상'
            if author == '미상':
                author = (info_parsed.get('ai_model') if info_parsed else '') or 'Google Drive'
            chapters = parsed.get('chapters', [])
            page_count = max(1, len(chapters))
            content_preview = ''
            if chapters:
                content_preview = re.sub(r'<[^>]+>', ' ', chapters[0].get('content', '')).strip()[:400]
            if not content_preview:
                content_preview = f"Google Drive에서 동기화된 '{title}' EPUB 도서입니다."
            if info_parsed and info_parsed.get('short_description'):
                sd = info_parsed['short_description']
                desc = (sd[:220] + '...') if len(sd) > 220 else sd
            else:
                desc = f.get('description') or (content_preview[:150] + '...')

            h_val = int(hashlib.md5(f_id.encode('utf-8')).hexdigest(), 16)
            cover_color = colors[h_val % len(colors)]
            cover_emoji = emojis[h_val % len(emojis)]
            raw_cat = (
                (info_parsed.get('category_full') or info_parsed.get('primary_category'))
                if info_parsed
                else (folder_n if folder_n and folder_n.lower() not in ('untitled', '새 폴더', 'folder') else default_category)
            )
            book_category = map_to_domestic_category(
                raw_category=raw_cat,
                title=title,
                genre=(info_parsed.get('genre', '') if info_parsed else ''),
                folder_name=folder_n,
                description=desc,
            )

            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO ebook_books (
                    title, author, file_type, file_path, content,
                    cover_color, cover_emoji, description, category,
                    price, is_downloaded, rating, page_count,
                    last_read_percent, gdrive_file_id, gdrive_folder_name,
                    book_info_raw, book_info_json, created_at
                ) VALUES (?, ?, 'epub', ?, ?, ?, ?, ?, ?, ?, 0, 5.0, ?, 0.0, ?, ?, ?, ?, ?)
                """,
                (
                    title, author, rel_path, content_preview,
                    cover_color, cover_emoji, desc, book_category,
                    int(default_price), page_count, f_id, folder_n or None,
                    info_raw, json.dumps(info_parsed, ensure_ascii=False) if info_parsed else None,
                    date_str,
                ),
            )
            new_id = cur.lastrowid
            existing_map[f_id] = {'id': new_id}
            added_books.append({
                'id': new_id,
                'title': title,
                'author': author,
                'category': book_category,
                'price': int(default_price),
                'file_path': rel_path,
                'has_book_info': bool(info_parsed),
            })
        except Exception as e:
            print(f'Error importing {f_name} ({f_id}): {e}')

    conn.execute("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_folder_id', ?)", (folder_id,))
    if api_key:
        conn.execute("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_api_key', ?)", (api_key,))
    conn.execute("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_last_sync', ?)", (date_str,))
    conn.commit()
    conn.close()

    added = len(added_books)
    if added > 0 and updated_info_count > 0:
        msg = f'신규 {added}권 추가, 상세정보 {updated_info_count}권 갱신 완료!'
    elif added > 0:
        msg = f'신규 도서 {added}권이 북스토어에 동기화되었습니다!'
    elif updated_info_count > 0:
        msg = f'도서 상세정보 {updated_info_count}권이 갱신되었습니다!'
    else:
        msg = f'모든 도서가 이미 최신 상태입니다. (총 {len(files)}권)'

    return {
        'success': True,
        'message': msg,
        'total_found': len(files),
        'added': added,
        'updated_info': updated_info_count,
        'skipped': skipped_count,
        'books': added_books,
    }


def main():
    parser = argparse.ArgumentParser(description='Sync Google Drive EPUB files into Para Book offline-web')
    parser.add_argument('--folder', '-f', default='', help='Google Drive folder URL or ID')
    parser.add_argument('--key', '-k', default='', help='Google Drive API Key (optional)')
    parser.add_argument('--token', '-t', default='', help='Google Drive OAuth Bearer token (optional)')
    parser.add_argument('--price', '-p', type=int, default=0, help='Default price in Paracoins')
    parser.add_argument('--category', '-c', default='소설', help='Default category')
    parser.add_argument('--refresh-info', action='store_true', help='Refresh existing book_info.txt')
    args = parser.parse_args()

    conn = get_db()
    folder_id = args.folder.strip()
    api_key = args.key.strip()
    if not folder_id:
        r = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_folder_id'").fetchone()
        if r and r['value']:
            folder_id = r['value']
    if not api_key:
        r = conn.execute("SELECT value FROM system_settings WHERE key = 'gdrive_api_key'").fetchone()
        if r and r['value']:
            api_key = r['value']
    conn.close()

    res = sync_gdrive_epubs_to_shop(
        folder_id=folder_id,
        api_key=api_key or None,
        access_token=args.token.strip() or None,
        default_price=args.price,
        default_category=args.category,
        refresh_existing_info=args.refresh_info,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
