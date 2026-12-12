// Overview page (/admin/): port of the redesign's routes/index.tsx.
//
// Only real data is shown. The redesign's "Upstream health" panel (latency,
// up/down) has no backend, so that slot lists registered tools with their
// real call counts instead. The traffic sparkline is the 24 hourly buckets
// from ToolMetrics, labelled as such.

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
  consent_method?: string | null;
}

export interface OverviewInput {
  toolNames: ReadonlyArray<string>;
  metrics: ReadonlyArray<OverviewMetric>;
  recent: ReadonlyArray<OverviewAuditRow>;
  recentDenies: ReadonlyArray<{ ts: number | string; tool: string; rule?: string }>;
  /** null when the approval service is not wired. */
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
  if (pending === null) return kpi({ label: 'Pending approvals', value: '—', hint: 'approvals not enabled' });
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
  return `<div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
${kpi({ label: 'Calls · 24h', value: fmt(calls24), hint: `${input.toolNames.length} tools registered` })}
${kpi({ label: 'Allowed', value: fmt(allow), hint: 'since metrics start' })}
${kpi({ label: 'Deny rate', value: rate, tone: 'deny', hint: `${fmt(deny)} blocked` })}
${pendingKpi(input.pending)}
${skillsKpi(input.skills)}
</div>`;
}

function trafficRow(e: OverviewAuditRow): string {
  const op = e.rule ? e.rule : `${e.argv_len} arg${e.argv_len === 1 ? '' : 's'}`;
  return `<li class="grid grid-cols-[4.5rem_6rem_minmax(0,1fr)_auto] items-center gap-2 py-1.5">
<span class="text-faint">${clock(e.ts)}</span>
<span class="truncate">${escapeHtml(e.tool)}</span>
<span class="truncate text-muted-foreground">${escapeHtml(op)}</span>
${tag(e.decision)}
</li>`;
}

function trafficPanel(input: OverviewInput, buckets: ReadonlyArray<number>): string {
  const rows = input.recent.length
    ? `<ul class="mt-3 divide-y divide-border font-mono text-xs">${input.recent.map(trafficRow).join('')}</ul>`
    : '<p class="mt-3 text-sm text-muted-foreground">No calls recorded yet.</p>';
  return panel({
    title: 'Traffic · last 24h',
    action: panelLink('/admin/monitor', 'Open monitor'),
    body: `${sparkline(buckets, 'Calls per hour, last 24 hours')}${rows}`,
  });
}

function toolsPanel(input: OverviewInput): string {
  const byTool = new Map(input.metrics.map((m) => [m.tool, m]));
  const items = input.toolNames
    .map((name) => {
      const m = byTool.get(name);
      const dot = m && m.deny > 0 ? 'bg-warning' : 'bg-success';
      return `<li><a href="/admin/tools/${encodeURIComponent(name)}" class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-1 py-1 hover:bg-secondary">
<span class="size-2 ${dot}" aria-hidden="true"></span>
<span class="truncate font-mono text-sm">${escapeHtml(name)}</span>
<span class="font-mono text-xs text-faint">${fmt(m?.total ?? 0)} calls</span>
</a></li>`;
    })
    .join('');
  const body = items
    ? `<ul class="space-y-2">${items}</ul>`
    : '<p class="text-sm text-muted-foreground">No tools registered.</p>';
  return panel({ title: 'Registered tools', action: panelLink('/admin/tools', 'All tools'), body });
}

function pendingItem(a: OverviewPending): string {
  const strong = a.consent_method ? tag('pending', 'strong consent') : '';
  return `<li class="border border-border p-2.5">
<div class="flex items-center justify-between gap-2"><span class="font-mono text-sm">${escapeHtml(a.tool)} <span class="text-faint">· ${escapeHtml(a.rule)}</span></span>${strong}</div>
<code class="mt-1 block break-all text-xs text-muted-foreground">${escapeHtml(a.argv.join(' '))}</code>
<a href="/admin/approvals?status=pending&id=${encodeURIComponent(a.id)}" class="mt-2 inline-flex items-center gap-1 font-mono text-[11px] uppercase text-primary">Review ${icon('arrowRight', 'size-3')}</a>
</li>`;
}

function decisionPanel(input: OverviewInput): string {
  let body: string;
  if (input.pending === null) {
    body = '<p class="text-sm text-muted-foreground">Approvals are not enabled on this gateway.</p>';
  } else if (input.pending.length === 0) {
    body = '<p class="text-sm text-muted-foreground">Nothing waiting. Agents are running within policy.</p>';
  } else {
    body = `<ul class="space-y-2">${input.pending.map(pendingItem).join('')}</ul>`;
  }
  return panel({ title: 'Needs your decision', action: panelLink('/admin/approvals', 'All approvals'), body });
}

function deniesPanel(input: OverviewInput): string {
  const denies = input.recentDenies.slice(0, MAX_DENIES);
  const body = denies.length
    ? `<ul class="divide-y divide-border font-mono text-xs">${denies
        .map(
          (e) => `<li class="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] gap-2 py-1.5">
<span class="text-faint">${clock(e.ts)}</span>
<span class="truncate">${escapeHtml(e.tool)}</span>
<span class="text-destructive">${escapeHtml(e.rule ?? 'deny')}</span>
</li>`,
        )
        .join('')}</ul>`
    : '<p class="text-sm text-muted-foreground">No denies yet.</p>';
  return panel({ title: 'Recent denies', body });
}

export function renderOverviewPage(input: OverviewInput): string {
  const buckets = sumBuckets(input.metrics);
  return `${pageHead(
    'Gateway overview',
    'Every MCP call your agents make passes through here.',
    linkBtn('/admin/tools/new', `${icon('plus')}Add tool`),
  )}
${kpis(input, buckets)}
<div class="mt-6 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
${trafficPanel(input, buckets)}
${toolsPanel(input)}
</div>
<div class="mt-4 grid gap-4 lg:grid-cols-2">
${decisionPanel(input)}
${deniesPanel(input)}
</div>
<div class="mt-4">
${skillsPanel(input.skills)}
</div>`;
}
