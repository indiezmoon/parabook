// Nunjucks template engine for Para Book Offline PWA
(function (global) {
  if (!String.prototype.format) {
    Object.defineProperty(String.prototype, 'format', {
      value: function (...args) {
        let idx = 0;
        return this.replace(/\{([^}]*)\}/g, (_, spec) => {
          const val = args[idx++];
          if (spec === ':,') return Number(val || 0).toLocaleString('en-US');
          if (/^:0(\d+)d$/.test(spec)) {
            const w = parseInt(spec.slice(2, -1), 10);
            return String(Math.trunc(Number(val || 0))).padStart(w, '0');
          }
          if (/^:\.(\d+)f$/.test(spec)) {
            const p = parseInt(spec.slice(2, -1), 10);
            return Number(val || 0).toFixed(p);
          }
          return String(val ?? '');
        });
      },
      configurable: true,
      writable: true,
    });
  }
  if (!String.prototype.startswith) {
    Object.defineProperty(String.prototype, 'startswith', { value: String.prototype.startsWith, configurable: true, writable: true });
  }
  if (!String.prototype.endswith) {
    Object.defineProperty(String.prototype, 'endswith', { value: String.prototype.endsWith, configurable: true, writable: true });
  }
  if (!String.prototype.upper) {
    Object.defineProperty(String.prototype, 'upper', { value: String.prototype.toUpperCase, configurable: true, writable: true });
  }
  if (!String.prototype.lower) {
    Object.defineProperty(String.prototype, 'lower', { value: String.prototype.toLowerCase, configurable: true, writable: true });
  }
  if (!String.prototype.strip) {
    Object.defineProperty(String.prototype, 'strip', { value: String.prototype.trim, configurable: true, writable: true });
  }

  function MemoryLoader() {}
  MemoryLoader.prototype.getSource = function (name) {
    const key = String(name || '').replace(/^\/+/, '');
    const map = global.PARABOOK_TEMPLATES || global.SIMPHONE_TEMPLATES;
    const src = (map && map[key]) || null;
    if (src === null) return null;
    return {
      src,
      path: key,
      noCache: false,
    };
  };

  const env = new nunjucks.Environment(new MemoryLoader(), {
    autoescape: true,
    throwOnUndefined: false,
  });

  env.addFilter('format_num', (count) => {
    const n = Number(count || 0);
    if (!n) return '0';
    return n.toLocaleString('en-US');
  });

  env.addFilter('format', function (fmt, ...args) {
    let idx = 0;
    return String(fmt).replace(/%(0?)(\d*)(?:\.(\d+))?([dfs])/g, (_, zeroPad, width, prec, type) => {
      const val = args[idx++];
      if (type === 'f') {
        const num = Number(val || 0);
        const p = prec !== undefined ? parseInt(prec, 10) : 6;
        let out = num.toFixed(p);
        if (width) out = out.padStart(parseInt(width, 10), zeroPad ? '0' : ' ');
        return out;
      }
      if (type === 'd') {
        let out = String(Math.trunc(Number(val || 0)));
        if (width) out = out.padStart(parseInt(width, 10), zeroPad ? '0' : ' ');
        return out;
      }
      return String(val ?? '');
    });
  });

  env.addFilter('tojson', (value) => {
    const json = JSON.stringify(value === undefined ? null : value)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026');
    return new nunjucks.runtime.SafeString(json);
  });

  env.addFilter('urlencode', (val) => encodeURIComponent(String(val ?? '')));

  env.addFilter('round', (val, precision = 0) => {
    const factor = Math.pow(10, Number(precision || 0));
    return Math.round(Number(val || 0) * factor) / factor;
  });

  function buildQueryString(params, excludeKeys = []) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (k === '__keywords' || excludeKeys.includes(k)) continue;
      if (v !== undefined && v !== null && v !== '') {
        qs.set(k, String(v));
      }
    }
    const str = qs.toString();
    return str ? '?' + str : '';
  }

  const withBase = (p) => (global.parabookUrl ? global.parabookUrl(p) : p);

  function urlFor(endpoint, kwargs) {
    const p = kwargs || {};
    switch (endpoint) {
      case 'static':
        return withBase('/static/' + String(p.filename || '').replace(/^\/+/, ''));
      case 'index':
      case 'ebook_page':
        return withBase('/ebook' + buildQueryString(p));
      case 'ebook_detail_page':
        return withBase(`/ebook/book/${p.book_id}` + buildQueryString(p, ['book_id']));
      case 'ebook_settings_page':
        return withBase('/ebook/settings' + buildQueryString(p));
      default:
        return withBase('/' + endpoint + buildQueryString(p));
    }
  }

  function buildRequestObj(reqCtx) {
    const argsObj = Object.assign({}, (reqCtx && reqCtx.query) || {});
    argsObj.get = function (key, def = '') {
      return Object.prototype.hasOwnProperty.call(argsObj, key) && argsObj[key] !== ''
        ? argsObj[key]
        : def;
    };
    return {
      path: (reqCtx && reqCtx.path) || '/',
      url: (reqCtx && reqCtx.url) || '/',
      method: (reqCtx && reqCtx.method) || 'GET',
      args: argsObj,
    };
  }

  function buildBaseBootstrapScript(basePath) {
    const bJson = JSON.stringify(basePath || '');
    return `<script>(function(){var B=${bJson};window.PARABOOK_BASE=B;window.parabookUrl=function(p){if(typeof p!=='string'||p.charAt(0)!=='/')return p;if(B&&(p===B||p.indexOf(B+'/')===0))return p;return B+p;};if(B&&window.fetch){var origFetch=window.fetch;window.fetch=function(input,init){if(typeof input==='string'&&input.charAt(0)==='/'){input=window.parabookUrl(input);}return origFetch.call(this,input,init);};}})();</script>`;
  }

  function render(templateName, context = {}, reqCtx = null) {
    const basePath = global.PARABOOK_BASE || '';
    const fullCtx = Object.assign({}, context, {
      base_path: basePath,
      url_for: urlFor,
      request: buildRequestObj(reqCtx),
      range: (start, stop, step) => {
        let s = 0, e = start, st = 1;
        if (stop !== undefined) { s = start; e = stop; }
        if (step !== undefined) { st = step; }
        const arr = [];
        for (let i = s; st > 0 ? i < e : i > e; i += st) arr.push(i);
        return arr;
      },
    });
    const html = env.render(templateName, fullCtx);
    const bootScript = buildBaseBootstrapScript(basePath);
    if (/<head[^>]*>/i.test(html)) {
      return html.replace(/<head[^>]*>/i, (m) => m + '\n  ' + bootScript);
    }
    return bootScript + html;
  }

  global.SimTemplates = {
    env,
    render,
    setContextProcessor: () => {},
  };
})(self);
