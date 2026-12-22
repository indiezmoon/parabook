// Lightweight SQLite helper functions for Para Book
(function (global) {
  const DB = global.SimDB;

  function parseIsoDate(isoStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoStr || ''));
    if (m) {
      return new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)));
    }
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  function toIsoDate(d) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getSimDate() {
    const row = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'current_sim_date'");
    if (row && row.value) {
      return parseIsoDate(row.value);
    }
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  function getParacoinBalance() {
    const row = DB.queryOne('parabook', "SELECT value FROM system_settings WHERE key = 'paracoin_balance'");
    if (row && row.value !== null && row.value !== undefined) {
      const n = parseInt(row.value, 10);
      if (!isNaN(n)) return n;
    }
    return 2000;
  }

  global.SimHelpers = {
    parseIsoDate,
    toIsoDate,
    getSimDate,
    getParacoinBalance,
  };
})(self);
