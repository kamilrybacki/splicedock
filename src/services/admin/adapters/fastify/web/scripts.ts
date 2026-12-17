// Shared client-side helpers embedded in every admin page.
//
// Exposed as a single string so layout.ts can drop it inside a <script> tag.
// Contents:
//   - window.cApi(method, url, body)  fetch wrapper, throws on !ok
//   - window.timeAgo(timestampMs)

export const SHARED_SCRIPTS: string = `
(function () {
  // CSRF: every same-origin state-changing fetch carries a custom header, which
  // the server requires for cookie-authenticated requests (cross-site pages
  // cannot set it). Wrapped once here so no individual page can forget it.
  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    init = init || {};
    var method = String(init.method || (input && input.method) || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var sameOrigin = url.charAt(0) === '/' && url.charAt(1) !== '/' || url.indexOf(location.origin + '/') === 0;
      if (sameOrigin) {
        var h = new Headers(init.headers || (input && input.headers) || undefined);
        h.set('x-splicedock-csrf', '1');
        init = Object.assign({}, init, { headers: h });
        // A bodyless POST reaches Fastify 5 chunked behind an HTTP/2 proxy, and with
        // no content type it answers 415 before the handler runs (Rescan, logout).
        // An empty JSON object is harmless: the bodyless admin routes (no body schema)
        // never read it. Applies to any bodyless non-GET, e.g. DELETE, not only POST.
        if (init.body == null && typeof input === 'string' && !h.has('content-type')) {
          h.set('content-type', 'application/json');
          init.body = '{}';
        }
      }
    }
    return origFetch(input, init);
  };

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var copyBtn = target.closest('[data-copy-text]');
    if (copyBtn) {
      var text = copyBtn.getAttribute('data-copy-text') || '';
      if (text && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        var orig = copyBtn.textContent;
        navigator.clipboard.writeText(text).then(function () {
          copyBtn.textContent = 'Copied!';
          setTimeout(function () { copyBtn.textContent = orig; }, 1800);
        }).catch(function () {});
      }
      return;
    }
    var btn = target.closest('[data-sd-theme-toggle]');
    if (!btn) return;
    var isDark = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem('sd-theme', isDark ? 'dark' : 'light'); } catch (_) {}
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark ? '#0a0a0a' : '#f3f3f3');
    var all = document.querySelectorAll('[data-sd-theme-toggle]');
    for (var i = 0; i < all.length; i++) {
      all[i].setAttribute('aria-pressed', isDark ? 'true' : 'false');
    }
    window.dispatchEvent(new CustomEvent('sd-theme-change'));
  });

  document.addEventListener('submit', async function (event) {
    var form = event.target;
    if (form instanceof HTMLFormElement && form.getAttribute('action') === '/admin/logout') {
      event.preventDefault();
      var response = await fetch('/admin/logout', { method: 'POST' });
      if (response.ok) location.assign('/admin/login');
    }
  });

  window.cApi = async function (method, url, body) {
    var init = { method: method, headers: {} };
    if (body !== undefined && body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    var res = await fetch(url, init);
    if (!res.ok) {
      var text = '';
      try { text = await res.text(); } catch (_) {}
      var err = new Error('HTTP ' + res.status + (text ? ': ' + text : ''));
      err.status = res.status;
      err.body = text;
      throw err;
    }
    if (res.status === 204) return null;
    var ctype = res.headers.get('content-type') || '';
    if (ctype.indexOf('application/json') !== -1) return res.json();
    return res.text();
  };

  window.timeAgo = function (ts) {
    if (!ts && ts !== 0) return '';
    var n = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!isFinite(n)) return '';
    var diff = Math.max(0, Date.now() - n);
    var s = Math.floor(diff / 1000);
    if (s < 60) return s + 's ago';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    var d = Math.floor(h / 24);
    if (d < 30) return d + 'd ago';
    var mo = Math.floor(d / 30);
    if (mo < 12) return mo + 'mo ago';
    var y = Math.floor(d / 365);
    return y + 'y ago';
  };

  function initAsciiWaveBg() {
    if (typeof document.getElementById !== 'function' || typeof HTMLCanvasElement === 'undefined') return;
    var canvas = document.getElementById('sd-ascii-bg');
    if (!(canvas instanceof HTMLCanvasElement)) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var reduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var glyphs = ['.', ':', '-', '~', '+'];
    var stepX = 28;
    var stepY = 26;
    var width = 0;
    var height = 0;
    var dpr = 1;
    var rafId = 0;
    var lastFrame = 0;
    var startTime = performance.now();

    function resize() {
      var rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '11px "Space Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      draw((performance.now() - startTime) * 0.001);
    }

    function draw(t) {
      ctx.clearRect(0, 0, width, height);
      var dark = document.documentElement.classList.contains('dark');
      var rgb = dark ? '224,230,206' : '24,24,24';
      var cols = Math.ceil(width / stepX) + 1;
      var rows = Math.ceil(height / stepY) + 1;
      var offsetX = (width - (cols - 1) * stepX) * 0.5;
      var offsetY = (height - (rows - 1) * stepY) * 0.5;
      for (var r = 0; r < rows; r++) {
        var yBase = offsetY + r * stepY;
        var yPhase = r * 0.17;
        for (var c = 0; c < cols; c++) {
          var xPhase = c * 0.21;
          var w1 = Math.sin(xPhase + yPhase * 0.75 - t * 0.46);
          var w2 = Math.cos(xPhase * 0.62 - yPhase * 1.12 + t * 0.29);
          var v = (w1 * 0.62 + w2 * 0.38) * 0.5 + 0.5;
          var idx = v < 0.36 ? 0 : v < 0.56 ? 1 : v < 0.72 ? 2 : v < 0.86 ? 3 : 4;
          var alpha = (dark ? 0.055 : 0.05) + v * v * (dark ? 0.165 : 0.155);
          ctx.fillStyle = 'rgba(' + rgb + ',' + alpha.toFixed(3) + ')';
          ctx.fillText(glyphs[idx], offsetX + c * stepX, yBase + (v - 0.5) * 5.2);
        }
      }
    }

    function tick(now) {
      rafId = 0;
      if (document.hidden) return;
      if (now - lastFrame >= 42) {
        lastFrame = now;
        draw((now - startTime) * 0.001);
      }
      rafId = requestAnimationFrame(tick);
    }

    function start() {
      if (reduced || document.hidden || rafId) return;
      rafId = requestAnimationFrame(tick);
    }

    resize();
    if (typeof ResizeObserver === 'function') {
      var ro = new ResizeObserver(resize);
      ro.observe(canvas);
    } else {
      window.addEventListener('resize', resize);
    }
    window.addEventListener('sd-theme-change', function () {
      draw((performance.now() - startTime) * 0.001);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      } else {
        draw((performance.now() - startTime) * 0.001);
        start();
      }
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        draw((performance.now() - startTime) * 0.001);
      }).catch(function () {});
    }
    start();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAsciiWaveBg, { once: true });
  } else {
    initAsciiWaveBg();
  }
})();
`;
