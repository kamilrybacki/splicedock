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
    // Rare flickering "signal" glyphs, drawn in the accent colour.
    var sparks = ['0', '1', '<', '>', '/', '\\\\', '{', '}', '[', ']', '$', '&', '?', '!', '^', '~'];
    var stepX = 16;
    var stepY = 18;
    var pointerRadius = 170;
    var width = 0;
    var height = 0;
    var dpr = 1;
    var rafId = 0;
    var lastFrame = 0;
    var startTime = performance.now();
    var pointerX = -9999;
    var pointerY = -9999;
    var pointerEnergy = 0;

    function hash(a, b) {
      var s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
      return s - Math.floor(s);
    }

    function resize() {
      var rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '12px "Space Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      draw((performance.now() - startTime) * 0.001);
    }

    function field(x, y, t, blobs) {
      var xp = x * 0.0085, yp = y * 0.0065;
      var v = Math.sin(xp + yp * 0.75 - t * 0.23) * 0.45 +
        Math.cos(xp * 0.62 - yp * 1.12 + t * 0.15) * 0.33 +
        Math.sin((xp + yp) * 0.37 + t * 0.09) * 0.22;
      for (var i = 0; i < blobs.length; i += 3) {
        var dx = (x - blobs[i]) / blobs[i + 2], dy = (y - blobs[i + 1]) / blobs[i + 2];
        v += 0.9 * Math.exp(-(dx * dx + dy * dy));
      }
      return v;
    }

    function draw(t) {
      ctx.clearRect(0, 0, width, height);
      var dark = document.documentElement.classList.contains('dark');
      var base = dark ? [224, 230, 206] : [24, 24, 24];
      var accent = dark ? [240, 232, 150] : [92, 78, 178];
      var cols = Math.ceil(width / stepX) + 1;
      var rows = Math.ceil(height / stepY) + 1;
      var offsetX = (width - (cols - 1) * stepX) * 0.5;
      var offsetY = (height - (rows - 1) * stepY) * 0.5;
      var blobR = Math.max(width, height) * 0.22;
      // Two slow drifting swells raise "hills" the contour lines wrap around.
      var blobs = [
        width * (0.5 + 0.38 * Math.sin(t * 0.07)), height * (0.5 + 0.32 * Math.cos(t * 0.09)), blobR,
        width * (0.5 + 0.34 * Math.cos(t * 0.05 + 2.1)), height * (0.5 + 0.36 * Math.sin(t * 0.06 + 1.3)), blobR * 0.8
      ];
      var levels = 5;
      var sparkTick = Math.floor(t * 0.8);
      for (var r = 0; r < rows; r++) {
        var y = offsetY + r * stepY;
        for (var c = 0; c < cols; c++) {
          var x = offsetX + c * stepX;
          var v = field(x, y, t, blobs);
          var gx = field(x + 4, y, t, blobs) - v;
          var gy = field(x, y + 4, t, blobs) - v;
          var lift = 0;
          if (pointerEnergy > 0.01) {
            var px = x - pointerX, py = y - pointerY;
            var dist = Math.sqrt(px * px + py * py);
            if (dist < pointerRadius) {
              var fall = 1 - dist / pointerRadius;
              // Expanding ripple around the cursor.
              lift = fall * fall * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(dist * 0.09 - t * 6))) * pointerEnergy;
            }
          }
          var h = (v + 1) * 0.5;
          var band = h * levels - t * 0.06;
          band -= Math.floor(band);
          var onLine = Math.min(band, 1 - band) < 0.1;
          var height01 = Math.max(0, Math.min(1, h / 1.4));
          var glyph, alpha, mix;
          if (onLine) {
            // Contour runs perpendicular to the gradient.
            var ang = Math.atan2(gy, gx) + Math.PI * 0.5;
            var k = Math.round(((ang % Math.PI) + Math.PI) % Math.PI / (Math.PI / 4)) % 4;
            glyph = k === 0 ? '-' : k === 1 ? '\\\\' : k === 2 ? '|' : '/';
            alpha = (dark ? 0.05 : 0.05) + height01 * (dark ? 0.09 : 0.1);
            mix = Math.max(0, (height01 - 0.6) / 0.4);
          } else {
            glyph = height01 > 0.66 ? ':' : height01 > 0.33 ? '.' : (hash(c, r) > 0.5 ? '.' : ' ');
            alpha = (dark ? 0.025 : 0.022) + height01 * 0.035;
            mix = 0;
          }
          if (lift > 0.05) {
            glyph = lift > 0.55 ? '#' : lift > 0.3 ? '+' : glyph === ' ' ? '.' : glyph;
            alpha += lift * 0.2;
            mix = Math.min(1, mix + lift);
          }
          if (hash(c + sparkTick * 13.7, r - sparkTick * 7.3) > 0.9955) {
            glyph = sparks[Math.floor(hash(r * 3.1 + sparkTick, c * 1.7) * sparks.length) % sparks.length];
            alpha = dark ? 0.42 : 0.36;
            mix = 1;
          }
          if (glyph === ' ') continue;
          ctx.fillStyle = 'rgba(' +
            Math.round(base[0] + (accent[0] - base[0]) * mix) + ',' +
            Math.round(base[1] + (accent[1] - base[1]) * mix) + ',' +
            Math.round(base[2] + (accent[2] - base[2]) * mix) + ',' +
            Math.min(0.6, alpha).toFixed(3) + ')';
          ctx.fillText(glyph, x, y);
        }
      }
    }

    function tick(now) {
      rafId = 0;
      if (document.hidden) return;
      if (now - lastFrame >= 42) {
        lastFrame = now;
        pointerEnergy *= 0.985;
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
    if (!reduced) {
      window.addEventListener('pointermove', function (e) {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        var rect = canvas.getBoundingClientRect();
        pointerX = e.clientX - rect.left;
        pointerY = e.clientY - rect.top;
        pointerEnergy = 1;
      }, { passive: true });
      document.addEventListener('pointerleave', function () { pointerEnergy = 0; });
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

  // The tabs and the queue scroll sideways on a phone: start with the current entry in view.
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('nav[aria-label="Section navigation"] [aria-current], .q-strip [aria-current]').forEach(function (entry) {
      entry.scrollIntoView({ block: 'nearest', inline: 'center' });
    });
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAsciiWaveBg, { once: true });
  } else {
    initAsciiWaveBg();
  }
})();
`;
