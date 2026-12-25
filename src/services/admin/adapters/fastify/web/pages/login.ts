// Login page HTML renderer for the Splicedock admin UI (redesign styling).

import { BRAND, HEAD, FOOT } from '../layout.js';
import { escapeHtml } from '../components.js';
import { FIELD, btnCls, icon } from '../ui.js';

const WRONG_TOKEN = 'Invalid token.';
const NOT_KEPT = 'The token is right, but your browser did not keep the session. It takes the session cookie only over HTTPS, so open the admin UI over HTTPS. On the machine of the gateway, Chrome, Edge and Firefox also take it from http://localhost.';

/** `notKept`: the token was right, but the browser came back without the session cookie. */
export function renderLoginPage(opts: { error?: boolean; notKept?: boolean } = {}): string {
  const message = opts.error ? WRONG_TOKEN : opts.notKept ? NOT_KEPT : undefined;
  const errorHtml = message
    ? `<p role="alert" class="mt-4 border border-destructive/50 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">${escapeHtml(message)}</p>\n`
    : '';
  const envVar = escapeHtml(process.env['SPLICEDOCK_ADMIN_TOKEN_ENV'] ?? 'SPLICEDOCK_ADMIN_TOKEN');
  return `${HEAD('Login')}
<main id="admin-main" class="sd-dots flex min-h-screen items-center justify-center px-4 py-10">
<div class="w-full max-w-sm">
<div class="sd-card border-t-2 border-t-primary p-6">
${BRAND}
<h1 class="mt-6 text-xl font-semibold tracking-tight">Admin sign-in</h1>
<p class="mt-1 font-mono text-[11px] uppercase text-faint">gateway control plane</p>
${errorHtml}<form method="post" action="/admin/login" class="mt-5 space-y-4">
  <div>
    <label for="admin-token" class="mb-1.5 block font-mono text-[11px] uppercase text-muted-foreground">Admin token</label>
    <input id="admin-token" type="password" name="token" autocomplete="current-password" required autofocus class="${FIELD}" />
  </div>
  <button type="submit" class="${btnCls('primary')} w-full justify-center">${icon('keyRound')}Sign in</button>
</form>
<p class="mt-5 text-xs text-muted-foreground">Use the token set in <code class="font-mono text-foreground">${envVar}</code> on the gateway.</p>
</div>
</div>
</main>${FOOT}`;
}
