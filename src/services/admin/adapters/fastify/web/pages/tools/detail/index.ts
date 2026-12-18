// Tool detail page — interactive Alpine.js policy editor.
//
// Renders the inner <main> body for /admin/tools/:name. Caller wraps with
// HEAD/NAV/FOOT. All server-side interpolation goes through escapeHtml; no
// user-controlled data is ever embedded into JS expressions or x-data
// attributes — the Alpine component is bootstrapped from a JSON blob in a
// data-* attribute and read via $el.dataset.policy.
//
// The Alpine component body lives in tool-detail-assets.ts to
// keep this file focused on HTML composition.

import { escapeHtml } from '../../../components.js';
import { FIELD, btnCls, clock, icon, kpi, panel, sparkline, tag } from '../../../ui.js';
import { TOOL_DETAIL_ALPINE } from './assets.js';

export interface ToolDetailViewInput {
  tool: string;
  /** What the tool does, from its config `description` (escaped on render). */
  description?: string;
  view: {
    tool: string;
    file_policy: unknown;
    override: unknown;
    effective: unknown;
    profile_overrides?: string[];
  };
  /** All profile names, the selected scope (null = all profiles) and its override. */
  profiles?: string[];
  profile?: string | null;
  profile_override?: unknown;
  metric: {
    total: number;
    allow: number;
    deny: number;
    rule_denies: Record<string, number>;
    buckets_1h: number[];
  } | null;
  recent: Array<{
    ts: number;
    tool: string;
    decision: 'allow' | 'deny' | 'approval';
    rule?: string;
    argv_len?: number;
  }>;
}

const LBL = 'mb-1 block font-mono text-[11px] uppercase tracking-wider text-faint';
const GROUP = 'mb-4';
const WRAP = 'flex flex-wrap items-center gap-1 border border-input bg-background p-1';
const CHIP = 'inline-flex items-center gap-1 border border-border-strong bg-secondary px-1.5 py-0.5 font-mono text-xs';
const CHIP_X = 'px-0.5 text-muted-foreground hover:text-destructive';
const WRAP_INPUT = 'min-w-24 flex-1 border-0 bg-transparent p-1 text-sm focus-visible:outline-none';
const TOGGLE = 'inline-flex items-center gap-1 text-xs text-muted-foreground';
const PRE = 'overflow-x-auto whitespace-pre border border-border bg-secondary p-3 font-mono text-xs';
const GROUP_ROW = 'mb-1.5 flex items-start gap-2';

function sourceTag(source: string): string {
  if (source === 'none') return tag('pending', source);
  return source.includes('override') && !source.startsWith('inherited') ? tag('approval', source) : tag('file', source);
}

function renderStatusStrip(view: ToolDetailViewInput): string {
  const v = view.view;
  const scoped = view.profile ?? null;
  const source = scoped
    ? (view.profile_override ? 'profile override' : (v.override ? 'inherited: all-profiles override' : (v.file_policy ? 'inherited: file policy' : 'none')))
    : (v.override ? 'override' : (v.file_policy ? 'file' : 'none'));
  const auditHref = `/admin/monitor?tool=${encodeURIComponent(view.tool)}`;
  const description = view.description?.trim();
  return `<a href="/admin/tools" class="mb-3 inline-flex items-center gap-1 font-mono text-xs uppercase text-muted-foreground hover:text-foreground">${icon('chevronLeft')}Tools</a>
<div class="mb-6 flex flex-wrap items-end justify-between gap-3">
  <div class="min-w-0">
    <h1 class="break-all font-mono text-2xl font-bold tracking-tight sm:text-3xl">${escapeHtml(view.tool)}</h1>
    ${description ? `<p data-tool-description class="mt-2 max-w-3xl whitespace-pre-line break-words text-sm text-muted-foreground">${escapeHtml(description)}</p>` : ''}
    <p class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">source ${sourceTag(source)}</p>
  </div>
  <a href="${escapeHtml(auditHref)}" class="${btnCls('outline')}">${icon('activity')}Audit log</a>
</div>`;
}

function scopeChip(label: string, href: string, active: boolean, marker: boolean): string {
  const cls = active
    ? 'border-primary bg-primary/10 text-foreground'
    : 'border-border-strong text-muted-foreground hover:bg-secondary';
  const dot = marker ? ' <span class="ml-1 inline-block size-1.5 rounded-full bg-primary" title="has its own override"></span>' : '';
  return `<a href="${escapeHtml(href)}" class="inline-flex items-center border px-2.5 py-1 font-mono text-xs ${cls}">${escapeHtml(label)}${dot}</a>`;
}

function scopeHint(view: ToolDetailViewInput): string {
  if (!view.profile) {
    return 'This is the default for every profile that has no override of its own. Order of precedence: profile override, then this default, then the file policy.';
  }
  const name = `<strong>${escapeHtml(view.profile)}</strong>`;
  return view.profile_override
    ? `Profile ${name} has its own policy. Only callers on this profile are affected.`
    : `Profile ${name} has no policy of its own and inherits the ${view.view.override ? 'all-profiles override' : 'file policy'}. Save to give it its own.`;
}

function renderScopeSelector(view: ToolDetailViewInput): string {
  const profiles = view.profiles ?? [];
  const withOverride = new Set(view.view.profile_overrides ?? []);
  const base = `/admin/tools/${encodeURIComponent(view.tool)}`;
  const chips = [scopeChip('All profiles', base, !view.profile, !!view.view.override)]
    .concat(profiles.map((p) => scopeChip(p, `${base}?profile=${encodeURIComponent(p)}`, view.profile === p, withOverride.has(p))))
    .join('');
  const body = `<div class="flex flex-wrap gap-2">${chips}</div>
<p class="mt-2 text-xs text-muted-foreground">${scopeHint(view)} <a href="/admin/config" class="text-primary hover:underline">Manage profiles</a></p>`;
  return `<div class="mb-4">${panel({ title: 'Edit policy for', body })}</div>`;
}

function renderMetricsStrip(view: ToolDetailViewInput): string {
  const m = view.metric;
  const total = m?.total ?? 0;
  const deny = m?.deny ?? 0;
  const denyRate = m && m.total > 0 ? `${((m.deny / m.total) * 100).toFixed(1)}%` : '—';
  const buckets = m?.buckets_1h ?? [];
  const trend = `<div class="sd-card border-t-2 border-t-primary p-3.5">
<div class="font-mono text-[11px] uppercase tracking-wider text-faint">24h</div>
<div class="mt-2">${sparkline(buckets, '24h calls')}</div>
</div>`;
  const cells = [
    kpi({ label: 'Total', value: total }),
    kpi({ label: 'Allow', value: m?.allow ?? 0 }),
    kpi({ label: 'Deny', value: deny, tone: deny > 0 ? 'deny' : undefined }),
    kpi({ label: 'Deny rate', value: denyRate }),
    trend,
  ].join('');
  return `<div class="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">${cells}</div>`;
}

function chip(inner: string): string {
  return `<span class="${CHIP}">${inner}</span>`;
}

function removeBtn(click: string, title = 'remove', text = '×'): string {
  return `<button type="button" class="${CHIP_X}" @click="${click}" title="${title}">${text}</button>`;
}

function field(label: string, control: string): string {
  return `<div class="${GROUP}"><span class="${LBL}">${escapeHtml(label)}</span>${control}</div>`;
}

function tagInputFor(name: string, label: string, placeholder: string): string {
  const key = `in_${name}`;
  return field(label, `<div class="${WRAP}">
    <template x-for="(t, i) in policy.${name}" :key="i">
      ${chip(`<span x-text="t"></span>${removeBtn(`removeTag('${name}', i)`)}`)}
    </template>
    <input type="text" class="${WRAP_INPUT}" placeholder="${escapeHtml(placeholder)}" x-model="inputs.${key}" @keydown="handleTagKey($event, '${name}', '${key}')" />
  </div>`);
}

function regexTagInputFor(name: string, label: string): string {
  const key = `in_${name}`;
  const mark = `<span :class="isValidRegex(t) ? 'text-success' : 'text-destructive'" x-text="isValidRegex(t) ? '✓' : '✗'"></span>`;
  return field(label, `<div class="${WRAP}">
    <template x-for="(t, i) in policy.${name}" :key="i">
      ${chip(`<span x-text="t"></span>${mark}${removeBtn(`removeTag('${name}', i)`)}`)}
    </template>
    <input type="text" class="${WRAP_INPUT}" placeholder="regex pattern" x-model="inputs.${key}" @keydown="handleTagKey($event, '${name}', '${key}')" />
  </div>`);
}

function approvalToggle(model: string): string {
  return `<label class="${TOGGLE}"><input type="checkbox" class="accent-primary" x-model="${model}" /> approval</label>`;
}

function denySubcommandsField(): string {
  const key = 'in_deny_sc';
  return field('deny_subcommands (toggle approval per-entry)', `<div class="${WRAP}">
    <template x-for="(e, i) in policy.deny_sc_entries" :key="i">
      ${chip(`<span x-text="e.value"></span>${approvalToggle('e.approval')}${removeBtn('removeDenyEntry(i)')}`)}
    </template>
    <input type="text" class="${WRAP_INPUT}" placeholder="subcommand name" x-model="inputs.${key}" @keydown="handleDenyEntryKey($event, '${key}')" />
  </div>`);
}

function groupButton(click: string, title: string, text: string): string {
  return `<button type="button" class="${btnCls('ghost')}" @click="${click}" title="${title}">${text}</button>`;
}

function pathGroupField(name: string, label: string): string {
  return field(label, `<template x-for="(grp, gi) in policy.${name}" :key="gi">
    <div class="${GROUP_ROW}">
      <div class="${WRAP} min-w-0 flex-1">
        <template x-for="(t, ti) in grp" :key="ti">
          ${chip(`<span x-text="t"></span>${removeBtn(`removeGroupTag('${name}', gi, ti)`)}`)}
        </template>
        <input type="text" class="${WRAP_INPUT}" placeholder="segment" x-model="inputs['${name}_g_' + gi]" @keydown="handleGroupTagKey($event, '${name}', gi, '${name}_g_' + gi)" />
      </div>
      ${groupButton(`removeGroup('${name}', gi)`, 'remove group', '× group')}
    </div>
  </template>
  <button type="button" class="${btnCls('outline')}" @click="addGroup('${name}')">+ add group</button>`);
}

function denyPathsField(): string {
  return field('deny_subcommand_paths (toggle approval per-row)', `<template x-for="(e, gi) in policy.deny_sp_entries" :key="gi">
    <div class="${GROUP_ROW}">
      <div class="${WRAP} min-w-0 flex-1">
        <template x-for="(t, ti) in e.path" :key="ti">
          ${chip(`<span x-text="t"></span>${removeBtn('removeDenyPathTag(gi, ti)')}`)}
        </template>
        <input type="text" class="${WRAP_INPUT}" placeholder="segment" x-model="inputs['deny_sp_g_' + gi]" @keydown="handleDenyPathTagKey($event, gi, 'deny_sp_g_' + gi)" />
      </div>
      ${approvalToggle('e.approval')}
      ${groupButton('removeDenyPath(gi)', 'remove row', '× row')}
    </div>
  </template>
  <button type="button" class="${btnCls('outline')}" @click="addDenyPath()">+ add path</button>`);
}

function renderActionBar(): string {
  return `<div class="sticky bottom-0 mt-4 flex flex-wrap items-center gap-2 border-t border-border bg-background py-3">
  <button type="button" class="${btnCls('primary')}" @click="applyOverride()" x-text="scopeProfile ? 'save for ' + scopeProfile : 'save for all profiles'"></button>
  <button type="button" class="${btnCls('outline')}" @click="clearOverride()" x-text="scopeProfile ? 'remove (inherit)' : 'reset to file policy'"></button>
  <button type="button" class="${btnCls('outline')}" @click="exportJson()">${icon('download')}export JSON</button>
  <label class="${btnCls('outline')} cursor-pointer">import JSON <input type="file" accept=".json,application/json" class="hidden" @change="importJson($event)" /></label>
  <span class="text-xs" :class="msgError ? 'text-destructive' : 'text-success'" x-text="msg"></span>
</div>`;
}

function renderEditorColumn(): string {
  const body = `${tagInputFor('allow_subcommands', 'allow_subcommands', 'subcommand name')}
${denySubcommandsField()}
${pathGroupField('allow_subcommand_paths', 'allow_subcommand_paths')}
${denyPathsField()}
${tagInputFor('deny_args', 'deny_args (substring deny on any argv element)', 'substring')}
${regexTagInputFor('deny_args_regex', 'deny_args_regex (per-element regex)')}
${regexTagInputFor('deny_argv_regex', 'deny_argv_regex (against joined argv)')}
${tagInputFor('require_args', 'require_args', '--flag or --flag=')}
${pathGroupField('require_any_of', 'require_any_of (OR-groups)')}
${field('max_args', `<input type="number" min="1" max="10000" class="${FIELD} w-32" x-model.number="policy.max_args" />`)}
<div class="${GROUP}"><label class="${TOGGLE}"><input type="checkbox" class="accent-primary" x-model="policy.audit" /> audit (log accepted invocations)</label></div>
${renderActionBar()}`;
  return panel({ title: 'Policy', body });
}

function renderPreviewColumn(): string {
  const action = `<label class="${TOGGLE} normal-case"><input type="checkbox" class="accent-primary" x-model="showDiff" /> diff vs inherited</label>`;
  const body = `<pre class="${PRE}" x-text="jsonPreview"></pre>
<div x-show="showDiff" x-cloak class="mt-2 grid grid-cols-1 gap-2 xl:grid-cols-2">
  <div><span class="${LBL}">inherited policy</span><pre class="${PRE}" x-text="filePolicyJson"></pre></div>
  <div><span class="${LBL}">editor (current)</span><pre class="${PRE}" x-text="jsonPreview"></pre></div>
</div>`;
  return panel({ title: 'JSON preview', action, body });
}

function renderDryRunSection(): string {
  const decisionCls = `dryResult && dryResult.decision === 'allow' ? 'border-success text-success' : (dryResult && dryResult.decision === 'deny' ? 'border-destructive text-destructive' : 'border-warning text-warning')`;
  const body = `<div class="flex items-start gap-2">
  <input type="text" class="${FIELD} flex-1 font-mono" x-model="dryArgv" placeholder='git commit -m foo  OR  ["get","pods","-n","sentinel"]' />
  <button type="button" class="${btnCls('outline')}" @click="runDryRun()">evaluate</button>
</div>
<div x-show="dryError" x-cloak class="mt-2 text-xs text-destructive" x-text="dryError"></div>
<div x-show="dryResult" x-cloak class="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
  <span class="inline-flex border px-1.5 py-px font-mono text-[11px] uppercase" :class="${decisionCls}" x-text="dryResult && (dryResult.decision || 'allow')"></span>
  <span x-show="dryResult && dryResult.rule">rule: <code x-text="dryResult && dryResult.rule"></code></span>
  <span x-show="dryResult && dryResult.matched">matched: <code x-text="dryResult && dryResult.matched"></code></span>
  <span x-show="dryResult && dryResult.message">· <span x-text="dryResult && dryResult.message"></span></span>
</div>`;
  return `<div class="mt-4">${panel({ title: 'Dry-run argv', body })}</div>`;
}

function activityRow(e: ToolDetailViewInput['recent'][number]): string {
  const ts = Number.isFinite(e.ts) ? clock(e.ts) : '—';
  return `<tr class="border-b border-border"><td class="px-3 py-2 text-faint">${ts}</td><td class="px-3 py-2">${escapeHtml(String(e.argv_len ?? ''))}</td><td class="px-3 py-2">${tag(e.decision)}</td><td class="px-3 py-2">${escapeHtml(e.rule ?? '')}</td></tr>`;
}

function renderRecentActivity(view: ToolDetailViewInput): string {
  const body = view.recent.length === 0
    ? '<p class="text-sm text-muted-foreground">No activity.</p>'
    : `<div class="overflow-x-auto"><table class="w-full font-mono text-xs">
<thead class="text-left uppercase text-faint"><tr class="border-b border-border-strong"><th class="px-3 py-2 font-normal">ts</th><th class="px-3 py-2 font-normal">argc</th><th class="px-3 py-2 font-normal">decision</th><th class="px-3 py-2 font-normal">rule</th></tr></thead>
<tbody>${view.recent.slice(0, 50).map(activityRow).join('')}</tbody></table></div>`;
  return `<div class="mt-4">${panel({ title: `Recent activity (${view.recent.length})`, body })}</div>`;
}

export function renderToolDetail(view: ToolDetailViewInput): string {
  // Bootstrap data: serialize once on the server, embed as data-* attributes.
  // x-data uses a constant reference; user data never reaches a JS expression.
  const activePolicyJson = view.profile
    ? JSON.stringify(view.profile_override ?? view.view.effective ?? {})
    : (view.view.override ? JSON.stringify(view.view.override) : JSON.stringify(view.view.effective ?? {}));
  // Baseline for the diff: what this scope would inherit if it had no override.
  const filePolicyJson = JSON.stringify((view.profile ? view.view.effective : view.view.file_policy) ?? null);

  return `<style>[x-cloak] { display: none !important; }</style>
${renderStatusStrip(view)}
${renderScopeSelector(view)}
${renderMetricsStrip(view)}

<div x-data="policyEditor"
     data-tool="${escapeHtml(view.tool)}"
     data-profile="${escapeHtml(view.profile ?? '')}"
     data-policy="${escapeHtml(activePolicyJson)}"
     data-file-policy="${escapeHtml(filePolicyJson)}">
  <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
    ${renderEditorColumn()}
    ${renderPreviewColumn()}
  </div>
  ${renderDryRunSection()}
</div>

${renderRecentActivity(view)}

<script>${TOOL_DETAIL_ALPINE}</script>`;
}
