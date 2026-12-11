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
import { SERVED_SCRIPT, servedPanel } from './skills-served.js';
import { UPLOAD_SCRIPT, renderUploadPanel, type SkillsUploadLimits } from './skills-upload.js';
import type { SkillsCatalog } from '../types.js';

export interface SkillsPageInput {
  catalog?: SkillsCatalog;
  /** Present only when skills.upload is enabled: shows the Upload panel. */
  upload?: SkillsUploadLimits;
}

const PENDING_REASON = 'pending_review';

// The page reloads on success; on failure it shows a fixed message. Response
// bodies are never displayed, so nothing internal can leak into the page.
const RESCAN_SCRIPT = `(function () {
  var button = document.getElementById('skills-rescan');
  var status = document.getElementById('skills-rescan-status');
  if (!button || !status) return;
  button.addEventListener('click', function () {
    button.disabled = true;
    status.textContent = 'Rescanning…';
    fetch('/admin/skills/refresh', { method: 'POST', headers: { 'x-splicedock-csrf': '1' } })
      .then(function (response) {
        if (!response.ok) throw new Error('rescan failed');
        window.location.reload();
      })
      .catch(function () {
        button.disabled = false;
        status.textContent = 'Rescan failed. Check the gateway logs and try again.';
      });
  });
})();`;

function rescanAction(): string {
  return `<div class="flex items-center gap-3"><span id="skills-rescan-status" role="status" class="text-xs text-muted-foreground"></span>${btn(`${icon('refreshCw')}Rescan`, { variant: 'outline', attrs: 'id="skills-rescan"' })}</div>`;
}

function kpiRow(catalog: SkillsCatalog, pending: number, blocked: number): string {
  const totalBytes = catalog.served.reduce((sum, skill) => sum + skill.totalBytes, 0);
  return `<div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
${kpi({ label: 'Served', value: catalog.served.length, hint: `${formatBytes(totalBytes)} total` })}
${kpi({ label: 'Pending review', value: pending, hint: 'awaiting a decision', tone: pending > 0 ? 'warn' : undefined })}
${kpi({ label: 'Blocked / invalid', value: blocked, hint: 'not served', tone: blocked > 0 ? 'deny' : undefined })}
${kpi({ label: 'Pod', value: catalog.pod, hint: `refreshed ${formatTimestamp(catalog.lastRefreshedAt)}`, mono: true })}
</div>`;
}

function podNotice(): string {
  return '<p class="mb-4 border-l-2 border-warning pl-3 text-xs text-muted-foreground">This catalog describes this pod only. Other replicas pick up a Rescan or a review decision through the invalidation bus and may lag briefly.</p>';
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

function listColumn(catalog: SkillsCatalog): string {
  const pending = catalog.rejections.filter(r => r.reason === PENDING_REASON);
  const blocked = catalog.rejections.filter(r => r.reason !== PENDING_REASON);
  return `${pendingPanel(pending)}${servedPanel(catalog.served)}${blockedPanel(blocked)}`;
}

function catalogBody(catalog: SkillsCatalog | undefined, upload: SkillsUploadLimits | undefined): string {
  if (catalog === undefined) return `${unavailableNotice()}${upload ? `<div class="mt-6 max-w-md">${renderUploadPanel(upload)}</div>` : ''}`;
  const pending = catalog.rejections.filter(r => r.reason === PENDING_REASON).length;
  const blocked = catalog.rejections.length - pending;
  const head = `${kpiRow(catalog, pending, blocked)}${podNotice()}`;
  if (!catalog.enabled) return `${head}${disabledNotice()}${upload ? `<div class="mt-6 max-w-md">${renderUploadPanel(upload)}</div>` : ''}`;
  const lists = `<div class="min-w-0 space-y-6">${listColumn(catalog)}</div>`;
  if (!upload) return `${head}${lists}`;
  return `${head}<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">${lists}${renderUploadPanel(upload)}</div>`;
}

export function renderSkillsPage(input: SkillsPageInput = {}): string {
  const showUpload = input.upload !== undefined;
  return `<section id="skills-page">
${pageHead('Skills', 'Skill packages served over MCP, their review state and which profiles can use them.', rescanAction())}
${catalogBody(input.catalog, input.upload)}
</section>
<script>${RESCAN_SCRIPT}</script>
<script>${SERVED_SCRIPT}</script>${showUpload ? `\n<script>${UPLOAD_SCRIPT}</script>` : ''}`;
}
