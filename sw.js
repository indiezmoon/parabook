// Para Book — Standalone Offline Browser JS + SQLite (WASM) Service Worker Backend
const SW_VER = 'v1';
const CACHE_NAME = `parabook-offline-shell-${SW_VER}`;
const RUNTIME_CACHE = `parabook-offline-runtime-${SW_VER}`;

importScripts(
  `/precache_list.js?v=${SW_VER}`,
  '/vendor/sql-wasm.js',
  '/vendor/nunjucks.min.js',
  '/vendor/jszip.min.js',
  `/backend/templates_bundle.js?v=${SW_VER}`,
  `/backend/idb.js?v=${SW_VER}`,
  `/backend/sqlite_manager.js?v=${SW_VER}`,
  `/backend/template_engine.js?v=${SW_VER}`,
  `/backend/router.js?v=${SW_VER}`,
  `/backend/db_helpers.js?v=${SW_VER}`,
  `/backend/engines/ebook_data.js?v=${SW_VER}`,
  `/backend/routes/offline_admin.js?v=${SW_VER}`,
  `/backend/routes/ebook.js?v=${SW_VER}`
);

const MIME_BY_EXT = {
  '.ttf': 'font/ttf',
  '.ttc': 'font/collection',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.epub': 'application/epub+zip',
  '.pdf': 'application/pdf',
  '.cbz': 'application/vnd.comicbook+zip',
  '.txt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function guessMime(pathname) {
  const dot = pathname.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return MIME_BY_EXT[pathname.slice(dot).toLowerCase()] || 'application/octet-stream';
}

function isHeavyStaticAsset(url) {
  return (
    url.startsWith('/data/') ||
    url.startsWith('/vendor/') ||
    url.startsWith('/static/fonts/') ||
    url.startsWith('/static/images/') ||
    url.startsWith('/static/files/')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const list = self.PARABOOK_PRECACHE || self.SIMPHONE_PRECACHE || [];
    await Promise.all(list.map(async (url) => {
      try {
        const encoded = encodeURI(url);
        let resp = null;
        if (isHeavyStaticAsset(url)) {
          resp = (await caches.match(url)) || (encoded !== url ? await caches.match(encoded) : null);
        }
        if (!resp) {
          const req = new Request(encoded, { cache: 'reload' });
          resp = await fetch(req);
        }
        if (resp && resp.ok) {
          await cache.put(url, resp.clone());
          if (encoded !== url) await cache.put(encoded, resp);
        }
      } catch (e) {
        console.warn('[ParaBook SW] Precache skip:', url, e);
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k !== CACHE_NAME && k !== RUNTIME_CACHE && k !== 'parabook-data-v1')
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

async function handleStaticAsset(request, pathname) {
  // 1. Check IndexedDB for user-uploaded custom fonts & ebooks
  if (pathname.startsWith('/static/files/fonts/') || pathname.startsWith('/static/files/ebooks/')) {
    try {
      const decoded = decodeURIComponent(pathname);
      const idbBytes = (await self.SimIDB.get('files', decoded)) || (await self.SimIDB.get('files', pathname));
      if (idbBytes) {
        return new Response(idbBytes, {
          status: 200,
          headers: {
            'Content-Type': guessMime(decoded),
            'Cache-Control': 'public, max-age=31536000',
          },
        });
      }
    } catch (e) {}
  }

  // 2. Cache-First
  const cached = (await caches.match(request)) || (await caches.match(pathname)) || (await caches.match(decodeURIComponent(pathname)));
  if (cached) return cached;

  // 3. Network with on-demand runtime caching
  try {
    const netResp = await fetch(request);
    if (netResp && netResp.ok) {
      const rt = await caches.open(RUNTIME_CACHE);
      rt.put(request, netResp.clone()).catch(() => {});
    }
    return netResp;
  } catch (e) {
    return new Response('Offline asset unavailable: ' + pathname, { status: 404 });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;

  // Pass local host bridge endpoints straight through to serve_offline.py
  if (pathname.startsWith('/_offline_host/')) return;

  if (
    pathname.startsWith('/static/') ||
    pathname.startsWith('/vendor/') ||
    pathname.startsWith('/data/') ||
    pathname.startsWith('/backend/') ||
    pathname === '/manifest.json' ||
    pathname === '/favicon.ico' ||
    pathname === '/precache_list.js' ||
    pathname === '/offline-client.js' ||
    pathname === '/offline-ebook-pdf.js' ||
    pathname === '/index.html'
  ) {
    event.respondWith(handleStaticAsset(req, pathname));
    return;
  }

  const matched = self.SimRouter.match(req.method, pathname);
  if (matched) {
    const respPromise = self.SimRouter.dispatch(req);
    event.respondWith(respPromise);
    event.waitUntil(respPromise.then(() => self.SimDB.flushDirty()).catch(() => {}));
    return;
  }

  event.respondWith(handleStaticAsset(req, pathname));
});
