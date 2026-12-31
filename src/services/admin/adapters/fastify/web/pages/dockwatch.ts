// Dockwatch control plane (ADR 0017 & ADR 0018).
// Server-rendered 3-subtab layout matching the Watchtower console redesign:
//   1. Feeds & Health   — KPI bar, Awaiting approval, Unified BUNDLED+CUSTOM feeds, filterable Event log
//   2. Sources & Wizard — Unified threat sources registry + 4-step ADR 0018 Custom Source Wizard
//   3. Defense Policies — MCP Guard (+ live Payload Simulator), Skill Scan, Code Mode Judge
//
// All operator data is escaped via escapeHtml; inline scripts use DOM APIs only (never innerHTML).

import { escapeHtml, visible } from '../components.js';
import type { CodeModePolicyView, CustomSourceSummary, McpGuardPolicyView, ScanPolicyView } from '../types.js';
import { FIELD, btn, icon, kpi, linkBtn, panel, tag, type IconName } from '../ui.js';
import { renderCodeModePolicySection } from './dockwatch-codemode-policy.js';
import { renderMcpPolicySection } from './dockwatch-mcp-policy.js';
import { renderSkillScanSection } from './dockwatch-skill-scan.js';
import { renderCustomSourcesSection, type CustomSourcesView } from './dockwatch-sources.js';
import { aboutTools, renderOutsideTextPanel, type OutsideTextView } from './outside-text.js';

export type DockwatchTab = 'feeds' | 'sources' | 'policies';

export function parseDockwatchTab(raw: unknown): DockwatchTab {
  if (raw === 'sources' || raw === 'policies') return raw;
  return 'feeds';
}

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
  /** The passages in the descriptions of its tools that look most like an order to the model. With `changes`, only new text. */
  readonly readFirst?: readonly DockwatchPagePassage[];
  /** What is different from the version that was approved last. Absent when there is none to compare it with. */
  readonly changes?: DockwatchPageChanges;
  readonly since: number;
}

interface ItemKind {
  /** Set for a prompt. A server can have a tool and a prompt with the same name. */
  readonly kind?: 'prompt';
}

export interface DockwatchPagePassage extends ItemKind {
  readonly tool: string;
  readonly passage: string;
  readonly marked: boolean;
  /** The part of the passage that looks like an order, if there is more around it. */
  readonly order?: string;
  /** How many characters of new text are not shown. */
  readonly more?: number;
}

export interface DockwatchPageChange extends ItemKind {
  readonly tool: string;
  readonly state: 'new' | 'changed' | 'removed';
  readonly parts?: readonly string[];
  readonly gone?: string;
}

export interface DockwatchPageChanges {
  readonly since: number;
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
  /** How many have text that nobody has approved. */
  readonly withText: number;
  /** Nothing could say how suspicious the new text is. */
  readonly unread?: boolean;
  readonly tools: readonly DockwatchPageChange[];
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
      /** What the runtime switches make of the checks. Absent when the gateway has no switches. */
      readonly switches?: GuardSwitches;
    };

export interface GuardSwitches {
  /** off = no checks run, audit = findings hide nothing, on = holds and denies take effect. */
  readonly guard: 'off' | 'audit' | 'on';
  /** False when threat matches and stale feeds are only logged. */
  readonly feedsBlock: boolean;
  /** True when the gateway has built-in feeds and every one is switched off. */
  readonly allFeedsOff: boolean;
}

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
  const units: ReadonlyArray<readonly [string, number]> = [
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ];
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

const isCustomSource = (s: DockwatchPageSource): boolean => s.source.startsWith('custom:');

/** Whether a stale built-in feed really keeps MCP upstreams hidden. */
function staleFeedHolds(switches: GuardSwitches | undefined): boolean {
  return switches === undefined || (switches.guard === 'on' && switches.feedsBlock);
}

const TH = 'px-4 py-2.5 text-left text-[13px] font-medium text-faint whitespace-nowrap';
const TD = 'px-4 py-3 align-middle';

function table(columns: readonly string[], rows: string, id?: string, desktopOnly = false): string {
  const idAttr = id ? ` id="${escapeHtml(id)}"` : '';
  const vis = desktopOnly ? 'hidden md:block ' : '';
  return `<div class="${vis}-mx-3.5 -mb-3.5 sm:-mx-5 sm:-mb-5 overflow-x-auto border-t border-border"><table${idAttr} class="w-full min-w-[38rem] border-collapse text-sm"><thead><tr class="border-b border-border">${columns.map((c) => `<th scope="col" class="${TH}">${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function timeCell(at: number | null, now: number): string {
  if (at === null) return '<span class="text-faint">—</span>';
  const iso = escapeHtml(new Date(at).toISOString());
  return `<time datetime="${iso}" title="${iso}" class="whitespace-nowrap">${escapeHtml(formatRelativeAge(Math.max(0, now - at)))}</time>`;
}

function sourceRow(
  s: DockwatchPageSource,
  now: number,
  customById: ReadonlyMap<string, CustomSourceSummary>,
  staleHolds: boolean,
): string {
  const isCustom = isCustomSource(s);
  const customMeta = isCustom ? customById.get(s.source.slice('custom:'.length)) : undefined;
  const blocks = staleHolds && !isCustom && sourceBlocksProxies(s);
  const chips = Object.entries(s.indicatorCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, n]) => tag('', `${kind} ${n}`))
    .join(' ');
  const modeCell = isCustom
    ? `<div class="flex flex-wrap items-center gap-1.5">${customMeta ? tag(customMeta.mode, customMeta.mode) : tag('audit', 'audit')}${customMeta?.activeVersion !== null && customMeta?.activeVersion !== undefined ? `<span class="font-mono text-[11px] text-faint">v${escapeHtml(String(customMeta.activeVersion))}</span>` : ''}</div>`
    : `<div class="flex flex-wrap items-center gap-1.5">${tag('block', 'fail-closed')}</div>`;
  const sourceLabel = `<span class="break-all font-mono font-semibold">${escapeHtml(s.source)}</span>`;
  return `<tr class="border-b border-border-strong last:border-b-0 hover:bg-secondary/50">
<td class="${TD}">${sourceLabel}</td>
<td class="${TD}">${modeCell}</td>
<td class="${TD}"><div class="flex flex-wrap gap-1">${tag(s.fresh ? 'healthy' : 'degraded', s.fresh ? 'fresh' : 'stale')}${blocks ? tag('deny', 'Blocks remote MCP proxies') : ''}</div></td>
<td class="${TD} font-mono">${s.revision === null ? '<span class="text-faint">never published</span>' : escapeHtml(`#${s.revision}`)}</td>
<td class="${TD}">${timeCell(s.publishedAt, now)}</td>
<td class="${TD}"><div class="flex flex-wrap gap-1">${chips || '<span class="text-faint">—</span>'}</div></td>
</tr>`;
}

function mobileSourceHealthCard(
  s: DockwatchPageSource,
  now: number,
  customById: ReadonlyMap<string, CustomSourceSummary>,
): string {
  const isCustom = isCustomSource(s);
  const customMeta = isCustom ? customById.get(s.source.slice('custom:'.length)) : undefined;
  const total = Object.values(s.indicatorCounts).reduce((a, n) => a + n, 0);
  const modePill = isCustom
    ? customMeta
      ? tag(customMeta.mode, customMeta.mode)
      : tag('audit', 'audit')
    : tag('block', 'fail-closed');
  const title = customMeta?.name ?? s.source;
  const rev = s.revision === null ? 'never published' : `#${s.revision}`;
  return `<div class="py-3 first:pt-1 last:pb-0">
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <div class="truncate text-sm font-semibold text-foreground">${escapeHtml(title)}</div>
      <div class="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-faint">
        <span class="truncate">${escapeHtml(s.source)}</span><span>·</span><span>${escapeHtml(rev)}</span><span>·</span><span>${timeCell(s.publishedAt, now)}</span>
      </div>
    </div>
    <div class="shrink-0">${tag(s.fresh ? 'healthy' : 'degraded', s.fresh ? 'fresh' : 'stale')}</div>
  </div>
  <div class="mt-2 flex items-center justify-between gap-2">
    ${modePill}
    <span class="font-mono text-xs text-muted-foreground">${escapeHtml(total.toLocaleString('en'))} indicators</span>
  </div>
</div>`;
}

const LIST_HEAD = 'font-mono text-[11px] uppercase text-faint';

/** What a tool says, with the part in bold that looks like an order. */
function withOrder({ passage, order }: DockwatchPagePassage): string {
  const at = order ? passage.indexOf(order) : -1;
  if (!order || at < 0) return visible(passage);
  return `${visible(passage.slice(0, at))}<strong class="font-semibold text-foreground">${visible(order)}</strong>${visible(passage.slice(at + order.length))}`;
}

function readFirstList(passages: readonly DockwatchPagePassage[] | undefined): string {
  if (!passages?.length) return '';
  const items = passages.map(({ tool, kind, passage, marked }) => `<li>
<span class="break-all font-mono text-xs font-semibold">${visible(tool)}</span>${kind ? ' <span class="text-xs text-faint">prompt</span>' : ''}${marked ? ` ${tag('degraded', 'reads like an order')}` : ''}
<p class="break-words text-sm text-muted-foreground">${visible(passage)}</p>
</li>`).join('');
  return `<div class="mt-2"><p class="${LIST_HEAD}">Read first</p><ul class="mt-1 space-y-2">${items}</ul></div>`;
}

/** Everything that is different from the version that was approved last, and nothing else. */
function whatIsNew({ since, added, changed, removed, withText, unread, tools }: DockwatchPageChanges, passages: readonly DockwatchPagePassage[], now: number): string {
  const all = added + changed + removed;
  const when = `the last approval ${timeCell(since, now)}`;
  if (all === 0) return `<p class="mt-2 text-sm text-muted-foreground">No tool has changed since ${when}. It waits because of its address, its settings or a finding.</p>`;
  const counts = [added && `${added} new`, changed && `${changed} changed`, removed && `${removed} removed`].filter(Boolean).join(' · ');
  const label = (text: string): string => `<span class="font-semibold text-foreground">${text}:</span> `;
  const line = (html: string): string => `<p class="break-words text-sm text-muted-foreground">${html}</p>`;
  const item = ({ tool, kind }: DockwatchPageChange | DockwatchPagePassage, change: DockwatchPageChange | undefined, text?: DockwatchPagePassage): string => {
    const { state, parts, gone } = change ?? { state: 'new' };
    return `<li>
<span class="break-all font-mono text-xs font-semibold">${visible(tool)}</span> <span class="text-xs text-faint">${visible([[kind, state].filter(Boolean).join(', '), parts?.join(', ')].filter(Boolean).join(': '))}</span>${text?.marked ? ` ${tag('degraded', 'reads like an order')}` : ''}
${text ? line(`${state === 'changed' ? label('New') : ''}${withOrder(text)}${text.more ? ` <span class="text-faint">(${text.more.toLocaleString('en')} more characters are new)</span>` : ''}`) : ''}${gone ? line(label('Gone') + visible(gone)) : ''}
</li>`;
  };
  // Each passage gets a line of its own.
  const left = [...tools];
  const read = passages.map((text) => {
    const at = left.findIndex((one) => one.tool === text.tool && one.kind === text.kind && one.state !== 'removed');
    return item(text, at < 0 ? undefined : left.splice(at, 1)[0], text);
  });
  const names = (what: string, state: DockwatchPageChange['state']): string => {
    const own = left.filter((one) => one.state === state).map((one) => `<span class="font-mono text-xs">${visible(one.tool)}</span>${one.kind ? ' (prompt)' : ''}`);
    return own.length > 0 ? `<li>${line(label(what) + own.join(', '))}</li>` : '';
  };
  const items = [...read, ...left.filter((one) => one.state === 'changed').map((one) => item(one, one)), names('Added', 'new'), names('Removed', 'removed')];
  const notes = [
    withText > passages.length ? `New text is shown for ${passages.length} of ${withText}, ${unread ? 'the first ones' : 'those that look most like an order to the model'}.` : '',
    unread ? 'Nothing is marked, because the hooks that look for orders did not run.' : '',
    all > tools.length ? `${all - tools.length} more are not listed.` : '',
  ].filter((note) => note !== '').join(' ');
  return `<div class="mt-2"><p class="${LIST_HEAD}">Since ${when}: ${counts}</p><ul class="mt-1 space-y-2">${items.join('')}</ul>${notes ? `<p class="mt-2 text-xs text-faint">${notes}</p>` : ''}</div>`;
}

/** What is known about the tools of a server under review, in the version that waits. */
type ToolNotes = (review: DockwatchPageReview) => string;

const toRead = (r: DockwatchPageReview, now: number): string => (r.changes ? whatIsNew(r.changes, r.readFirst ?? [], now) : readFirstList(r.readFirst));

function mobileReviewCard(r: DockwatchPageReview, now: number, notes: ToolNotes): string {
  const attrs = (decision: 'approved' | 'rejected'): string =>
    `data-review-decision="${decision}" data-subject-key="${escapeHtml(r.subjectKey)}" data-subject-digest="${escapeHtml(r.subjectDigest)}" data-findings-digest="${escapeHtml(r.findingsDigest)}"`;
  const reasons =
    r.reasons.length === 0 ? '' : r.reasons.map((x) => tag('degraded', x)).join(' ');
  return `<div class="py-3 first:pt-1 last:pb-0">
  <div class="flex items-start justify-between gap-2">
    <span class="break-all font-mono text-sm font-semibold text-foreground">${escapeHtml(r.subjectKey)}</span>
    <span class="shrink-0 text-xs text-faint">${timeCell(r.since, now)}</span>
  </div>
  ${reasons ? `<div class="mt-1.5 flex flex-wrap gap-1">${reasons}</div>` : ''}
  ${toRead(r, now)}${notes(r)}
  <div class="mt-2.5 flex flex-wrap items-center justify-end gap-2">
    ${btn(`${icon('check')} Approve`, { variant: 'primary', compact: true, attrs: attrs('approved') })}
    ${btn(`${icon('x')} Reject`, { variant: 'danger', compact: true, attrs: attrs('rejected') })}
  </div>
</div>`;
}
const LEVEL_TAG = { ok: 'healthy', info: 'informational', warn: 'degraded', error: 'deny' } as const;
const EVENT_LEVELS = ['all', 'error', 'warn', 'info', 'ok'] as const;

function eventRow(e: DockwatchPageEvent, now: number): string {
  const repeat = e.count > 1 ? ` <span class="font-mono text-[11px] text-faint">×${e.count}</span>` : '';
  const searchBlob = escapeHtml(`${e.level} ${e.category} ${e.subject} ${e.message}`.toLowerCase());
  return `<tr data-event-row data-event-level="${e.level}" data-event-search="${searchBlob}" class="border-b border-border-strong last:border-b-0 hover:bg-secondary/50">
<td class="${TD}">${timeCell(e.at, now)}</td>
<td class="${TD}">${tag(LEVEL_TAG[e.level], e.level)}</td>
<td class="${TD} font-mono uppercase text-faint">${escapeHtml(e.category)}</td>
<td class="${TD}"><span class="break-all font-mono font-semibold">${escapeHtml(e.subject)}</span></td>
<td class="${TD} break-words text-muted-foreground">${escapeHtml(e.message)}${repeat}</td>
</tr>`;
}

function eventLog(state: Extract<DockwatchPageState, { kind: 'ok' }>): string {
  if (state.eventsError) {
    return panel({
      title: 'Event log',
      cls: 'mt-4',
      body: '<p class="font-semibold text-destructive">Event log unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read recent feed runs and guard decisions.</p>',
    });
  }
  if (state.events === undefined) return '';
  if (state.events.length === 0) {
    return panel({
      title: 'Event log',
      cls: 'mt-4',
      body: '<p class="mb-3 font-mono text-[11px] uppercase text-faint">newest first · feed runs and MCP Guard decisions · repeats are folded</p><p class="text-sm text-muted-foreground">No events yet.</p>',
    });
  }
  const counts: Record<string, number> = { all: state.events.length, error: 0, warn: 0, info: 0, ok: 0 };
  for (const ev of state.events) counts[ev.level] = (counts[ev.level] ?? 0) + 1;
  const pills = EVENT_LEVELS.map((lvl) => {
    const active = lvl === 'all';
    const cls = active
      ? 'border border-primary bg-primary px-2.5 py-1 font-mono text-xs uppercase text-primary-foreground'
      : 'border border-border px-2.5 py-1 font-mono text-xs uppercase text-muted-foreground hover:bg-secondary';
    return `<button type="button" data-dw-event-filter="${lvl}" class="${cls}">${lvl} <span class="opacity-70">${counts[lvl] ?? 0}</span></button>`;
  }).join('');
  const toolbar = `<div class="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
<div class="flex flex-wrap gap-1" role="group" aria-label="Filter event log by level">${pills}</div>
<div class="relative flex-1 sm:ml-auto sm:max-w-sm">
<input id="dw-event-search" type="search" aria-label="Search event log" placeholder="Search subject, message, category…" class="${FIELD} font-mono text-xs">
</div>
<div class="self-end sm:self-auto">${btn('Clear', { variant: 'ghost', attrs: 'id="dw-event-clear"' })}</div>
</div>`;
  const rows = state.events.map((e) => eventRow(e, state.now)).join('');
  const emptyFiltered =
    '<p id="dw-event-empty" class="hidden py-6 text-center text-sm text-muted-foreground">No events match these filters.</p>';
  return panel({
    title: `Event log · ${state.events.length}`,
    cls: 'mt-4',
    body: `<p class="mb-3 font-mono text-[11px] uppercase text-faint">newest first · feed runs and MCP Guard decisions · repeats are folded</p>${toolbar}${table(['When', 'Level', 'Kind', 'Subject', 'What happened'], rows, 'dw-event-table')}${emptyFiltered}`,
  });
}

function reviewRow(r: DockwatchPageReview, now: number, notes: ToolNotes): string {
  const attrs = (decision: 'approved' | 'rejected'): string =>
    `data-review-decision="${decision}" data-subject-key="${escapeHtml(r.subjectKey)}" data-subject-digest="${escapeHtml(r.subjectDigest)}" data-findings-digest="${escapeHtml(r.findingsDigest)}"`;
  const reasons =
    r.reasons.length === 0 ? '<span class="text-faint">—</span>' : r.reasons.map((x) => tag('degraded', x)).join(' ');
  return `<tr class="border-b border-border-strong last:border-b-0">
<td class="${TD}"><span class="break-all font-mono font-semibold">${escapeHtml(r.subjectKey)}</span></td>
<td class="${TD}"><div class="flex flex-wrap gap-1">${reasons}</div>${toRead(r, now)}${notes(r)}</td>
<td class="${TD}">${timeCell(r.since, now)}</td>
<td class="${TD}"><div class="flex flex-wrap gap-2">${btn(`${icon('check')} Approve`, { variant: 'primary', attrs: attrs('approved') })}${btn(`${icon('x')} Reject`, { variant: 'danger', attrs: attrs('rejected') })}</div></td>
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
        headers:{'content-type':'application/json','x-splicedock-csrf':'1'},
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

const DOCKWATCH_CHROME_SCRIPT = `(function(){
  var TAB_ACTIVE='min-w-0 overflow-hidden flex flex-col sm:flex-row items-center justify-center sm:justify-between gap-1 sm:gap-2 rounded-lg sm:rounded-xl border border-primary/50 bg-accent px-1.5 py-2 sm:px-4 sm:py-3 text-center sm:text-left text-foreground transition-colors';
  var TAB_IDLE='min-w-0 overflow-hidden flex flex-col sm:flex-row items-center justify-center sm:justify-between gap-1 sm:gap-2 rounded-lg sm:rounded-xl border border-transparent sm:border-border bg-transparent sm:bg-card px-1.5 py-2 sm:px-4 sm:py-3 text-center sm:text-left text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors';
  var PILL_ACTIVE='rounded-full border border-primary bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground';
  var PILL_IDLE='rounded-full border border-border px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary';

  function activateTab(id){
    var tabs=document.querySelectorAll('[data-dw-tab]');
    var panels=document.querySelectorAll('[data-dw-panel]');
    for(var i=0;i<tabs.length;i+=1){
      var t=tabs[i];
      var on=t.getAttribute('data-dw-tab')===id;
      t.className=on?TAB_ACTIVE:TAB_IDLE;
      if(on)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');
    }
    for(var j=0;j<panels.length;j+=1){
      var p=panels[j];
      if(p.getAttribute('data-dw-panel')===id)p.classList.remove('hidden');
      else p.classList.add('hidden');
    }
    try{
      var url=new URL(window.location.href);
      if(id==='feeds')url.searchParams.delete('tab');else url.searchParams.set('tab',id);
      var nextHref=url.pathname+url.search+url.hash;
      window.history.replaceState(null,'',nextHref);
      var refLink=document.getElementById('dw-refresh-link');
      if(refLink)refLink.setAttribute('href',url.pathname+url.search);
    }catch(e){}
  }

  document.querySelectorAll('[data-dw-tab]').forEach(function(el){
    el.addEventListener('click',function(){
      var id=el.getAttribute('data-dw-tab');
      if(id)activateTab(id);
    });
  });
  document.querySelectorAll('[data-dw-goto]').forEach(function(el){
    el.addEventListener('click',function(){
      var id=el.getAttribute('data-dw-goto');
      if(id)activateTab(id);
    });
  });

  // Client-side level filter + text search
  var curLevel='all';
  var searchEl=document.getElementById('dw-event-search');
  var clearEl=document.getElementById('dw-event-clear');
  var emptyEl=document.getElementById('dw-event-empty');
  var filterBtns=document.querySelectorAll('[data-dw-event-filter]');

  function applyEventFilter(){
    var q=searchEl?String(searchEl.value||'').trim().toLowerCase():'';
    var rows=document.querySelectorAll('[data-event-row]');
    var visible=0;
    for(var i=0;i<rows.length;i+=1){
      var row=rows[i];
      var lvl=row.getAttribute('data-event-level')||'';
      var blob=row.getAttribute('data-event-search')||'';
      var ok=(curLevel==='all'||lvl===curLevel)&&(!q||blob.indexOf(q)!==-1);
      if(ok){row.classList.remove('hidden');visible+=1;}else{row.classList.add('hidden');}
    }
    if(emptyEl){
      if(rows.length>0&&visible===0)emptyEl.classList.remove('hidden');
      else emptyEl.classList.add('hidden');
    }
    for(var k=0;k<filterBtns.length;k+=1){
      var b=filterBtns[k];
      b.className=b.getAttribute('data-dw-event-filter')===curLevel?PILL_ACTIVE:PILL_IDLE;
    }
  }

  for(var f=0;f<filterBtns.length;f+=1){
    (function(el){
      el.addEventListener('click',function(){
        curLevel=el.getAttribute('data-dw-event-filter')||'all';
        applyEventFilter();
      });
    })(filterBtns[f]);
  }
  if(searchEl)searchEl.addEventListener('input',applyEventFilter);
  if(clearEl)clearEl.addEventListener('click',function(){
    curLevel='all';
    if(searchEl)searchEl.value='';
    applyEventFilter();
  });

  document.querySelectorAll('[data-dw-copy-prompt]').forEach(function(btnEl){
    btnEl.addEventListener('click',function(){
      var txt=btnEl.getAttribute('data-dw-copy-prompt')||'';
      if(!txt||!navigator.clipboard||!navigator.clipboard.writeText)return;
      var orig=btnEl.textContent;
      navigator.clipboard.writeText(txt).then(function(){
        btnEl.textContent='Copied prompt';
        window.setTimeout(function(){btnEl.textContent=orig;},1800);
      }).catch(function(){});
    });
  });
})();`;

function reviewsPanel(state: Extract<DockwatchPageState, { kind: 'ok' }>, notes: ToolNotes): string {
  if (state.reviewsError) {
    return panel({
      title: 'Awaiting approval',
      cls: 'mb-4',
      body: '<p class="font-semibold text-destructive">Approval queue unavailable</p><p class="mt-1 text-sm text-muted-foreground">Could not read the subjects held for review.</p>',
    });
  }
  if (state.reviews === undefined) return '';
  if (state.reviews.length === 0) {
    return panel({
      title: 'Awaiting approval',
      cls: 'mb-4',
      body: '<p class="text-sm text-muted-foreground">Nothing is waiting for approval.</p>',
    });
  }
  const n = state.reviews.length;
  const mobileReviews = `<div class="divide-y divide-border md:hidden">${state.reviews.map((r) => mobileReviewCard(r, state.now, notes)).join('')}</div>`;
  return panel({
    title: `<span class="inline-flex items-center gap-2">${icon('alertTriangle', 'size-4 text-warning')} Awaiting approval</span>`,
    cls: 'mb-4 border-warning/60',
    action: tag('held', `${n} waiting`),
    body: `<p class="mb-3 text-sm text-muted-foreground">These upstreams are new, changed or have a finding. While MCP guard and its blocking switch are on, they expose <strong>no tools</strong> until you approve. An approval does not release an upstream whose host is on a blocking threat list or that waits for feed data. Approve or Reject opens a request under <a class="text-primary hover:underline" href="/admin/approvals">Approvals</a>, where you confirm it.</p>${mobileReviews}${table(['Subject', 'Why held', 'Waiting', 'Decision'], state.reviews.map((r) => reviewRow(r, state.now, notes)).join(''), undefined, true)}<p id="review-msg" class="mt-3 text-sm text-destructive" role="status"></p><script>${REVIEW_SCRIPT}</script>`,
  });
}

function head(action?: string): string {
  return `<div class="sd-page-head mb-4 sm:mb-6 flex flex-col gap-2.5 sm:flex-row sm:items-end sm:justify-between"><div class="min-w-0"><h1 class="text-2xl sm:text-[30px] font-bold leading-tight tracking-tight">Protections</h1><p class="mt-1 text-sm sm:text-[15px] text-muted-foreground">What Splicedock checks for upstream MCP servers, skills and Code Mode scripts. Powered by Dockwatch and MCP Guard.</p></div><div class="flex shrink-0 flex-wrap items-center justify-end gap-2">${action ?? ''}</div></div>`;
}

function refreshLink(activeTab: DockwatchTab): string {
  const href = activeTab === 'feeds' ? '/admin/dockwatch' : `/admin/dockwatch?tab=${activeTab}`;
  return linkBtn(href, `${icon('refreshCw')} Refresh`, 'outline', 'id="dw-refresh-link"');
}

function statusPanel(inner: string): string {
  return panel({ title: 'Status', body: inner });
}

type OkState = Extract<DockwatchPageState, { kind: 'ok' }>;

const NO_FEEDS_HINT = { off: 'every built-in feed is switched off', none: 'no built-in feeds configured' } as const;

/** Says whether a hold or a deny takes effect now, not only whether the feeds are fresh. */
function admissionGateCard(state: OkState): string {
  const { switches } = state;
  const required = state.sources.filter((s) => !isCustomSource(s));
  const stale = required.filter((s) => sourceBlocksProxies(s)).length;
  const card = (value: string, hint: string, tone?: 'warn' | 'deny'): string =>
    kpi({ label: 'Admission gate', value, hint, ...(tone ? { tone } : {}) });
  if (switches?.guard === 'off') return card('Off', 'MCP guard is off', 'warn');
  if (switches?.guard === 'audit') return card('Audit only', 'findings do not hide an upstream', 'warn');
  if (switches && !switches.feedsBlock) return card('On', 'threat matches are only logged', 'warn');
  if (stale > 0) return card(`${stale} blocking`, 'stale feed holds admission', 'deny');
  if (required.length > 0) return card('Enforced', 'required feeds fresh');
  return switches?.allFeedsOff ? card('On', NO_FEEDS_HINT.off, 'warn') : card('On', NO_FEEDS_HINT.none);
}

/** Why the sources are not all healthy, and what that means for calls right now. */
function sourcesBanner(state: OkState): string {
  const { switches, sources } = state;
  const note = (text: string): string => `<p class="mb-4 border border-warning/60 p-3 text-sm text-warning">${text}</p>`;
  if (switches?.guard === 'off') return note('MCP guard is off: no MCP upstream is checked.');
  const holds = staleFeedHolds(switches);
  if (sources.length === 0) {
    if (switches?.allFeedsOff && holds) return note('Every built-in feed is switched off, so MCP upstreams can stay hidden.');
    return '<p class="mb-4 text-sm text-muted-foreground">No threat source is configured, so none can hold an upstream.</p>';
  }
  if (sources.some((s) => !isCustomSource(s) && sourceBlocksProxies(s))) {
    return note(`At least one built-in feed is stale or has never been published. ${holds ? 'MCP upstreams stay hidden until it is fresh.' : 'The current switches only log that.'}`);
  }
  return note('At least one custom source is stale or has never been published. It does not hold an upstream.');
}

function summary(state: OkState, healthy: boolean): string {
  const fresh = state.sources.filter((s) => !sourceBlocksProxies(s)).length;
  const newest = state.sources.reduce<number | null>(
    (m, s) => (s.publishedAt !== null && (m === null || s.publishedAt > m) ? s.publishedAt : m),
    null,
  );
  const held = state.reviews?.length;
  const cards = [
    state.sources.length === 0
      ? kpi({ label: 'Feed health', value: '—', hint: state.switches?.allFeedsOff ? NO_FEEDS_HINT.off : 'no threat source configured' })
      : kpi({
          label: 'Feed health',
          value: healthy ? 'Healthy' : 'Degraded',
          hint: `${fresh} of ${state.sources.length} feeds fresh`,
          ...(healthy ? {} : { tone: 'warn' as const }),
        }),
    ...(held === undefined
      ? []
      : [
          kpi({
            label: 'Awaiting approval',
            value: held,
            hint: held === 0 ? 'nothing held' : 'upstreams waiting for a decision',
            ...(held > 0 ? { tone: 'warn' as const } : {}),
          }),
        ]),
    kpi({
      label: 'Latest publish',
      value: newest === null ? '—' : formatRelativeAge(Math.max(0, state.now - newest)),
      hint: `stale after ${formatDuration(state.maxAgeMs)}`,
    }),
    admissionGateCard(state),
  ];
  const gridCls =
    cards.length >= 4
      ? 'mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4'
      : 'mb-4 grid gap-3 sm:grid-cols-3';
  return `<div class="${gridCls}">${cards.join('')}</div>`;
}

export interface DockwatchPoliciesSection {
  readonly mcp?: { readonly view?: McpGuardPolicyView; readonly unavailable?: boolean };
  readonly codeMode?: { readonly view?: CodeModePolicyView; readonly unavailable?: boolean };
}

interface SubtabDef {
  readonly id: DockwatchTab;
  readonly label: string;
  readonly sub: string;
  readonly icon: IconName;
  readonly badge?: string;
  readonly warnBadge?: boolean;
}

const TAB_ACTIVE =
  'min-w-0 overflow-hidden flex flex-col sm:flex-row items-center justify-center sm:justify-between gap-1 sm:gap-2 rounded-lg sm:rounded-xl border border-primary/50 bg-accent px-1.5 py-2 sm:px-4 sm:py-3 text-center sm:text-left text-foreground transition-colors';
const TAB_IDLE =
  'min-w-0 overflow-hidden flex flex-col sm:flex-row items-center justify-center sm:justify-between gap-1 sm:gap-2 rounded-lg sm:rounded-xl border border-transparent sm:border-border bg-transparent sm:bg-card px-1.5 py-2 sm:px-4 sm:py-3 text-center sm:text-left text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors';

function renderSubtabNav(tabs: readonly SubtabDef[], activeTab: DockwatchTab): string {
  const buttons = tabs
    .map((t) => {
      const active = t.id === activeTab;
      const badgeCls = active
        ? 'hidden sm:inline-flex shrink-0 rounded-full bg-primary/20 px-2.5 py-0.5 text-xs font-semibold text-primary'
        : t.warnBadge
          ? 'hidden sm:inline-flex shrink-0 rounded-full bg-warning/20 px-2.5 py-0.5 text-xs font-semibold text-warning'
          : 'hidden sm:inline-flex shrink-0 rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-muted-foreground';
      const badgeHtml = t.badge ? `<span class="${badgeCls}">${escapeHtml(t.badge)}</span>` : '';
      const subCls = active ? 'hidden sm:block mt-0.5 truncate text-[13px] text-foreground/75' : 'hidden sm:block mt-0.5 truncate text-[13px] text-faint';
      return `<button type="button" data-dw-tab="${t.id}" class="${active ? TAB_ACTIVE : TAB_IDLE}"${active ? ' aria-current="page"' : ''}>
<div class="min-w-0 w-full">
<div class="flex flex-col sm:flex-row items-center justify-center sm:justify-start gap-1 sm:gap-2 text-[11.5px] sm:text-[15px] font-semibold leading-tight">${icon(t.icon, 'size-4 shrink-0 text-primary')}<span class="max-w-full truncate">${escapeHtml(t.label)}</span></div>
<div class="${subCls}">${escapeHtml(t.sub)}</div>
</div>${badgeHtml}
</button>`;
    })
    .join('');
  return `<nav aria-label="Dockwatch sections" class="mb-4 sm:mb-6 grid grid-cols-3 gap-1 rounded-xl border border-border bg-card p-1 sm:gap-3 sm:rounded-none sm:border-0 sm:bg-transparent sm:p-0">${buttons}</nav>`;
}

export function renderDockwatchPage(
  state: DockwatchPageState,
  scan?: { readonly view?: ScanPolicyView; readonly unavailable?: boolean },
  policies?: DockwatchPoliciesSection,
  customSources?: CustomSourcesView,
  activeTab: DockwatchTab = 'feeds',
  /** Absent without MCP Guard. `view` is absent when it could not be read. */
  outsideText?: { readonly view?: OutsideTextView; readonly now: number },
): string {
  const bundledSources = state.kind === 'ok' ? state.sources.filter((s) => !s.source.startsWith('custom:')) : [];
  const customById = new Map<string, CustomSourceSummary>(
    (customSources?.sources ?? []).map((s) => [s.id, s]),
  );

  const customHtml = renderCustomSourcesSection(customSources, bundledSources);
  const skillScanHtml = scan ? renderSkillScanSection(scan.view, scan.unavailable) : '';
  const mcpPolicyHtml = policies?.mcp ? renderMcpPolicySection(policies.mcp.view, policies.mcp.unavailable) : '';
  const codeModePolicyHtml = policies?.codeMode
    ? renderCodeModePolicySection(policies.codeMode.view, policies.codeMode.unavailable)
    : '';
  const policySectionsHtml = `${mcpPolicyHtml}${skillScanHtml}${codeModePolicyHtml}`;

  const outsideTextHtml = outsideText ? renderOutsideTextPanel(outsideText.view, outsideText.now) : '';
  const notes: ToolNotes = (review) => aboutTools(outsideText?.view?.servers.find((s) => s.subjectKey === review.subjectKey && s.subjectDigest === review.subjectDigest));

  let feedsBody: string;
  let headerAction = '';
  let heldCount = 0;

  if (state.kind === 'not_configured') {
    feedsBody = statusPanel(
      '<p class="font-semibold">Dockwatch not configured</p><p class="mt-1 text-sm text-muted-foreground">No threat source is fetched on this gateway. Sources are fetched only with <code>mcp_guard.enabled: true</code>.</p>',
    );
  } else if (state.kind === 'disabled') {
    feedsBody = statusPanel(
      `<p class="font-semibold text-warning">Dockwatch enforcement is off</p><p class="mt-1 text-sm text-muted-foreground">The hosts of MCP upstreams and your skills are not compared with threat sources. This switch does not change the other MCP guard checks.</p><div class="mt-3">${linkBtn('/admin/guard/settings', 'Open Guard settings', 'outline')}</div>`,
    );
  } else if (state.kind === 'error') {
    feedsBody = statusPanel(
      `<p class="font-semibold text-destructive">Dockwatch unavailable</p><p class="mt-1 text-sm text-muted-foreground">${escapeHtml(state.message)}</p><div class="mt-3">${linkBtn('/admin/dockwatch', 'Retry', 'outline')}</div>`,
    );
  } else {
    heldCount = state.reviews?.length ?? 0;
    const healthy = state.sources.length > 0 && state.sources.every((s) => !sourceBlocksProxies(s));
    const holds = staleFeedHolds(state.switches);
    const mayHold = holds && state.sources.some((s) => !isCustomSource(s) && sourceBlocksProxies(s));
    const badge = healthy
      ? tag('healthy', 'Healthy')
      : state.sources.length === 0
        ? tag('', 'no sources')
        : tag('degraded', mayHold ? 'Degraded — remote MCP proxies may be on hold' : 'Degraded');
    const meta = `stale after ${formatDuration(state.maxAgeMs)} · ${state.sources.length} source${state.sources.length === 1 ? '' : 's'} · checked ${new Date(state.now).toISOString()}`;
    const banner = healthy && state.switches?.guard !== 'off' ? '' : sourcesBanner(state);
    const manageAction = customHtml
      ? `<div class="flex flex-wrap items-center gap-2">${badge}${btn('Sources & Wizard →', { variant: 'outline', compact: true, attrs: 'data-dw-goto="sources"' })}</div>`
      : badge;
    const mobileSources = `<div class="divide-y divide-border md:hidden">${state.sources.map((s) => mobileSourceHealthCard(s, state.now, customById)).join('')}</div>`;
    const sourcesPanel = panel({
      title: 'Sources',
      action: manageAction,
      body: `<p class="mb-3 text-xs text-faint">${escapeHtml(meta)}</p>${mobileSources}${table(['Source', 'Mode', 'Status', 'Revision', 'Published', 'Indicators'], state.sources.map((s) => sourceRow(s, state.now, customById, holds)).join(''), undefined, true)}`,
    });
    headerAction = `${heldCount > 0 ? tag('held', `${heldCount} awaiting approval`) : ''}${refreshLink(activeTab)}`;
    feedsBody = `${summary(state, healthy)}${banner}${reviewsPanel(state, notes)}${outsideTextHtml}${sourcesPanel}${eventLog(state)}`;
  }

  // It has nothing to do with the threat sources, so it is there without them as well.
  if (state.kind !== 'ok' && outsideTextHtml) feedsBody += `<div class="mt-4">${outsideTextHtml}</div>`;

  const hasSecondaryTabs = Boolean(customHtml || policySectionsHtml);
  if (!hasSecondaryTabs) {
    return `${head(headerAction)}${feedsBody}<script>${DOCKWATCH_CHROME_SCRIPT}</script>`;
  }

  const judgeMode = policies?.codeMode?.view?.policy.mode;
  // A featured source that is off is an offer, not a source of this gateway.
  const customCount = customSources?.sources?.filter((s) => s.featured === undefined || s.activeVersion !== null).length;
  const tabs: SubtabDef[] = [
    {
      id: 'feeds',
      label: 'Feeds & Health',
      sub: 'Feed status & reviews',
      icon: 'activity',
      ...(heldCount > 0 ? { badge: `${heldCount} waiting`, warnBadge: true } : {}),
    },
    {
      id: 'sources',
      label: 'Sources & Wizard',
      sub: 'Threat sources & wizard',
      icon: 'layers',
      ...(customCount !== undefined ? { badge: `${customCount} source${customCount === 1 ? '' : 's'}` } : {}),
    },
    {
      id: 'policies',
      label: 'Defense Policies',
      sub: 'MCP Guard, Skill Scan & Judge',
      icon: 'shield',
      ...(judgeMode ? { badge: judgeMode } : {}),
    },
  ];

  const effectiveTab: DockwatchTab =
    activeTab === 'sources' && !customHtml
      ? 'feeds'
      : activeTab === 'policies' && !policySectionsHtml
        ? 'feeds'
        : activeTab;

  const sourcesTabHtml =
    customHtml ||
    panel({
      title: 'Registry',
      body: '<p class="text-sm text-muted-foreground">No extensible source registry is wired on this gateway.</p>',
    });

  const policiesNav = policySectionsHtml
    ? `<div class="mb-4 flex flex-wrap items-center gap-2 font-mono text-xs uppercase text-faint"><span>Jump to:</span>${mcpPolicyHtml ? '<a href="#dw-policy-mcp" class="border border-border px-2 py-0.5 text-muted-foreground hover:border-primary hover:text-primary">MCP Guard</a>' : ''}${skillScanHtml ? '<a href="#dw-policy-skill" class="border border-border px-2 py-0.5 text-muted-foreground hover:border-primary hover:text-primary">Skill Scan</a>' : ''}${codeModePolicyHtml ? '<a href="#dw-policy-codemode" class="border border-border px-2 py-0.5 text-muted-foreground hover:border-primary hover:text-primary">Code Mode Judge</a>' : ''}</div>`
    : '';

  const policiesTabHtml = policySectionsHtml
    ? `${policiesNav}<div class="space-y-4">${mcpPolicyHtml ? `<div id="dw-policy-mcp">${mcpPolicyHtml}</div>` : ''}${skillScanHtml ? `<div id="dw-policy-skill">${skillScanHtml}</div>` : ''}${codeModePolicyHtml ? `<div id="dw-policy-codemode">${codeModePolicyHtml}</div>` : ''}</div>`
    : panel({
        title: 'Policies',
        body: '<p class="text-sm text-muted-foreground">No runtime defense policy editors are wired on this gateway.</p>',
      });

  const judgeBadge = judgeMode ? tag(judgeMode, `judge: ${judgeMode}`) : '';

  return `${head(`${judgeBadge}${headerAction}`)}${renderSubtabNav(tabs, effectiveTab)}
<div data-dw-panel="feeds" class="${effectiveTab === 'feeds' ? '' : 'hidden'}">${feedsBody}</div>
<div data-dw-panel="sources" class="${effectiveTab === 'sources' ? '' : 'hidden'}">${sourcesTabHtml}</div>
<div data-dw-panel="policies" class="${effectiveTab === 'policies' ? '' : 'hidden'}">${policiesTabHtml}</div>
<script>${DOCKWATCH_CHROME_SCRIPT}</script>`;
}
