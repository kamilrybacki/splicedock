// Dockwatch → Skill scanning policy editor.
// Server-rendered HTML with <template> rows for client-side additions; all operator
// data is escaped via escapeHtml and never embedded into the inline <script>.

import { escapeHtml } from '../components.js';
import type { ScanPolicyShape, ScanPolicyView } from '../types.js';
import { FIELD, btn, icon, infoHint, panel, tag } from '../ui.js';
import { SKILL_SCAN_SCRIPT } from './dockwatch-skill-scan-script.js';
import { renderDockwatchAuthoringBanner } from './dockwatch-authoring-banner.js';

const RULE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
const JUDGE_SEVERITIES = ['low', 'medium', 'high'] as const;

const TH = 'px-3.5 py-2 text-left font-mono text-[11px] font-normal uppercase tracking-wider text-faint';
const TD = 'px-3.5 py-2.5 align-top';
const SUBHEAD = 'font-mono text-xs uppercase tracking-wider text-foreground';
const LABEL = 'mb-1 block font-mono text-[11px] uppercase text-faint';

function severityOptions(levels: readonly string[], selected: string): string {
  return levels
    .map((lvl) => `<option value="${lvl}"${selected === lvl ? ' selected' : ''}>${lvl}</option>`)
    .join('');
}

function builtinRow(
  rule: ScanPolicyView['builtins'][number],
  override: ScanPolicyShape['builtins'][string] | undefined,
): string {
  const id = escapeHtml(rule.id);
  const enabled = override?.enabled !== false;
  const severity = override?.severity ?? rule.severity;
  return `<tr data-builtin-row="${id}" class="border-b border-border-strong last:border-b-0">
<td class="${TD}"><span class="break-all font-mono font-semibold">${id}</span></td>
<td class="${TD} break-words text-muted-foreground">${escapeHtml(rule.description)}</td>
<td class="${TD}"><input type="checkbox" data-builtin-enabled="${id}"${enabled ? ' checked' : ''} aria-label="Enable ${id}"></td>
<td class="${TD}"><select data-builtin-severity="${id}" data-shipped="${escapeHtml(rule.severity)}" aria-label="Severity for ${id}" class="${FIELD} w-auto font-mono text-xs">${severityOptions(RULE_SEVERITIES, severity)}</select></td>
</tr>`;
}

function builtinsSection(view: ScanPolicyView): string {
  const rows = view.builtins
    .map((b) => builtinRow(b, view.policy.builtins[b.id]))
    .join('');
  const table = view.builtins.length === 0
    ? '<p class="text-sm text-muted-foreground">No configurable built-in rules.</p>'
    : `<div class="overflow-x-auto border border-border-strong"><table class="w-full min-w-[34rem] border-collapse text-sm"><thead><tr class="border-b border-border-strong"><th scope="col" class="${TH}">ID</th><th scope="col" class="${TH}">Description</th><th scope="col" class="${TH}">Enabled</th><th scope="col" class="${TH}">Severity</th></tr></thead><tbody>${rows}</tbody></table></div>`;

  const fixedItems = view.fixedChecks
    .map((c) => `<li class="flex flex-wrap items-baseline gap-2 border-b border-border-strong py-2 last:border-b-0">${tag('healthy', 'always on')}<span class="break-all font-mono text-xs font-semibold">${escapeHtml(c.id)}</span><span class="text-sm text-muted-foreground">${escapeHtml(c.description)}</span></li>`)
    .join('');
  const fixedBlock = view.fixedChecks.length === 0
    ? ''
    : `<div class="mt-3"><p class="${LABEL}">Always on (not editable)</p><ul class="border border-border-strong px-3">${fixedItems}</ul></div>`;

  return `<div>
<div class="mb-2 flex items-center gap-2"><h3 class="${SUBHEAD}">Built-in rules</h3>${infoHint('Disabling rules note', '<span class="block font-medium text-warning">Held skills stay held</span><span class="mt-1 block text-foreground">Disabling a rule does NOT release skills already held for review.</span>')}</div>
${table}
${fixedBlock}
</div>`;
}

type CustomRule = ScanPolicyShape['custom'][number];

function customRuleRow(rule?: CustomRule): string {
  const id = escapeHtml(rule?.id ?? '');
  const description = escapeHtml(rule?.description ?? '');
  const pattern = escapeHtml(rule?.pattern ?? '');
  const requires = escapeHtml(rule?.requires ?? '');
  const flags = escapeHtml(rule ? rule.flags : 'i');
  const severity = rule?.severity ?? 'medium';
  const enabled = rule ? rule.enabled : true;

  return `<div data-custom-row data-scan-row class="space-y-2 border border-border-strong p-3">
<div class="grid gap-2 sm:grid-cols-3">
<div><label class="${LABEL}">ID (custom-slug)</label><input type="text" data-custom-field="id" value="${id}" placeholder="custom-my-rule" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div class="sm:col-span-2"><label class="${LABEL}">Description</label><input type="text" data-custom-field="description" value="${description}" placeholder="What this rule flags" class="${FIELD} text-xs"></div>
</div>
<div class="grid gap-2 sm:grid-cols-3">
<div class="sm:col-span-2"><label class="${LABEL}">Pattern</label><input type="text" data-custom-field="pattern" value="${pattern}" placeholder="Regular expression" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div><label class="${LABEL}">Requires (optional)</label><input type="text" data-custom-field="requires" value="${requires}" placeholder="Prerequisite regex" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
</div>
<div class="flex flex-wrap items-end justify-between gap-3">
<div class="flex flex-wrap items-end gap-3">
<div><label class="${LABEL}">Flags</label><input type="text" data-custom-field="flags" value="${flags}" maxlength="4" placeholder="i" autocomplete="off" spellcheck="false" class="${FIELD} w-20 font-mono text-xs"></div>
<div><label class="${LABEL}">Severity</label><select data-custom-field="severity" class="${FIELD} w-auto font-mono text-xs">${severityOptions(RULE_SEVERITIES, severity)}</select></div>
<label class="inline-flex items-center gap-1.5 pb-1.5 text-sm"><input type="checkbox" data-custom-field="enabled"${enabled ? ' checked' : ''}><span>Enabled</span></label>
</div>
${btn('Remove', { variant: 'danger', attrs: 'data-remove-row' })}
</div>
</div>`;
}

function customRulesSection(rules: readonly CustomRule[]): string {
  return `<div class="border-t border-border-strong pt-4">
<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
<div>
<h3 class="${SUBHEAD}">Custom regex rules</h3>
<p class="mt-0.5 text-xs text-muted-foreground">Rule IDs must start with <code class="font-mono text-primary">custom-</code> (lowercase slug). Flags default to <code class="font-mono text-primary">i</code>.</p>
</div>
${btn(`${icon('plus')} Add rule`, { variant: 'outline', attrs: 'id="scan-add-custom"' })}
</div>
<div id="scan-custom-list" class="space-y-3">${rules.map((r) => customRuleRow(r)).join('')}</div>
<template id="scan-custom-tpl">${customRuleRow()}</template>
</div>`;
}

function judgeStatusLine(judge: ScanPolicyView['judge']): string {
  if (judge.source === 'env') {
    return `${tag('healthy', 'env')} <span class="text-sm text-muted-foreground">endpoint set by environment (env wins)</span>`;
  }
  if (judge.source === 'panel' && judge.configured) {
    return `${tag('healthy', 'panel')} <span class="text-sm text-muted-foreground">configured in panel</span>`;
  }
  return `${tag('degraded', 'not configured')} <span class="text-sm text-muted-foreground">only needed when semantic scanning or an LLM judge rule is on: new skills then stay pending_review until it is set</span>`;
}

type JudgeCriterion = ScanPolicyShape['judge']['criteria'][number];

function criterionRow(c?: JudgeCriterion): string {
  const id = escapeHtml(c?.id ?? '');
  const name = escapeHtml(c?.name ?? '');
  const prompt = escapeHtml(c?.prompt ?? '');
  const severity = c?.severity ?? 'medium';
  const enabled = c ? c.enabled : true;

  return `<div data-criterion-row data-scan-row class="space-y-2 border border-border-strong p-3">
<div class="grid gap-2 sm:grid-cols-2">
<div><label class="${LABEL}">ID (lowercase slug)</label><input type="text" data-criterion-field="id" value="${id}" placeholder="exfiltration-check" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div><label class="${LABEL}">Name</label><input type="text" data-criterion-field="name" value="${name}" placeholder="Criterion name" class="${FIELD} text-xs"></div>
</div>
<div><label class="${LABEL}">Prompt</label><textarea data-criterion-field="prompt" rows="3" placeholder="Describe what should be escalated for review" class="${FIELD} text-xs">${prompt}</textarea></div>
<div class="flex flex-wrap items-end justify-between gap-3">
<div class="flex flex-wrap items-end gap-3">
<div><label class="${LABEL}">Severity</label><select data-criterion-field="severity" class="${FIELD} w-auto font-mono text-xs">${severityOptions(JUDGE_SEVERITIES, severity)}</select></div>
<label class="inline-flex items-center gap-1.5 pb-1.5 text-sm"><input type="checkbox" data-criterion-field="enabled"${enabled ? ' checked' : ''}><span>Enabled</span></label>
</div>
${btn('Remove', { variant: 'danger', attrs: 'data-remove-row' })}
</div>
</div>`;
}

function judgeSection(view: ScanPolicyView): string {
  const j = view.policy.judge;
  const baseUrl = escapeHtml(j.baseUrl ?? '');
  const model = escapeHtml(j.model ?? '');
  const timeoutMs = j.timeoutMs !== undefined ? escapeHtml(String(j.timeoutMs)) : '';
  const maxChars = j.maxChars !== undefined ? escapeHtml(String(j.maxChars)) : '';
  const sharedNote = view.judge.sharedBy && view.judge.sharedBy.length > 0
    ? '\n<p class="mt-1 text-xs text-muted-foreground">This connection is shared by skills, MCP manifests and Code Mode; each plane keeps its own criteria.</p>'
    : '';

  return `<div class="border-t border-border-strong pt-4 space-y-3">
<div>
<h3 class="${SUBHEAD}">LLM judge (escalate only)</h3>
<p class="mt-1 flex flex-wrap items-center gap-2">${judgeStatusLine(view.judge)}</p>
<p class="mt-1 text-xs text-muted-foreground">OpenAI-compatible endpoint and API key are also managed in <a href="/admin/guard/settings" class="text-primary hover:underline">Guard → Guard settings</a>.</p>${sharedNote}
<p class="mt-1 text-xs text-muted-foreground">The judge can make a skill suspicious but never clears one. A new or changed LLM rule applies only to new or changed skill content, not already-scanned skills.</p>
</div>
<label class="inline-flex items-center gap-2 text-sm"><input type="checkbox" id="scan-judge-enabled"${j.enabled ? ' checked' : ''}><span>Enable LLM judge</span></label>
<div class="grid gap-2 sm:grid-cols-2">
<div><label for="scan-judge-base-url" class="${LABEL}">OpenAI-compatible Base URL</label><input id="scan-judge-base-url" type="text" value="${baseUrl}" placeholder="https://api.openai.com/v1" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div><label for="scan-judge-model" class="${LABEL}">Model</label><input id="scan-judge-model" type="text" value="${model}" placeholder="Model identifier" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div><label for="scan-judge-timeout-ms" class="${LABEL}">Timeout (ms, optional)</label><input id="scan-judge-timeout-ms" type="number" value="${timeoutMs}" placeholder="15000" class="${FIELD} font-mono text-xs"></div>
<div><label for="scan-judge-max-chars" class="${LABEL}">Max chars (optional)</label><input id="scan-judge-max-chars" type="number" value="${maxChars}" placeholder="16000" class="${FIELD} font-mono text-xs"></div>
</div>
<div>
<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
<p class="${LABEL}">Criteria</p>
${btn(`${icon('plus')} Add criterion`, { variant: 'outline', attrs: 'id="scan-add-criterion"' })}
</div>
<div id="scan-criteria-list" class="space-y-3">${j.criteria.map((c) => criterionRow(c)).join('')}</div>
<template id="scan-criterion-tpl">${criterionRow()}</template>
</div>
</div>`;
}

type Exemption = ScanPolicyShape['exemptions'][number];

function exemptionRow(e?: Exemption): string {
  const path = escapeHtml(e?.path ?? '');
  const note = escapeHtml(e?.note ?? '');
  return `<div data-exemption-row data-scan-row class="grid gap-2 border border-border-strong p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-end">
<div><label class="${LABEL}">Skill path or prefix/*</label><input type="text" data-exemption-field="path" value="${path}" placeholder="team/skill or team/*" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div><label class="${LABEL}">Note (required)</label><input type="text" data-exemption-field="note" value="${note}" placeholder="Why this skill is exempt" class="${FIELD} text-xs"></div>
${btn('Remove', { variant: 'danger', attrs: 'data-remove-row' })}
</div>`;
}

function exemptionsSection(view: ScanPolicyView): string {
  const exemptedList = view.exemptedPaths.length === 0
    ? ''
    : `<div class="mt-3"><p class="${LABEL}">Exempted skills (last registry refresh)</p><ul class="space-y-1">${view.exemptedPaths.map((p) => `<li class="flex flex-wrap items-center gap-2 text-sm">${tag('degraded', 'exempt')}<code class="break-all font-mono text-xs">${escapeHtml(p)}</code></li>`).join('')}</ul></div>`;

  return `<div class="border-t border-border-strong pt-4">
<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
<div>
<h3 class="${SUBHEAD}">Exemptions</h3>
<p class="mt-0.5 text-xs text-muted-foreground">Exact skill path or <code class="font-mono text-primary">prefix/*</code>; applies only to operator-origin skills (never agent-authored). Exempt skills skip review and are served.</p>
</div>
${btn(`${icon('plus')} Add exemption`, { variant: 'outline', attrs: 'id="scan-add-exemption"' })}
</div>
<div id="scan-exemptions-list" class="space-y-2">${view.policy.exemptions.map((e) => exemptionRow(e)).join('')}</div>
<template id="scan-exemption-tpl">${exemptionRow()}</template>
${exemptedList}
</div>`;
}

function footerMeta(view: ScanPolicyView): string {
  if (view.updatedBy !== null && view.updatedAt !== null) {
    return `<p class="font-mono text-[11px] uppercase text-faint">Last changed by ${escapeHtml(view.updatedBy)} at ${escapeHtml(new Date(view.updatedAt).toISOString())}</p>`;
  }
  if (view.updatedBy !== null) {
    return `<p class="font-mono text-[11px] uppercase text-faint">Last changed by ${escapeHtml(view.updatedBy)}</p>`;
  }
  if (view.updatedAt !== null) {
    return `<p class="font-mono text-[11px] uppercase text-faint">Last changed at ${escapeHtml(new Date(view.updatedAt).toISOString())}</p>`;
  }
  return '';
}

export function renderSkillScanSection(view: ScanPolicyView | undefined, unavailable?: boolean): string {
  if (unavailable) {
    return panel({
      title: 'Skill scanning',
      cls: 'mt-4',
      body: '<p class="font-semibold text-destructive">Skill scanning policy unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read the skill-scan policy.</p>',
    });
  }
  if (!view) return '';

  const body = `<div id="skill-scan-editor" data-policy-version="${escapeHtml(String(view.policy.version))}" class="space-y-5">
${renderDockwatchAuthoringBanner('skill-scan')}
<p class="text-sm text-muted-foreground">The rules for scanning skills. Saved changes apply at the next catalog scan: press <strong>Rescan</strong> on the <a href="/admin/skills" class="text-primary hover:underline">Skills</a> page. Other replicas rescan on their own.</p>
${builtinsSection(view)}
${customRulesSection(view.policy.custom)}
${judgeSection(view)}
${exemptionsSection(view)}
<div class="space-y-2 border-t border-border-strong pt-3">
${footerMeta(view)}
<p id="scan-policy-msg" class="text-sm text-destructive empty:hidden" role="status" aria-live="polite"></p>
<ul id="scan-policy-errors" class="list-disc pl-5 text-xs text-destructive empty:hidden" role="alert"></ul>
<div class="flex flex-wrap items-center justify-between gap-2">
${btn('Save policy', { variant: 'primary', attrs: 'id="scan-policy-save"' })}
${btn('Reset to defaults', { variant: 'danger', attrs: 'id="scan-policy-reset"' })}
</div>
</div>
</div>
<script>${SKILL_SCAN_SCRIPT}</script>`;

  return panel({ title: 'Skill scanning', cls: 'mt-4', body });
}
