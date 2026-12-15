// Dockwatch feed-health page (ADR 0017). Server-rendered port of the Lovable section:
// healthy/degraded badge, per-source revision/age/indicator counts, and the
// not-configured / error states. A source "blocks remote MCP proxies" when it is
// stale or has never published (the guard fails closed).

import { escapeHtml } from '../components.js';
import type { CodeModePolicyView, McpGuardPolicyView, ScanPolicyView } from '../types.js';
import { btn, icon, kpi, linkBtn, panel, tag } from '../ui.js';
import { renderCodeModePolicySection } from './dockwatch-codemode-policy.js';
import { renderMcpPolicySection } from './dockwatch-mcp-policy.js';
import { renderSkillScanSection } from './dockwatch-skill-scan.js';
import { renderCustomSourcesSection, type CustomSourcesView } from './dockwatch-sources.js';

export interface DockwatchPageSource {
  readonly source: string;
  readonly revision: number | null;
  readonly publishedAt: number | null;
  readonly fresh: boolean;
  readonly indicatorCounts: Readonly<Record<string, number>>;
}

export interface DockwatchPageEvent {
  readonly at: number;
  readonly level: 'ok' | 'info' | 'warn' | 'error';
  readonly category: 'feed' | 'guard';
  readonly subject: string;
  readonly message: string;
  readonly count: number;
}

export interface DockwatchPageReview {
  readonly subjectKey: string;
  readonly subjectDigest: string;
  readonly findingsDigest: string;
  readonly reasons: readonly string[];
  readonly since: number;
}

export type DockwatchPageState =
  | { readonly kind: 'not_configured' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'disabled' }
  | {
      readonly kind: 'ok';
      readonly maxAgeMs: number;
      readonly now: number;
      readonly sources: readonly DockwatchPageSource[];
      /** Absent when the gateway offers no event log. */
      readonly events?: readonly DockwatchPageEvent[];
      /** True when the event log exists but could not be read. */
      readonly eventsError?: boolean;
      /** Subjects held for operator approval. Absent when the gateway has no review queue. */
      readonly reviews?: readonly DockwatchPageReview[];
      /** True when the review queue exists but could not be read. */
      readonly reviewsError?: boolean;
    };

export function formatRelativeAge(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 45) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${Math.max(1, m)}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function formatDuration(ms: number): string {
  let rest = Math.max(0, Math.floor(ms / 1000));
  const units: ReadonlyArray<readonly [string, number]> = [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]];
  const parts: string[] = [];
  for (const [label, size] of units) {
    const n = Math.floor(rest / size);
    if (n > 0) {
      parts.push(`${n}${label}`);
      rest -= n * size;
    }
    if (parts.length === 2) break;
  }
  return parts.length > 0 ? parts.join(' ') : '0s';
}

export function sourceBlocksProxies(s: DockwatchPageSource): boolean {
  return !s.fresh || s.revision === null || s.publishedAt === null;
}

const TH = 'px-3.5 py-2 text-left font-mono text-[11px] font-normal uppercase tracking-wider text-faint';
const TD = 'px-3.5 py-2.5 align-top';

function table(columns: readonly string[], rows: string): string {
  return `<div class="-mx-3.5 -mb-3.5 overflow-x-auto border-t border-border-strong"><table class="w-full min-w-[34rem] border-collapse text-sm"><thead><tr class="border-b border-border-strong">${columns.map((c) => `<th scope="col" class="${TH}">${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function timeCell(at: number | null, now: number): string {
  if (at === null) return '<span class="text-faint">—</span>';
  const iso = escapeHtml(new Date(at).toISOString());
  return `<time datetime="${iso}" title="${iso}" class="whitespace-nowrap">${escapeHtml(formatRelativeAge(Math.max(0, now - at)))}</time>`;
}

function sourceRow(s: DockwatchPageSource, now: number): string {
  const blocks = sourceBlocksProxies(s);
  const chips = Object.entries(s.indicatorCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, n]) => tag('', `${kind} ${n}`))
    .join(' ');
  return `<tr class="border-b border-border-strong last:border-b-0">
<td class="${TD}"><span class="break-all font-mono font-semibold">${escapeHtml(s.source)}</span></td>
<td class="${TD}"><div class="flex flex-wrap gap-1">${tag(s.fresh ? 'healthy' : 'degraded', s.fresh ? 'fresh' : 'stale')}${blocks ? tag('deny', 'Blocks remote MCP proxies') : ''}</div></td>
<td class="${TD} font-mono">${s.revision === null ? '<span class="text-faint">never published</span>' : escapeHtml(`#${s.revision}`)}</td>
<td class="${TD}">${timeCell(s.publishedAt, now)}</td>
<td class="${TD}"><div class="flex flex-wrap gap-1">${chips || '<span class="text-faint">—</span>'}</div></td>
</tr>`;
}

const LEVEL_TAG = { ok: 'healthy', info: '', warn: 'degraded', error: 'deny' } as const;

function eventRow(e: DockwatchPageEvent, now: number): string {
  const repeat = e.count > 1 ? ` <span class="font-mono text-[11px] text-faint">×${e.count}</span>` : '';
  return `<tr class="border-b border-border-strong last:border-b-0">
<td class="${TD}">${timeCell(e.at, now)}</td>
<td class="${TD}">${tag(LEVEL_TAG[e.level], e.level)}</td>
<td class="${TD} font-mono uppercase text-faint">${escapeHtml(e.category)}</td>
<td class="${TD}"><span class="break-all font-mono font-semibold">${escapeHtml(e.subject)}</span></td>
<td class="${TD} break-words text-muted-foreground">${escapeHtml(e.message)}${repeat}</td>
</tr>`;
}

function eventLog(state: Extract<DockwatchPageState, { kind: 'ok' }>): string {
  if (state.eventsError) {
    return panel({ title: 'Event log', cls: 'mt-4', body: '<p class="font-semibold text-destructive">Event log unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read recent feed runs and guard decisions.</p>' });
  }
  if (state.events === undefined) return '';
  const body = state.events.length === 0
    ? '<p class="text-sm text-muted-foreground">No events yet.</p>'
    : table(['When', 'Level', 'Kind', 'Subject', 'What happened'], state.events.map((e) => eventRow(e, state.now)).join(''));
  return panel({ title: 'Event log', cls: 'mt-4', body: `<p class="mb-3 font-mono text-[11px] uppercase text-faint">newest first · feed runs and MCP Guard decisions · repeats are folded</p>${body}` });
}

function reviewRow(r: DockwatchPageReview, now: number): string {
  const attrs = (decision: 'approved' | 'rejected'): string =>
    `data-review-decision="${decision}" data-subject-key="${escapeHtml(r.subjectKey)}" data-subject-digest="${escapeHtml(r.subjectDigest)}" data-findings-digest="${escapeHtml(r.findingsDigest)}"`;
  const reasons = r.reasons.length === 0 ? '<span class="text-faint">—</span>' : r.reasons.map((x) => tag('degraded', x)).join(' ');
  return `<tr class="border-b border-border-strong last:border-b-0">
<td class="${TD}"><span class="break-all font-mono font-semibold">${escapeHtml(r.subjectKey)}</span></td>
<td class="${TD}"><div class="flex flex-wrap gap-1">${reasons}</div></td>
<td class="${TD}">${timeCell(r.since, now)}</td>
<td class="${TD}"><div class="flex gap-2">${btn('Approve', { variant: 'primary', attrs: attrs('approved') })}${btn('Reject', { variant: 'danger', attrs: attrs('rejected') })}</div></td>
</tr>`;
}

const REVIEW_SCRIPT = `(function(){
  var msg=document.getElementById('review-msg');
  function say(t){if(msg)msg.textContent=t;}
  document.querySelectorAll('[data-review-decision]').forEach(function(el){
    el.addEventListener('click',function(){
      var decision=el.getAttribute('data-review-decision');
      var key=el.getAttribute('data-subject-key');
      if(!window.confirm((decision==='approved'?'Request approval of ':'Request rejection of ')+key+'?\\n\\nThis opens an approval you then confirm under Approvals.'))return;
      el.disabled=true;
      fetch('/admin/dockwatch/reviews/decide',{
        method:'POST',credentials:'same-origin',redirect:'manual',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({subject_key:key,subject_digest:el.getAttribute('data-subject-digest'),findings_digest:el.getAttribute('data-findings-digest'),decision:decision})
      }).then(function(r){
        if(r.type==='opaqueredirect'){say('Session expired. Reload the page and sign in again.');el.disabled=false;return;}
        return r.json().catch(function(){return {};}).then(function(j){
          if(r.ok&&j.approval_id){window.location.href='/admin/approvals/'+encodeURIComponent(j.approval_id);return;}
          say(j&&j.error&&j.error.message?j.error.message:'Could not request the decision (HTTP '+r.status+').');el.disabled=false;
        });
      }).catch(function(){say('Could not reach the gateway.');el.disabled=false;});
    });
  });
})();`;

function reviewsPanel(state: Extract<DockwatchPageState, { kind: 'ok' }>): string {
  if (state.reviewsError) {
    return panel({ title: 'Awaiting approval', cls: 'mb-4', body: '<p class="font-semibold text-destructive">Approval queue unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read the subjects held for review.</p>' });
  }
  if (state.reviews === undefined) return '';
  if (state.reviews.length === 0) {
    return panel({ title: 'Awaiting approval', cls: 'mb-4', body: '<p class="text-sm text-muted-foreground">Nothing is waiting for approval.</p>' });
  }
  const n = state.reviews.length;
  return panel({
    title: 'Awaiting approval',
    cls: 'mb-4',
    action: tag('degraded', `${n} held`),
    body: `<p class="mb-3 text-sm text-muted-foreground">These upstreams passed every check but are new or changed, so the guard exposes <strong>no tools</strong> from them until you approve. Approve or Reject opens a request under <a class="text-primary hover:underline" href="/admin/approvals">Approvals</a>, where you confirm it.</p>${table(['Subject', 'Why held', 'Waiting', 'Decision'], state.reviews.map((r) => reviewRow(r, state.now)).join(''))}<p id="review-msg" class="mt-3 text-sm text-destructive" role="status"></p><script>${REVIEW_SCRIPT}</script>`,
  });
}

function head(action?: string): string {
  return `<div class="mb-6 flex items-end justify-between gap-3"><div><h1 class="text-3xl font-bold tracking-tight sm:text-4xl">Dockwatch</h1><p class="mt-1 text-muted-foreground">Threat-feed freshness and MCP Guard decisions for remote MCP proxies.</p></div>${action ?? ''}</div>`;
}

const REFRESH = linkBtn('/admin/dockwatch', `${icon('refreshCw')} Refresh`, 'outline');

function statusPanel(inner: string): string {
  return `${head()}${panel({ title: 'Status', body: inner })}`;
}

function summary(state: Extract<DockwatchPageState, { kind: 'ok' }>, healthy: boolean): string {
  const fresh = state.sources.filter((s) => !sourceBlocksProxies(s)).length;
  const newest = state.sources.reduce<number | null>((m, s) => (s.publishedAt !== null && (m === null || s.publishedAt > m) ? s.publishedAt : m), null);
  const held = state.reviews?.length;
  const cards = [
    kpi({ label: 'Feed health', value: healthy ? 'Healthy' : 'Degraded', hint: `${fresh} of ${state.sources.length} feeds fresh`, ...(healthy ? {} : { tone: 'warn' as const }) }),
    ...(held === undefined ? [] : [kpi({ label: 'Awaiting approval', value: held, hint: held === 0 ? 'nothing held' : 'upstreams hidden until approved', ...(held > 0 ? { tone: 'warn' as const } : {}) })]),
    kpi({ label: 'Latest publish', value: newest === null ? '—' : formatRelativeAge(Math.max(0, state.now - newest)), hint: `stale after ${formatDuration(state.maxAgeMs)}` }),
  ];
  return `<div class="mb-4 grid gap-3 sm:grid-cols-${cards.length}">${cards.join('')}</div>`;
}

export interface DockwatchPoliciesSection {
  readonly mcp?: { readonly view?: McpGuardPolicyView; readonly unavailable?: boolean };
  readonly codeMode?: { readonly view?: CodeModePolicyView; readonly unavailable?: boolean };
}

export function renderDockwatchPage(
  state: DockwatchPageState,
  scan?: { readonly view?: ScanPolicyView; readonly unavailable?: boolean },
  policies?: DockwatchPoliciesSection,
  customSources?: CustomSourcesView,
): string {
  const custom = renderCustomSourcesSection(customSources);
  const skillScan = scan ? renderSkillScanSection(scan.view, scan.unavailable) : '';
  const mcpPolicy = policies?.mcp ? renderMcpPolicySection(policies.mcp.view, policies.mcp.unavailable) : '';
  const codeModePolicy = policies?.codeMode
    ? renderCodeModePolicySection(policies.codeMode.view, policies.codeMode.unavailable)
    : '';
  const policySections = `${skillScan}${mcpPolicy}${codeModePolicy}`;
  if (state.kind === 'not_configured') {
    return `${statusPanel('<p class="font-semibold">Dockwatch not configured</p><p class="mt-1 text-sm text-muted-foreground">No Dockwatch feeds are configured on this gateway.</p>')}${policySections}${custom}`;
  }
  if (state.kind === 'disabled') {
    return `${statusPanel(`<p class="font-semibold text-warning">Dockwatch enforcement is off</p><p class="mt-1 text-sm text-muted-foreground">Remote MCP proxies are admitted without indicator checks (fail-open). Feed health is not enforced.</p><div class="mt-3">${linkBtn('/admin/config', 'Open Config → Features', 'outline')}</div>`)}${policySections}${custom}`;
  }
  if (state.kind === 'error') {
    return `${statusPanel(`<p class="font-semibold text-destructive">Dockwatch unavailable</p><p class="mt-1 text-sm text-muted-foreground">${escapeHtml(state.message)}</p><div class="mt-3">${linkBtn('/admin/dockwatch', 'Retry', 'outline')}</div>`)}${policySections}${custom}`;
  }
  const healthy = state.sources.length > 0 && state.sources.every((s) => !sourceBlocksProxies(s));
  const badge = healthy ? tag('healthy', 'Healthy') : tag('degraded', 'Degraded — remote MCP proxies may be on hold');
  const meta = `stale after ${formatDuration(state.maxAgeMs)} · ${state.sources.length} source${state.sources.length === 1 ? '' : 's'} · checked ${new Date(state.now).toISOString()}`;
  const banner = healthy
    ? ''
    : '<p class="mb-4 border border-warning/60 p-3 text-sm text-warning">At least one source is stale or has never been published. Remote MCP proxies may remain on hold.</p>';
  const sources = panel({
    title: 'Sources',
    action: badge,
    body: `<p class="mb-3 font-mono text-[11px] uppercase text-faint">${escapeHtml(meta)}</p>${table(['Source', 'Status', 'Revision', 'Published', 'Indicators'], state.sources.map((s) => sourceRow(s, state.now)).join(''))}`,
  });
  return `<meta http-equiv="refresh" content="60">${head(REFRESH)}${summary(state, healthy)}${banner}${reviewsPanel(state)}${sources}${eventLog(state)}${policySections}${custom}`;
}
