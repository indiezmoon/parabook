// Client-side helper for Para Book Offline PWA
(function () {
  function detectBase() {
    if (typeof window.PARABOOK_BASE === 'string') return window.PARABOOK_BASE;
    try {
      const cur = document.currentScript && document.currentScript.src;
      if (cur) return new URL('./', cur).pathname.replace(/\/$/, '');
    } catch (e) {}
    return '';
  }
  const BASE_PATH = detectBase();
  const withBase = (p) => {
    const s = String(p || '');
    if (!s.startsWith('/')) return s;
    if (BASE_PATH && (s === BASE_PATH || s.startsWith(BASE_PATH + '/'))) return s;
    return BASE_PATH + s;
  };
  const SW_URL = withBase('/sw.js');
  const SW_SCOPE = (BASE_PATH || '') + '/';

  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloadedForUpdate = false;
    if (hadController) {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloadedForUpdate) return;
        reloadedForUpdate = true;
        window.location.reload();
      });
    }
    navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE, updateViaCache: 'none' })
      .then((reg) => {
        if (navigator.onLine) reg.update().catch(() => {});
      })
      .catch(console.error);
  }

  const DISMISS_KEY = 'parabook_pwa_install_dismissed';
  let deferredInstallPrompt = null;
  let storagePersistRequested = false;

  function isInstalled() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  async function requestPersistentStorage() {
    if (storagePersistRequested) return false;
    storagePersistRequested = true;
    try {
      if (navigator.storage && navigator.storage.persisted && navigator.storage.persist) {
        const already = await navigator.storage.persisted();
        if (already) return true;
        return await navigator.storage.persist();
      }
    } catch (e) {}
    return false;
  }

  function removeInstallUI() {
    const pill = document.getElementById('parabook-pwa-install-pill');
    if (pill) pill.remove();
  }

  async function promptInstall() {
    if (!deferredInstallPrompt) return { outcome: 'unavailable' };
    const evt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try {
      await evt.prompt();
      const choice = await evt.userChoice;
      removeInstallUI();
      window.dispatchEvent(new CustomEvent('parabook:installchoice', { detail: choice }));
      return choice || { outcome: 'dismissed' };
    } catch (e) {
      return { outcome: 'error', error: e };
    }
  }

  function renderInstallUI() {
    if (!deferredInstallPrompt || isInstalled()) return;
    if (!document.body) return;
    removeInstallUI();

    try {
      if (sessionStorage.getItem(DISMISS_KEY) === '1') return;
    } catch (e) {}

    const pill = document.createElement('div');
    pill.id = 'parabook-pwa-install-pill';
    pill.setAttribute('role', 'region');
    pill.setAttribute('aria-label', 'Para Book 앱 설치');
    Object.assign(pill.style, {
      position: 'fixed',
      right: '14px',
      bottom: 'calc(14px + env(safe-area-inset-bottom, 0px))',
      zIndex: '99999',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '8px 10px 8px 14px',
      borderRadius: '999px',
      background: 'rgba(15, 23, 42, 0.94)',
      color: '#f8fafc',
      border: '1px solid rgba(59, 130, 246, 0.45)',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
      fontFamily: "'Pretendard', -apple-system, BlinkMacSystemFont, sans-serif",
      fontSize: '13px',
      fontWeight: '700',
      backdropFilter: 'blur(12px)',
      WebkitBackdropFilter: 'blur(12px)',
    });

    const installBtn = document.createElement('button');
    installBtn.type = 'button';
    installBtn.textContent = '📲 Para Book 앱 설치';
    Object.assign(installBtn.style, {
      background: 'transparent',
      border: 'none',
      color: '#60a5fa',
      font: 'inherit',
      cursor: 'pointer',
      padding: '2px 4px',
    });
    installBtn.addEventListener('click', () => { promptInstall(); });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '닫기');
    Object.assign(closeBtn.style, {
      background: 'rgba(148, 163, 184, 0.2)',
      border: 'none',
      color: '#cbd5e1',
      width: '22px',
      height: '22px',
      borderRadius: '50%',
      fontSize: '14px',
      lineHeight: '22px',
      cursor: 'pointer',
      padding: '0',
    });
    closeBtn.addEventListener('click', () => {
      try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch (e) {}
      pill.remove();
    });

    pill.appendChild(installBtn);
    pill.appendChild(closeBtn);
    document.body.appendChild(pill);
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderInstallUI();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    removeInstallUI();
    requestPersistentStorage();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      renderInstallUI();
      requestPersistentStorage();
    }, { once: true });
  } else {
    renderInstallUI();
    requestPersistentStorage();
  }

  window.ParaBookPWA = {
    isInstalled,
    canInstall: () => !!deferredInstallPrompt,
    promptInstall,
    requestPersistentStorage,
  };

  window.ParaBookOffline = {
    async exportDb() {
      const res = await fetch(withBase('/api/offline/export/parabook'));
      if (!res.ok) throw new Error('Export failed: ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `parabook_backup_${new Date().toISOString().slice(0, 10)}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
    async importDb(file) {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(withBase('/api/offline/import/parabook'), {
        method: 'POST',
        body: fd,
      });
      return await res.json();
    },
    async resetAll() {
      const res = await fetch(withBase('/api/offline/reset'), { method: 'POST' });
      return await res.json();
    },
  };
})();
