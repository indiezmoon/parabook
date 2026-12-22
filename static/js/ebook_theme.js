/* ==========================================================================
   Para Book Theme & Preferences Client Helper
   ========================================================================== */
(function () {
  const VALID_THEMES = ['dark', 'light', 'sepia', 'forest', 'amoled'];
  const LS_PREFIX = 'parabook_';

  function detectBase() {
    if (typeof window.PARABOOK_BASE === 'string') return window.PARABOOK_BASE;
    try {
      const cur = document.currentScript && document.currentScript.src;
      if (cur) {
        const u = new URL(cur);
        const idx = u.pathname.indexOf('/static/js/');
        if (idx >= 0) return u.pathname.slice(0, idx);
      }
    } catch (e) {}
    return '';
  }

  function withBase(p) {
    const s = String(p || '');
    if (!s.startsWith('/')) return s;
    const base = detectBase();
    if (base && (s === base || s.startsWith(base + '/'))) return s;
    return base + s;
  }

  const THEME_LABELS = {
    dark: '미드나잇 다크',
    light: '화이트 라이트',
    sepia: '클래식 세피아',
    forest: '포레스트 그린',
    amoled: '트루 블랙 (OLED)'
  };

  function readLocal(key, fallback) {
    try {
      const v = localStorage.getItem(LS_PREFIX + key);
      return v !== null ? v : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeLocal(key, val) {
    try {
      localStorage.setItem(LS_PREFIX + key, String(val));
    } catch (e) {}
  }

  function readCustomFonts(fallback) {
    try {
      const raw = localStorage.getItem(LS_PREFIX + 'custom_fonts');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {}
    return Array.isArray(fallback) ? fallback : [];
  }

  function writeCustomFonts(list) {
    if (!Array.isArray(list)) return;
    try {
      localStorage.setItem(LS_PREFIX + 'custom_fonts', JSON.stringify(list));
    } catch (e) {}
  }

  function registerCustomFonts(list) {
    const fonts = Array.isArray(list) ? list : readCustomFonts([]);
    if (!document.head) return fonts;

    let styleEl = document.getElementById('parabook-custom-fonts-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'parabook-custom-fonts-style';
      document.head.appendChild(styleEl);
    }

    const rules = [];
    const activeCssIds = new Set();

    fonts.forEach((f) => {
      if (!f || !f.id || !f.family || !f.url) return;
      const safeFam = String(f.family).replace(/["'\\]/g, '');
      const resolvedUrl = f.kind === 'css' ? f.url : withBase(f.url);
      const safeUrl = String(resolvedUrl).replace(/["'\\]/g, '');
      if (f.kind === 'css') {
        activeCssIds.add(f.id);
        let linkEl = document.querySelector(`link[data-parabook-font-id="${f.id}"]`);
        if (!linkEl) {
          linkEl = document.createElement('link');
          linkEl.rel = 'stylesheet';
          linkEl.setAttribute('data-parabook-font-id', f.id);
          linkEl.href = f.url;
          document.head.appendChild(linkEl);
        } else if (linkEl.getAttribute('href') !== f.url) {
          linkEl.href = f.url;
        }
      } else {
        const fmtPart = f.format ? ` format('${String(f.format).replace(/["'\\]/g, '')}')` : '';
        rules.push(
          `@font-face { font-family: '${safeFam}'; src: url('${safeUrl}')${fmtPart}; font-display: swap; }`
        );
      }
    });

    // Clean up removed CSS links
    document.querySelectorAll('link[data-parabook-font-id]').forEach((el) => {
      if (!activeCssIds.has(el.getAttribute('data-parabook-font-id'))) {
        el.remove();
      }
    });

    styleEl.textContent = rules.join('\n');
    return fonts;
  }

  function resolveFontCss(fontId, customFonts) {
    if (fontId === 'sans') {
      return "'Pretendard', -apple-system, BlinkMacSystemFont, sans-serif";
    }
    if (!fontId || fontId === 'serif') {
      return "'Nanum Myeongjo', serif";
    }
    const fonts = Array.isArray(customFonts) ? customFonts : readCustomFonts([]);
    const found = fonts.find((f) => f && f.id === fontId);
    if (found && found.family) {
      const safeFam = String(found.family).replace(/["'\\]/g, '');
      return `'${safeFam}', 'Nanum Myeongjo', 'Pretendard', serif`;
    }
    return "'Nanum Myeongjo', serif";
  }

  function getFontLabel(fontId, customFonts) {
    if (fontId === 'sans') return '고딕체';
    if (!fontId || fontId === 'serif') return '명조체';
    const fonts = Array.isArray(customFonts) ? customFonts : readCustomFonts([]);
    const found = fonts.find((f) => f && f.id === fontId);
    return found ? found.name : '명조체';
  }

  async function ensureFontLoaded(fontId, customFonts) {
    const fonts = Array.isArray(customFonts) ? customFonts : readCustomFonts([]);
    registerCustomFonts(fonts);
    const found = fonts.find((f) => f && f.id === fontId);
    if (!found || !found.family || !document.fonts || !document.fonts.load) return;
    const safeFam = String(found.family).replace(/["'\\]/g, '');
    try {
      await Promise.race([
        document.fonts.load(`16px "${safeFam}"`, '가나다라마바사AaBb123'),
        new Promise((resolve) => setTimeout(resolve, 1400))
      ]);
    } catch (e) {}
  }

  function syncSettingsToLocal(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (Array.isArray(settings.custom_fonts)) {
      writeCustomFonts(settings.custom_fonts);
      registerCustomFonts(settings.custom_fonts);
    }
    if (settings.app_theme) writeLocal('app_theme', settings.app_theme);
    if (settings.reader_theme) writeLocal('reader_theme', settings.reader_theme);
    if (settings.reader_font_size) writeLocal('reader_font_size', settings.reader_font_size);
    if (settings.reader_font_family) writeLocal('reader_font_family', settings.reader_font_family);
    if (settings.reader_line_height) writeLocal('reader_line_height', settings.reader_line_height);
    if (settings.library_view) {
      writeLocal('library_view', settings.library_view);
      try { localStorage.setItem('ebook_library_view', settings.library_view); } catch (e) {}
    }
    if (typeof settings.sync_reader_theme === 'boolean') {
      writeLocal('sync_reader_theme', settings.sync_reader_theme ? '1' : '0');
    }
    if (typeof settings.reader_fullscreen === 'boolean') {
      writeLocal('reader_fullscreen', settings.reader_fullscreen ? '1' : '0');
    }
    if (typeof settings.auto_sync === 'boolean') {
      writeLocal('auto_sync', settings.auto_sync ? '1' : '0');
    }
  }

  function applyAppTheme(theme) {
    const t = VALID_THEMES.includes(theme) ? theme : 'dark';
    document.documentElement.setAttribute('data-ebook-theme', t);
    writeLocal('app_theme', t);
    return t;
  }

  async function saveServerSettings(partial) {
    try {
      const res = await fetch(withBase('/api/ebook/settings'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(partial || {})
      });
      const data = await res.json();
      if (data && data.success && data.settings) {
        syncSettingsToLocal(data.settings);
        applyAppTheme(data.settings.app_theme);
        return data.settings;
      }
    } catch (e) {
      console.warn('Failed to persist Para Book settings to server:', e);
    }
    return null;
  }

  // Apply theme immediately on load (server-rendered attribute takes priority if synced, else localStorage fallback)
  const serverTheme = document.documentElement.getAttribute('data-ebook-theme');
  if (serverTheme && VALID_THEMES.includes(serverTheme)) {
    writeLocal('app_theme', serverTheme);
  } else {
    const cachedTheme = readLocal('app_theme', 'dark');
    applyAppTheme(cachedTheme);
  }

  if (document.head) {
    registerCustomFonts(readCustomFonts([]));
  } else {
    document.addEventListener('DOMContentLoaded', () => registerCustomFonts(readCustomFonts([])));
  }

  window.ParaBookTheme = {
    VALID_THEMES,
    THEME_LABELS,
    applyAppTheme,
    saveServerSettings,
    syncSettingsToLocal,
    readLocal,
    writeLocal,
    readCustomFonts,
    writeCustomFonts,
    registerCustomFonts,
    resolveFontCss,
    getFontLabel,
    ensureFontLoaded
  };
})();
