// Client-side Offline PDF.js Renderer Hook for ebook.html
// Intercepts <img src="/api/ebook/pdf/{bookId}/page/{pageIdx}"> and renders via vendored PDF.js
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

  if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = withBase('/vendor/pdf.worker.min.js');
  }

  const pdfDocCache = new Map();
  const pageDataUrlCache = new Map();

  async function getPdfDoc(bookId) {
    if (pdfDocCache.has(bookId)) return pdfDocCache.get(bookId);
    const p = pdfjsLib.getDocument({ url: withBase(`/api/ebook/raw/${bookId}`) }).promise;
    pdfDocCache.set(bookId, p);
    try {
      return await p;
    } catch (e) {
      pdfDocCache.delete(bookId);
      throw e;
    }
  }

  async function renderPdfPageToUrl(bookId, pageIdx) {
    const cacheKey = `${bookId}:${pageIdx}`;
    if (pageDataUrlCache.has(cacheKey)) return pageDataUrlCache.get(cacheKey);
    const doc = await getPdfDoc(bookId);
    // Sync exact total page count back to reader UI if available
    if (typeof window.comicTotalPages !== 'undefined' && doc.numPages && window.comicTotalPages !== doc.numPages) {
      window.comicTotalPages = doc.numPages;
      const slider = document.getElementById('page-slider');
      if (slider) slider.max = doc.numPages;
    }
    const pageNum = Math.max(1, Math.min(doc.numPages, pageIdx + 1));
    const page = await doc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.8 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/png');
    if (pageDataUrlCache.size > 20) {
      const firstKey = pageDataUrlCache.keys().next().value;
      pageDataUrlCache.delete(firstKey);
    }
    pageDataUrlCache.set(cacheKey, dataUrl);
    return dataUrl;
  }

  function processImg(img) {
    if (!img || img.dataset.pdfRendered) return;
    const src = img.getAttribute('src') || '';
    const m = /\/api\/ebook\/pdf\/(\d+)\/page\/(\d+)/.exec(src);
    if (!m || typeof pdfjsLib === 'undefined') return;
    img.dataset.pdfRendered = 'loading';
    const bookId = parseInt(m[1], 10);
    const pageIdx = parseInt(m[2], 10);
    renderPdfPageToUrl(bookId, pageIdx)
      .then((url) => {
        img.src = url;
        img.dataset.pdfRendered = 'done';
      })
      .catch((err) => {
        console.warn('[OfflinePDF] Render error:', err);
        img.dataset.pdfRendered = 'error';
      });
  }

  function startObserver() {
    const root = document.getElementById('reader-page-content') || document.body;
    const obs = new MutationObserver((mutations) => {
      for (const mut of mutations) {
        for (const node of mut.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IMG') processImg(node);
          else node.querySelectorAll && node.querySelectorAll('img').forEach(processImg);
        }
      }
    });
    obs.observe(root, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }
})();
