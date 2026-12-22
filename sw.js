// Para Book — Standalone Offline Browser JS + SQLite (WASM) Service Worker Backend
const SW_VER = 'v6';
const CACHE_NAME = `parabook-offline-shell-${SW_VER}`;
const RUNTIME_CACHE = `parabook-offline-runtime-${SW_VER}`;

importScripts(
  `backend/base_path.js?v=${SW_VER}`,
  `precache_list.js?v=${SW_VER}`,
  'vendor/sql-wasm.js',
  'vendor/nunjucks.min.js',
  'vendor/jszip.min.js',
  `backend/templates_bundle.js?v=${SW_VER}`,
  `backend/idb.js?v=${SW_VER}`,
  `backend/sqlite_manager.js?v=${SW_VER}`,
  `backend/template_engine.js?v=${SW_VER}`,
  `backend/router.js?v=${SW_VER}`,
  `backend/db_helpers.js?v=${SW_VER}`,
  `backend/engines/ebook_data.js?v=${SW_VER}`,
  `backend/routes/offline_admin.js?v=${SW_VER}`,
  `backend/routes/ebook.js?v=${SW_VER}`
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

function isHeavyStaticAsset(appPath) {
  return (
    appPath.startsWith('/data/') ||
    appPath.startsWith('/vendor/') ||
    appPath.startsWith('/static/fonts/') ||
    appPath.startsWith('/static/images/') ||
    appPath.startsWith('/static/files/')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const list = self.PARABOOK_PRECACHE || self.SIMPHONE_PRECACHE || [];
    await Promise.all(list.map(async (rawUrl) => {
      try {
        const fullUrl = self.parabookUrl(rawUrl);
        const encoded = encodeURI(fullUrl);
        let resp = null;
        if (isHeavyStaticAsset(rawUrl)) {
          resp = (await caches.match(fullUrl)) || (encoded !== fullUrl ? await caches.match(encoded) : null);
        }
        if (!resp) {
          const req = new Request(encoded, { cache: 'reload' });
          resp = await fetch(req);
        }
        if (resp && resp.ok) {
          await cache.put(fullUrl, resp.clone());
          if (encoded !== fullUrl) await cache.put(encoded, resp);
        }
      } catch (e) {
        console.warn('[ParaBook SW] Precache skip:', rawUrl, e);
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

async function handleStaticAsset(request, fullPathname, appPath) {
  // 1. Check IndexedDB for user-uploaded custom fonts & ebooks (stored under canonical /static/files/* keys)
  if (appPath.startsWith('/static/files/fonts/') || appPath.startsWith('/static/files/ebooks/')) {
    try {
      const decoded = decodeURIComponent(appPath);
      const idbBytes = (await self.SimIDB.get('files', decoded)) || (await self.SimIDB.get('files', appPath));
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
  const cached =
    (await caches.match(request)) ||
    (await caches.match(fullPathname)) ||
    (await caches.match(decodeURIComponent(fullPathname)));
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
    return new Response('Offline asset unavailable: ' + appPath, { status: 404 });
  }
}

async function handleNetworkFirst(request, fullPathname, appPath) {
  try {
    const netResp = await fetch(request, { cache: 'no-store' });
    if (netResp && netResp.ok) {
      const rt = await caches.open(RUNTIME_CACHE);
      rt.put(fullPathname, netResp.clone()).catch(() => {});
      return netResp;
    }
  } catch (e) {}
  const cached = (await caches.match(request)) || (await caches.match(fullPathname));
  if (cached) return cached;
  return new Response('Offline asset unavailable: ' + appPath, { status: 404 });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) return;
  if (!self.isWithinParabookBase(url.pathname)) return;

  const fullPathname = url.pathname;
  const appPath = self.stripParabookBase(fullPathname);

  // Pass local host bridge endpoints straight through to serve_offline.py
  if (appPath.startsWith('/_offline_host/')) return;

  // Always fetch GitHub Actions synced catalog fresh when online (offline fallback to cache)
  if (appPath === '/data/gdrive_catalog.json') {
    event.respondWith(handleNetworkFirst(req, fullPathname, appPath));
    return;
  }

  if (
    appPath.startsWith('/static/') ||
    appPath.startsWith('/vendor/') ||
    appPath.startsWith('/data/') ||
    appPath.startsWith('/backend/') ||
    appPath === '/manifest.json' ||
    appPath === '/favicon.ico' ||
    appPath === '/precache_list.js' ||
    appPath === '/offline-client.js' ||
    appPath === '/offline-ebook-pdf.js' ||
    appPath === '/index.html'
  ) {
    event.respondWith(handleStaticAsset(req, fullPathname, appPath));
    return;
  }

  const matched = self.SimRouter.match(req.method, appPath);
  if (matched) {
    const respPromise = self.SimRouter.dispatch(req);
    event.respondWith(respPromise);
    event.waitUntil(respPromise.then(() => self.SimDB.flushDirty()).catch(() => {}));
    return;
  }

  event.respondWith(handleStaticAsset(req, fullPathname, appPath));
});
