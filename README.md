# Para Book

**Para Book** is a standalone, offline-first Ebook, PDF, Comic (CBZ), and Text reader & personal bookstore Progressive Web App (PWA).

After a single initial load, Para Book runs **100% offline inside the browser** using a Service Worker virtual backend, Nunjucks templates, client-side ZIP/EPUB/PDF parsers (`JSZip`, `PDF.js`), and SQLite WASM (`sql.js`) persisted in IndexedDB.

---

## Features

- **Multi-Format Offline Reader**:
  - **EPUB**: Client-side OPF/NCX parsing, embedded illustrations, chapter TOC navigation, and paginated/scrollable views.
  - **PDF**: Client-side page rendering powered by `PDF.js`.
  - **CBZ (Comics / Manga)**: Fast ZIP image extraction with natural page sorting and LRU archive caching.
  - **TXT**: Automatic UTF-8 / EUC-KR encoding detection and pagination.
- **100% Offline Storage**:
  - Imported ebooks, custom font files, reader preferences, and per-book reading progress (`percent`, `chapter`, `page`) are stored locally in IndexedDB + SQLite WASM.
- **5 Reader & App Themes**:
  - Midnight Dark, White Light, Classic Sepia, Forest Green, and True Black (AMOLED).
- **Custom Typography**:
  - Built-in Korean typography (`Pretendard`) plus custom font file uploads (`.ttf`, `.otf`, `.woff`, `.woff2`, `.ttc`) and webfont CSS URL registration.
- **Optional Google Drive Folder Sync**:
  - Sync your own Google Drive `.epub` collection (plus optional `book_info.txt` metadata) either through the local Python bridge (`./run.sh`) or directly from the browser using a Google Drive API v3 key.

---

## Quick Start

### 1. Run Locally (with optional Google Drive public folder bridge)

```bash
./run.sh          # Serves on http://localhost:8080
./run.sh 9000     # Custom port
```

Optional Python dependency (only needed if using server-side Google Drive sync without an API key):

```bash
pip install -r requirements.txt
```

### 2. Pure Static Hosting (GitHub Pages)

Live demo: **https://indiezmoon.github.io/parabook/**

Because the entire backend runs inside `sw.js` via `sql.js` (WASM) + IndexedDB, the repository root can be deployed directly to any static host (GitHub Pages, Cloudflare Pages, Netlify, Vercel, etc.).

#### Google Drive Sync on GitHub Pages (API v3)

On static hosting (without `serve_offline.py`), Google Drive sync runs 100% client-side in the browser using **Google Drive API v3**:

1. Set your Google Drive folder sharing to **Anyone with the link → Viewer**.
2. In **Google Cloud Console**, enable **Google Drive API** and create an **API Key**.
3. Restrict the API Key:
   - **Application restrictions**: Websites (HTTP referrers) → `https://indiezmoon.github.io/*`
   - **API restrictions**: Restrict key → **Google Drive API** only
4. Open Para Book → **북스토어 → 폴더 설정**, paste your folder link/ID and API key, and click **동기화 시작**.  
   *(Your key and synced `.epub` files are stored only in your browser's local IndexedDB — never committed to GitHub.)*

---

## Project Structure

```text
parabook/
├── index.html                # Offline PWA boot & Service Worker initializer
├── manifest.json             # Web App Manifest (installable on Android, iOS & Desktop)
├── sw.js                     # Service Worker virtual HTTP router & offline cache
├── precache_list.js          # Auto-generated offline precache manifest
├── offline-client.js         # PWA install prompt & SQLite backup/restore helper
├── offline-ebook-pdf.js      # Client-side PDF.js page renderer hook
├── serve_offline.py          # Local static server + optional /_offline_host/gdrive/sync bridge
├── run.sh                    # Quick launch script
├── data/
│   └── parabook.db           # Clean starter SQLite database
├── backend/
│   ├── idb.js                # IndexedDB storage wrapper (databases & binary files)
│   ├── sqlite_manager.js     # sql.js WASM manager with dirty-state persistence
│   ├── router.js             # Virtual HTTP router inside Service Worker
│   ├── template_engine.js    # Nunjucks template engine
│   ├── db_helpers.js         # Settings & balance helpers
│   ├── templates_bundle.js   # Precompiled HTML templates bundle
│   ├── engines/
│   │   └── ebook_data.js     # Bookstore categories & curated editorial metadata
│   └── routes/
│       ├── offline_admin.js  # /api/offline/* init, backup, import & reset routes
│       └── ebook.js          # Reader, library, bookstore, font & GDrive sync routes
├── templates/
│   ├── ebook.html            # Main reader, library & bookstore UI
│   ├── ebook_detail.html     # Book synopsis & table-of-contents detail view
│   └── ebook_settings.html   # Theme, font & Google Drive sync settings UI
├── static/
│   ├── css/                  # Theme variables & local @font-face declarations
│   ├── js/                   # Theme & custom font client manager
│   ├── fonts/                # Bundled offline WOFF2 fonts
│   ├── images/               # PWA & favicon icons
│   └── files/                # User-synced ebooks/fonts (gitignored)
├── vendor/                   # Vendored sql.js (WASM), Nunjucks, JSZip & PDF.js
└── scripts/
    ├── build.sh              # Rebuilds templates_bundle.js and precache_list.js
    ├── prepare_templates.py  # Compiles templates/ -> backend/templates_bundle.js
    ├── build_precache.py     # Generates precache_list.js
    ├── init_db.py            # Recreates a clean starter data/parabook.db
    ├── generate_icons.py     # Generates SVG/PNG/ICO app icons
    └── gdrive_sync.py        # Standalone CLI / host Google Drive EPUB sync tool
```

---

## Development

After editing HTML templates in `templates/` or backend scripts in `backend/`:

1. Rebuild the template bundle and precache manifest:
   ```bash
   ./scripts/build.sh
   ```
2. Bump `SW_VER` in `sw.js` so installed PWA clients automatically refresh their Service Worker cache.
