// Dockwatch → Code Mode judge policy editor.
// Server-rendered HTML with <template> rows for client-side additions; all operator
// data is escaped via escapeHtml and never embedded into the inline <script>.

import { escapeHtml } from '../components.js';
import type { CodeModePolicyView } from '../types.js';
import { FIELD, btn, icon, panel } from '../ui.js';
import { CODEMODE_POLICY_SCRIPT } from './dockwatch-codemode-policy-script.js';
import { renderDockwatchAuthoringBanner } from './dockwatch-authoring-banner.js';

const MODES = ['off', 'observe', 'enforce'] as const;
const JUDGE_SEVERITIES = ['low', 'medium', 'high'] as const;

const SUBHEAD = 'font-mono text-xs uppercase tracking-wider text-foreground';
const LABEL = 'mb-1 block font-mono text-[11px] uppercase text-faint';

function selectOptions(values: readonly string[], selected: string): string {
  return values
    .map((v) => `<option value="${v}"${selected === v ? ' selected' : ''}>${v}</option>`)
    .join('');
}

function numAttr(name: string, value: number | undefined): string {
  return value !== undefined && Number.isFinite(value) ? ` ${name}="${escapeHtml(String(value))}"` : '';
}

function clearBtn(targetId: string, label: string): string {
  return btn('Clear', { variant: 'ghost', attrs: `data-clear-field="${escapeHtml(targetId)}" aria-label="Clear ${escapeHtml(label)}"` });
}

type JudgeCriterion = NonNullable<CodeModePolicyView['policy']['criteria']>[number];

function criterionRow(c: JudgeCriterion | undefined, limits: CodeModePolicyView['limits']): string {
  const id = escapeHtml(c?.id ?? '');
  const name = escapeHtml(c?.name ?? '');
  const prompt = escapeHtml(c?.prompt ?? '');
  const severity = c?.severity ?? 'medium';
  const enabled = c ? c.enabled : true;
  const maxPrompt = numAttr('maxlength', limits['maxPrompt']);

  return `<div data-cm-criterion-row data-cm-row class="space-y-2 border border-border-strong p-3">
<div class="grid gap-2 sm:grid-cols-2">
<div><label class="${LABEL}">ID (lowercase slug)</label><input type="text" data-criterion-field="id" value="${id}" maxlength="80" placeholder="exfiltration-check" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs"></div>
<div><label class="${LABEL}">Name</label><input type="text" data-criterion-field="name" value="${name}" maxlength="120" placeholder="Criterion name" class="${FIELD} text-xs"></div>
</div>
<div><label class="${LABEL}">Prompt</label><textarea data-criterion-field="prompt" rows="3"${maxPrompt} placeholder="Describe what should be escalated for review" class="${FIELD} text-xs">${prompt}</textarea></div>
<div class="flex flex-wrap items-end justify-between gap-3">
<div class="flex flex-wrap items-end gap-3">
<div><label class="${LABEL}">Severity</label><select data-criterion-field="severity" class="${FIELD} w-auto font-mono text-xs">${selectOptions(JUDGE_SEVERITIES, severity)}</select></div>
<label class="inline-flex items-center gap-1.5 pb-1.5 text-sm"><input type="checkbox" data-criterion-field="enabled"${enabled ? ' checked' : ''}><span>Enabled</span></label>
</div>
${btn('Remove', { variant: 'danger', attrs: 'data-remove-row' })}
</div>
</div>`;
}

function footerMeta(view: CodeModePolicyView): string {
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

export function renderCodeModePolicySection(view: CodeModePolicyView | undefined, unavailable?: boolean): string {
  if (unavailable) {
    return panel({
      title: 'Code Mode judge',
      cls: 'mt-4',
      body: '<p class="font-semibold text-destructive">Code Mode judge policy unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read the Code Mode judge policy.</p>',
    });
  }
  if (!view) return '';

  const p = view.policy;
  const mode = p.mode ?? '';
  const model = escapeHtml(p.model ?? '');
  const scriptPrompt = escapeHtml(p.scriptPrompt ?? '');
  const tracePrompt = escapeHtml(p.tracePrompt ?? '');
  const timeoutMs = p.timeoutMs !== undefined ? escapeHtml(String(p.timeoutMs)) : '';
  const maxScriptChars = p.maxScriptChars !== undefined ? escapeHtml(String(p.maxScriptChars)) : '';
  const maxStaticCalls = p.maxStaticCalls !== undefined ? escapeHtml(String(p.maxStaticCalls)) : '';
  const criteria = p.criteria ?? [];
  const maxPrompt = numAttr('maxlength', view.limits['maxPrompt']);
  const maxCriteriaAttr = numAttr('data-max-criteria', view.limits['maxCriteria']);

  const body = `<div id="codemode-policy-editor" data-policy-version="${escapeHtml(String(p.version))}" class="space-y-5">
${renderDockwatchAuthoringBanner('codemode-judge')}
<p class="text-sm text-muted-foreground">Optional runtime overrides for the Code Mode script gate and local trace review. Leave any field blank (or click Clear) to inherit the default or environment setting.</p>

<div class="grid gap-3 sm:grid-cols-2">
<div>
<label for="cm-mode" class="${LABEL}">Mode</label>
<div class="mb-2 inline-flex border border-border-strong bg-background" role="group" aria-label="Quick Code Mode judge switch">
${MODES.map((m) => {
  const active = mode === m;
  const cls = active
    ? m === 'enforce'
      ? 'bg-destructive px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-destructive-foreground'
      : m === 'observe'
        ? 'bg-warning px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-primary-foreground'
        : 'bg-secondary px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-foreground'
    : 'px-2.5 py-1 font-mono text-[11px] uppercase text-muted-foreground hover:bg-secondary hover:text-foreground';
  return `<button type="button" data-cm-mode-pill="${m}" class="${cls}">${m.toUpperCase()}</button>`;
}).join('')}
</div>
<select id="cm-mode" class="${FIELD} w-auto font-mono text-xs">
<option value=""${mode === '' ? ' selected' : ''}>Unset (environment default)</option>
${selectOptions(MODES, mode)}
</select>
<ul class="mt-1.5 space-y-1 text-xs text-muted-foreground">
<li><code class="font-mono text-primary">off</code> — judge disabled.</li>
<li><code class="font-mono text-primary">observe</code> — count verdicts in the metrics without holding scripts.</li>
<li><code class="font-mono text-primary">enforce</code> — hold escalated scripts for human approval.</li>
<li><span class="font-mono">unset</span> = environment default.</li>
</ul>
</div>
<div>
<div class="flex items-center justify-between gap-2"><label for="cm-model" class="${LABEL}">Model for Code Mode</label>${clearBtn('cm-model', 'model for Code Mode')}</div>
<input id="cm-model" type="text" value="${model}" maxlength="120" placeholder="Inherit default model" autocomplete="off" spellcheck="false" class="${FIELD} font-mono text-xs">
<p class="mt-1 text-xs text-muted-foreground">Used instead of the shared judge model for Code Mode scripts and traces. Skills and MCP manifests keep the shared model. OpenAI-compatible Base URL and API key are managed in <a href="/admin/guard/settings#llm-judge-connection" class="text-primary hover:underline">Guard → Guard settings</a>.</p>
</div>
</div>

<div class="border-t border-border-strong pt-4 space-y-3">
<div>
<h3 class="${SUBHEAD}">Prompts</h3>
<p class="mt-0.5 text-xs text-muted-foreground">These fields supply criteria text appended to a fixed system scaffold; the required output format is fixed and cannot be overridden.</p>
</div>
<div>
<div class="flex items-center justify-between gap-2"><label for="cm-script-prompt" class="${LABEL}">Script prompt (optional)</label>${clearBtn('cm-script-prompt', 'script prompt')}</div>
<textarea id="cm-script-prompt" rows="3"${maxPrompt} placeholder="Inherit default script review criteria" class="${FIELD} text-xs">${scriptPrompt}</textarea>
</div>
<div>
<div class="flex items-center justify-between gap-2"><label for="cm-trace-prompt" class="${LABEL}">Trace prompt (optional)</label>${clearBtn('cm-trace-prompt', 'trace prompt')}</div>
<textarea id="cm-trace-prompt" rows="3"${maxPrompt} placeholder="Inherit default trace review criteria" class="${FIELD} text-xs">${tracePrompt}</textarea>
</div>
</div>

<div class="border-t border-border-strong pt-4">
<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
<div>
<h3 class="${SUBHEAD}">Criteria</h3>
<p class="mt-0.5 text-xs text-muted-foreground">Optional structured escalation criteria. Remove all rows to inherit defaults.</p>
</div>
${btn(`${icon('plus')} Add criterion`, { variant: 'outline', attrs: 'id="cm-add-criterion"' })}
</div>
<div id="cm-criteria-list"${maxCriteriaAttr} class="space-y-3">${criteria.map((c) => criterionRow(c, view.limits)).join('')}</div>
<template id="cm-criterion-tpl">${criterionRow(undefined, view.limits)}</template>
</div>

<div class="border-t border-border-strong pt-4 space-y-3">
<h3 class="${SUBHEAD}">Execution limits</h3>
<div class="grid gap-3 sm:grid-cols-3">
<div>
<div class="flex items-center justify-between gap-2"><label for="cm-timeout-ms" class="${LABEL}">Timeout (ms)</label>${clearBtn('cm-timeout-ms', 'timeout')}</div>
<input id="cm-timeout-ms" type="number"${numAttr('min', view.limits['minTimeoutMs'])}${numAttr('max', view.limits['maxTimeoutMs'])} value="${timeoutMs}" placeholder="Inherit default" class="${FIELD} font-mono text-xs">
</div>
<div>
<div class="flex items-center justify-between gap-2"><label for="cm-max-script-chars" class="${LABEL}">Max script chars</label>${clearBtn('cm-max-script-chars', 'max script chars')}</div>
<input id="cm-max-script-chars" type="number"${numAttr('min', view.limits['minScriptChars'])}${numAttr('max', view.limits['maxScriptChars'])} value="${maxScriptChars}" placeholder="Inherit default" class="${FIELD} font-mono text-xs">
</div>
<div>
<div class="flex items-center justify-between gap-2"><label for="cm-max-static-calls" class="${LABEL}">Max static calls</label>${clearBtn('cm-max-static-calls', 'max static calls')}</div>
<input id="cm-max-static-calls" type="number" min="1"${numAttr('max', view.limits['maxStaticCalls'])} value="${maxStaticCalls}" placeholder="Inherit default" class="${FIELD} font-mono text-xs">
</div>
</div>
</div>

<div class="space-y-2 border-t border-border-strong pt-3">
${footerMeta(view)}
<p id="cm-policy-msg" class="text-sm text-destructive empty:hidden" role="status" aria-live="polite"></p>
<ul id="cm-policy-errors" class="list-disc pl-5 text-xs text-destructive empty:hidden" role="alert"></ul>
<div class="flex flex-wrap items-center justify-between gap-2">
${btn('Save policy', { variant: 'primary', attrs: 'id="cm-policy-save"' })}
${btn('Restore defaults', { variant: 'danger', attrs: 'id="cm-policy-reset"' })}
</div>
</div>
</div>
<script>${CODEMODE_POLICY_SCRIPT}</script>`;

  return panel({ title: 'Code Mode judge', cls: 'mt-4', body });
}
