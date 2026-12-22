// Offline SQLite Initialization, Export, Import & Reset Endpoints for Para Book
(function (global) {
  const router = global.SimRouter;
  const DB = global.SimDB;
  const R = global.SimResp;

  router.get('/api/offline/init', async () => {
    await DB.initAll();
    return R.json({ ok: true, app: 'parabook', mode: 'browser-js-sqlite-wasm' });
  });

  router.get('/api/offline/export/<db_name>', () => {
    const bytes = DB.exportDb('parabook');
    return R.binary(bytes, 'application/octet-stream', {
      'Content-Disposition': 'attachment; filename="parabook.db"',
    });
  });

  router.post('/api/offline/import/<db_name>', async (ctx) => {
    const fd = await ctx.formData();
    const file = fd.get('file');
    if (!file) return R.json({ success: false, error: 'No file provided' }, 400);
    const buf = await file.arrayBuffer();
    await DB.importDb('parabook', new Uint8Array(buf));
    return R.json({ success: true, db: 'parabook', size: buf.byteLength });
  });

  router.post('/api/offline/reset', async () => {
    await DB.resetDb('parabook');
    return R.json({ success: true });
  });
})(self);
