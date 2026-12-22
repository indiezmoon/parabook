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

  function urlFor(endpoint, kwargs) {
    const p = kwargs || {};
    switch (endpoint) {
      case 'static':
        return '/static/' + String(p.filename || '').replace(/^\/+/, '');
      case 'index':
      case 'ebook_page':
        return '/ebook' + buildQueryString(p);
      case 'ebook_detail_page':
        return `/ebook/book/${p.book_id}` + buildQueryString(p, ['book_id']);
      case 'ebook_settings_page':
        return '/ebook/settings' + buildQueryString(p);
      default:
        return '/' + endpoint + buildQueryString(p);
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

  function render(templateName, context = {}, reqCtx = null) {
    const fullCtx = Object.assign({}, context, {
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
    return env.render(templateName, fullCtx);
  }

  global.SimTemplates = {
    env,
    render,
    setContextProcessor: () => {},
  };
})(self);
