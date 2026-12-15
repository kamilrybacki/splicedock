// Swipe deck: mobile-first card stack of pending approvals, shown on the
// pending tab of /admin/approvals below md. Swipe right (or Approve / →)
// approves, swipe left (Reject / ←) rejects.
//
// The page is a static shell: cards are fetched and rendered on the client by
// polling GET /api/v1/approvals?status=pending, so nothing user-controlled is
// interpolated server-side.
//
// Security:
//   - Cards are built with createElement + textContent only; no innerHTML.
//   - The approval id is encodeURIComponent'd before going into the API path.
//   - POSTs carry the CSRF header via the SHARED_SCRIPTS fetch wrapper.
//   - Strong (WebAuthn) approvals cannot be approved here; the API answers
//     409 webauthn_required and the card is marked and sent to the back.
//
// Endpoints used by client JS:
//   GET  /api/v1/approvals?status=pending&limit=100
//   POST /api/v1/approvals/:id/approve
//   POST /api/v1/approvals/:id/reject

const STYLES = `
/* Only the classes the client script builds or toggles live here; the static
   markup uses Tailwind utilities. Colours come from the admin design tokens. */
body { padding-top: env(safe-area-inset-top); }
/* A card flying off-screen (translate 150vw) must not widen the document, and a
   sideways drag must never pan the page: clip horizontal overflow on this page. */
html, body { overflow-x: hidden; overflow-x: clip; overscroll-behavior-x: none; }
#swipe-deck { position: relative; height: min(58vh, 460px); margin: 0 auto; }
.swipe-card {
  position: absolute; inset: 0; display: flex; flex-direction: column; gap: .75rem;
  padding: 1.125rem; background: var(--card); border: 1px solid var(--border);
  border-radius: 16px; box-shadow: 0 8px 24px oklch(0 0 0 / 0.08); overflow: hidden;
  touch-action: pan-y; user-select: none; -webkit-user-select: none;
  transition: transform .25s ease, opacity .25s ease; will-change: transform;
}
.swipe-card.under { transform: scale(.96) translateY(10px); opacity: .65; pointer-events: none; }
.swipe-card.under2 { transform: scale(.92) translateY(20px); opacity: .35; pointer-events: none; }
.swipe-card .tool { font-family: var(--font-mono, monospace); font-size: 1.125rem; font-weight: 700; color: var(--foreground); word-break: break-all; }
.swipe-card pre.argv {
  margin: 0; padding: .75rem; background: var(--background); border: 1px solid var(--border);
  border-radius: 10px; white-space: pre-wrap; word-break: break-all; flex: 1 1 auto; overflow-y: auto;
  color: var(--foreground); font-family: var(--font-mono, monospace); font-size: .75rem; line-height: 1.5;
}
.swipe-card .meta { font-family: var(--font-mono, monospace); font-size: .75rem; color: var(--muted-foreground); word-break: break-all; }
.swipe-card .meta b { color: var(--faint); font-weight: 500; font-size: 11px; }
.swipe-card .foot { display: flex; justify-content: space-between; font-family: var(--font-mono, monospace); font-size: .75rem; color: var(--muted-foreground); }
.swipe-card .countdown { color: var(--warning); font-weight: 600; }
.swipe-card .strong-note { color: var(--warning); font-size: .75rem; }
.swipe-card .swipe-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: .75rem; touch-action: pan-y; }
.swipe-card .swipe-body > * { flex: none; }
.swipe-card .details-link { font-size: 12px; font-weight: 600; color: var(--primary); align-self: flex-start; }
.swipe-card button.details-link { background: none; border: 0; padding: 0; cursor: pointer; }
.stamp {
  position: absolute; top: 18px; padding: 4px 10px; border: 2px solid; border-radius: 8px;
  font-family: var(--font-mono, monospace); font-size: 1.1rem; font-weight: 700; letter-spacing: .08em;
  opacity: 0; pointer-events: none;
}
.stamp.approve { left: 18px; color: var(--success); border-color: var(--success); transform: rotate(-12deg); }
.stamp.reject { right: 18px; color: var(--destructive); border-color: var(--destructive); transform: rotate(12deg); }
.swipe-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: .5rem; border: 1px solid var(--border); border-radius: 16px; background: var(--card); color: var(--muted-foreground); text-align: center; font-size: .875rem; padding: 1.5rem; }
.swipe-empty .big { font-size: 2rem; color: var(--success); }
.swipe-actions { padding-bottom: env(safe-area-inset-bottom); }
.swipe-actions button:disabled { opacity: .35; cursor: not-allowed; }
#swipe-toast {
  position: fixed; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); transform: translateX(-50%); max-width: 90vw;
  padding: 8px 14px; background: var(--popover); border: 1px solid var(--border-strong); border-radius: 10px;
  font-size: .8rem; font-weight: 500; opacity: 0; transition: opacity .2s;
  pointer-events: none; z-index: 50;
}
#swipe-toast.show { opacity: 1; }
#swipe-push[hidden] { display: none; }
`;

const SCRIPT = `
(function () {
  var POLL_MS = 5000;
  var THRESHOLD = 90;
  var deck = document.getElementById('swipe-deck');
  var counter = document.getElementById('swipe-count');
  var toastEl = document.getElementById('swipe-toast');
  var btnNo = document.getElementById('swipe-no');
  var btnYes = document.getElementById('swipe-yes');
  var queue = [];
  var inFlight = {};
  var strong = {};
  var busy = false;
  var dragging = false;
  var decidedAt = 0;
  var toastTimer;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(function () {});
  }

  // Push opt-in: shown only when the browser supports it and the server has
  // VAPID keys. iOS needs the app installed to the home screen first.
  var btnPush = document.getElementById('swipe-push');
  function b64ToBytes(s) {
    var b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
  }
  async function setupPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
    var res;
    try { res = await fetch('/api/v1/push/vapid-public-key', { headers: { accept: 'application/json' }, credentials: 'same-origin' }); } catch (_) { return; }
    if (res.status !== 200) return;
    var key = (await res.json()).publicKey;
    if (typeof key !== 'string' || !key) return;
    var reg = await navigator.serviceWorker.ready;
    var existing = await reg.pushManager.getSubscription();
    if (existing && Notification.permission === 'granted') { await sendSub(existing); return; }
    btnPush.hidden = false;
    btnPush.addEventListener('click', async function () {
      btnPush.disabled = true;
      try {
        var perm = await Notification.requestPermission();
        if (perm !== 'granted') { toast('Notifications blocked'); btnPush.disabled = false; return; }
        var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
        if (await sendSub(sub)) { btnPush.hidden = true; toast('Notifications on'); }
        else { toast('Could not enable notifications'); btnPush.disabled = false; }
      } catch (_) { toast('Could not enable notifications'); btnPush.disabled = false; }
    });
  }
  async function sendSub(sub) {
    try {
      var r = await fetch('/api/v1/push/subscribe', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-splicedock-csrf': '1' },
        body: JSON.stringify(sub.toJSON())
      });
      return r.ok;
    } catch (_) { return false; }
  }
  setupPush().catch(function () {});

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2500);
  }
  async function openConsentLink(row, btn) {
    btn.disabled = true;
    try {
      var res = await fetch('/api/v1/approvals/' + encodeURIComponent(row.id) + '/consent-link', { method: 'POST', headers: { 'x-splicedock-csrf': '1' } });
      var json = await res.json().catch(function () { return {}; });
      if (!res.ok) { toast((json.error && json.error.message) || 'Could not issue a consent link'); return; }
      try { await navigator.clipboard.writeText(json.data.url); toast('Consent link copied; it replaces any earlier link'); }
      catch (_) { window.prompt('Consent link (one-time, replaces any earlier link)', json.data.url); }
    } finally { btn.disabled = false; }
  }
  function buzz(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_) {} }
  function fmtArgv(argv) {
    return (argv || []).map(function (a) { return /[\\s"']/.test(a) ? JSON.stringify(a) : a; }).join(' ');
  }
  function left(ms) {
    if (ms <= 0) return 'expired';
    var m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
    return m + 'm ' + s + 's';
  }

  function metaLine(label, value) {
    var d = el('div', 'meta');
    d.appendChild(el('b', null, label + ' '));
    d.appendChild(document.createTextNode(value));
    return d;
  }

  function buildCard(row) {
    var c = el('div', 'swipe-card');
    c.dataset.id = row.id;
    c.appendChild(el('div', 'stamp approve', 'APPROVE'));
    c.appendChild(el('div', 'stamp reject', 'REJECT'));
    // One scroll area for all review content; stamps and the footer stay put.
    var body = el('div', 'swipe-body');
    body.appendChild(el('div', 'tool', row.tool));
    if (strong[row.id]) {
      body.appendChild(el('div', 'strong-note', 'strong approval: decide it on the WebAuthn consent page'));
      var linkBtn = el('button', 'details-link', 'get consent link \u2192');
      linkBtn.type = 'button';
      linkBtn.addEventListener('click', function () { openConsentLink(row, linkBtn); });
      body.appendChild(linkBtn);
    }
    body.appendChild(el('pre', 'argv', fmtArgv(row.argv)));
    if (row.approval_context) body.appendChild(metaLine('why', row.approval_context));
    if (row.skill_review) {
      body.appendChild(metaLine('skill', row.skill_review.skill_path));
      var findings = row.skill_review.findings || [];
      for (var i = 0; i < findings.length && i < 20; i++) {
        var f = findings[i];
        body.appendChild(metaLine('finding', f.ruleId + ' (' + f.severity + ') ' + f.file + ':' + f.line));
        body.appendChild(el('div', 'meta', String(f.excerpt || '').slice(0, 160)));
      }
    }
    if (row.cwd) body.appendChild(metaLine('cwd', row.cwd));
    body.appendChild(metaLine('rule', row.rule + (row.matched ? ' (' + row.matched + ')' : '')));
    var more = el('a', 'details-link', 'full details \u2192');
    more.href = '/admin/approvals/' + encodeURIComponent(row.id);
    body.appendChild(more);
    c.appendChild(body);
    var foot = el('div', 'foot');
    foot.appendChild(el('span', null, typeof window.timeAgo === 'function' ? window.timeAgo(row.requested_at) : ''));
    var cd = el('span', 'countdown');
    cd.dataset.expires = String(row.expires_at);
    foot.appendChild(cd);
    c.appendChild(foot);
    return c;
  }

  function visible() {
    var now = Date.now();
    return queue.filter(function (r) { return !inFlight[r.id] && r.expires_at > now; });
  }

  function render() {
    var rows = visible();
    counter.textContent = rows.length + ' waiting';
    while (deck.firstChild) deck.removeChild(deck.firstChild);
    btnNo.disabled = btnYes.disabled = rows.length === 0;
    if (!rows.length) {
      var empty = el('div', 'swipe-empty');
      empty.appendChild(el('div', 'big', '✓'));
      empty.appendChild(el('div', null, 'Queue clear. Nothing to swipe.'));
      deck.appendChild(empty);
      return;
    }
    var shown = rows.slice(0, 3);
    for (var i = shown.length - 1; i >= 0; i--) {
      var card = buildCard(shown[i]);
      if (i === 1) card.classList.add('under');
      if (i === 2) card.classList.add('under2');
      deck.appendChild(card);
      if (i === 0) attachDrag(card, shown[i]);
    }
    tick();
  }

  function tick() {
    var now = Date.now();
    var els = deck.querySelectorAll('.countdown');
    for (var i = 0; i < els.length; i++) els[i].textContent = 'expires in ' + left(Number(els[i].dataset.expires) - now);
  }

  function setDrag(card, dx, dy) {
    card.style.transform = 'translate(' + dx + 'px,' + dy * 0.25 + 'px) rotate(' + dx / 14 + 'deg)';
    var p = Math.min(1, Math.abs(dx) / THRESHOLD);
    card.querySelector('.stamp.approve').style.opacity = dx > 0 ? p : 0;
    card.querySelector('.stamp.reject').style.opacity = dx < 0 ? p : 0;
  }

  function attachDrag(card, row) {
    var sx = 0, sy = 0, dx = 0, dy = 0;
    card.addEventListener('pointerdown', function (e) {
      if (busy) return;
      if (e.target && e.target.closest && e.target.closest('a, button')) return; // let links and buttons work
      dragging = true; sx = e.clientX; sy = e.clientY; dx = dy = 0;
      card.style.transition = 'none';
      try { card.setPointerCapture(e.pointerId); } catch (_) {}
    });
    card.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      dx = e.clientX - sx; dy = e.clientY - sy;
      setDrag(card, dx, dy);
    });
    function end(commit) {
      if (!dragging) return;
      dragging = false;
      card.style.transition = '';
      if (commit && dx > THRESHOLD) decide(row, 'approve', card);
      else if (commit && dx < -THRESHOLD) decide(row, 'reject', card);
      else setDrag(card, 0, 0);
    }
    card.addEventListener('pointerup', function () { end(true); });
    // pointercancel = browser took over (scroll, system gesture): never decide.
    card.addEventListener('pointercancel', function () { end(false); });
  }

  async function decide(row, action, card) {
    if (busy) return;
    if (action === 'approve' && strong[row.id]) {
      toast('Strong approval: use the WebAuthn consent link');
      if (card) setDrag(card, 0, 0);
      return;
    }
    busy = true;
    var dir = action === 'approve' ? 1 : -1;
    if (card) {
      card.style.transform = 'translate(' + dir * 150 + 'vw, 0) rotate(' + dir * 30 + 'deg)';
      card.style.opacity = '0';
    }
    inFlight[row.id] = true;
    buzz(action === 'approve' ? 25 : [15, 40, 15]);
    try {
      var res = await fetch('/api/v1/approvals/' + encodeURIComponent(row.id) + '/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      if (res.ok) {
        queue = queue.filter(function (r) { return r.id !== row.id; });
        toast((action === 'approve' ? 'Approved ' : 'Rejected ') + row.tool);
      } else {
        var code = '';
        try { code = ((await res.json()).error || {}).code || ''; } catch (_) {}
        if (code === 'webauthn_required') {
          strong[row.id] = true;
          queue = queue.filter(function (r) { return r.id !== row.id; }).concat([row]);
          toast('Strong approval: use the WebAuthn consent link');
        } else if (code === 'not_pending') {
          queue = queue.filter(function (r) { return r.id !== row.id; });
          toast('Already decided or expired');
        } else if (res.status === 401 || res.status === 403) {
          location.href = '/admin/login';
          return;
        } else {
          toast('Failed (' + res.status + ')');
        }
      }
    } catch (_) {
      toast('Network error');
    } finally {
      delete inFlight[row.id];
      decidedAt = Date.now();
      busy = false;
      setTimeout(render, card ? 200 : 0);
    }
  }

  function topRow() { return visible()[0]; }
  function act(action) {
    // The deck is hidden on desktop (list + detail view): keys must not decide there.
    if (!deck.offsetParent) return;
    var row = topRow();
    if (!row) return;
    decide(row, action, deck.querySelector('.swipe-card:not(.under):not(.under2)'));
  }
  btnNo.addEventListener('click', function () { act('reject'); });
  btnYes.addEventListener('click', function () { act('approve'); });
  document.addEventListener('keydown', function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    var t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === 'ArrowRight') act('approve');
    else if (e.key === 'ArrowLeft') act('reject');
  });

  function sameIds(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false;
    return true;
  }

  async function poll() {
    if (document.hidden || busy) return;
    var started = Date.now();
    try {
      var res = await fetch('/api/v1/approvals?status=pending&limit=100', { headers: { accept: 'application/json' } });
      if (res.status === 401 || res.status === 403) { location.href = '/admin/login'; return; }
      if (!res.ok) return;
      var rows = ((await res.json()).data || []).filter(function (r) { return r.status === 'pending'; });
      // A decision landed while this poll was in flight: its rows may be stale.
      if (decidedAt >= started || busy) return;
      rows.sort(function (a, b) { return a.expires_at - b.expires_at; });
      var front = rows.filter(function (r) { return !strong[r.id]; });
      var back = rows.filter(function (r) { return strong[r.id]; });
      var next = front.concat(back);
      if (!sameIds(next, queue)) {
        if (next.length > queue.length && queue.length) buzz(10);
        queue = next;
        if (!busy && !dragging) render();
      }
    } catch (_) { /* offline: keep current cards */ }
  }

  render();
  poll();
  setInterval(poll, POLL_MS);
  setInterval(function () { tick(); if (!busy && !dragging && Math.min(3, visible().length) !== deck.querySelectorAll('.swipe-card').length) render(); }, 1000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
})();
`;

/** Mobile swipe deck, embedded in the pending tab of /admin/approvals (md:hidden). */
export function renderSwipePage(): string {
  return `<style>${STYLES}</style>
<section class="mx-auto max-w-md" aria-label="Swipe deck">
<div class="mb-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
  <span>Swipe right to approve, left to reject</span>
  <span id="swipe-count" class="rounded-full bg-secondary px-2 py-0.5 font-mono text-[11px] font-semibold text-foreground">loading…</span>
</div>
<button type="button" id="swipe-push" class="mb-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-border-strong bg-card px-3 py-2 text-xs font-semibold text-foreground hover:bg-secondary" hidden>Enable notifications</button>
<div id="swipe-deck" aria-live="polite"></div>
<div class="swipe-actions mt-4 grid grid-cols-2 gap-3">
  <button type="button" id="swipe-no" class="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-destructive/70 bg-card px-3 py-2.5 text-sm font-semibold text-destructive hover:bg-destructive/10" aria-label="reject" disabled>Reject</button>
  <button type="button" id="swipe-yes" class="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90" aria-label="approve" disabled>Approve</button>
</div>
</section>
<div id="swipe-toast" role="status"></div>
<script>${SCRIPT}</script>`;
}
