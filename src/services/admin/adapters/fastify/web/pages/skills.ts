// Skills page (/admin/skills): KPIs for what this pod serves, the review queue,
// the searchable served list and (when enabled) a sticky upload panel.
//
// Server-rendered; every dynamic string goes through escapeHtml. The catalog is
// supplied by the composition root (the admin layer never imports the skills
// service), so it can be missing or stale: a missing catalog renders a degraded
// notice instead of failing the page.

import { btn, icon, kpi, pageHead, panel } from '../ui.js';
import { formatBytes, formatTimestamp } from './skills-format.js';
import { blockedPanel, pendingPanel } from './skills-review.js';
import { contentsScript, type SkillsContentsFeatures } from './skills-contents.js';
import { SERVED_SCRIPT, servedPanel, type SkillLinksMap, type SkillUsageMap } from './skills-served.js';
import { UPLOAD_SCRIPT, renderUploadPanel, type SkillsUploadLimits } from './skills-upload.js';
import type { SkillsCatalog } from '../types.js';

export interface SkillsPageInput {
  catalog?: SkillsCatalog;
  /** Present only when skills.upload is enabled: shows the Upload panel. */
  upload?: SkillsUploadLimits;
  /** Show the read-only Contents viewer in each served row. */
  contents?: boolean;
  /** Paths of the served skills that get the recoverable Withdraw action. */
  withdraw?: ReadonlySet<string>;
  /** Reads per skill path; omitted hides the usage figures. */
  usage?: SkillUsageMap;
  /** Discovery-hint links per skill path; omitted hides the section (hints off). */
  links?: SkillLinksMap;
}

const PENDING_REASON = 'pending_review';

// The page reloads on success; on failure it shows a short fixed message, never
// the response body, so nothing internal can leak into the page. A manual
// redirect (an expired session bounced to the login page) is reported on its
// own: fetch cannot follow it cross-origin and would otherwise look like a
// plain network failure. The HTTP status code is safe to show.
const RESCAN_SCRIPT = `(function () {
  var button = document.getElementById('skills-rescan');
  var status = document.getElementById('skills-rescan-status');
  if (!button || !status) return;
  function fail(message) {
    button.disabled = false;
    status.textContent = message;
  }
  button.addEventListener('click', function () {
    button.disabled = true;
    status.textContent = 'Rescanning…';
    fetch('/admin/skills/refresh', { method: 'POST', credentials: 'same-origin', redirect: 'manual', headers: { 'x-splicedock-csrf': '1' } })
      .then(function (response) {
        if (response.type === 'opaqueredirect') {
          fail('Session expired. Reload the page and sign in again.');
          return;
        }
        if (!response.ok) {
          fail('Rescan failed (HTTP ' + response.status + '). Check the gateway logs and try again.');
          return;
        }
        window.location.reload();
      })
      .catch(function () {
        fail('Rescan failed: could not reach the gateway. Check the connection and try again.');
      });
  });
})();`;

function rescanAction(): string {
  return btn(`${icon('refreshCw')}Rescan`, { variant: 'outline', attrs: 'id="skills-rescan"' });
}

// Lives below the page head, full width: a long message beside the button used
// to squeeze the description column to one word per line on narrow screens.
function rescanStatus(): string {
  return '<p id="skills-rescan-status" role="status" class="-mt-3 mb-4 break-words text-xs text-muted-foreground empty:hidden"></p>';
}

function kpiRow(catalog: SkillsCatalog, pending: number, blocked: number): string {
  const totalBytes = catalog.served.reduce((sum, skill) => sum + skill.totalBytes, 0);
  return `<div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
${kpi({ label: 'Served', value: catalog.served.length, hint: `${formatBytes(totalBytes)} total` })}
${kpi({ label: 'Pending review', value: pending, hint: 'awaiting a decision', tone: pending > 0 ? 'warn' : undefined })}
${kpi({ label: 'Blocked / invalid', value: blocked, hint: 'not served', tone: blocked > 0 ? 'deny' : undefined })}
${kpi({ label: 'Last scan', value: formatTimestamp(catalog.lastRefreshedAt), hint: `pod ${catalog.pod}`, mono: true })}
</div>`;
}

function podNotice(): string {
  return '<p class="mb-4 border-l-2 border-warning pl-3 text-xs text-muted-foreground">This catalog describes this pod only; other replicas sync shortly after a Rescan.</p>';
}

function unavailableNotice(): string {
  return panel({
    body: '<p class="text-sm text-warning">The skills catalog is unavailable right now. Try Rescan, or check the gateway logs.</p>',
  });
}

function disabledNotice(): string {
  return panel({
    body: '<p class="text-sm text-muted-foreground">Skills are <span class="text-warning">disabled</span> in this instance, so no skills are served.</p>',
  });
}

function listColumn(catalog: SkillsCatalog, features: SkillsContentsFeatures, usage: SkillUsageMap | undefined, links: SkillLinksMap | undefined): string {
  const pending = catalog.rejections.filter(r => r.reason === PENDING_REASON);
  const blocked = catalog.rejections.filter(r => r.reason !== PENDING_REASON);
  return `${pendingPanel(pending)}${servedPanel(catalog.served, features, usage, links)}${blockedPanel(blocked)}`;
}

function catalogBody(catalog: SkillsCatalog | undefined, upload: SkillsUploadLimits | undefined, features: SkillsContentsFeatures, usage: SkillUsageMap | undefined, links: SkillLinksMap | undefined): string {
  if (catalog === undefined) return `${unavailableNotice()}${upload ? `<div class="mt-6 max-w-md">${renderUploadPanel(upload)}</div>` : ''}`;
  const pending = catalog.rejections.filter(r => r.reason === PENDING_REASON).length;
  const blocked = catalog.rejections.length - pending;
  const head = `${kpiRow(catalog, pending, blocked)}${podNotice()}`;
  if (!catalog.enabled) return `${head}${disabledNotice()}${upload ? `<div class="mt-6 max-w-md">${renderUploadPanel(upload)}</div>` : ''}`;
  const lists = `<div class="min-w-0 space-y-6">${listColumn(catalog, features, usage, links)}</div>`;
  if (!upload) return `${head}${lists}`;
  return `${head}<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">${lists}${renderUploadPanel(upload)}</div>`;
}

export function renderSkillsPage(input: SkillsPageInput = {}): string {
  const showUpload = input.upload !== undefined;
  const features: SkillsContentsFeatures = { contents: input.contents === true, withdraw: input.withdraw ?? new Set() };
  const script = contentsScript(features);
  const featureScript = script ? `\n<script>${script}</script>` : '';
  return `<section id="skills-page">
${pageHead('Skills', 'Skill packages served over MCP, their review state and which profiles can use them.', rescanAction())}
${rescanStatus()}
${catalogBody(input.catalog, input.upload, features, input.usage, input.links)}
</section>
<script>${RESCAN_SCRIPT}</script>
<script>${SERVED_SCRIPT}</script>${featureScript}${showUpload ? `\n<script>${UPLOAD_SCRIPT}</script>` : ''}`;
}
