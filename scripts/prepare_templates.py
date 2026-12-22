#!/usr/bin/env python3
"""
Prepares and bundles HTML templates in templates/ into backend/templates_bundle.js
for instant Service Worker Nunjucks rendering in Para Book.
Supports both root (/) and subpath deployments (e.g. GitHub Pages /parabook/).
"""
import json
import os
import re

PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES_DIR = os.path.join(PROJECT_DIR, 'templates')
BUNDLE_PATH = os.path.join(PROJECT_DIR, 'backend', 'templates_bundle.js')

PWA_HEAD_SNIPPET = (
    '  <link rel="manifest" href="{{ base_path }}/manifest.json">\n'
    '  <meta name="theme-color" content="#0f172a">\n'
    '  <meta name="mobile-web-app-capable" content="yes">\n'
    '  <meta name="apple-mobile-web-app-capable" content="yes">\n'
    '  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n'
    '  <meta name="apple-mobile-web-app-title" content="Para Book">\n'
    '  <link rel="icon" type="image/png" sizes="32x32" href="{{ base_path }}/static/images/favicon-32.png">\n'
    '  <link rel="icon" type="image/svg+xml" href="{{ base_path }}/static/images/icon-192.svg">\n'
    '  <link rel="apple-touch-icon" sizes="180x180" href="{{ base_path }}/static/images/apple-touch-icon.png">\n'
    '  <script src="{{ base_path }}/offline-client.js" defer></script>\n'
)


def transform_html(rel_name, content):
    # 1. Replace external font stylesheets with local /static/css/fonts.css
    content = re.sub(r'[ \t]*<link[^>]+rel="preconnect"[^>]+fonts\.googleapis\.com[^>]*>\r?\n?', '', content)
    content = re.sub(r'[ \t]*<link[^>]+fonts\.gstatic\.com[^>]*>\r?\n?', '', content)
    content = re.sub(
        r'<link[^>]+href="https://fonts\.googleapis\.com/css2\?[^"]+"[^>]*>',
        '<link href="{{ base_path }}/static/css/fonts.css" rel="stylesheet">',
        content,
    )
    content = re.sub(
        r'<link[^>]+href="https://cdn\.jsdelivr\.net/gh/orioncactus/pretendard/[^"]+"[^>]*>',
        '<link rel="stylesheet" href="{{ base_path }}/static/css/fonts.css">',
        content,
    )

    # 2. Standalone title cleanup
    content = content.replace('<title>Para Book - 스마트폰</title>', '<title>Para Book</title>')

    # 3. Jinja2 -> Nunjucks expression compatibility fixes
    content = content.replace("{{ gdrive_folder_id[:14] }}", "{{ gdrive_folder_id.slice(0, 14) }}")

    def _fix_jinja_tag(m):
        tag = m.group(0)
        tag = re.sub(r"['\"]\{:,\}['\"]\.format\(([^)]+)\)", r"(\1)|format_num", tag)
        tag = tag.replace('.startswith(', '.startsWith(')
        tag = tag.replace('.endswith(', '.endsWith(')
        tag = tag.replace('.upper()', '.toUpperCase()')
        tag = tag.replace('.lower()', '.toLowerCase()')
        tag = tag.replace('.strip()', '.trim()')
        return tag

    content = re.sub(r'(\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\})', _fix_jinja_tag, content)

    # 4. Inject PWA manifest & SW keepalive into Para Book pages (idempotent)
    if 'offline-client.js' not in content:
        content = content.replace('</head>', PWA_HEAD_SNIPPET + '</head>', 1)

    # 5. Inject PDF.js client-side helper into ebook.html (idempotent)
    if rel_name == 'ebook.html' and 'offline-ebook-pdf.js' not in content:
        pdf_scripts = (
            '  <script src="{{ base_path }}/vendor/pdf.min.js"></script>\n'
            '  <script src="{{ base_path }}/offline-ebook-pdf.js"></script>\n'
            '</head>'
        )
        content = content.replace('</head>', pdf_scripts, 1)

    # 6. Prefix root-relative HTML attributes for subpath deployments (idempotent)
    for attr in ('href', 'src'):
        for prefix in ('/static/css/', '/static/js/', '/static/images/', '/vendor/', '/api/ebook/', '/manifest.json', '/offline-client.js', '/offline-ebook-pdf.js'):
            content = content.replace(f'{attr}="{prefix}', f'{attr}="{{{{ base_path }}}}{prefix}')

    # 7. Prefix dynamic JS URLs & navigations in templates (idempotent)
    content = content.replace(
        "window.location.href = `/ebook/book/${bookId}`;",
        "window.location.href = window.parabookUrl(`/ebook/book/${bookId}`);",
    )
    content = content.replace(
        "window.location.href = `/ebook?${qs.toString()}`;",
        "window.location.href = window.parabookUrl(`/ebook?${qs.toString()}`);",
    )
    content = content.replace(
        "return `/api/ebook/comic/${bookId}/page/${pageIdx}`;",
        "return window.parabookUrl(`/api/ebook/comic/${bookId}/page/${pageIdx}`);",
    )
    content = content.replace(
        "return `/api/ebook/pdf/${bookId}/page/${pageIdx}`;",
        "return window.parabookUrl(`/api/ebook/pdf/${bookId}/page/${pageIdx}`);",
    )
    content = content.replace(
        "img.src = `/api/ebook/comic/${bookId}/page/${pageIdx}`;",
        "img.src = window.parabookUrl(`/api/ebook/comic/${bookId}/page/${pageIdx}`);",
    )
    content = content.replace(
        "const url = `/api/ebook/progress/${currentBook.id}`;",
        "const url = window.parabookUrl(`/api/ebook/progress/${currentBook.id}`);",
    )
    content = content.replace(
        "img.src = `/api/ebook/pdf/${bookId}/page/${pageIdx}`;",
        "img.src = window.parabookUrl(`/api/ebook/pdf/${bookId}/page/${pageIdx}`);",
    )

    return content


def main():
    templates_map = {}
    for dirpath, _, filenames in os.walk(TEMPLATES_DIR):
        for fn in sorted(filenames):
            if not fn.endswith('.html'):
                continue
            src = os.path.join(dirpath, fn)
            rel = os.path.relpath(src, TEMPLATES_DIR).replace('\\', '/')
            with open(src, 'r', encoding='utf-8') as f:
                raw = f.read()
            transformed = transform_html(rel, raw)
            if transformed != raw:
                with open(src, 'w', encoding='utf-8') as f:
                    f.write(transformed)
            templates_map[rel] = transformed

    os.makedirs(os.path.dirname(BUNDLE_PATH), exist_ok=True)
    with open(BUNDLE_PATH, 'w', encoding='utf-8') as f:
        f.write('// Auto-generated by scripts/prepare_templates.py\n')
        f.write('self.PARABOOK_TEMPLATES = ')
        json.dump(templates_map, f, ensure_ascii=False)
        f.write(';\nself.SIMPHONE_TEMPLATES = self.PARABOOK_TEMPLATES;\n')

    print(f'Prepared {len(templates_map)} templates -> {BUNDLE_PATH} ({os.path.getsize(BUNDLE_PATH)//1024} KB)')


if __name__ == '__main__':
    main()
