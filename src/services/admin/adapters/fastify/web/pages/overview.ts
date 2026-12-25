// Overview page (/admin/): port of the redesign's routes/index.tsx.
//
// Only real data is shown. The redesign's "Upstream health" panel (latency,
// up/down) has no backend, so that slot lists registered tools with their
// real call counts instead. The traffic sparkline is the 24 hourly buckets
// from ToolMetrics, labelled as such.

import { commandText } from '../../../../../policy/args/preview.js';
import { escapeHtml } from '../components.js';
import { clock, icon, kpi, linkBtn, pageHead, panel, panelLink, sparkline, tag } from '../ui.js';
import { skillsKpi, skillsPanel, type OverviewSkills } from './overview-skills.js';

export interface OverviewMetric {
  tool: string;
  total: number;
  allow: number;
  deny: number;
  buckets_24h?: ReadonlyArray<number>;
}

export interface OverviewAuditRow {
  ts: number | string;
  tool: string;
  decision: string;
  rule?: string;
  argv_len: number;
}

export interface OverviewPending {
  id: string;
  tool: string;
  argv: ReadonlyArray<string>;
  rule: string;
  level?: 'weak' | 'strong';
}

export interface OverviewInput {
  toolNames: ReadonlyArray<string>;
  metrics: ReadonlyArray<OverviewMetric>;
  recent: ReadonlyArray<OverviewAuditRow>;
  recentDenies: ReadonlyArray<{ ts: number | string; tool: string; rule?: string }>;
  /** null when the approval service is not wired or the list cannot be read. */
  pending: ReadonlyArray<OverviewPending> | null;
  /** Skills served and their 24h reads; null/absent when skills are not wired. */
  skills?: OverviewSkills | null;
}

const HOURS = 24;
const MAX_DENIES = 6;

function sumBuckets(metrics: ReadonlyArray<OverviewMetric>): number[] {
  return Array.from({ length: HOURS }, (_, i) =>
    metrics.reduce((acc, m) => acc + (m.buckets_24h?.[i] ?? 0), 0),
  );
}

function fmt(n: number): string {
  return n.toLocaleString('en');
}

function pendingKpi(pending: OverviewInput['pending']): string {
  if (pending === null) return kpi({ label: 'Pending approvals', value: '—', hint: 'not available' });
  const n = pending.length;
  return kpi({
    label: 'Pending approvals',
    value: n,
    tone: n ? 'warn' : undefined,
    hint: n ? 'waiting for operator' : 'queue clear',
  });
}

function kpis(input: OverviewInput, buckets: ReadonlyArray<number>): string {
  const allow = input.metrics.reduce((a, m) => a + m.allow, 0);
  const deny = input.metrics.reduce((a, m) => a + m.deny, 0);
  const decided = allow + deny;
  const rate = decided === 0 ? '—' : `${((deny / decided) * 100).toFixed(1)}%`;
  const calls24 = buckets.reduce((a, b) => a + b, 0);
  return `<div class="grid grid-cols-2 gap-3 lg:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1">
${kpi({ label: 'Calls · 24h', value: fmt(calls24), hint: `${input.toolNames.length} ${input.toolNames.length === 1 ? 'tool' : 'tools'} registered` })}
${kpi({ label: 'Allowed', value: fmt(allow), hint: 'since metrics start' })}
${kpi({ label: 'Deny rate', value: rate, tone: 'deny', hint: `${fmt(deny)} blocked or held` })}
${pendingKpi(input.pending)}
${skillsKpi(input.skills)}
</div>`;
}

function trafficRow(e: OverviewAuditRow): string {
  const op = e.rule ? e.rule : `${e.argv_len} arg${e.argv_len === 1 ? '' : 's'}`;
  return `<li class="-mx-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[3px] px-2.5 py-2.5 transition-colors hover:bg-secondary/60 sm:grid sm:grid-cols-[4.5rem_6rem_minmax(0,1fr)_auto]">
<span class="text-faint">${clock(e.ts)}</span>
<span class="truncate font-semibold text-foreground">${escapeHtml(e.tool)}</span>
<span class="min-w-0 flex-1 truncate text-muted-foreground">${escapeHtml(op)}</span>
<span class="ml-auto sm:ml-0">${tag(e.decision)}</span>
</li>`;
}

function trafficPanel(input: OverviewInput, buckets: ReadonlyArray<number>): string {
  const rows = input.recent.length
    ? `<ul class="mt-3 divide-y divide-border font-mono text-xs">${input.recent.map(trafficRow).join('')}</ul>`
    : '<p class="mt-3 text-sm text-muted-foreground">No calls recorded yet.</p>';
  return panel({
    title: 'Traffic · last 24h',
    action: panelLink('/admin/monitor', 'Open Audit'),
    body: `${sparkline(buckets, 'Calls per hour, last 24 hours')}${rows}`,
  });
}

function toolsPanel(input: OverviewInput): string {
  const byTool = new Map(input.metrics.map((m) => [m.tool, m]));
  const items = input.toolNames
    .map((name) => {
      const m = byTool.get(name);
      const dot = m && m.deny > 0 ? 'bg-warning' : 'bg-success';
      return `<li><a href="/admin/tools/${encodeURIComponent(name)}" class="-mx-2.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[3px] px-2.5 py-2 transition-colors hover:bg-secondary">
<span class="size-2 ${dot}" aria-hidden="true"></span>
<span class="truncate font-mono text-sm">${escapeHtml(name)}</span>
<span class="font-mono text-xs text-faint">${fmt(m?.total ?? 0)} ${m?.total === 1 ? 'call' : 'calls'}</span>
</a></li>`;
    })
    .join('');
  const body = items
    ? `<ul class="space-y-2">${items}</ul>`
    : '<p class="text-sm text-muted-foreground">No tools registered.</p>';
  return panel({ title: 'Registered tools', action: panelLink('/admin/tools', 'All tools'), body });
}

/** The page behind "Review" shows all of it. */
const shorten = (command: string): string => (command.length > 300 ? `${command.slice(0, 300)}…` : command);

function pendingItem(a: OverviewPending): string {
  const strong = a.level === 'strong' ? tag('pending', 'Security key') : '';
  return `<li class="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
<div class="min-w-0 flex-1">
<div class="flex flex-wrap items-center gap-2">${tag('pending', 'Needs approval')}${strong}<span class="text-xs text-faint">Rule: <code class="font-mono text-muted-foreground">${escapeHtml(a.rule)}</code></span></div>
<p class="mt-1.5 text-[15px] font-semibold text-foreground"><code class="font-mono text-sm">${escapeHtml(a.tool)}</code> is waiting for your approval</p>
<code class="mt-1 block break-all rounded-md bg-secondary/70 px-2.5 py-1 font-mono text-xs text-muted-foreground">${escapeHtml(shorten(commandText(a.rule, a.argv)))}</code>
</div>
<div class="shrink-0 self-end sm:self-auto">${linkBtn(`/admin/approvals?status=pending&id=${encodeURIComponent(a.id)}`, 'Review', 'primary')}</div>
</li>`;
}

function decisionPanel(input: OverviewInput): string {
  if (input.pending === null) {
    return '';
  }
  if (input.pending.length === 0) {
    return `<section class="sd-card mb-6 flex items-center gap-4 p-5">
<span aria-hidden="true" class="flex size-10 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">${icon('check', 'size-5')}</span>
<div><p class="text-[15px] font-semibold text-foreground">Nothing needs you right now</p><p class="mt-0.5 text-sm text-muted-foreground">Calls that need your approval are listed here. Reload the page to see new ones.</p></div>
</section>`;
  }
  return panel({
    title: 'Needs your attention',
    cls: 'mb-6',
    action: panelLink('/admin/approvals', 'All approvals'),
    body: `<ul class="divide-y divide-border">${input.pending.map(pendingItem).join('')}</ul>`,
  });
}

function deniesPanel(input: OverviewInput): string {
  const denies = input.recentDenies.slice(0, MAX_DENIES);
  const body = denies.length
    ? `<ul class="divide-y divide-border text-sm">${denies
        .map(
          (e) => `<li class="-mx-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[3px] px-2.5 py-2.5 transition-colors hover:bg-secondary/60 sm:grid sm:grid-cols-[4.5rem_minmax(0,1fr)_auto]">
<span class="font-mono text-xs text-faint">${clock(e.ts)}</span>
<span class="min-w-0 flex-1 truncate font-mono text-[13px] text-foreground">${escapeHtml(e.tool)}</span>
${tag('deny', e.rule ?? 'Blocked')}
</li>`,
        )
        .join('')}</ul>`
    : '<p class="text-sm text-muted-foreground">No blocked calls yet.</p>';
  return panel({ title: 'Recent blocks', action: panelLink('/admin/monitor', 'Open Audit'), body });
}

/** Says what this page knows: the queue. Which protections are on is for the Guard page to say. */
function heading(pending: OverviewInput['pending']): { title: string; subtitle: string } {
  const seeGuard = 'Open Guard to see which protections are on.';
  if (pending === null) return { title: 'Overview', subtitle: `The list of waiting approvals is not available. ${seeGuard}` };
  if (pending.length === 0) return { title: 'No approvals are waiting', subtitle: seeGuard };
  if (pending.length === 1) return { title: '1 call needs your approval', subtitle: 'It has not run. Review it below.' };
  return { title: `${pending.length} calls need your approval`, subtitle: 'They have not run. Review them below.' };
}

export function renderOverviewPage(input: OverviewInput): string {
  const buckets = sumBuckets(input.metrics);
  const { title, subtitle } = heading(input.pending);
  return `${pageHead(
    title,
    subtitle,
    `<div class="flex flex-wrap items-center gap-2">${linkBtn('/admin/dockwatch', `${icon('shieldAlert', 'size-4')}Guard`, 'outline')}${linkBtn('/admin/tools/new', `${icon('plus', 'size-4')}Add tool`)}</div>`,
  )}
${decisionPanel(input)}
${kpis(input, buckets)}
<div class="mt-6 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
${trafficPanel(input, buckets)}
${toolsPanel(input)}
</div>
<div class="mt-4 grid gap-4 lg:grid-cols-2">
${deniesPanel(input)}
${skillsPanel(input.skills)}
</div>`;
}
