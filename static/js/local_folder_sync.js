/* ==========================================================================
   Para Book — Local Folder Sync (100% Client-Side, Works Offline & on GitHub Pages)
   - Uses File System Access API (showDirectoryPicker) when available, saving the
     directory handle in IndexedDB so re-syncing new books takes 1 tap.
   - Gracefully falls back to <input type="file" webkitdirectory multiple> on
     browsers without showDirectoryPicker (Firefox, Safari, older mobile browsers).
   - Deduplicates using local_source_key (relativePath|size|lastModified) so only
     new or changed books are imported.
   - Also reads optional sibling book_info.txt metadata inside subfolders.
   ========================================================================== */
(function () {
  const IDB_NAME = 'parabook_offline_v1';
  const IDB_VERSION = 1;
  const META_STORE = 'meta';
  const HANDLE_KEY = 'local_sync_dir_handle';
  const META_KEY = 'local_sync_meta';
  const SUPPORTED_EXTS = new Set(['epub', 'pdf', 'cbz', 'txt']);
  const MAX_DEPTH = 6;
  const MAX_FILES = 2000;

  let _isSyncing = false;

  function withBase(p) {
    if (typeof window.parabookUrl === 'function') return window.parabookUrl(p);
    const b = typeof window.PARABOOK_BASE === 'string' ? window.PARABOOK_BASE : '';
    return p.startsWith('/') ? b + p : p;
  }

  function supportsDirectoryPicker() {
    return typeof window.showDirectoryPicker === 'function';
  }

  function openMetaDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('databases')) db.createObjectStore('databases');
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
        if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function metaGet(key) {
    try {
      const db = await openMetaDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(META_STORE, 'readonly');
        const req = tx.objectStore(META_STORE).get(key);
        req.onsuccess = () => resolve(req.result !== undefined ? req.result : null);
        req.onerror = () => resolve(null);
      });
    } catch (e) {
      return null;
    }
  }

  async function metaPut(key, value) {
    try {
      const db = await openMetaDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(META_STORE, 'readwrite');
        const req = tx.objectStore(META_STORE).put(value, key);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    } catch (e) {
      return false;
    }
  }

  async function metaDel(key) {
    try {
      const db = await openMetaDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(META_STORE, 'readwrite');
        const req = tx.objectStore(META_STORE).delete(key);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    } catch (e) {
      return false;
    }
  }

  function makeSourceKey(relPath, file) {
    const norm = String(relPath || file.name).replace(/\\/g, '/').replace(/^\/+/, '');
    return `${norm}|${file.size || 0}|${file.lastModified || 0}`;
  }

  function parentDirOf(relPath) {
    const norm = String(relPath || '').replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    return idx >= 0 ? norm.slice(0, idx) : '';
  }

  function nowLabel() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function getEl(id) {
    return document.getElementById(id);
  }

  function setStatus(text, tone = 'info') {
    const box = getEl('local-folder-status');
    if (!box) return;
    box.style.display = text ? 'block' : 'none';
    const colors = {
      info: { fg: '#38bdf8', bd: 'rgba(56, 189, 248, 0.35)' },
      warn: { fg: '#fbbf24', bd: 'rgba(251, 191, 36, 0.35)' },
      ok: { fg: '#4ade80', bd: 'rgba(74, 222, 128, 0.35)' },
      err: { fg: '#f87171', bd: 'rgba(248, 113, 113, 0.35)' },
    };
    const c = colors[tone] || colors.info;
    box.style.color = c.fg;
    box.style.borderColor = c.bd;
    box.textContent = text;
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function setBusy(busy) {
    _isSyncing = busy;
    const primary = getEl('btn-local-sync-primary');
    const change = getEl('btn-local-sync-change');
    const disconnect = getEl('btn-local-sync-disconnect');
    [primary, change, disconnect].forEach((b) => {
      if (b) {
        b.disabled = busy;
        b.style.opacity = busy ? '0.6' : '1';
      }
    });
  }

  async function refreshModalState() {
    const meta = await metaGet(META_KEY);
    const hasHandle = supportsDirectoryPicker() && Boolean(await metaGet(HANDLE_KEY));
    const infoBox = getEl('local-folder-connected-box');
    const folderNameEl = getEl('local-folder-name');
    const lastSyncEl = getEl('local-folder-last-sync');
    const primaryBtn = getEl('btn-local-sync-primary');
    const changeBtn = getEl('btn-local-sync-change');
    const disconnectBtn = getEl('btn-local-sync-disconnect');
    const modeNote = getEl('local-folder-mode-note');

    if (modeNote) {
      modeNote.textContent = supportsDirectoryPicker()
        ? '선택한 폴더 연결 정보가 브라우저에 저장되어 다음부터 버튼 한 번으로 새 책만 빠르게 동기화할 수 있습니다.'
        : '현재 브라우저는 폴더 자동 기억 기능을 지원하지 않아 동기화 시 폴더를 다시 선택하면 이미 추가된 책은 건너뛰고 새 책만 가져옵니다.';
    }

    if (meta && meta.name && (hasHandle || !supportsDirectoryPicker())) {
      if (infoBox) infoBox.style.display = 'block';
      if (folderNameEl) folderNameEl.textContent = meta.name;
      if (lastSyncEl) lastSyncEl.textContent = meta.last_sync ? `최근 동기화: ${meta.last_sync}` : '동기화 기록 없음';
    } else if (infoBox) {
      infoBox.style.display = 'none';
    }

    if (hasHandle) {
      if (primaryBtn) primaryBtn.textContent = '🔄 새 책 동기화';
      if (changeBtn) changeBtn.style.display = 'inline-flex';
      if (disconnectBtn) disconnectBtn.style.display = 'inline-flex';
    } else {
      if (primaryBtn) primaryBtn.textContent = '📂 폴더 선택 및 동기화';
      if (changeBtn) changeBtn.style.display = 'none';
      if (disconnectBtn) disconnectBtn.style.display = 'none';
    }
  }

  async function openModal() {
    const modal = getEl('local-folder-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    setStatus('', 'info');
    await refreshModalState();
  }

  function closeModal() {
    const modal = getEl('local-folder-modal');
    if (modal) modal.style.display = 'none';
  }

  async function ensureReadPermission(handle) {
    if (!handle || !handle.queryPermission) return true;
    const opts = { mode: 'read' };
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    if ((await handle.requestPermission(opts)) === 'granted') return true;
    return false;
  }

  async function collectFromDirectoryHandle(dirHandle, prefix, depth, state) {
    if (depth > MAX_DEPTH || state.books.length >= MAX_FILES) return;
    for await (const [name, entry] of dirHandle.entries()) {
      if (state.books.length >= MAX_FILES) break;
      if (!name || name.startsWith('.') || name === '__MACOSX') continue;
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (entry.kind === 'directory') {
        await collectFromDirectoryHandle(entry, relPath, depth + 1, state);
      } else if (entry.kind === 'file') {
        const lower = name.toLowerCase();
        if (lower === 'book_info.txt') {
          state.infoFiles.set(parentDirOf(relPath), () => entry.getFile());
        } else {
          const dot = lower.lastIndexOf('.');
          const ext = dot >= 0 ? lower.slice(dot + 1) : '';
          if (SUPPORTED_EXTS.has(ext)) {
            state.books.push({ relPath, ext, getFile: () => entry.getFile() });
          }
        }
      }
    }
  }

  async function fetchExistingLocalKeys() {
    try {
      const res = await fetch(withBase('/api/ebook/local-keys'));
      if (!res.ok) return new Set();
      const data = await res.json();
      return new Set(Array.isArray(data.keys) ? data.keys : []);
    } catch (e) {
      return new Set();
    }
  }

  async function importEntries(folderName, entries, infoMap) {
    if (entries.length === 0) {
      setStatus('선택한 폴더에서 지원 형식(.epub, .pdf, .cbz, .txt) 파일을 찾지 못했습니다.', 'warn');
      return;
    }

    const existingKeys = await fetchExistingLocalKeys();
    const infoTextCache = new Map();
    let added = 0;
    let skipped = 0;
    let failed = 0;
    const total = entries.length;

    const sorted = [...entries].sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }));

    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i];
      let file;
      try {
        file = await item.getFile();
      } catch (e) {
        failed++;
        continue;
      }

      const key = makeSourceKey(item.relPath, file);
      if (existingKeys.has(key)) {
        skipped++;
        setStatus(`확인 중 (${i + 1}/${total}) · 이미 등록됨: ${file.name}`, 'info');
        continue;
      }

      setStatus(`추가 중 (${i + 1}/${total}) · ${file.name}`, 'warn');

      const dir = parentDirOf(item.relPath);
      let infoRaw = '';
      if (infoMap.has(dir)) {
        if (infoTextCache.has(dir)) {
          infoRaw = infoTextCache.get(dir);
        } else {
          try {
            const infoFile = await infoMap.get(dir)();
            infoRaw = await infoFile.text();
          } catch (e) {
            infoRaw = '';
          }
          infoTextCache.set(dir, infoRaw);
        }
      }

      const fd = new FormData();
      fd.append('file', file, file.name);
      fd.append('local_source_key', key);
      fd.append('relative_path', item.relPath);
      fd.append('skip_if_exists', '1');
      if (infoRaw) fd.append('book_info_raw', infoRaw);

      try {
        const res = await fetch(withBase('/api/ebook/upload'), { method: 'POST', body: fd });
        const data = await res.json();
        if (data && data.success) {
          if (data.skipped) skipped++;
          else {
            added++;
            existingKeys.add(key);
          }
        } else {
          failed++;
        }
      } catch (e) {
        failed++;
      }
    }

    const syncTime = nowLabel();
    await metaPut(META_KEY, { name: folderName, last_sync: syncTime, total, added, skipped });
    await refreshModalState();

    const parts = [];
    if (added > 0) parts.push(`신규 ${added}권 추가`);
    if (skipped > 0) parts.push(`기존 ${skipped}권 건너뜀`);
    if (failed > 0) parts.push(`실패 ${failed}권`);

    if (added > 0) {
      const msg = `✓ 동기화 완료: ${parts.join(', ')}`;
      setStatus(msg, 'ok');
      toast(msg);
      setTimeout(() => location.reload(), 1100);
    } else if (failed > 0 && skipped === 0) {
      setStatus(`❌ 파일 가져오기에 실패했습니다. (${parts.join(', ')})`, 'err');
    } else {
      const msg = `✓ 모든 책이 이미 최신 상태입니다. (${parts.join(', ')})`;
      setStatus(msg, 'ok');
      toast(msg);
    }
  }

  async function syncWithHandle(handle) {
    setBusy(true);
    try {
      setStatus('폴더 읽기 권한 확인 중...', 'info');
      const ok = await ensureReadPermission(handle);
      if (!ok) {
        setStatus('폴더 읽기 권한이 거부되었습니다.', 'err');
        return;
      }
      setStatus(`'${handle.name}' 폴더를 스캔하는 중...`, 'info');
      const state = { books: [], infoFiles: new Map() };
      await collectFromDirectoryHandle(handle, handle.name, 0, state);
      await importEntries(handle.name, state.books, state.infoFiles);
    } catch (err) {
      console.error('[LocalFolderSync]', err);
      setStatus('폴더를 읽는 중 오류가 발생했습니다: ' + (err && err.message ? err.message : String(err)), 'err');
    } finally {
      setBusy(false);
    }
  }

  async function pickAndSync(forceNewPicker = false) {
    if (_isSyncing) return;

    if (!supportsDirectoryPicker()) {
      const input = getEl('ebook-folder-input');
      if (input) input.click();
      return;
    }

    if (!forceNewPicker) {
      const saved = await metaGet(HANDLE_KEY);
      if (saved) {
        await syncWithHandle(saved);
        return;
      }
    }

    let handle;
    try {
      handle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.name === 'NotAllowedError')) return;
      // Fallback to webkitdirectory input if picker throws unexpectedly
      const input = getEl('ebook-folder-input');
      if (input) input.click();
      return;
    }

    await metaPut(HANDLE_KEY, handle);
    await refreshModalState();
    await syncWithHandle(handle);
  }

  async function handleFolderInputSelected(e) {
    const input = e && e.target;
    const fileList = input && input.files ? Array.from(input.files) : [];
    if (!fileList.length) return;
    if (_isSyncing) return;

    setBusy(true);
    try {
      const entries = [];
      const infoFiles = new Map();
      let folderName = '로컬 폴더';

      for (const file of fileList) {
        const relPath = String(file.webkitRelativePath || file.name).replace(/\\/g, '/');
        const parts = relPath.split('/').filter(Boolean);
        if (parts.length > 1 && folderName === '로컬 폴더') folderName = parts[0];
        if (parts.some((p) => p.startsWith('.') || p === '__MACOSX')) continue;

        const lower = file.name.toLowerCase();
        if (lower === 'book_info.txt') {
          infoFiles.set(parentDirOf(relPath), () => Promise.resolve(file));
        } else {
          const dot = lower.lastIndexOf('.');
          const ext = dot >= 0 ? lower.slice(dot + 1) : '';
          if (SUPPORTED_EXTS.has(ext)) {
            entries.push({ relPath, ext, getFile: () => Promise.resolve(file) });
          }
        }
      }

      setStatus(`'${folderName}' 폴더에서 ${entries.length}개 도서 파일 확인 중...`, 'info');
      await importEntries(folderName, entries, infoFiles);
    } finally {
      setBusy(false);
      if (input) input.value = '';
    }
  }

  async function disconnectFolder() {
    await metaDel(HANDLE_KEY);
    await metaDel(META_KEY);
    await refreshModalState();
    setStatus('저장된 로컬 폴더 연결이 해제되었습니다. (서재에 이미 추가된 책은 유지됩니다)', 'info');
  }

  window.ParaBookLocalSync = {
    openModal,
    closeModal,
    pickAndSync,
    handleFolderInputSelected,
    disconnectFolder,
    supportsDirectoryPicker,
  };
})();
