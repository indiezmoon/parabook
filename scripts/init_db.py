#!/usr/bin/env python3
"""
Creates a clean starter SQLite database at data/parabook.db with zero personal
ebooks, zero Google Drive folder IDs, and zero API keys.
"""
import json
import os
import sqlite3

PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(PROJECT_DIR, 'data')
DB_PATH = os.path.join(DATA_DIR, 'parabook.db')

DEFAULT_SETTINGS = {
    'app_theme': 'dark',
    'sync_reader_theme': True,
    'reader_theme': 'dark',
    'reader_font_size': 16,
    'reader_font_family': 'serif',
    'reader_line_height': 'normal',
    'reader_fullscreen': True,
    'library_view': 'list',
    'auto_sync': False,
    'custom_fonts': [],
}

WELCOME_CONTENT = """Para Book에 오신 것을 환영합니다!

Para Book은 브라우저에서 100% 오프라인으로 동작하는 전자책·만화·PDF 리더 PWA입니다.

[주요 기능]
1. 로컬 전자책 가져오기
   - 내 서재 상단의 '+ 파일 열기' 버튼을 눌러 .epub, .pdf, .cbz(만화 압축), .txt 파일을 즉시 추가할 수 있습니다.
   - 추가된 책과 독서 진행률은 브라우저 내장 저장소(IndexedDB + SQLite WASM)에 영구 보관되어 인터넷이 없는 환경에서도 그대로 읽을 수 있습니다.

2. 5가지 리더 테마 & 사용자 글꼴
   - 미드나잇 다크, 화이트 라이트, 클래식 세피아, 포레스트 그린, 트루 블랙(OLED) 테마를 지원합니다.
   - 설정 화면에서 직접 보유한 글꼴 파일(.ttf, .otf, .woff, .woff2)을 업로드하거나 웹폰트 CSS를 등록할 수 있습니다.

3. Google Drive 폴더 동기화 (선택)
   - 북스토어 탭의 '폴더 설정'에서 본인의 Google Drive EPUB 폴더 링크(또는 ID)를 연결하여 나만의 클라우드 북스토어를 구성할 수 있습니다.

이 안내서는 서재 목록에서 언제든 삭제하실 수 있습니다. 즐거운 독서 되세요!
"""


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    for suffix in ('', '-wal', '-shm', '-journal'):
        target = DB_PATH + suffix
        if os.path.exists(target):
            os.remove(target)

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    cur.execute(
        """
        CREATE TABLE system_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )

    cur.execute(
        """
        CREATE TABLE ebook_books (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            author TEXT NOT NULL,
            file_type TEXT NOT NULL DEFAULT 'txt',
            file_path TEXT,
            content TEXT NOT NULL,
            cover_color TEXT DEFAULT '#3b82f6',
            cover_emoji TEXT DEFAULT '📖',
            description TEXT,
            category TEXT DEFAULT '소설',
            price INTEGER DEFAULT 0,
            is_downloaded INTEGER DEFAULT 1,
            rating REAL DEFAULT 5.0,
            page_count INTEGER DEFAULT 1,
            last_read_percent REAL DEFAULT 0.0,
            gdrive_file_id TEXT,
            gdrive_folder_name TEXT,
            local_source_key TEXT,
            book_info_raw TEXT,
            book_info_json TEXT,
            last_read_chapter INTEGER DEFAULT 0,
            last_read_page INTEGER DEFAULT 0,
            last_read_total_pages INTEGER DEFAULT 0,
            last_read_at TEXT,
            created_at TEXT NOT NULL
        )
        """
    )

    cur.execute(
        """
        CREATE TABLE paracoin_transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            amount INTEGER NOT NULL,
            type TEXT NOT NULL,
            description TEXT,
            created_at TEXT NOT NULL
        )
        """
    )

    cur.execute(
        "INSERT INTO system_settings (key, value) VALUES (?, ?)",
        ('paracoin_balance', '2000'),
    )
    cur.execute(
        "INSERT INTO system_settings (key, value) VALUES (?, ?)",
        ('ebook_app_settings', json.dumps(DEFAULT_SETTINGS, ensure_ascii=False)),
    )

    cur.execute(
        """
        INSERT INTO ebook_books (
            title, author, file_type, file_path, content,
            cover_color, cover_emoji, description, category,
            price, is_downloaded, rating, page_count,
            last_read_percent, created_at
        ) VALUES (?, ?, 'txt', NULL, ?, '#2563eb', '📘', ?, '컴퓨터/IT', 0, 1, 5.0, 1, 0.0, '2026-01-01 00:00')
        """,
        (
            'Para Book 시작 가이드',
            '외부 가져오기',
            WELCOME_CONTENT.strip(),
            'EPUB · PDF · CBZ · TXT 오프라인 리더 및 사용자 글꼴·클라우드 동기화 안내',
        ),
    )

    conn.commit()
    conn.execute('VACUUM')
    conn.close()
    print(f'Initialized clean starter DB -> {DB_PATH} ({os.path.getsize(DB_PATH)} bytes)')


if __name__ == '__main__':
    main()
