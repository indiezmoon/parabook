// Auto-detect deployment base path from Service Worker location
// e.g. http://localhost:8080/sw.js -> ''
// e.g. https://indiezmoon.github.io/parabook/sw.js -> '/parabook'
(function (global) {
  const basePath = new URL('./', self.location.href).pathname.replace(/\/$/, '');

  function parabookUrl(path) {
    const p = String(path || '');
    if (!p.startsWith('/')) return p;
    if (basePath && (p === basePath || p.startsWith(basePath + '/'))) return p;
    return basePath + p;
  }

  function stripParabookBase(pathname) {
    const p = String(pathname || '/');
    if (!basePath) return p;
    if (p === basePath) return '/';
    if (p.startsWith(basePath + '/')) return p.slice(basePath.length) || '/';
    return p;
  }

  function isWithinParabookBase(pathname) {
    if (!basePath) return true;
    return pathname === basePath || pathname.startsWith(basePath + '/');
  }

  global.PARABOOK_BASE = basePath;
  global.parabookUrl = parabookUrl;
  global.stripParabookBase = stripParabookBase;
  global.isWithinParabookBase = isWithinParabookBase;
})(self);
