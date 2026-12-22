// Lightweight Flask-compatible virtual HTTP router for Para Book Service Worker
(function (global) {
  const _routes = [];

  function compilePattern(pattern) {
    const paramDefs = [];
    const regexStr = '^' + pattern.replace(/<(?:(int|float|path|string):)?([a-zA-Z_][a-zA-Z0-9_]*)>/g, (_, type, name) => {
      paramDefs.push({ name, type: type || 'string' });
      if (type === 'int') return '(-?\\d+)';
      if (type === 'float') return '(-?\\d+(?:\\.\\d+)?)';
      if (type === 'path') return '(.+)';
      return '([^/]+)';
    }) + '$';
    return {
      regex: new RegExp(regexStr),
      paramDefs,
    };
  }

  function addRoute(pattern, methods, handler) {
    const methodSet = new Set(methods.map((m) => m.toUpperCase()));
    const { regex, paramDefs } = compilePattern(pattern);
    _routes.push({ pattern, methodSet, regex, paramDefs, handler });
  }

  const router = {
    get: (p, h) => addRoute(p, ['GET', 'HEAD'], h),
    post: (p, h) => addRoute(p, ['POST'], h),
    delete: (p, h) => addRoute(p, ['DELETE'], h),
    route: (p, methods, h) => addRoute(p, methods, h),

    match(method, pathname) {
      const m = method.toUpperCase();
      const candidates = [pathname];
      if (pathname.length > 1 && pathname.endsWith('/')) {
        candidates.push(pathname.slice(0, -1));
      }
      for (const pathCandidate of candidates) {
        for (const r of _routes) {
          if (!r.methodSet.has(m)) continue;
          const match = r.regex.exec(pathCandidate);
          if (match) {
            const params = {};
            r.paramDefs.forEach((def, i) => {
              const raw = decodeURIComponent(match[i + 1]);
              if (def.type === 'int') params[def.name] = parseInt(raw, 10);
              else if (def.type === 'float') params[def.name] = parseFloat(raw);
              else params[def.name] = raw;
            });
            return { handler: r.handler, params };
          }
        }
      }
      return null;
    },

    async dispatch(request) {
      const urlObj = new URL(request.url);
      const pathname = global.stripParabookBase ? global.stripParabookBase(urlObj.pathname) : urlObj.pathname;
      const matched = this.match(request.method, pathname);
      if (!matched) return null;

      const query = {};
      for (const [k, v] of urlObj.searchParams.entries()) {
        query[k] = v;
      }

      const ctx = {
        request,
        method: request.method.toUpperCase(),
        url: request.url,
        path: pathname,
        params: matched.params,
        query,
        async json() {
          try {
            return await request.clone().json();
          } catch (e) {
            return {};
          }
        },
        async form() {
          const ct = request.headers.get('content-type') || '';
          if (ct.includes('multipart/form-data')) {
            const fd = await request.clone().formData();
            const obj = {};
            for (const [k, v] of fd.entries()) obj[k] = v;
            return obj;
          }
          const text = await request.clone().text();
          const sp = new URLSearchParams(text);
          const obj = {};
          for (const [k, v] of sp.entries()) obj[k] = v;
          return obj;
        },
        async formData() {
          return await request.clone().formData();
        },
      };

      try {
        await global.SimDB.initAll();
        const result = await matched.handler(ctx);
        if (result instanceof Response) return result;
        if (typeof result === 'string') return htmlResponse(result);
        return jsonResponse(result);
      } catch (err) {
        console.error('[ParaBook Router] Error handling', pathname, err);
        if (pathname.startsWith('/api/')) {
          return jsonResponse({ success: false, error: String(err && err.message ? err.message : err) }, 500);
        }
        return htmlResponse(
          `<pre style="padding:20px;background:#0f172a;color:#fca5a5;font-family:monospace;white-space:pre-wrap;">Para Book Offline Error (${pathname}):\n${err && err.stack ? err.stack : err}</pre>`,
          500
        );
      }
    },
  };

  function htmlResponse(html, status = 200) {
    return new Response(html, {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  function redirectResponse(location, status = 302) {
    const resolved = global.parabookUrl ? global.parabookUrl(location) : location;
    return new Response(null, {
      status,
      headers: { Location: resolved },
    });
  }

  function binaryResponse(bytes, contentType = 'application/octet-stream', extraHeaders = {}, status = 200) {
    return new Response(bytes, {
      status,
      headers: Object.assign({ 'Content-Type': contentType }, extraHeaders),
    });
  }

  global.SimRouter = router;
  global.SimResp = {
    html: htmlResponse,
    json: jsonResponse,
    redirect: redirectResponse,
    binary: binaryResponse,
  };
})(self);
