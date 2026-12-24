// Web Push opt-in for the pending queue (/admin/approvals), plus the service
// worker registration behind it, which also makes the page installable.
//
// Rendered hidden. The client script reveals it only when the browser supports
// push and the server returns a VAPID key. iOS supports push only once the app
// is installed to the home screen.
//
// Endpoints used by client JS:
//   GET  /api/v1/push/vapid-public-key (404 when push is not configured)
//   POST /api/v1/push/subscribe

import { btn } from '../../ui.js';

const SCRIPT = `
(function () {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(function () {});

  var box = document.querySelector('[data-q-push]');
  var btn = box.querySelector('[data-q-push-enable]');
  var statusEl = box.querySelector('[data-q-push-status]');

  function b64ToBytes(s) {
    var b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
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

  async function setupPush() {
    if (!('PushManager' in window) || !('Notification' in window)) return;
    var res = await fetch('/api/v1/push/vapid-public-key', { headers: { accept: 'application/json' }, credentials: 'same-origin' });
    if (res.status !== 200) return;
    var key = (await res.json()).publicKey;
    if (typeof key !== 'string' || !key) return;
    var reg = await navigator.serviceWorker.ready;
    var existing = await reg.pushManager.getSubscription();
    // Already on: send it again in case the server lost it, and offer nothing.
    if (existing && Notification.permission === 'granted') { await sendSub(existing); return; }

    btn.addEventListener('click', async function () {
      btn.disabled = true;
      statusEl.textContent = '';
      var msg = 'Could not enable notifications. Try again.';
      try {
        // First await in the handler: iOS only prompts straight from a tap.
        if (await Notification.requestPermission() !== 'granted') {
          msg = 'Notifications are not allowed. Check the browser settings for this site.';
        } else {
          var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
          if (await sendSub(sub)) {
            btn.hidden = true;
            msg = 'Notifications are on for this device.';
          }
        }
      } catch (_) {}
      statusEl.textContent = msg;
      btn.disabled = false;
    });
    box.hidden = false;
  }
  setupPush().catch(function () {});
})();
`;

export function renderPushOptIn(): string {
  return `<div class="mt-3 flex flex-wrap items-center gap-2.5" data-q-push hidden>
  ${btn('Enable notifications', { variant: 'outline', attrs: 'data-q-push-enable' })}
  <p class="text-[13px] text-muted-foreground" data-q-push-status role="status"></p>
</div>
<script>${SCRIPT}</script>`;
}
