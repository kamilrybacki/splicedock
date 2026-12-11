// Skills page (/admin/skills): what this pod serves, what is waiting for review
// and what was rejected, plus a Rescan button.
//
// Server-rendered; every dynamic string goes through escapeHtml. The catalog is
// supplied by the composition root (the admin layer never imports the skills
// service), so it can be missing or stale: a missing catalog renders a degraded
// notice instead of failing the page.

import { btn, pageHead, panel, tag } from '../ui.js';
import { escapeHtml } from '../components.js';
import { UPLOAD_SCRIPT, renderUploadPanel, type SkillsUploadLimits } from './skills-upload.js';
import type { SkillsCatalog, SkillsCatalogRejection, SkillsCatalogServed } from '../types.js';

export interface SkillsPageInput {
  catalog?: SkillsCatalog;
  /** Present only when skills.upload is enabled: shows the Upload panel. */
  upload?: SkillsUploadLimits;
}

const SHORT_DIGEST_LENGTH = 19; // "sha256:" + 12 hex chars
const MAX_FINDINGS = 20;
const PENDING_REASON = 'pending_review';

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatTimestamp(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return 'never';
  return `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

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
  return `<div class="flex items-center gap-3"><span id="skills-rescan-status" role="status" class="text-xs text-muted-foreground"></span>${btn('Rescan', { variant: 'outline', attrs: 'id="skills-rescan"' })}</div>`;
}

function profileTags(profiles: ReadonlyArray<string>): string {
  if (profiles.length === 0) return '<span class="text-xs text-warning">No profile can use this skill</span>';
  return profiles.map(name => tag('', name)).join(' ');
}

function servedRow(skill: SkillsCatalogServed): string {
  return `<li class="border-b border-border-strong py-2 last:border-b-0">
<div class="flex flex-wrap items-baseline justify-between gap-2"><span class="break-all font-mono text-sm text-foreground">${escapeHtml(skill.name)}</span><span class="font-mono text-[11px] text-faint" title="Aggregate content digest">${escapeHtml(skill.digest.slice(0, SHORT_DIGEST_LENGTH))}</span></div>
<p class="mt-0.5 break-words text-sm text-muted-foreground">${escapeHtml(skill.description)}</p>
<div class="mt-1 break-all font-mono text-[11px] text-faint">${escapeHtml(skill.path)} · ${escapeHtml(skill.uri)}</div>
<div class="mt-1 font-mono text-[11px] text-faint">${escapeHtml(String(skill.fileCount))} ${skill.fileCount === 1 ? 'file' : 'files'} · ${escapeHtml(formatBytes(skill.totalBytes))}</div>
<div class="mt-1 flex flex-wrap items-center gap-1">${profileTags(skill.profiles)}</div>
</li>`;
}

function servedPanel(catalog: SkillsCatalog): string {
  const body = catalog.served.length === 0
    ? '<p class="text-sm text-muted-foreground">No skills are being served by this pod.</p>'
    : `<ul>${catalog.served.map(servedRow).join('')}</ul>`;
  return panel({
    title: `Served skills <span class="text-faint">${escapeHtml(String(catalog.served.length))}</span>`,
    cls: 'mb-4',
    body,
  });
}

function findingItem(finding: SkillsCatalogRejection['findings'][number]): string {
  return `<li class="mt-1 break-all"><span class="text-foreground">${escapeHtml(truncate(finding.ruleId, 80))}</span> <span class="font-mono text-[11px] uppercase text-faint">${escapeHtml(finding.severity)}</span>
<div class="font-mono text-[11px] text-faint">${escapeHtml(truncate(finding.file || '(skill)', 160))}:${escapeHtml(String(finding.line))}</div>
<pre class="mt-0.5 whitespace-pre-wrap break-all text-[11px] text-muted-foreground">${escapeHtml(truncate(finding.excerpt, 160))}</pre></li>`;
}

function findingList(rejection: SkillsCatalogRejection): string {
  if (rejection.findings.length === 0) return '';
  return `<ul class="mt-1 list-disc pl-4 text-xs text-muted-foreground">${rejection.findings.slice(0, MAX_FINDINGS).map(findingItem).join('')}</ul>`;
}

function approvalLink(approvalId: string | null): string {
  if (approvalId === null) return '';
  const href = `/admin/approvals/${encodeURIComponent(approvalId)}`;
  return ` <a href="${escapeHtml(href)}" class="font-mono text-[11px] uppercase text-primary hover:underline">Open approval</a>`;
}

function rejectionRow(rejection: SkillsCatalogRejection, showApproval: boolean): string {
  const reason = showApproval ? '' : ` <span class="font-mono text-[11px] text-faint">${escapeHtml(rejection.reason)}</span>`;
  return `<li class="border-b border-border-strong py-2 last:border-b-0">
<div class="break-all"><span class="font-mono text-sm text-foreground">${escapeHtml(rejection.path || '(unknown)')}</span>${reason}${showApproval ? approvalLink(rejection.approvalId) : ''}</div>
<p class="mt-0.5 break-words text-xs text-muted-foreground">${escapeHtml(truncate(rejection.message, 300))}</p>${findingList(rejection)}
</li>`;
}

function pendingPanel(rejections: ReadonlyArray<SkillsCatalogRejection>): string {
  const body = rejections.length === 0
    ? '<p class="text-sm text-muted-foreground">No skills are waiting for review.</p>'
    : `<p class="mb-1 text-xs text-muted-foreground">These skills are held back until an operator decides the review. They are not served by any pod yet.</p><ul>${rejections.map(r => rejectionRow(r, true)).join('')}</ul>`;
  return panel({
    title: `Pending review <span class="text-faint">${escapeHtml(String(rejections.length))}</span>`,
    cls: 'mb-4',
    body,
  });
}

function blockedPanel(rejections: ReadonlyArray<SkillsCatalogRejection>): string {
  const body = rejections.length === 0
    ? '<p class="text-sm text-muted-foreground">No skills were blocked or rejected.</p>'
    : `<ul>${rejections.map(r => rejectionRow(r, false)).join('')}</ul>`;
  return panel({
    title: `Blocked / invalid <span class="text-faint">${escapeHtml(String(rejections.length))}</span>`,
    cls: 'mb-4',
    body,
  });
}

function headerPanel(catalog: SkillsCatalog): string {
  return panel({
    cls: 'mb-4',
    body: `<dl class="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
<dt class="text-muted-foreground">Pod</dt><dd class="break-all font-mono">${escapeHtml(catalog.pod)}</dd>
<dt class="text-muted-foreground">Last refreshed</dt><dd class="font-mono">${escapeHtml(formatTimestamp(catalog.lastRefreshedAt))}</dd>
</dl>
<p class="mt-2 text-xs text-muted-foreground">This catalog describes this pod only. Other replicas pick up a Rescan or a review decision through the invalidation bus and may lag briefly.</p>`,
  });
}

function unavailableNotice(): string {
  return panel({
    cls: 'mb-4',
    body: '<p class="text-sm text-warning">The skills catalog is unavailable right now. Try Rescan, or check the gateway logs.</p>',
  });
}

function disabledNotice(): string {
  return panel({
    cls: 'mb-4',
    body: '<p class="text-sm text-muted-foreground">Skills are <span class="text-warning">disabled</span> in this instance, so no skills are served.</p>',
  });
}

function catalogBody(catalog: SkillsCatalog | undefined): string {
  if (catalog === undefined) return unavailableNotice();
  if (!catalog.enabled) return `${headerPanel(catalog)}${disabledNotice()}`;
  const pending = catalog.rejections.filter(r => r.reason === PENDING_REASON);
  const blocked = catalog.rejections.filter(r => r.reason !== PENDING_REASON);
  return `${headerPanel(catalog)}${servedPanel(catalog)}${pendingPanel(pending)}${blockedPanel(blocked)}`;
}

export function renderSkillsPage(input: SkillsPageInput = {}): string {
  return `<section id="skills-page">
${pageHead('Skills', 'Skill packages served over MCP, their review state and which profiles can use them.', rescanAction())}
${input.upload ? renderUploadPanel(input.upload) : ''}
${catalogBody(input.catalog)}
</section>
<script>${RESCAN_SCRIPT}</script>${input.upload ? `\n<script>${UPLOAD_SCRIPT}</script>` : ''}`;
}
