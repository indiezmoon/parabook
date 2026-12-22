// Phase 3: Offline Ebook Reader Backend (EPUB via JSZip, CBZ via JSZip, PDF via client PDF.js, TXT, Custom Fonts in IndexedDB)
(function (global) {
  const router = global.SimRouter;
  const DB = global.SimDB;
  const H = global.SimHelpers;
  const T = global.SimTemplates;
  const R = global.SimResp;

  const DEFAULT_EBOOK_SETTINGS = {
    app_theme: 'dark',
    sync_reader_theme: true,
    reader_theme: 'dark',
    reader_font_size: 16,
    reader_font_family: 'serif',
    reader_line_height: 'normal',
    reader_fullscreen: true,
    library_view: 'list',
    auto_sync: true,
    custom_fonts: [],
  };
  const VALID_THEMES = new Set(['dark', 'light', 'sepia', 'forest', 'amoled']);

  const IMAGE_MIME_MAP = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.jfif': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.avif': 'image/avif',
  };

  function ensureEbookColumns() {
    try {
      const cols = new Set(DB.queryAll('parabook', 'PRAGMA table_info(ebook_books)').map((r) => r.name));
      const extras = [
        ['book_info_raw', 'TEXT'],
        ['book_info_json', 'TEXT'],
        ['gdrive_file_id', 'TEXT'],
        ['gdrive_folder_name', 'TEXT'],
        ['local_source_key', 'TEXT'],
        ['last_read_percent', 'REAL DEFAULT 0.0'],
        ['last_read_chapter', 'INTEGER DEFAULT 0'],
        ['last_read_page', 'INTEGER DEFAULT 0'],
        ['last_read_total_pages', 'INTEGER DEFAULT 0'],
        ['last_read_at', 'TEXT'],
      ];
      for (const [c, def] of extras) {
        if (!cols.has(c)) DB.exec('parabook', `ALTER TABLE ebook_books ADD COLUMN ${c} ${def}`);
      }
    } catch (e) {}
  }

  function sanitizeCustomFonts(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    const seen = new Set();
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      const name = String(item.name || '').trim();
      const family = String(item.family || '').trim();
      const url = String(item.url || '').trim();
      let kind = String(item.kind || 'file').trim();
      const format = String(item.format || '').trim();
      if (!id || !name || !family || !url || seen.has(id)) continue;
      if (kind !== 'file' && kind !== 'css') kind = 'file';
      seen.add(id);
      out.push({ id, name: name.slice(0, 48), family: family.slice(0, 80), url, kind, format });
    }
    return out;
  }

  function normalizeEbookSettings(s) {
    if (!VALID_THEMES.has(s.app_theme)) s.app_theme = 'dark';
    if (!VALID_THEMES.has(s.reader_theme)) s.reader_theme = s.app_theme;
    const fs = parseInt(s.reader_font_size, 10);
    s.reader_font_size = isNaN(fs) ? 16 : Math.max(12, Math.min(26, fs));
    s.custom_fonts = sanitizeCustomFonts(s.custom_fonts);
    const validFids = new Set(['serif', 'sans', ...s.custom_fonts.map((f) => f.id)]);
    if (!validFids.has(s.reader_font_family)) s.reader_font_family = 'serif';
    if (!['compact', 'normal', 'relaxed'].includes(s.reader_line_height)) s.reader_line_height = 'normal';
    if (!['list', 'grid'].includes(s.library_view)) s.library_view = 'list';
    s.sync_reader_theme = Boolean(s.sync_reader_theme !== undefined ? s.sync_reader_theme : true);
    s.reader_fullscreen = Boolean(s.reader_fullscreen !== undefined ? s.reader_fullscreen : true);
    s.auto_sync = Boolean(s.auto_sync);
    return s;
  }

  function getEbookSettings() {
    const s = Object.assign({}, DEFAULT_EBOOK_SETTINGS, { custom_fonts: [] });
    try {
      const row = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'ebook_app_settings'");
      if (row && row.value) {
        const parsed = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object') Object.assign(s, parsed);
      }
    } catch (e) {}
    return normalizeEbookSettings(s);
  }

  function saveEbookSettings(updates) {
    let cur = getEbookSettings();
    if (updates && typeof updates === 'object') {
      if (updates.reset) {
        const preserved = updates.clear_fonts ? [] : [...cur.custom_fonts];
        cur = Object.assign({}, DEFAULT_EBOOK_SETTINGS, { custom_fonts: preserved });
      } else {
        for (const k of Object.keys(DEFAULT_EBOOK_SETTINGS)) {
          if (k in updates) cur[k] = updates[k];
        }
        if (cur.sync_reader_theme && ('app_theme' in updates) && !('reader_theme' in updates)) {
          cur.reader_theme = cur.app_theme;
        }
      }
    }
    normalizeEbookSettings(cur);
    DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('ebook_app_settings', ?)", [JSON.stringify(cur)]);
    return cur;
  }

  function mapToDomesticCategory(rawCategory = '', title = '', genre = '', folderName = '') {
    const cats = (global.EBOOK_DATA && global.EBOOK_DATA.DOMESTIC_BOOK_CATEGORIES) || [];
    const validNames = new Set(cats.map((c) => c.name));
    const cat = String(rawCategory || '').trim();
    if (validNames.has(cat)) return cat;
    const combined = `${cat} ${title || ''} ${genre || ''} ${folderName || ''}`.toLowerCase();
    const has = (arr) => arr.some((k) => combined.includes(k));
    if (has(['파라뷰', '사유록', '보안일지', '모놀로그', '비망록', '수첩', '일지', '에세이', '시집', 'essay', 'poetry', 'diary'])) return '시/에세이';
    if (has(['동화', '어린이', '토끼의 모험', '청소년', '그림책', 'children'])) return '어린이/동화/청소년';
    if (has(['거시경제', '경제', '경영', '투자', '재테크', '창업', 'macro', 'economics', 'business'])) return '경제/경영';
    if (has(['잡지', '창간호', '창간 특대호', '정기간행물', '문예지', 'magazine', 'horizons'])) return '잡지/정기간행물';
    if (has(['신경망', '프로그래밍', '컴퓨터', '해킹', '보안', '인공지능', '알고리즘', 'software', 'computer'])) return '컴퓨터/IT';
    if (has(['외계생물학', 'bestiary', '불가능한 존재', '확률 총람', '자연과학', '물리학', '천문학', '생물학', '과학', 'science'])) return '자연과학';
    if (has(['만화', '웹툰', '그래픽노블', 'comic', 'webtoon'])) return '만화/웹툰';
    if (has(['정치', '사회', '외교', '지정학', '언론', '인권', 'politics', 'society'])) return '정치/사회';
    if (has(['역사', '한국사', '세계사', '문명사', 'history'])) return '역사/문화';
    if (has(['인문', '철학', '심리', '신화', 'humanities', 'philosophy'])) return '인문';
    if (has(['자기계발', '습관', '생산성', '리더십', 'self-help'])) return '자기계발';
    if (has(['공학', '로봇', '건축', '반도체', 'engineering'])) return '기술/공학';
    if (has(['의학', '건강', '간호', '의료', 'medicine', 'health'])) return '건강/의학';
    if (has(['예술', '미술', '음악', '영화', '디자인', 'art', 'music', 'film'])) return '예술/대중문화';
    if (has(['종교', '명상', '역학', 'religion'])) return '종교/역학';
    if (has(['요리', '육아', '인테리어', '살림', 'cooking'])) return '가정/살림/요리';
    if (has(['여행', '캠핑', '스포츠', '취미', 'travel', 'sports'])) return '여행/취미/스포츠';
    if (has(['외국어', '수험서', '자격증', '대학교재', '토익'])) return '외국어/수험서/대학교재';
    return '소설';
  }

  function pickUniqueBooks(books) {
    const byTitle = new Map();
    for (const b of books) {
      const key = String(b.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (!byTitle.has(key)) {
        byTitle.set(key, b);
      } else {
        const prev = byTitle.get(key);
        if ((b.has_book_info && !prev.has_book_info) || (b.has_book_info === prev.has_book_info && b.is_downloaded && !prev.is_downloaded)) {
          byTitle.set(key, b);
        }
      }
    }
    return Array.from(byTitle.values());
  }

  function findBookByMatch(uniqueBooks, allBooks, matchText) {
    const needle = String(matchText || '').toLowerCase();
    for (const pool of [uniqueBooks, allBooks]) {
      for (const b of pool) {
        if (String(b.title || '').toLowerCase().includes(needle)) return b;
      }
    }
    return null;
  }

  function parseBookInfoTxt(rawText) {
    const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
    let idx = 0;
    let title = '';
    if (idx < lines.length && /^={4,}$/.test(lines[idx].trim())) {
      idx++;
      const tLines = [];
      while (idx < lines.length && !/^={4,}$/.test(lines[idx].trim())) {
        if (lines[idx].trim()) tLines.push(lines[idx].trim());
        idx++;
      }
      title = tLines.join(' ').trim();
      if (idx < lines.length && /^={4,}$/.test(lines[idx].trim())) idx++;
    }
    const meta = {};
    const sections = {};
    let curSec = null;
    let buf = [];
    const flush = () => {
      if (curSec) sections[curSec] = buf.join('\n').trim();
      buf = [];
    };
    while (idx < lines.length) {
      const line = lines[idx];
      const s = line.trim();
      if (/^-{4,}$/.test(s) && idx + 2 < lines.length && /^-{4,}$/.test(lines[idx + 2].trim())) {
        flush();
        curSec = lines[idx + 1].trim();
        idx += 3;
        continue;
      }
      if (!curSec) {
        const m = /^([A-Za-z가-힣0-9 _/\-]+?)\s*:\s*(.+)$/.exec(s);
        if (m) meta[m[1].trim()] = m[2].trim();
      } else {
        buf.push(line);
      }
      idx++;
    }
    flush();

    let shortDesc = '', tocRaw = '';
    const extraSections = [];
    for (const [k, v] of Object.entries(sections)) {
      const low = k.toLowerCase();
      if (k.includes('작품 소개') || low.includes('description') || low.includes('synopsis')) shortDesc = v;
      else if (k.includes('목차') || low.includes('table of contents') || low.includes('index')) tocRaw = v;
      else extraSections.push({ heading: k, body: v });
    }
    const tocParts = [];
    let curPart = null;
    for (const rawLine of tocRaw.split('\n')) {
      const s = rawLine.trim();
      if (!s) continue;
      const mCh = /^(\d+)\.\s*(.+)$/.exec(s);
      if (mCh) {
        if (!curPart) { curPart = { part: '', chapters: [] }; tocParts.push(curPart); }
        curPart.chapters.push({ num: parseInt(mCh[1], 10), title: mCh[2].trim() });
      } else {
        curPart = { part: s, chapters: [] };
        tocParts.push(curPart);
      }
    }
    const rawCat = meta.Category || meta['카테고리'] || '';
    return {
      title,
      ai_model: meta['AI Model'] || '',
      created: meta.Created || '',
      language: meta.Language || '',
      translated_from: meta['Translated From'] || '',
      category_full: rawCat,
      primary_category: rawCat ? rawCat.split('/')[0].trim() : '',
      genre: meta.Genre || meta['장르'] || '',
      meta,
      short_description: shortDesc,
      description_paragraphs: shortDesc.split('\n').map((p) => p.trim()).filter(Boolean),
      toc_raw: tocRaw,
      toc_parts: tocParts,
      extra_sections: extraSections,
    };
  }

  // --- In-memory LRU cache for opened ZIP archives (keeps 100MB+ CBZ/EPUB page turns instant) ---
  const _ZIP_CACHE = new Map(); // key -> { zip, comicManifest? }
  const _ZIP_INFLIGHT = new Map();

  async function getLoadedZip(relFilePath) {
    const key = relFilePath.startsWith('/') ? relFilePath : '/' + relFilePath;
    if (_ZIP_CACHE.has(key)) {
      const val = _ZIP_CACHE.get(key);
      _ZIP_CACHE.delete(key);
      _ZIP_CACHE.set(key, val);
      return val;
    }
    if (_ZIP_INFLIGHT.has(key)) return _ZIP_INFLIGHT.get(key);
    const p = (async () => {
      const bytes = await loadBookBytes(key);
      if (!bytes) return null;
      const zip = await global.JSZip.loadAsync(bytes);
      const entry = { zip, comicManifest: null };
      if (_ZIP_CACHE.size >= 2) {
        const oldest = _ZIP_CACHE.keys().next().value;
        _ZIP_CACHE.delete(oldest);
      }
      _ZIP_CACHE.set(key, entry);
      return entry;
    })();
    _ZIP_INFLIGHT.set(key, p);
    try {
      return await p;
    } finally {
      _ZIP_INFLIGHT.delete(key);
    }
  }

  function extractComicManifestFromZip(zip) {
    const entries = Object.keys(zip.files)
      .filter((name) => {
        if (zip.files[name].dir) return false;
        if (name.includes('__MACOSX/') || name.split('/').pop().startsWith('.')) return false;
        const dot = name.lastIndexOf('.');
        const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
        return Boolean(IMAGE_MIME_MAP[ext]);
      })
      .sort(naturalSort);

    const chapters = [];
    const seenFolders = new Set();
    entries.forEach((entry, idx) => {
      const folder = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '본문';
      if (!seenFolders.has(folder)) {
        seenFolders.add(folder);
        chapters.push({ title: folder.split('/').pop() || '1쪽', page_index: idx });
      }
    });
    if (chapters.length === 0 && entries.length > 0) {
      chapters.push({ title: '1쪽 (시작)', page_index: 0 });
    }
    return { entries, chapters };
  }

  // --- Binary file loading with IndexedDB + on-demand Cache fallback ---
  async function loadBookBytes(relFilePath) {
    if (!relFilePath) return null;
    const key = relFilePath.startsWith('/') ? relFilePath : '/' + relFilePath;
    // 1. IndexedDB (uploaded or previously cached)
    try {
      const idbData = await global.SimIDB.get('files', key);
      if (idbData) return idbData instanceof Uint8Array ? idbData : new Uint8Array(idbData);
    } catch (e) {}
    // 2. Cache Storage
    if (typeof caches !== 'undefined') {
      try {
        const cached = (await caches.match(key)) || (await caches.match(encodeURI(key)));
        if (cached) return new Uint8Array(await cached.arrayBuffer());
      } catch (e) {}
    }
    // 3. Network fetch (and cache into IndexedDB for offline access)
    try {
      const resp = await fetch(encodeURI(key));
      if (resp.ok) {
        const bytes = new Uint8Array(await resp.arrayBuffer());
        try { await global.SimIDB.put('files', key, bytes); } catch (e) { /* quota exceeded on very large files: still serve in memory */ }
        return bytes;
      }
    } catch (e) {}
    return null;
  }

  // --- Client-side EPUB parser using JSZip ---
  function posixNormJoin(baseDir, relPath) {
    const combined = baseDir ? (baseDir + '/' + relPath) : relPath;
    const parts = combined.split('/');
    const out = [];
    for (const p of parts) {
      if (!p || p === '.') continue;
      if (p === '..') out.pop();
      else out.push(p);
    }
    return out.join('/');
  }

  function decodeXmlEntities(s) {
    return String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  async function parseEpubBytes(bytes, bookId = null) {
    const zip = await global.JSZip.loadAsync(bytes);
    const findFile = (name) => {
      if (zip.files[name]) return zip.files[name];
      const low = name.toLowerCase();
      for (const k of Object.keys(zip.files)) {
        if (k.toLowerCase() === low) return zip.files[k];
      }
      return null;
    };

    let opfPath = '';
    const containerFile = findFile('META-INF/container.xml');
    if (containerFile) {
      const xml = await containerFile.async('string');
      const m = /full-path=["']([^"']+)["']/i.exec(xml);
      if (m) opfPath = m[1];
    }
    if (!opfPath) {
      opfPath = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf')) || '';
    }
    if (!opfPath || !findFile(opfPath)) {
      return { title: '제목 없음', author: '미상', chapters: [], toc_entries: [] };
    }

    const opfXml = await findFile(opfPath).async('string');
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

    const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml);
    const authorMatch = /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(opfXml);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').trim()) : '제목 없음';
    const author = authorMatch ? decodeXmlEntities(authorMatch[1].replace(/<[^>]+>/g, '').trim()) : '미상';

    // Manifest items
    const manifest = {};
    const itemRe = /<item\b([^>]+)\/?>/gi;
    let im;
    while ((im = itemRe.exec(opfXml)) !== null) {
      const attrs = im[1];
      const idM = /\bid=["']([^"']+)["']/i.exec(attrs);
      const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
      const mtM = /\bmedia-type=["']([^"']+)["']/i.exec(attrs);
      if (idM && hrefM) {
        manifest[idM[1]] = {
          href: decodeURIComponent(hrefM[1]),
          mediaType: mtM ? mtM[1] : '',
        };
      }
    }

    // Spine order
    const spineIds = [];
    const itemrefRe = /<itemref\b[^>]*\bidref=["']([^"']+)["'][^>]*\/?>/gi;
    let sr;
    while ((sr = itemrefRe.exec(opfXml)) !== null) {
      spineIds.push(sr[1]);
    }

    const chapters = [];
    const hrefToChapterIdx = {};

    for (const idref of spineIds) {
      const item = manifest[idref];
      if (!item) continue;
      const fullPath = posixNormJoin(opfDir, item.href);
      const entry = findFile(fullPath);
      if (!entry) continue;
      let html = await entry.async('string');
      const entryDir = fullPath.includes('/') ? fullPath.slice(0, fullPath.lastIndexOf('/')) : '';

      // Extract body innerHTML
      const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
      let body = bodyMatch ? bodyMatch[1] : html;

      // Extract chapter title from h1/h2/h3 or <title>
      let chTitle = '';
      const hMatch = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(body);
      if (hMatch) chTitle = decodeXmlEntities(hMatch[1].replace(/<[^>]+>/g, '').trim());
      if (!chTitle) {
        const tMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
        if (tMatch) chTitle = decodeXmlEntities(tMatch[1].replace(/<[^>]+>/g, '').trim());
      }
      if (!chTitle) chTitle = `챕터 ${chapters.length + 1}`;

      // Rewrite relative <img src="..."> and SVG <image xlink:href="..."> to /api/ebook/epub-asset/<bookId>/...
      if (bookId !== null) {
        body = body.replace(/(<(?:img|image)\b[^>]*?\b(?:src|xlink:href|href)=["'])([^"']+)(["'])/gi, (full, pre, srcVal, post) => {
          const s = srcVal.trim();
          if (!s || /^(#|data:|https?:|mailto:|blob:|\/api\/)/i.test(s)) return full;
          const clean = s.split('#')[0].split('?')[0];
          const resolved = posixNormJoin(entryDir, decodeURIComponent(clean));
          const assetUrl = global.parabookUrl
            ? global.parabookUrl(`/api/ebook/epub-asset/${bookId}/${encodeURI(resolved)}`)
            : `/api/ebook/epub-asset/${bookId}/${encodeURI(resolved)}`;
          return `${pre}${assetUrl}${post}`;
        });
      }

      const idx = chapters.length;
      hrefToChapterIdx[fullPath.toLowerCase()] = idx;
      hrefToChapterIdx[item.href.toLowerCase()] = idx;
      chapters.push({ title: chTitle, content: body, href: fullPath });
    }

    // Parse NCX TOC if present
    const tocEntries = [];
    const ncxPath = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.ncx'));
    if (ncxPath && zip.files[ncxPath]) {
      const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '';
      const ncxXml = await zip.files[ncxPath].async('string');
      const npRe = /<navLabel>\s*<text[^>]*>([\s\S]*?)<\/text>\s*<\/navLabel>[\s\S]*?<content\b[^>]*src=["']([^"']+)["']/gi;
      let nm;
      while ((nm = npRe.exec(ncxXml)) !== null) {
        const label = decodeXmlEntities(nm[1].replace(/<[^>]+>/g, '').trim());
        const rawSrc = nm[2].trim();
        const [filePart, anchor] = rawSrc.split('#');
        const resolved = posixNormJoin(ncxDir, decodeURIComponent(filePart || '')).toLowerCase();
        const chIdx = hrefToChapterIdx[resolved];
        if (label && chIdx !== undefined) {
          tocEntries.push({ title: label, chapter_index: chIdx, anchor: anchor || '' });
        }
      }
    }

    return { title, author, chapters, toc_entries: tocEntries };
  }

  function naturalSort(a, b) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  }

  async function parseComicManifest(bytes) {
    const zip = await global.JSZip.loadAsync(bytes);
    const entries = Object.keys(zip.files)
      .filter((name) => {
        if (zip.files[name].dir) return false;
        if (name.includes('__MACOSX/') || name.split('/').pop().startsWith('.')) return false;
        const dot = name.lastIndexOf('.');
        const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
        return Boolean(IMAGE_MIME_MAP[ext]);
      })
      .sort(naturalSort);

    const chapters = [];
    const seenFolders = new Set();
    entries.forEach((entry, idx) => {
      const folder = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '본문';
      if (!seenFolders.has(folder)) {
        seenFolders.add(folder);
        chapters.push({ title: folder.split('/').pop() || '1쪽', page_index: idx });
      }
    });
    if (chapters.length === 0 && entries.length > 0) {
      chapters.push({ title: '1쪽 (시작)', page_index: 0 });
    }
    return { entries, chapters };
  }

  function estimatePdfPageCount(bytes) {
    try {
      const text = new TextDecoder('latin1').decode(bytes);
      const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
      return matches ? Math.max(1, matches.length) : 1;
    } catch (e) {
      return 1;
    }
  }

  function uuidHex(len = 12) {
    let s = '';
    while (s.length < len) s += Math.floor(Math.random() * 16).toString(16);
    return s.slice(0, len);
  }

  // ==================== ROUTES ====================
  const renderEbookHome = (ctx) => {
    ensureEbookColumns();
    const libRows = DB.queryAll('parabook', 'SELECT * FROM ebook_books WHERE is_downloaded = 1 ORDER BY id ASC');
    const shopRows = DB.queryAll('parabook', 'SELECT * FROM ebook_books ORDER BY id ASC');

    const enrich = (rows) => rows.map((r) => {
      const d = Object.assign({}, r);
      let info = null;
      if (d.book_info_json) {
        try { info = JSON.parse(d.book_info_json); } catch (e) {}
      }
      d.has_book_info = Boolean(info);
      d.book_info = info;
      d.store_category = mapToDomesticCategory(d.category, d.title, info ? info.genre : '', d.gdrive_folder_name);
      return d;
    });

    const libraryBooks = enrich(libRows);
    const shopBooks = enrich(shopRows);
    const cats = (global.EBOOK_DATA && global.EBOOK_DATA.DOMESTIC_BOOK_CATEGORIES) || [];
    const counts = {};
    for (const c of cats) counts[c.name] = 0;
    for (const b of shopBooks) {
      const cat = b.store_category || '소설';
      if (cat in counts) counts[cat]++;
    }
    const shopCategories = cats.map((c) => Object.assign({}, c, { count: counts[c.name] || 0 }));
    const uniqueShop = pickUniqueBooks(shopBooks);

    const editorSpecs = [
      ['떠남의 기하학', '에디터 강력 추천', '1:131,400 정지우물 너머, 딸을 향한 가슴 시린 시공간 SF'],
      ['백서른두 번째 조석', '이달의 화제작', '17년의 썰물과 17분의 만남이 빚어낸 해안 서정 멜로'],
      ['은하수 세탁소', '따뜻한 위로', '만리동 비탈길 세탁소에서 굴러 나오는 유색 소금 결정의 기적'],
      ['불가능한 존재들의 도감', 'SF 아카이브', '불가능한 외계 존재 12종을 해부하는 압도적 현장 도감'],
      ['기억의 파동 (Waves of Memory)', 'Para Book 오리지널', '망각된 시간 속 딸에게 닿는 주파수, 감동의 SF 단편'],
    ];
    const editorPicks = [];
    for (const [mTxt, badge, blurb] of editorSpecs) {
      const found = findBookByMatch(uniqueShop, shopBooks, mTxt);
      if (found) editorPicks.push({ book: found, badge, blurb });
    }

    const allNewBooks = [...uniqueShop].sort((a, b) => b.id - a.id);
    const newBooks = allNewBooks.slice(0, 8);
    const newBookIds = allNewBooks.map((b) => b.id);
    const bsScore = (b) => {
      let sc = parseFloat(b.rating || 4.5) * 10;
      if (b.has_book_info) sc += 25;
      if (b.is_downloaded) sc += 12;
      if (b.page_count && b.page_count >= 10) sc += 6;
      return sc;
    };
    const bestsellers = [...uniqueShop].sort((a, b) => (bsScore(b) - bsScore(a)) || (b.id - a.id)).slice(0, 10);

    const interviewsSrc = (global.EBOOK_DATA && global.EBOOK_DATA.CREATOR_INTERVIEWS) || [];
    const creatorInterviews = interviewsSrc.map((iv) => {
      const recs = [];
      for (const rec of (iv.recommendations || [])) {
        const found = findBookByMatch(uniqueShop, shopBooks, rec.match);
        if (found) {
          recs.push({
            id: found.id, title: found.title, author: found.author, category: found.store_category,
            cover_color: found.cover_color, cover_emoji: found.cover_emoji, price: found.price,
            is_downloaded: found.is_downloaded, has_book_info: found.has_book_info, note: rec.note,
          });
        }
      }
      return Object.assign({}, iv, { resolved_recommendations: recs });
    });

    return R.html(T.render('ebook.html', {
      library_books: libraryBooks,
      shop_books: shopBooks,
      shop_categories: shopCategories,
      editor_picks: editorPicks,
      new_books: newBooks,
      new_book_ids: newBookIds,
      new_books_total: allNewBooks.length,
      bestsellers,
      creator_interviews: creatorInterviews,
      paracoin_balance: H.getParacoinBalance(),
      ebook_settings: getEbookSettings(),
    }, ctx));
  };
  router.get('/', renderEbookHome);
  router.get('/ebook', renderEbookHome);

  router.get('/ebook/book/<int:book_id>', (ctx) => {
    ensureEbookColumns();
    const book = DB.queryOne('parabook', 'SELECT * FROM ebook_books WHERE id = ?', [ctx.params.book_id]);
    if (!book) return R.redirect('/ebook');
    let bookInfo = null;
    if (book.book_info_json) {
      try { bookInfo = JSON.parse(book.book_info_json); } catch (e) {}
    }
    if (!bookInfo && book.book_info_raw) bookInfo = parseBookInfoTxt(book.book_info_raw);
    if (!bookInfo) return R.redirect(`/ebook?read=${ctx.params.book_id}`);

    return R.html(T.render('ebook_detail.html', {
      book,
      info: bookInfo,
      paracoin_balance: H.getParacoinBalance(),
      ebook_settings: getEbookSettings(),
    }, ctx));
  });

  router.get('/ebook/settings', (ctx) => {
    ensureEbookColumns();
    const libCnt = DB.queryScalar('parabook', 'SELECT COUNT(*) FROM ebook_books WHERE is_downloaded = 1', [], 0);
    const shopCnt = DB.queryScalar('parabook', 'SELECT COUNT(*) FROM ebook_books', [], 0);
    const fRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_folder_id'");
    const sRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_last_sync'");
    return R.html(T.render('ebook_settings.html', {
      ebook_settings: getEbookSettings(),
      paracoin_balance: H.getParacoinBalance(),
      library_count: libCnt,
      shop_count: shopCnt,
      gdrive_folder_id: fRow ? fRow.value : '',
      gdrive_last_sync: sRow ? sRow.value : '',
    }, ctx));
  });

  router.route('/api/ebook/settings', ['GET', 'POST'], async (ctx) => {
    if (ctx.method === 'POST') {
      const data = await ctx.json();
      return R.json({ success: true, settings: saveEbookSettings(data) });
    }
    return R.json({ success: true, settings: getEbookSettings() });
  });

  router.post('/api/ebook/fonts/upload', async (ctx) => {
    const fd = await ctx.formData();
    const file = fd.get('file');
    if (!file || !file.name) return R.json({ success: false, message: '업로드할 글꼴 파일을 선택해주세요.' }, 400);
    const origName = file.name.split(/[\\/]/).pop();
    const ext = origName.includes('.') ? origName.split('.').pop().toLowerCase() : '';
    const fmtMap = { ttf: 'truetype', ttc: 'truetype', otf: 'opentype', woff: 'woff', woff2: 'woff2' };
    if (!fmtMap[ext]) return R.json({ success: false, message: '지원하지 않는 글꼴 형식입니다. (.ttf, .otf, .woff, .woff2, .ttc 파일만 가능)' }, 400);

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength < 64) return R.json({ success: false, message: '유효하지 않거나 비어 있는 글꼴 파일입니다.' }, 400);

    const customName = String(fd.get('name') || '').trim();
    const stem = origName.includes('.') ? origName.slice(0, origName.lastIndexOf('.')).trim() : origName;
    const displayName = (customName || stem || '사용자 글꼴').slice(0, 48);

    const uid = uuidHex(10);
    const fontId = `custom_${uid}`;
    const cssFamily = `ParaCustom_${uid}`;
    const relUrl = `/static/files/fonts/font_${uid}.${ext}`;
    await global.SimIDB.put('files', relUrl, bytes);

    const settings = getEbookSettings();
    let customFonts = [...settings.custom_fonts];
    for (const old of customFonts.filter((f) => f.name === displayName && f.kind === 'file')) {
      if (old.url && old.url.startsWith('/static/files/fonts/')) {
        await global.SimIDB.del('files', old.url);
      }
    }
    customFonts = customFonts.filter((f) => !(f.name === displayName && f.kind === 'file'));
    const newFont = { id: fontId, name: displayName, family: cssFamily, url: relUrl, kind: 'file', format: fmtMap[ext] };
    customFonts.push(newFont);
    const updated = saveEbookSettings({ custom_fonts: customFonts, reader_font_family: fontId });
    return R.json({ success: true, font: newFont, settings: updated, message: `'${displayName}' 글꼴이 브라우저 오프라인 저장소에 추가되었습니다!` });
  });

  router.post('/api/ebook/fonts/add-web', async (ctx) => {
    const data = await ctx.json();
    let rawUrl = String(data.url || '').trim();
    let displayName = String(data.name || '').trim();
    let cssFamily = String(data.family || '').trim();

    const mHref = /href=["']([^"']+)["']/.exec(rawUrl);
    if (mHref) rawUrl = mHref[1].trim();
    const mImp = /url\(["']?([^"')]+)["']?\)/.exec(rawUrl);
    if (mImp && rawUrl.toLowerCase().startsWith('@import')) rawUrl = mImp[1].trim();
    if (!rawUrl || !/^(https?:\/\/|\/)/.test(rawUrl)) {
      return R.json({ success: false, message: '유효한 웹폰트 CSS URL 또는 폰트 파일 URL을 입력해주세요.' }, 400);
    }

    try {
      const u = new URL(rawUrl, 'http://localhost');
      const fam = u.searchParams.get('family');
      if (fam) {
        const firstFam = fam.split(':')[0].replace(/\+/g, ' ').trim();
        if (!cssFamily) cssFamily = firstFam;
        if (!displayName) displayName = firstFam;
      }
    } catch (e) {}

    const ext = rawUrl.split('?')[0].split('.').pop().toLowerCase();
    const fmtMap = { ttf: 'truetype', ttc: 'truetype', otf: 'opentype', woff: 'woff', woff2: 'woff2' };
    const uid = uuidHex(10);
    const fontId = `custom_${uid}`;
    let kind = 'css', fmt = '';
    if (fmtMap[ext]) {
      kind = 'file';
      fmt = fmtMap[ext];
      if (!displayName) displayName = '웹 글꼴';
      cssFamily = `ParaCustom_${uid}`;
    } else {
      if (!cssFamily && displayName) cssFamily = displayName;
      if (!displayName && cssFamily) displayName = cssFamily;
      if (!cssFamily) return R.json({ success: false, message: 'CSS 웹폰트의 글꼴 이름(font-family)을 입력해주세요.' }, 400);
    }

    const settings = getEbookSettings();
    const customFonts = [...settings.custom_fonts];
    const existing = customFonts.find((f) => f.url === rawUrl || (f.name === displayName && f.family === cssFamily));
    if (existing) {
      return R.json({ success: true, font: existing, settings: saveEbookSettings({ reader_font_family: existing.id }), message: `'${existing.name}' 글꼴이 적용되었습니다!` });
    }
    const newFont = { id: fontId, name: displayName.slice(0, 48), family: cssFamily.slice(0, 80), url: rawUrl, kind, format: fmt };
    customFonts.push(newFont);
    return R.json({ success: true, font: newFont, settings: saveEbookSettings({ custom_fonts: customFonts, reader_font_family: fontId }), message: `'${displayName}' 글꼴이 추가되었습니다!` });
  });

  router.route('/api/ebook/fonts/delete/<font_id>', ['POST', 'DELETE'], async (ctx) => {
    const fontId = ctx.params.font_id;
    const settings = getEbookSettings();
    const target = settings.custom_fonts.find((f) => f.id === fontId);
    if (!target) return R.json({ success: false, message: '삭제할 글꼴을 찾을 수 없습니다.' }, 404);
    if (target.kind === 'file' && target.url && target.url.startsWith('/static/files/fonts/')) {
      await global.SimIDB.del('files', target.url);
    }
    const remaining = settings.custom_fonts.filter((f) => f.id !== fontId);
    const nextFam = settings.reader_font_family === fontId ? 'serif' : settings.reader_font_family;
    return R.json({
      success: true, deleted_id: fontId,
      settings: saveEbookSettings({ custom_fonts: remaining, reader_font_family: nextFam }),
      message: `'${target.name || '글꼴'}' 글꼴이 삭제되었습니다.`,
    });
  });

  router.get('/api/ebook/books', () => R.json({
    success: true,
    books: DB.queryAll('parabook', 'SELECT * FROM ebook_books ORDER BY id ASC'),
  }));

  router.get('/api/ebook/book/<int:book_id>', async (ctx) => {
    ensureEbookColumns();
    const bookId = ctx.params.book_id;
    const book = DB.queryOne('parabook', 'SELECT * FROM ebook_books WHERE id = ?', [bookId]);
    if (!book) return R.json({ success: false, message: '책을 찾을 수 없습니다.' }, 404);

    const bookDict = Object.assign({}, book);
    const ftype = String(bookDict.file_type || '').toLowerCase();

    if (ftype === 'epub' && bookDict.file_path) {
      const bytes = await loadBookBytes(bookDict.file_path);
      if (bytes) {
        try {
          const parsed = await parseEpubBytes(bytes, bookId);
          bookDict.chapters = parsed.chapters;
          bookDict.toc_entries = parsed.toc_entries;
        } catch (e) {
          bookDict.chapters = [];
          bookDict.toc_entries = [];
        }
      } else if (!bookDict.content) {
        bookDict.chapters = [{
          title: '오프라인 파일 미캐시 안내',
          content: `<p>이 EPUB 파일(<code>${bookDict.file_path}</code>)은 아직 브라우저 오프라인 저장소에 캐시되지 않았습니다.</p><p>온라인 상태에서 한 번 열거나, 상단의 <strong>로컬 파일 가져오기(+)</strong> 버튼으로 EPUB 파일을 직접 불러오면 오프라인에서도 영구 보관됩니다.</p>`,
        }];
      }
    } else if ((ftype === 'cbz' || ftype === 'cbr') && bookDict.file_path) {
      bookDict.is_comic = true;
      if (ftype === 'cbz') {
        try {
          const loaded = await getLoadedZip(bookDict.file_path);
          if (loaded) {
            if (!loaded.comicManifest) loaded.comicManifest = extractComicManifestFromZip(loaded.zip);
            const manifest = loaded.comicManifest;
            bookDict.comic_page_count = manifest.entries.length;
            bookDict.comic_chapters = manifest.chapters;
            if (manifest.entries.length > 0 && bookDict.page_count !== manifest.entries.length) {
              DB.exec('parabook', 'UPDATE ebook_books SET page_count = ? WHERE id = ?', [manifest.entries.length, bookId]);
              bookDict.page_count = manifest.entries.length;
            }
          } else {
            bookDict.comic_page_count = 0;
            bookDict.comic_chapters = [];
          }
        } catch (e) {
          bookDict.comic_page_count = 0;
          bookDict.comic_chapters = [];
        }
      } else {
        bookDict.comic_page_count = 0;
        bookDict.comic_chapters = [];
      }
    } else if (ftype === 'pdf' && bookDict.file_path) {
      const bytes = await loadBookBytes(bookDict.file_path);
      bookDict.is_pdf = true;
      bookDict.pdf_raw_url = global.parabookUrl ? global.parabookUrl(`/api/ebook/raw/${bookId}`) : `/api/ebook/raw/${bookId}`;
      if (bytes) {
        const est = bookDict.page_count > 0 ? bookDict.page_count : estimatePdfPageCount(bytes);
        bookDict.pdf_page_count = est;
        bookDict.pdf_chapters = [{ title: '1쪽 (시작)', page_index: 0 }];
      } else {
        bookDict.pdf_page_count = 0;
        bookDict.pdf_chapters = [];
      }
    }

    return R.json({ success: true, book: bookDict });
  });

  // Raw file endpoint (used by client-side PDF.js)
  router.get('/api/ebook/raw/<int:book_id>', async (ctx) => {
    const book = DB.queryOne('parabook', 'SELECT file_path, file_type FROM ebook_books WHERE id = ?', [ctx.params.book_id]);
    if (!book || !book.file_path) return R.html('Not found', 404);
    const bytes = await loadBookBytes(book.file_path);
    if (!bytes) return R.html('Offline file unavailable', 404);
    const mime = book.file_type === 'pdf' ? 'application/pdf' : 'application/octet-stream';
    return R.binary(bytes, mime, { 'Cache-Control': 'public, max-age=86400' });
  });

  router.get('/api/ebook/epub-asset/<int:book_id>/<path:asset_path>', async (ctx) => {
    const book = DB.queryOne('parabook', 'SELECT file_path FROM ebook_books WHERE id = ?', [ctx.params.book_id]);
    if (!book || !book.file_path) return R.html('Not found', 404);

    const targetClean = decodeURIComponent(ctx.params.asset_path).replace(/^\/+/, '');
    const dot = targetClean.lastIndexOf('.');
    const ext = dot >= 0 ? targetClean.slice(dot).toLowerCase() : '';
    const mime = IMAGE_MIME_MAP[ext];
    if (!mime) return R.html('Unsupported asset type', 403);

    try {
      const loaded = await getLoadedZip(book.file_path);
      if (!loaded) return R.html('EPUB unavailable', 404);
      const zip = loaded.zip;
      let entry = zip.files[targetClean] || zip.files[ctx.params.asset_path];
      if (!entry) {
        const low = targetClean.toLowerCase();
        const foundKey = Object.keys(zip.files).find((k) => k.toLowerCase() === low);
        if (foundKey) entry = zip.files[foundKey];
      }
      if (!entry) return R.html('Asset not found', 404);
      const raw = await entry.async('uint8array');
      return R.binary(raw, mime, { 'Cache-Control': 'public, max-age=86400' });
    } catch (e) {
      return R.html('Failed to read EPUB asset', 500);
    }
  });

  router.get('/api/ebook/comic/<int:book_id>/page/<int:page_idx>', async (ctx) => {
    const book = DB.queryOne('parabook', 'SELECT file_path FROM ebook_books WHERE id = ?', [ctx.params.book_id]);
    if (!book || !book.file_path) return R.html('Not found', 404);
    try {
      const loaded = await getLoadedZip(book.file_path);
      if (!loaded) return R.html('Comic unavailable', 404);
      if (!loaded.comicManifest) loaded.comicManifest = extractComicManifestFromZip(loaded.zip);
      const manifest = loaded.comicManifest;
      const idx = ctx.params.page_idx;
      if (idx < 0 || idx >= manifest.entries.length) return R.html('Out of range', 404);
      const entryName = manifest.entries[idx];
      const dot = entryName.lastIndexOf('.');
      const ext = dot >= 0 ? entryName.slice(dot).toLowerCase() : '.jpg';
      const imgBytes = await loaded.zip.files[entryName].async('uint8array');
      return R.binary(imgBytes, IMAGE_MIME_MAP[ext] || 'image/jpeg', { 'Cache-Control': 'public, max-age=86400' });
    } catch (e) {
      return R.html('Failed to read comic page', 500);
    }
  });

  // Fallback placeholder if PDF page requested directly (client offline-ebook-pdf.js renders via PDF.js)
  router.get('/api/ebook/pdf/<int:book_id>/page/<int:page_idx>', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100"><rect width="100%" height="100%" fill="#0f172a"/><text x="50%" y="50%" fill="#94a3b8" font-size="22" text-anchor="middle">PDF 페이지 렌더링 중...</text></svg>`;
    return R.binary(new TextEncoder().encode(svg), 'image/svg+xml');
  });

  router.post('/api/ebook/buy/<int:book_id>', (ctx) => {
    const bookId = ctx.params.book_id;
    const book = DB.queryOne('parabook', 'SELECT * FROM ebook_books WHERE id = ?', [bookId]);
    if (!book) return R.json({ success: false, message: '책을 찾을 수 없습니다.' }, 404);
    if (book.is_downloaded) return R.json({ success: true, already_downloaded: true, message: '이미 서재에 보관 중인 책입니다.' });

    const price = book.price || 0;
    const balance = H.getParacoinBalance();
    if (price > 0 && balance < price) {
      return R.json({ success: false, insufficient_balance: true, balance, price, message: `파라코인이 부족합니다. (현재: ${balance} COIN, 필요: ${price} COIN)` });
    }
    const newBalance = balance - price;
    if (price > 0) {
      DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('paracoin_balance', ?)", [String(newBalance)]);
      const dateStr = `${H.toIsoDate(H.getSimDate())} 00:00`;
      DB.exec('parabook', "INSERT INTO paracoin_transactions (title, amount, type, description, created_at) VALUES (?, ?, 'usage', ?, ?)", [`Para Book 구매 - ${book.title}`, -price, `북스토어 도서 구매 (${book.author})`, dateStr]);
    }
    DB.exec('parabook', 'UPDATE ebook_books SET is_downloaded = 1 WHERE id = ?', [bookId]);
    return R.json({ success: true, book_id: bookId, title: book.title, new_balance: newBalance, message: `'${book.title}' 도서가 내 서재에 성공적으로 추가되었습니다!` });
  });

  router.route('/api/ebook/library/remove/<int:book_id>', ['POST', 'DELETE'], async (ctx) => {
    ensureEbookColumns();
    const bookId = ctx.params.book_id;
    const book = DB.queryOne('parabook', 'SELECT * FROM ebook_books WHERE id = ?', [bookId]);
    if (!book) return R.json({ success: false, message: '책을 찾을 수 없습니다.' }, 404);
    const filePath = book.file_path || '';
    const isLocalUpload = (book.author === '외부 가져오기' || filePath.startsWith('/static/files/ebooks/upload_')) && !book.gdrive_file_id;
    let deletedPermanently = false;
    if (isLocalUpload) {
      DB.exec('parabook', 'DELETE FROM ebook_books WHERE id = ?', [bookId]);
      if (filePath) await global.SimIDB.del('files', filePath);
      deletedPermanently = true;
    } else {
      DB.exec('parabook', 'UPDATE ebook_books SET is_downloaded = 0 WHERE id = ?', [bookId]);
    }
    const libCnt = DB.queryScalar('parabook', 'SELECT COUNT(*) FROM ebook_books WHERE is_downloaded = 1', [], 0);
    return R.json({
      success: true, book_id: bookId, title: book.title, price: book.price || 0,
      deleted_permanently: deletedPermanently, library_count: libCnt,
      message: `'${book.title}' 도서를 내 서재에서 제거했습니다.`,
    });
  });

  router.get('/api/ebook/local-keys', () => {
    ensureEbookColumns();
    const rows = DB.queryAll('parabook', 'SELECT local_source_key FROM ebook_books WHERE local_source_key IS NOT NULL AND local_source_key != ""');
    return R.json({
      success: true,
      keys: rows.map((r) => String(r.local_source_key)),
    });
  });

  router.post('/api/ebook/upload', async (ctx) => {
    ensureEbookColumns();
    const fd = await ctx.formData();
    const file = fd.get('file');
    if (!file || !file.name) return R.json({ success: false, message: '업로드할 파일이 없습니다.' }, 400);

    const localSourceKey = String(fd.get('local_source_key') || '').trim();
    const relativePath = String(fd.get('relative_path') || '').trim().replace(/\\/g, '/');
    const bookInfoRawInput = String(fd.get('book_info_raw') || '').trim();
    const skipIfExists = String(fd.get('skip_if_exists') || '') === '1';

    if (localSourceKey && skipIfExists) {
      const existing = DB.queryOne(
        'parabook',
        'SELECT id, title, author, file_type, page_count FROM ebook_books WHERE local_source_key = ? LIMIT 1',
        [localSourceKey]
      );
      if (existing) {
        return R.json({
          success: true,
          skipped: true,
          book_id: existing.id,
          title: existing.title,
          author: existing.author,
          file_type: existing.file_type,
          page_count: existing.page_count,
          message: `'${existing.title}' 도서는 이미 서재에 있습니다.`,
        });
      }
    }

    const origName = file.name.split(/[\\/]/).pop();
    const ext = origName.includes('.') ? origName.split('.').pop().toLowerCase() : '';
    if (!['txt', 'epub', 'cbz', 'pdf'].includes(ext)) {
      return R.json({ success: false, message: '오프라인 브라우저에서는 .txt, .epub, .pdf, .cbz 형식을 지원합니다.' }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const relParts = relativePath ? relativePath.split('/').filter(Boolean) : [];
    const folderHint = relParts.length >= 2 ? relParts[relParts.length - 2] : '';

    let infoRaw = null;
    let infoParsed = null;
    if (bookInfoRawInput) {
      infoRaw = bookInfoRawInput;
      try { infoParsed = parseBookInfoTxt(infoRaw); } catch (e) {}
    }

    let title = (infoParsed && infoParsed.title) || (origName.includes('.') ? origName.slice(0, origName.lastIndexOf('.')).trim() : origName);
    if (!title) title = '새 전자책';
    let author = '외부 가져오기';
    const relPath = `/static/files/ebooks/upload_${uuidHex(12)}.${ext}`;
    await global.SimIDB.put('files', relPath, bytes);

    let content = '', pageCount = 10, coverColor = '#64748b', coverEmoji = '📄', description = '외부에서 가져온 전자책 (오프라인 저장)', category = '내 문서';

    if (ext === 'txt') {
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch (e) { content = new TextDecoder('euc-kr', { fatal: false }).decode(bytes); }
      pageCount = Math.max(1, Math.floor(content.length / 1800));
    } else if (ext === 'epub') {
      try {
        const parsed = await parseEpubBytes(bytes);
        if (!infoParsed?.title && parsed.title && parsed.title !== '제목 없음') title = parsed.title;
        if (parsed.author && parsed.author !== '미상') author = parsed.author;
        pageCount = Math.max(1, parsed.chapters.length);
        content = parsed.chapters.slice(0, 3).map((c) => `[${c.title}]\n${c.content.replace(/<[^>]+>/g, '')}`).join('\n\n').slice(0, 2000);
        coverColor = '#3b82f6';
        coverEmoji = '📘';
      } catch (e) {
        content = 'EPUB 파일을 파싱하는 중 오류가 발생했습니다.';
      }
    } else if (ext === 'cbz') {
      const manifest = await parseComicManifest(bytes);
      if (manifest.entries.length === 0) {
        await global.SimIDB.del('files', relPath);
        return R.json({ success: false, message: 'CBZ 아카이브에서 읽을 수 있는 이미지 페이지를 찾지 못했습니다.' }, 400);
      }
      pageCount = manifest.entries.length;
      coverColor = '#7c3aed';
      coverEmoji = '🗯️';
      category = '만화/웹툰';
      description = `만화/코믹 북 (CBZ · 총 ${pageCount}페이지)`;
      content = description;
    } else if (ext === 'pdf') {
      pageCount = estimatePdfPageCount(bytes);
      coverColor = '#dc2626';
      coverEmoji = '📕';
      category = '내 문서';
      description = `PDF 문서 (약 ${pageCount}페이지)`;
      content = description;
    }

    if (infoParsed) {
      if (author === '외부 가져오기' && infoParsed.ai_model) author = infoParsed.ai_model;
      if (infoParsed.short_description) {
        const sd = infoParsed.short_description;
        description = sd.length > 220 ? sd.slice(0, 220) + '...' : sd;
      }
      category = mapToDomesticCategory(
        infoParsed.category_full || infoParsed.primary_category || '',
        title,
        infoParsed.genre || '',
        folderHint
      );
    } else if (folderHint && ext !== 'cbz') {
      const inferred = mapToDomesticCategory('', title, '', folderHint);
      if (inferred) category = inferred;
    }

    const res = DB.exec('parabook', `
      INSERT INTO ebook_books (
        title, author, file_type, file_path, content,
        cover_color, cover_emoji, description, category,
        price, is_downloaded, rating, page_count,
        local_source_key, book_info_raw, book_info_json,
        last_read_percent, last_read_chapter, last_read_page, last_read_total_pages, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 5.0, ?, ?, ?, ?, 0.0, 0, 0, 0, datetime('now'))
    `, [
      title, author, ext, relPath, content,
      coverColor, coverEmoji, description, category,
      pageCount,
      localSourceKey || null,
      infoRaw,
      infoParsed ? JSON.stringify(infoParsed) : null,
    ]);

    return R.json({
      success: true, book_id: res.lastInsertRowid, title, author, file_type: ext, page_count: pageCount,
      message: `'${title}' (${ext.toUpperCase()}) 파일이 브라우저 오프라인 서재에 등록되었습니다!`,
    });
  });

  router.post('/api/ebook/progress/<int:book_id>', async (ctx) => {
    ensureEbookColumns();
    const data = await ctx.json();
    const pct = Math.max(0, Math.min(100, parseFloat(data.percent || 0) || 0));
    const chIdx = Math.max(0, parseInt(data.chapter_idx || 0, 10) || 0);
    const pgIdx = Math.max(0, parseInt(data.page_idx || 0, 10) || 0);
    const totPg = Math.max(0, parseInt(data.chapter_total_pages || 0, 10) || 0);
    DB.exec('parabook', `
      UPDATE ebook_books
      SET last_read_percent = ?, last_read_chapter = ?, last_read_page = ?, last_read_total_pages = ?, last_read_at = ?
      WHERE id = ?
    `, [pct, chIdx, pgIdx, totPg, DB.nowStr(), ctx.params.book_id]);
    return R.json({ success: true, book_id: ctx.params.book_id, percent: pct });
  });

  // Google Drive settings / offline graceful handling
  router.route('/api/ebook/gdrive/settings', ['GET', 'POST'], async (ctx) => {
    if (ctx.method === 'POST') {
      const data = await ctx.json();
      if (data.folder_id !== undefined) DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_folder_id', ?)", [String(data.folder_id)]);
      if (data.api_key !== undefined) DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_api_key', ?)", [String(data.api_key)]);
      return R.json({ success: true });
    }
    const fRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_folder_id'");
    const kRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_api_key'");
    const sRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_last_sync'");
    return R.json({
      success: true,
      folder_id: fRow ? fRow.value : '',
      api_key: kRow ? kRow.value : '',
      last_sync: sRow ? sRow.value : '',
    });
  });

  function extractGdriveFolderId(folderStr) {
    if (!folderStr) return '';
    const s = String(folderStr).trim();
    const m = /folders\/([a-zA-Z0-9_-]+)/.exec(s);
    if (m) return m[1];
    const m2 = /id=([a-zA-Z0-9_-]+)/.exec(s);
    if (m2) return m2[1];
    return s;
  }

  function hashStringIdx(str, len) {
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h) % len;
  }

  function formatGdriveSyncMessage(added, updatedInfo, totalFound) {
    if (added > 0 && updatedInfo > 0) return `신규 ${added}권 추가, 상세정보 ${updatedInfo}권 갱신 완료!`;
    if (added > 0) return `신규 도서 ${added}권이 북스토어에 동기화되었습니다!`;
    if (updatedInfo > 0) return `도서 상세정보 ${updatedInfo}권이 갱신되었습니다!`;
    return `모든 도서가 이미 최신 상태입니다. (총 ${totalFound}권)`;
  }

  function mergeGdriveRowsIntoLocalDb(rows, folderId, apiKey, lastSync) {
    ensureEbookColumns();
    const existingMap = new Map();
    const existingRows = DB.queryAll(
      'parabook',
      'SELECT id, gdrive_file_id, book_info_raw, book_info_json, gdrive_folder_name, category, description FROM ebook_books WHERE gdrive_file_id IS NOT NULL'
    );
    for (const r of existingRows) {
      if (r.gdrive_file_id && !existingMap.has(r.gdrive_file_id)) {
        existingMap.set(r.gdrive_file_id, r);
      }
    }

    const norm = (v) => (v === undefined || v === null || v === '' ? null : String(v));
    let added = 0;
    let updatedInfo = 0;
    let skipped = 0;
    const addedBooks = [];

    for (const row of (rows || [])) {
      const fId = row && row.gdrive_file_id ? String(row.gdrive_file_id) : '';
      if (!fId) continue;
      const existing = existingMap.get(fId);
      if (existing) {
        const changed = (
          norm(row.book_info_raw) !== norm(existing.book_info_raw) ||
          norm(row.book_info_json) !== norm(existing.book_info_json) ||
          norm(row.gdrive_folder_name) !== norm(existing.gdrive_folder_name) ||
          norm(row.category) !== norm(existing.category) ||
          norm(row.description) !== norm(existing.description)
        );
        if (changed) {
          DB.exec(
            'parabook',
            `UPDATE ebook_books
             SET book_info_raw = ?, book_info_json = ?, gdrive_folder_name = COALESCE(?, gdrive_folder_name),
                 category = COALESCE(?, category), description = COALESCE(?, description)
             WHERE gdrive_file_id = ?`,
            [
              row.book_info_raw || null,
              row.book_info_json || null,
              row.gdrive_folder_name || null,
              row.category || null,
              row.description || null,
              fId,
            ]
          );
          existing.book_info_raw = row.book_info_raw;
          existing.book_info_json = row.book_info_json;
          existing.gdrive_folder_name = row.gdrive_folder_name;
          existing.category = row.category;
          existing.description = row.description;
          updatedInfo++;
        }
        skipped++;
        continue;
      }

      const res = DB.exec(
        'parabook',
        `INSERT INTO ebook_books (
          title, author, file_type, file_path, content,
          cover_color, cover_emoji, description, category,
          price, is_downloaded, rating, page_count,
          last_read_percent, gdrive_file_id, gdrive_folder_name,
          book_info_raw, book_info_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0.0, ?, ?, ?, ?, ?)`,
        [
          row.title || '제목 없음',
          row.author || 'Google Drive',
          row.file_type || 'epub',
          row.file_path || `/static/files/ebooks/gdrive_${fId}.epub`,
          row.content || '',
          row.cover_color || '#3b82f6',
          row.cover_emoji || '📖',
          row.description || '',
          row.category || '소설',
          Number(row.price) || 0,
          Number(row.rating) || 5.0,
          Math.max(1, Number(row.page_count) || 1),
          fId,
          row.gdrive_folder_name || null,
          row.book_info_raw || null,
          row.book_info_json || null,
          row.created_at || `${H.toIsoDate(H.getSimDate())} 00:00`,
        ]
      );
      existingMap.set(fId, {
        id: res.lastInsertRowid,
        gdrive_file_id: fId,
        book_info_raw: row.book_info_raw,
        book_info_json: row.book_info_json,
        gdrive_folder_name: row.gdrive_folder_name,
        category: row.category,
        description: row.description,
      });
      added++;
      addedBooks.push({
        id: res.lastInsertRowid,
        title: row.title || '제목 없음',
        author: row.author || 'Google Drive',
        category: row.category || '소설',
        price: Number(row.price) || 0,
        file_path: row.file_path || `/static/files/ebooks/gdrive_${fId}.epub`,
        has_book_info: Boolean(row.book_info_json),
      });
    }

    const syncDate = lastSync || `${H.toIsoDate(H.getSimDate())} 00:00`;
    if (folderId) {
      DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_folder_id', ?)", [folderId]);
    }
    if (apiKey) {
      DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_api_key', ?)", [apiKey]);
    }
    DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_last_sync', ?)", [syncDate]);

    const totalFound = (rows || []).length;
    return {
      success: true,
      total_found: totalFound,
      added,
      updated_info: updatedInfo,
      skipped,
      books: addedBooks,
      message: formatGdriveSyncMessage(added, updatedInfo, totalFound),
    };
  }

  async function syncGdriveViaApiV3({ folderId, apiKey, accessToken, defaultPrice, defaultCategory, refreshExistingInfo }) {
    const rootId = extractGdriveFolderId(folderId);
    if (!rootId) return { success: false, message: '유효한 Google Drive 폴더 링크 또는 Folder ID를 입력해주세요.' };

    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

    const files = [];
    const seenFileIds = new Set();
    const queue = [{ id: rootId, name: '' }];
    const visited = new Set();
    const maxFolders = 50;

    while (queue.length > 0 && visited.size < maxFolders) {
      const curr = queue.shift();
      if (visited.has(curr.id)) continue;
      visited.add(curr.id);

      let pageToken = null;
      const folderEpubs = [];
      let folderBookInfoId = null;

      while (true) {
        const qs = new URLSearchParams({
          q: `'${curr.id}' in parents and trashed = false`,
          fields: 'nextPageToken, files(id, name, mimeType, size, description)',
          pageSize: '100',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (apiKey && !accessToken) qs.set('key', apiKey);
        if (pageToken) qs.set('pageToken', pageToken);

        const resp = await fetch(`https://www.googleapis.com/drive/v3/files?${qs.toString()}`, { headers });
        if (!resp.ok) {
          let errMsg = `HTTP ${resp.status}`;
          try {
            const ej = await resp.json();
            if (ej && ej.error && ej.error.message) errMsg = ej.error.message;
          } catch (e) {}
          return { success: false, message: `Google Drive API 오류 (${resp.status}): ${errMsg}` };
        }
        const data = await resp.json();
        for (const item of (data.files || [])) {
          const name = String(item.name || '');
          const mime = String(item.mimeType || '');
          const itemId = String(item.id || '');
          if (mime === 'application/vnd.google-apps.folder') {
            if (itemId && !visited.has(itemId)) queue.push({ id: itemId, name });
          } else if (name.toLowerCase() === 'book_info.txt') {
            folderBookInfoId = itemId;
          } else if (name.toLowerCase().endsWith('.epub') || mime === 'application/epub+zip') {
            if (itemId && !seenFileIds.has(itemId)) {
              seenFileIds.add(itemId);
              const entry = Object.assign({}, item, { folder_name: curr.name, folder_id: curr.id });
              folderEpubs.push(entry);
              files.push(entry);
            }
          }
        }
        pageToken = data.nextPageToken || null;
        if (!pageToken) break;
      }

      if (folderBookInfoId) {
        for (const ep of folderEpubs) ep.book_info_file_id = folderBookInfoId;
      }
    }

    if (files.length === 0) {
      return { success: true, message: '해당 폴더에서 .epub 파일을 찾을 수 없습니다.', total_found: 0, added: 0, updated_info: 0, skipped: 0, books: [] };
    }

    const downloadBytes = async (fileId, minBytes = 100) => {
      const qs = new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' });
      if (apiKey && !accessToken) qs.set('key', apiKey);
      const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${qs.toString()}`, { headers });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.byteLength < minBytes) throw new Error('File too small');
      return bytes;
    };

    ensureEbookColumns();
    const existingMap = new Map();
    for (const r of DB.queryAll('parabook', 'SELECT id, gdrive_file_id, book_info_raw, gdrive_folder_name, category, description FROM ebook_books WHERE gdrive_file_id IS NOT NULL')) {
      if (r.gdrive_file_id) existingMap.set(r.gdrive_file_id, r);
    }

    const infoCache = new Map();
    const fetchBookInfo = async (infoFid) => {
      if (!infoFid) return { raw: null, parsed: null };
      if (infoCache.has(infoFid)) return infoCache.get(infoFid);
      try {
        const bytes = await downloadBytes(infoFid, 10);
        const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        const parsed = parseBookInfoTxt(raw);
        const out = { raw, parsed };
        infoCache.set(infoFid, out);
        return out;
      } catch (e) {
        const out = { raw: null, parsed: null };
        infoCache.set(infoFid, out);
        return out;
      }
    };

    const colors = ['#3b82f6', '#6366f1', '#8b5cf6', '#ec4899', '#06b6d4', '#10b981', '#f59e0b', '#0284c7'];
    const emojis = ['📖', '📚', '📘', '📕', '📗', '📙', '🌌', '✨', '🔮', '💫', '🌿', '💡'];
    const dateStr = `${H.toIsoDate(H.getSimDate())} 00:00`;
    let added = 0;
    let updatedInfo = 0;
    let skipped = 0;
    const addedBooks = [];

    for (const f of files) {
      const fId = f.id;
      const fName = f.name || 'untitled.epub';
      const folderN = String(f.folder_name || '').trim();
      const infoFid = f.book_info_file_id;
      const existing = existingMap.get(fId);

      if (existing) {
        if (infoFid && (refreshExistingInfo || !existing.book_info_raw)) {
          const { raw, parsed } = await fetchBookInfo(infoFid);
          if (raw && parsed) {
            const updCat = mapToDomesticCategory(parsed.category_full || parsed.primary_category || '', parsed.title || fName, parsed.genre || '', folderN);
            const sd = parsed.short_description || '';
            const updDesc = sd ? (sd.length > 220 ? sd.slice(0, 220) + '...' : sd) : existing.description;
            const newFolder = folderN || existing.gdrive_folder_name;
            if (raw !== existing.book_info_raw || newFolder !== existing.gdrive_folder_name || updCat !== existing.category || updDesc !== existing.description) {
              DB.exec(
                'parabook',
                `UPDATE ebook_books SET book_info_raw = ?, book_info_json = ?, gdrive_folder_name = COALESCE(?, gdrive_folder_name), category = ?, description = COALESCE(?, description) WHERE gdrive_file_id = ?`,
                [raw, JSON.stringify(parsed), folderN || null, updCat, updDesc, fId]
              );
              existing.book_info_raw = raw;
              existing.gdrive_folder_name = newFolder;
              existing.category = updCat;
              existing.description = updDesc;
              updatedInfo++;
            }
          }
        }
        skipped++;
        continue;
      }

      const { raw: infoRaw, parsed: infoParsed } = await fetchBookInfo(infoFid);
      try {
        const epubBytes = await downloadBytes(fId, 100);
        const relPath = `/static/files/ebooks/gdrive_${fId}.epub`;
        try { await global.SimIDB.put('files', relPath, epubBytes); } catch (e) {}

        const parsed = await parseEpubBytes(epubBytes);
        const stem = fName.includes('.') ? fName.slice(0, fName.lastIndexOf('.')) : fName;
        let title = (infoParsed && infoParsed.title) || parsed.title || stem;
        if (title === '제목 없음') title = stem;
        let author = parsed.author || '미상';
        if (author === '미상') author = (infoParsed && infoParsed.ai_model) || 'Google Drive';
        const chapters = parsed.chapters || [];
        const pageCount = Math.max(1, chapters.length);
        let contentPreview = chapters.length > 0 ? String(chapters[0].content || '').replace(/<[^>]+>/g, ' ').trim().slice(0, 400) : '';
        if (!contentPreview) contentPreview = `Google Drive에서 동기화된 '${title}' EPUB 도서입니다.`;
        let desc = '';
        if (infoParsed && infoParsed.short_description) {
          desc = infoParsed.short_description.length > 220 ? infoParsed.short_description.slice(0, 220) + '...' : infoParsed.short_description;
        } else {
          desc = f.description || (contentPreview.slice(0, 150) + '...');
        }
        const coverColor = colors[hashStringIdx(fId, colors.length)];
        const coverEmoji = emojis[hashStringIdx(fId + '_e', emojis.length)];
        const rawCat = infoParsed
          ? (infoParsed.category_full || infoParsed.primary_category || '')
          : (folderN && !['untitled', '새 폴더', 'folder'].includes(folderN.toLowerCase()) ? folderN : defaultCategory);
        const bookCategory = mapToDomesticCategory(rawCat, title, (infoParsed && infoParsed.genre) || '', folderN);

        const res = DB.exec(
          'parabook',
          `INSERT INTO ebook_books (
            title, author, file_type, file_path, content,
            cover_color, cover_emoji, description, category,
            price, is_downloaded, rating, page_count,
            last_read_percent, gdrive_file_id, gdrive_folder_name,
            book_info_raw, book_info_json, created_at
          ) VALUES (?, ?, 'epub', ?, ?, ?, ?, ?, ?, ?, 0, 5.0, ?, 0.0, ?, ?, ?, ?, ?)`,
          [
            title, author, relPath, contentPreview,
            coverColor, coverEmoji, desc, bookCategory,
            Number(defaultPrice) || 0, pageCount, fId, folderN || null,
            infoRaw, infoParsed ? JSON.stringify(infoParsed) : null, dateStr,
          ]
        );
        existingMap.set(fId, { id: res.lastInsertRowid });
        added++;
        addedBooks.push({ id: res.lastInsertRowid, title, author, category: bookCategory, price: Number(defaultPrice) || 0, file_path: relPath, has_book_info: Boolean(infoParsed) });
      } catch (e) {
        continue;
      }
    }

    DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_folder_id', ?)", [rootId]);
    if (apiKey) DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_api_key', ?)", [apiKey]);
    DB.exec('parabook', "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('gdrive_last_sync', ?)", [dateStr]);

    return {
      success: true,
      total_found: files.length,
      added,
      updated_info: updatedInfo,
      skipped,
      books: addedBooks,
      message: formatGdriveSyncMessage(added, updatedInfo, files.length),
    };
  }

  router.post('/api/ebook/gdrive/sync', async (ctx) => {
    let data = {};
    try { data = (await ctx.json()) || {}; } catch (e) {}

    let folderId = String(data.folder_id || '').trim();
    let apiKey = String(data.api_key || '').trim();
    const accessToken = String(data.access_token || '').trim();
    const defaultPrice = parseInt(data.default_price || 0, 10) || 0;
    const defaultCategory = String(data.default_category || '소설').trim() || '소설';
    const refreshExistingInfo = Boolean(data.refresh_existing_info);

    if (!folderId) {
      const fRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_folder_id'");
      if (fRow && fRow.value) folderId = String(fRow.value).trim();
    }
    if (!apiKey) {
      const kRow = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'gdrive_api_key'");
      if (kRow && kRow.value) apiKey = String(kRow.value).trim();
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return R.json({
        success: false,
        offline: true,
        message: '현재 오프라인 상태입니다. 인터넷에 연결되면 Google Drive 동기화가 자동으로 동작합니다.',
      });
    }

    // 1. Prefer local host bridge (serve_offline.py) when running locally (skip on static hosts like GitHub Pages to avoid noisy 405 errors)
    const isGitHubPages = typeof self !== 'undefined' && self.location && /\.github\.io$/i.test(self.location.hostname || '');
    let hostUnavailable = isGitHubPages;
    if (!hostUnavailable) {
      try {
        const hostUrl = global.parabookUrl ? global.parabookUrl('/_offline_host/gdrive/sync') : '/_offline_host/gdrive/sync';
        const hostResp = await fetch(hostUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            folder_id: folderId,
            api_key: apiKey,
            access_token: accessToken,
            default_price: defaultPrice,
            default_category: defaultCategory,
            refresh_existing_info: refreshExistingInfo,
          }),
        });
        if ([404, 405, 501, 503].includes(hostResp.status)) {
          hostUnavailable = true;
        } else {
          const hostData = await hostResp.json();
          if (hostData && hostData.success) {
            const merged = mergeGdriveRowsIntoLocalDb(
              hostData.synced_rows || [],
              hostData.folder_id || extractGdriveFolderId(folderId),
              data.api_key ? apiKey : '',
              hostData.last_sync || ''
            );
            return R.json(merged);
          }
          if (hostData && hostData.offline) {
            hostUnavailable = true;
          } else {
            return R.json({ success: false, message: (hostData && hostData.message) || '동기화에 실패했습니다.' }, 400);
          }
        }
      } catch (e) {
        hostUnavailable = true;
      }
    }

    // 2. If user supplied a folder/key directly (or saved API key / OAuth token), sync via Google Drive API v3 in browser
    if (hostUnavailable && (apiKey || accessToken)) {
      try {
        const apiRes = await syncGdriveViaApiV3({
          folderId,
          apiKey,
          accessToken,
          defaultPrice,
          defaultCategory,
          refreshExistingInfo,
        });
        return R.json(apiRes, apiRes.success ? 200 : 400);
      } catch (e) {
        return R.json({ success: false, offline: true, message: 'Google Drive에 연결할 수 없습니다. 네트워크 상태를 확인해주세요.' });
      }
    }

    // 3. Static catalog fallback (populated automatically by GitHub Actions workflow)
    if (hostUnavailable) {
      try {
        const catUrl = global.parabookUrl ? global.parabookUrl('/data/gdrive_catalog.json') : '/data/gdrive_catalog.json';
        const catResp = await fetch(catUrl, { cache: 'no-store' });
        if (catResp && catResp.ok) {
          const catData = await catResp.json();
          const catBooks = (catData && Array.isArray(catData.books)) ? catData.books : [];
          if (catBooks.length > 0) {
            const merged = mergeGdriveRowsIntoLocalDb(catBooks, '', '', catData.last_sync || '');
            return R.json(merged);
          }
        }
      } catch (e) {}
    }

    return R.json({
      success: false,
      offline: true,
      needs_api_key: true,
      message: isGitHubPages
        ? '아직 동기화된 도서가 없습니다. GitHub Actions(GDRIVE_FOLDER_ID)를 실행하거나, 여기에 Google Drive API Key를 입력해 직접 동기화해주세요.'
        : '오프라인 상태이거나 동기화 서버에 연결할 수 없습니다. Google Drive API Key를 입력하거나 로컬 서버(run.sh) 실행 중에 동기화해주세요.',
    });
  });
})(self);
