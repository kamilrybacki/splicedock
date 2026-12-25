// Monitor page (/admin/monitor): port of the redesign's routes/monitor.tsx.
// Replaces the old Audit and Metrics pages.
//
// Only real data is shown. The redesign's latency KPI/sparkline and the
// Operation / Profile / ms columns have no backend (audit entries carry only
// ts, tool, decision, rule, argv_len), so they are omitted. Metrics supply the
// "since metrics start" figures (deny rules, per-tool totals) and the 24 hourly
// buckets for the traffic sparkline.
//
// Behaviour carried over from the old audit page: tool / decision / rule
// filters, row expand, live SSE stream (/api/v1/audit/stream), reload of the
// latest 100 entries with dedup.
//
// Security: every dynamic value is HTML-escaped server-side. Filtering reads
// from data-* attributes via $el.dataset, so no user data reaches Alpine
// expressions. SSE rows are built with DOM APIs and .textContent only.

import { escapeHtml } from '../components.js';
import type { AuditEntry } from '../../../../../audit/base.js';
import { FIELD, btn, clock, icon, kpi, pageHead, panel, panelLink, sparkline, tag } from '../ui.js';

export interface MonitorMetric {
  tool: string;
  total: number;
  allow: number;
  deny: number;
  /** rule name -> deny count */
  rule_denies: Record<string, number>;
  /** Unix ms of the most recent call; 0/null if never observed. */
  last_ts: number | null;
  buckets_24h?: ReadonlyArray<number>;
}

export interface MonitorPageInput {
  entries: ReadonlyArray<AuditEntry>;
  tools: ReadonlyArray<string>;
  metrics: ReadonlyArray<MonitorMetric>;
  /** Pre-selected tool filter from ?tool= (e.g. the tool detail "Audit log" link). */
  initialTool?: string;
  /** Pre-selected decision filter from ?decision=; validated by the caller. */
  initialDecision?: AuditDecisionFilter;
}

export type AuditDecisionFilter = 'allow' | 'deny' | 'approval';

export function parseDecisionFilter(raw: unknown): AuditDecisionFilter | undefined {
  return raw === 'allow' || raw === 'deny' || raw === 'approval' ? raw : undefined;
}

interface RuleCount {
  name: string;
  count: number;
}

const HOURS = 24;
const TOP_RULES = 8;
const BAR_WIDTH = 24;

// Constant Alpine expression (no user data interpolated).
const FILTER_EXPR =
  '(!filterTool || $el.dataset.tool === filterTool)' +
  ' && (!filterDecision || $el.dataset.decision === filterDecision)' +
  ' && (!filterRule || $el.dataset.rule.toLowerCase().includes(filterRule.toLowerCase()))';

// Mirror of ui.ts tag() classes, used by the client-side row builder.
const TAG_BASE = 'inline-flex items-center gap-1 border px-1.5 py-px font-mono text-[11px] uppercase';
const TAG_BY_DECISION: Readonly<Record<string, string>> = {
  allow: 'border-success/60 text-success',
  deny: 'border-destructive/60 text-destructive',
  approval: 'border-warning/60 text-warning',
};
const TAG_FALLBACK = 'border-border-strong text-muted-foreground';
const TOOL_LINK_CLS = 'hover:text-primary hover:underline';
const ROW_CLS = 'audit-row cursor-pointer border-b border-border hover:bg-secondary';
const DETAIL_CLS = 'audit-row-detail border-b border-border bg-secondary';
const CELL_CLS = 'px-3 py-2';

// ---------------------------------------------------------------------------
// Pure helpers

function fmt(n: number): string {
  return n.toLocaleString('en');
}

function sum(values: ReadonlyArray<number>): number {
  return values.reduce((a, b) => a + b, 0);
}

function percent(part: number, whole: number): string {
  return whole <= 0 ? '—' : `${((part / whole) * 100).toFixed(1)}%`;
}

function isoOf(ts: number): string {
  return Number.isFinite(ts) ? new Date(ts).toISOString() : String(ts || '—');
}

function toolHref(name: string): string {
  return `/admin/tools/${encodeURIComponent(name)}`;
}

function sortedTools(tools: ReadonlyArray<string>): string[] {
  return [...tools].sort((a, b) => a.localeCompare(b));
}

function aggregateRules(metrics: ReadonlyArray<MonitorMetric>): RuleCount[] {
  const agg = metrics.reduce((acc, m) => {
    return Object.entries(m.rule_denies).reduce(
      (inner, [rule, count]) => (count > 0 ? new Map(inner).set(rule, (inner.get(rule) ?? 0) + count) : inner),
      acc,
    );
  }, new Map<string, number>());
  return [...agg.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

function topRuleFor(m: MonitorMetric): RuleCount | null {
  return aggregateRules([m])[0] ?? null;
}

function bucketTotals(metrics: ReadonlyArray<MonitorMetric>): number[] {
  return Array.from({ length: HOURS }, (_, i) => sum(metrics.map((m) => m.buckets_24h?.[i] ?? 0)));
}

// ---------------------------------------------------------------------------
// KPIs and panels

function kpis(input: MonitorPageInput): string {
  const denied = input.entries.filter((e) => e.decision === 'deny').length;
  const approvals = input.entries.filter((e) => e.decision === 'approval').length;
  const allow = sum(input.metrics.map((m) => m.allow));
  const deny = sum(input.metrics.map((m) => m.deny));
  return `<div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
${kpi({ label: 'Events loaded', value: fmt(input.entries.length), hint: 'latest in audit buffer' })}
${kpi({ label: 'Denied', value: fmt(denied), tone: 'deny', hint: 'in loaded events' })}
${kpi({ label: 'Sent to approval', value: fmt(approvals), tone: 'warn', hint: 'in loaded events' })}
${kpi({ label: 'Deny rate', value: percent(deny, allow + deny), hint: 'held calls included' })}
</div>`;
}

function ruleBar(count: number, max: number): string {
  return '█'.repeat(Math.max(1, Math.round((count / Math.max(1, max)) * BAR_WIDTH)));
}

function ruleItem(r: RuleCount, max: number): string {
  return `<li class="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_2.5rem] items-center gap-2">
<button type="button" data-rule="${escapeHtml(r.name)}" @click="filterRule = $el.dataset.rule" title="Filter the stream by this rule" class="truncate text-left hover:text-primary">${escapeHtml(r.name)}</button>
<span class="truncate text-destructive" aria-hidden="true">${ruleBar(r.count, max)}</span>
<span class="text-right tabular-nums">${fmt(r.count)}</span>
</li>`;
}

function denyRulesPanel(metrics: ReadonlyArray<MonitorMetric>): string {
  const top = aggregateRules(metrics).slice(0, TOP_RULES);
  const body = top.length
    ? `<ul class="space-y-1 font-mono text-xs">${top.map((r) => ruleItem(r, top[0]?.count ?? 1)).join('')}</ul>`
    : '<p class="text-sm text-muted-foreground">No denies recorded.</p>';
  return panel({ title: 'Top deny rules · since metrics start', body });
}

function trafficPanel(metrics: ReadonlyArray<MonitorMetric>): string {
  const buckets = bucketTotals(metrics);
  const body = sum(buckets) > 0
    ? sparkline(buckets, 'Calls per hour, last 24 hours')
    : '<p class="text-sm text-muted-foreground">No calls in the last 24h.</p>';
  return panel({ title: 'Traffic · last 24h', body });
}

// ---------------------------------------------------------------------------
// Audit stream

function lastSeenCell(ts: number | null): string {
  if (!ts) return '<span class="text-faint">—</span>';
  const iso = escapeHtml(new Date(ts).toISOString());
  return `<span class="text-muted-foreground" data-ts="${ts}" title="${iso}" x-text="window.timeAgo(+$el.dataset.ts)">${iso}</span>`;
}

function toolLink(name: string): string {
  return `<a href="${escapeHtml(toolHref(name))}" @click.stop class="${TOOL_LINK_CLS}">${escapeHtml(name)}</a>`;
}

function renderRow(e: AuditEntry, idx: number): string {
  const rule = e.rule ?? '';
  const iso = escapeHtml(isoOf(e.ts));
  const requestId = e.request_id ? ` · request_id: <code>${escapeHtml(e.request_id)}</code>` : '';
  return `<tr class="${ROW_CLS}" data-tool="${escapeHtml(e.tool)}" data-decision="${escapeHtml(e.decision)}" data-rule="${escapeHtml(rule)}" data-ts="${escapeHtml(String(e.ts))}"${e.request_id ? ` data-request-id="${escapeHtml(e.request_id)}"` : ''}
  @click="expanded = expanded === ${idx} ? null : ${idx}"
  x-show="${FILTER_EXPR}">
<td class="${CELL_CLS} text-faint" title="${iso}">${clock(e.ts) || '—'}</td>
<td class="${CELL_CLS}">${toolLink(e.tool)}</td>
<td class="${CELL_CLS}">${tag(e.decision)}</td>
<td class="${CELL_CLS}">${rule ? escapeHtml(rule) : '<span class="text-faint">—</span>'}</td>
<td class="${CELL_CLS} text-right tabular-nums text-muted-foreground">${e.argv_len}</td>
</tr>
<tr class="${DETAIL_CLS}" style="display:none" x-show="expanded === ${idx}">
<td colspan="5" class="px-3 py-2 text-muted-foreground">ts: <code class="text-foreground">${iso}</code> · argv_len: <code class="text-foreground">${e.argv_len}</code>${requestId}</td>
</tr>`;
}

function toolOptions(tools: ReadonlyArray<string>): string {
  return sortedTools(tools)
    .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
    .join('');
}

function filterBar(tools: ReadonlyArray<string>): string {
  return `<div class="mb-3 grid gap-2 sm:grid-cols-[1fr_1fr_2fr_auto]">
<select x-model="filterTool" aria-label="Filter by tool" class="${FIELD}"><option value="">All tools</option>${toolOptions(tools)}</select>
<select x-model="filterDecision" aria-label="Filter by decision" class="${FIELD}"><option value="">All decisions</option><option value="allow">allow</option><option value="deny">deny</option><option value="approval">approval</option></select>
<input type="text" x-model="filterRule" aria-label="Filter by rule" placeholder="rule contains…" class="${FIELD} font-mono" />
${btn('Clear', { variant: 'ghost', attrs: `@click="filterTool = ''; filterDecision = ''; filterRule = ''"` })}
</div>`;
}

function streamTitle(): string {
  return `<span class="flex items-center gap-2">Audit stream <span class="size-2 bg-success sd-pulse" x-show="liveOn && !paused" style="display:none"></span></span>`;
}

function streamStatus(): string {
  return `<span class="font-mono text-[11px] uppercase text-faint"><span x-text="paused ? 'paused' : (liveOn ? 'live' : 'offline')">offline</span> · <span x-text="liveCount">0</span> new</span>`;
}

function streamTable(entries: ReadonlyArray<AuditEntry>): string {
  const rows = entries.length
    ? entries.map((e, i) => renderRow(e, i)).join('\n')
    : `<tr><td colspan="5" class="py-8 text-center text-muted-foreground">No audit entries yet.</td></tr>`;
  const th = 'px-3 py-2.5 font-normal';
  return `<div class="max-h-[520px] overflow-auto">
<table class="w-full text-xs">
<thead class="sticky top-0 bg-card text-left font-mono uppercase text-faint"><tr class="border-b border-border-strong"><th class="${th}" title="UTC">Time</th><th class="${th}">Tool</th><th class="${th}">Decision</th><th class="${th}">Rule</th><th class="${th} text-right" title="Number of arguments (argv itself is never recorded)">Args</th></tr></thead>
<tbody class="font-mono" x-ref="tbody">${rows}</tbody>
</table>
</div>
<div class="mt-3">${btn('Reload entries', { variant: 'ghost', attrs: `@click="loadMore()" title="Reloads the latest 100 entries; duplicates are skipped"` })}</div>`;
}

function streamPanel(input: MonitorPageInput): string {
  return panel({
    title: streamTitle(),
    action: streamStatus(),
    cls: 'mt-4',
    body: `${filterBar(input.initialTool && !input.tools.includes(input.initialTool) ? [...input.tools, input.initialTool] : input.tools)}${streamTable(input.entries)}`,
  });
}

// ---------------------------------------------------------------------------
// Per-tool metrics

function toolRow(m: MonitorMetric): string {
  const top = topRuleFor(m);
  const topCell = top
    ? `${tag('deny', top.name)} <span class="text-faint">${fmt(top.count)}</span>`
    : '<span class="text-faint">—</span>';
  return `<tr class="border-b border-border hover:bg-secondary">
<td class="px-3 py-2"><a href="${escapeHtml(toolHref(m.tool))}" class="${TOOL_LINK_CLS}">${escapeHtml(m.tool)}</a></td>
<td class="px-3 py-2 tabular-nums">${fmt(m.total)}</td>
<td class="px-3 py-2 tabular-nums">${fmt(m.allow)}</td>
<td class="px-3 py-2 tabular-nums">${fmt(m.deny)}</td>
<td class="px-3 py-2 tabular-nums">${percent(m.deny, m.total)}</td>
<td class="px-3 py-2">${topCell}</td>
<td class="px-3 py-2">${lastSeenCell(m.last_ts)}</td>
</tr>`;
}

function perToolPanel(metrics: ReadonlyArray<MonitorMetric>): string {
  if (metrics.length === 0) {
    return panel({ title: 'Per tool · since metrics start', cls: 'mt-4', body: '<p class="text-sm text-muted-foreground">No metrics recorded yet.</p>' });
  }
  const th = 'px-3 py-2.5 font-normal';
  const rows = [...metrics].sort((a, b) => b.total - a.total || a.tool.localeCompare(b.tool)).map(toolRow).join('\n');
  const body = `<div class="overflow-auto"><table class="w-full text-xs">
<thead class="text-left font-mono uppercase text-faint"><tr class="border-b border-border-strong"><th class="${th}">Tool</th><th class="${th}">Total</th><th class="${th}">Allow</th><th class="${th}">Deny</th><th class="${th}">Deny %</th><th class="${th}">Top deny rule</th><th class="${th}">Last seen</th></tr></thead>
<tbody class="font-mono">${rows}</tbody>
</table></div>
<p class="mt-3 text-xs text-faint">Prometheus scrape: <code class="font-mono">/metrics</code> · JSON: <code class="font-mono">/api/v1/usage</code></p>`;
  return panel({ title: 'Per tool · since metrics start', action: panelLink('/admin/tools', 'All tools'), cls: 'mt-4', body });
}

// ---------------------------------------------------------------------------
// Client script (window.auditPage)

const LIVE_SCRIPT = `
(function () {
  var FILTER_EXPR = ${JSON.stringify(FILTER_EXPR)};
  var TAG_BASE = ${JSON.stringify(TAG_BASE)};
  var TAG_BY_DECISION = ${JSON.stringify(TAG_BY_DECISION)};
  var TAG_FALLBACK = ${JSON.stringify(TAG_FALLBACK)};
  var TOOL_LINK_CLS = ${JSON.stringify(TOOL_LINK_CLS)};
  var ROW_CLS = ${JSON.stringify(ROW_CLS)};
  var DETAIL_CLS = ${JSON.stringify(DETAIL_CLS)};
  var CELL_CLS = ${JSON.stringify(CELL_CLS)};

  function mkCell(text, className) {
    var td = document.createElement('td');
    if (className) td.className = className;
    if (text != null) td.textContent = text;
    return td;
  }
  function mkDash() {
    var s = document.createElement('span'); s.className = 'text-faint'; s.textContent = '—'; return s;
  }
  function buildRowPair(e, idx) {
    var tool = String(e.tool || '');
    var decision = String(e.decision || '');
    var rule = e.rule == null ? '' : String(e.rule);
    var ts = typeof e.ts === 'number' ? e.ts : Date.parse(e.ts);
    var requestId = e.request_id == null ? '' : String(e.request_id);
    var argvLen = e.argv_len == null ? '' : String(e.argv_len);
    var iso = isFinite(ts) ? new Date(ts).toISOString() : '';

    var tr = document.createElement('tr');
    tr.className = ROW_CLS;
    tr.dataset.tool = tool;
    tr.dataset.decision = decision;
    tr.dataset.rule = rule;
    tr.dataset.ts = String(ts);
    if (requestId) tr.dataset.requestId = requestId;
    tr.setAttribute('@click', 'expanded = expanded === ' + idx + ' ? null : ' + idx);
    tr.setAttribute('x-show', FILTER_EXPR);

    var tdTime = mkCell(iso ? iso.slice(11, 19) : '—', CELL_CLS + ' text-faint');
    if (iso) tdTime.title = iso;
    tr.appendChild(tdTime);

    var tdTool = mkCell(null, CELL_CLS);
    var a = document.createElement('a');
    a.href = '/admin/tools/' + encodeURIComponent(tool);
    a.className = TOOL_LINK_CLS;
    a.setAttribute('@click.stop', '');
    a.textContent = tool;
    tdTool.appendChild(a);
    tr.appendChild(tdTool);

    var tdDec = mkCell(null, CELL_CLS);
    var badge = document.createElement('span');
    badge.className = TAG_BASE + ' ' + (TAG_BY_DECISION[decision] || TAG_FALLBACK);
    badge.textContent = decision;
    tdDec.appendChild(badge);
    tr.appendChild(tdDec);

    var tdRule = mkCell(null, CELL_CLS);
    if (rule) tdRule.textContent = rule; else tdRule.appendChild(mkDash());
    tr.appendChild(tdRule);

    tr.appendChild(mkCell(argvLen, CELL_CLS + ' text-right tabular-nums text-muted-foreground'));

    var detail = document.createElement('tr');
    detail.className = DETAIL_CLS;
    detail.style.display = 'none';
    detail.setAttribute('x-show', 'expanded === ' + idx);
    var dtd = mkCell(null, 'px-3 py-2 text-muted-foreground');
    dtd.colSpan = 5;
    function appendKv(label, value) {
      if (dtd.childNodes.length) dtd.appendChild(document.createTextNode(' · '));
      dtd.appendChild(document.createTextNode(label + ': '));
      var c = document.createElement('code'); c.className = 'text-foreground'; c.textContent = value; dtd.appendChild(c);
    }
    appendKv('ts', iso);
    if (argvLen !== '') appendKv('argv_len', argvLen);
    if (requestId) appendKv('request_id', requestId);
    detail.appendChild(dtd);

    return [tr, detail];
  }
  function capRows(tbody, max) {
    var rows = tbody.querySelectorAll('tr.audit-row');
    while (rows.length > max) {
      var last = rows[rows.length - 1];
      var nextSib = last.nextElementSibling;
      last.parentNode.removeChild(last);
      if (nextSib && nextSib.classList.contains('audit-row-detail')) {
        nextSib.parentNode.removeChild(nextSib);
      }
      rows = tbody.querySelectorAll('tr.audit-row');
    }
  }

  window.auditPage = function auditPage(initialOldestTs, initialTool, initialDecision) {
    return {
      expanded: null,
      filterTool: typeof initialTool === 'string' ? initialTool : '', filterDecision: typeof initialDecision === 'string' ? initialDecision : '', filterRule: '',
      liveCount: 0, liveOn: false, paused: false,
      oldestTs: initialOldestTs,
      nextIdx: 0,
      init() {
        this.nextIdx = this.$root.querySelectorAll('tr.audit-row').length;
        this.connectSSE();
      },
      connectSSE() {
        try {
          var self = this;
          var es = new EventSource('/api/v1/audit/stream');
          es.onopen = function () { self.liveOn = true; };
          es.onerror = function () { self.liveOn = false; };
          es.onmessage = function (ev) {
            if (self.paused) return;
            var e; try { e = JSON.parse(ev.data); } catch (_) { return; }
            if (!e || typeof e !== 'object') return;
            self.insertEntry(e, /*prepend=*/true);
            self.liveCount++;
          };
        } catch (err) { console.error('audit SSE connect failed', err); }
      },
      insertEntry(e, prepend) {
        var tbody = this.$refs.tbody;
        if (!tbody) return;
        var placeholder = tbody.querySelector('tr:not(.audit-row):not(.audit-row-detail)');
        if (placeholder) placeholder.remove();
        var pair = buildRowPair(e, this.nextIdx++);
        if (prepend) {
          tbody.insertBefore(pair[1], tbody.firstChild);
          tbody.insertBefore(pair[0], tbody.firstChild);
        } else {
          tbody.appendChild(pair[0]);
          tbody.appendChild(pair[1]);
        }
        capRows(tbody, 1000);
      },
      async loadMore() {
        // /api/v1/audit has no cursor/offset pagination: it always returns the
        // latest N entries. Rows already present are skipped.
        try {
          var res = await window.cApi('GET', '/api/v1/audit?limit=100');
          var data = (res && res.data) || [];
          if (!Array.isArray(data) || data.length === 0) return;
          var tbody = this.$refs.tbody;
          var existingKeys = new Set();
          if (tbody) {
            tbody.querySelectorAll('tr.audit-row').forEach(function (tr) {
              var rid = tr.dataset.requestId;
              if (rid) { existingKeys.add('rid:' + rid); }
              else { existingKeys.add('tsv:' + tr.dataset.ts + '|' + tr.dataset.tool + '|' + tr.dataset.decision + '|' + tr.dataset.rule); }
            });
          }
          var oldest = this.oldestTs;
          for (var i = 0; i < data.length; i++) {
            var e = data[i];
            var key = e.request_id
              ? 'rid:' + String(e.request_id)
              : 'tsv:' + String(e.ts) + '|' + String(e.tool || '') + '|' + String(e.decision || '') + '|' + String(e.rule || '');
            if (existingKeys.has(key)) continue;
            if (typeof e.ts === 'number' && (oldest === null || e.ts < oldest)) oldest = e.ts;
            this.insertEntry(e, /*prepend=*/false);
          }
          this.oldestTs = oldest;
        } catch (err) { console.error('audit reload failed', err); }
      },
    };
  };
})();
`;

// ---------------------------------------------------------------------------

function pauseButton(): string {
  const inner = `<span class="inline-flex items-center gap-1.5" x-show="!paused">${icon('pause')}Pause stream</span><span class="inline-flex items-center gap-1.5" x-show="paused" style="display:none">${icon('play')}Resume</span>`;
  return btn(inner, {
    variant: 'outline',
    attrs: `@click="paused = !paused" :aria-pressed="paused" title="While paused, new live events are ignored"`,
  });
}

export function renderMonitorPage(input: MonitorPageInput): string {
  const oldestTs = input.entries.length > 0 ? Math.min(...input.entries.map((e) => e.ts)) : 'null';
  const tool = input.initialTool ?? '';
  // JSON.stringify yields a JS string literal; escapeHtml makes it safe inside the attribute.
  const toolArg = escapeHtml(JSON.stringify(tool));
  const decisionArg = escapeHtml(JSON.stringify(input.initialDecision ?? ''));
  return `<script>${LIVE_SCRIPT}</script>
<div x-data="auditPage(${oldestTs}, ${toolArg}, ${decisionArg})" x-init="init()">
${pageHead('Activity', 'Live tool call log and usage.', pauseButton())}
${kpis(input)}
<div class="mt-6 grid gap-4 lg:grid-cols-2">
${denyRulesPanel(input.metrics)}
${trafficPanel(input.metrics)}
</div>
${streamPanel(input)}
${perToolPanel(input.metrics)}
</div>`;
}
