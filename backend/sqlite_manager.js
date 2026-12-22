// SQLite WASM (sql.js) manager with IndexedDB persistence for Para Book
(function (global) {
  const resolveAsset = (p) => (global.parabookUrl ? global.parabookUrl(p) : p);

  const DB_URLS = {
    parabook: resolveAsset('/data/parabook.db'),
  };

  function resolveName(name) {
    if (!name || name === 'smartphone' || name === 'parabook') return 'parabook';
    return 'parabook';
  }

  let _SQL = null;
  const _dbs = {};
  const _dirty = new Set();
  let _initPromise = null;
  let _persistChain = Promise.resolve();

  async function ensureSqlJs() {
    if (_SQL) return _SQL;
    _SQL = await initSqlJs({
      locateFile: (file) => resolveAsset('/vendor/' + file),
    });
    return _SQL;
  }

  async function fetchInitialDbBytes(rawName) {
    const name = resolveName(rawName);
    const url = DB_URLS[name];
    if (typeof caches !== 'undefined') {
      const cached = await caches.match(url);
      if (cached) {
        return new Uint8Array(await cached.arrayBuffer());
      }
    }
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${url}: HTTP ${resp.status}`);
    }
    const buf = await resp.arrayBuffer();
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open('parabook-data-v1');
        await cache.put(url, new Response(buf.slice(0), {
          headers: { 'Content-Type': 'application/octet-stream' },
        }));
      } catch (e) {}
    }
    return new Uint8Array(buf);
  }

  async function loadSingleDb(rawName, forceFactory = false) {
    const name = resolveName(rawName);
    const SQL = await ensureSqlJs();
    let bytes = null;
    if (!forceFactory) {
      const stored = await global.SimIDB.get('databases', name);
      if (stored) {
        bytes = stored instanceof Uint8Array ? stored : new Uint8Array(stored);
      }
    }
    if (!bytes) {
      bytes = await fetchInitialDbBytes(name);
      await global.SimIDB.put('databases', name, bytes);
    }
    if (_dbs[name]) {
      try { _dbs[name].close(); } catch (e) {}
    }
    _dbs[name] = new SQL.Database(bytes);
    return _dbs[name];
  }

  async function initAll() {
    if (_dbs.parabook) return true;
    if (_initPromise) return _initPromise;
    _initPromise = (async () => {
      await ensureSqlJs();
      await loadSingleDb('parabook');
      return true;
    })();
    try {
      return await _initPromise;
    } catch (e) {
      _initPromise = null;
      throw e;
    }
  }

  function getDb(rawName = 'parabook') {
    const name = resolveName(rawName);
    const db = _dbs[name];
    if (!db) throw new Error(`Database '${name}' is not initialized`);
    return db;
  }

  function normalizeParams(params) {
    if (params === undefined || params === null) return undefined;
    if (Array.isArray(params)) {
      return params.map((v) => (v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v)));
    }
    if (typeof params === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(params)) {
        const key = (k.startsWith(':') || k.startsWith('$') || k.startsWith('@')) ? k : (':' + k);
        out[key] = v === undefined ? null : (typeof v === 'boolean' ? (v ? 1 : 0) : v);
      }
      return out;
    }
    return [params];
  }

  function queryAll(dbName, sql, params) {
    const db = getDb(dbName);
    const stmt = db.prepare(sql);
    try {
      const norm = normalizeParams(params);
      if (norm !== undefined) stmt.bind(norm);
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  function queryOne(dbName, sql, params) {
    const db = getDb(dbName);
    const stmt = db.prepare(sql);
    try {
      const norm = normalizeParams(params);
      if (norm !== undefined) stmt.bind(norm);
      if (stmt.step()) {
        return stmt.getAsObject();
      }
      return null;
    } finally {
      stmt.free();
    }
  }

  function queryScalar(dbName, sql, params, fallback = null) {
    const db = getDb(dbName);
    const stmt = db.prepare(sql);
    try {
      const norm = normalizeParams(params);
      if (norm !== undefined) stmt.bind(norm);
      if (stmt.step()) {
        const row = stmt.get();
        return row && row.length > 0 ? row[0] : fallback;
      }
      return fallback;
    } finally {
      stmt.free();
    }
  }

  function exec(dbName, sql, params) {
    const name = resolveName(dbName);
    const db = getDb(name);
    const norm = normalizeParams(params);
    if (norm !== undefined) {
      db.run(sql, norm);
    } else {
      db.run(sql);
    }
    const changes = db.getRowsModified();
    let lastInsertRowid = null;
    try {
      const res = db.exec('SELECT last_insert_rowid()');
      if (res && res[0] && res[0].values && res[0].values[0]) {
        lastInsertRowid = res[0].values[0][0];
      }
    } catch (e) {}
    _dirty.add(name);
    return { changes, lastInsertRowid };
  }

  function execScript(dbName, sql) {
    const name = resolveName(dbName);
    const db = getDb(name);
    db.exec(sql);
    _dirty.add(name);
  }

  function execRaw(dbName, sql) {
    const name = resolveName(dbName);
    const db = getDb(name);
    const results = db.exec(sql);
    const upper = sql.trim().toUpperCase();
    if (!upper.startsWith('SELECT') && !upper.startsWith('PRAGMA') && !upper.startsWith('EXPLAIN')) {
      _dirty.add(name);
    }
    return results;
  }

  function markDirty(dbName = 'parabook') {
    _dirty.add(resolveName(dbName));
  }

  function flushDirty() {
    if (_dirty.size === 0) return Promise.resolve();
    const toSave = Array.from(_dirty);
    _dirty.clear();
    _persistChain = _persistChain.then(async () => {
      for (const name of toSave) {
        if (_dbs[name]) {
          const bytes = _dbs[name].export();
          await global.SimIDB.put('databases', name, bytes);
        }
      }
    }).catch((err) => {
      console.error('[ParaBook DB] Failed to persist DB:', err);
    });
    return _persistChain;
  }

  function exportDb(dbName = 'parabook') {
    const db = getDb(dbName);
    return db.export();
  }

  async function importDb(rawName, bytes) {
    const name = resolveName(rawName);
    const SQL = await ensureSqlJs();
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const testDb = new SQL.Database(arr);
    testDb.exec("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1");
    if (_dbs[name]) {
      try { _dbs[name].close(); } catch (e) {}
    }
    _dbs[name] = testDb;
    await global.SimIDB.put('databases', name, arr);
    return true;
  }

  async function resetDb(rawName = 'parabook') {
    await loadSingleDb(resolveName(rawName), true);
    return true;
  }

  function nowStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function todayStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  global.SimDB = {
    initAll,
    getDb,
    queryAll,
    queryOne,
    queryScalar,
    exec,
    execScript,
    execRaw,
    markDirty,
    flushDirty,
    exportDb,
    importDb,
    resetDb,
    nowStr,
    todayStr,
  };
})(self);
