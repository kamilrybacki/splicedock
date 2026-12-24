// Review panels: skills held for review (amber cards) and blocked or invalid
// ones (red cards). Every dynamic string is escaped.

import { icon, linkBtn, panel, tag } from '../ui.js';
import { escapeHtml } from '../components.js';
import { truncate } from './skills-format.js';
import type { SkillsCatalogRejection } from '../types.js';

const MAX_FINDINGS = 20;

type Finding = SkillsCatalogRejection['findings'][number];

function severityTone(severity: string): string {
  const level = severity.toLowerCase();
  if (level === 'critical' || level === 'high') return 'deny';
  if (level === 'medium' || level === 'warning') return 'approval';
  return '';
}

function findingItem(finding: Finding): string {
  return `<li class="mt-1.5 break-all">${tag(severityTone(finding.severity), truncate(finding.ruleId, 80))} <span class="font-mono text-[11px] uppercase text-faint">${escapeHtml(finding.severity)}</span>
<div class="font-mono text-[11px] text-faint">${escapeHtml(truncate(finding.file || '(skill)', 160))}:${escapeHtml(String(finding.line))}</div>
<pre class="mt-0.5 whitespace-pre-wrap break-all text-[11px] text-muted-foreground">${escapeHtml(truncate(finding.excerpt, 160))}</pre></li>`;
}

function findingList(findings: ReadonlyArray<Finding>): string {
  if (findings.length === 0) return '';
  return `<ul class="mt-1 text-xs text-muted-foreground">${findings.slice(0, MAX_FINDINGS).map(findingItem).join('')}</ul>`;
}

function approvalAction(approvalId: string | null): string {
  if (approvalId === null) return '';
  const href = `/admin/approvals/${encodeURIComponent(approvalId)}`;
  return `<div class="mt-2">${linkBtn(href, `Open approval${icon('arrowRight')}`, 'primary')}</div>`;
}

function card(border: string, rejection: SkillsCatalogRejection, verdict: string, action: string): string {
  return `<li class="border ${border} p-3">
<div class="flex flex-wrap items-start justify-between gap-2"><span class="break-all font-mono text-sm font-bold text-foreground">${escapeHtml(rejection.path || '(unknown)')}</span>${verdict}</div>
<p class="mt-1 break-words text-xs text-muted-foreground">${escapeHtml(truncate(rejection.message, 300))}</p>${findingList(rejection.findings)}${action}
</li>`;
}

/** Returns '' when nothing is pending, so the panel disappears. */
export function pendingPanel(rejections: ReadonlyArray<SkillsCatalogRejection>): string {
  if (rejections.length === 0) return '';
  const cards = rejections
    .map(r => card('border-warning/50', r, tag('pending', 'pending review'), approvalAction(r.approvalId)))
    .join('');
  return panel({
    title: `Pending review · ${escapeHtml(String(rejections.length))}`,
    body: `<p class="mb-2 text-xs text-muted-foreground">These skills are not served until an operator approves them. A review request expires if nobody answers it in time; restart the gateway to get a new one.</p><ul class="space-y-2">${cards}</ul>`,
  });
}

export function blockedPanel(rejections: ReadonlyArray<SkillsCatalogRejection>): string {
  const body = rejections.length === 0
    ? '<p class="text-sm text-muted-foreground">No skills were blocked or rejected.</p>'
    : `<ul class="space-y-2">${rejections.map(r => card('border-destructive/40', r, tag('deny', r.reason), '')).join('')}</ul>`;
  return panel({ title: `Blocked / invalid · ${escapeHtml(String(rejections.length))}`, body });
}
