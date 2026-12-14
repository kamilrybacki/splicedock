// Dockwatch feed-health page (ADR 0017). Server-rendered port of the Lovable section:
// healthy/degraded badge, per-source revision/age/indicator counts, and the
// not-configured / error states. A source "blocks remote MCP proxies" when it is
// stale or has never published (the guard fails closed).

import { escapeHtml } from '../components.js';
import { icon, linkBtn, panel, tag } from '../ui.js';

export interface DockwatchPageSource {
  readonly source: string;
  readonly revision: number | null;
  readonly publishedAt: number | null;
  readonly fresh: boolean;
  readonly indicatorCounts: Readonly<Record<string, number>>;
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

function sourceRow(s: DockwatchPageSource, now: number): string {
  const blocks = sourceBlocksProxies(s);
  const age = s.publishedAt === null ? '—' : formatRelativeAge(Math.max(0, now - s.publishedAt));
  const ageTitle = s.publishedAt === null ? '' : ` title="${escapeHtml(new Date(s.publishedAt).toISOString())}"`;
  const chips = Object.entries(s.indicatorCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, n]) => tag('', `${kind} ${n}`))
    .join(' ');
  return `<li class="border-b border-border-strong p-3.5 last:border-b-0">
<div class="flex flex-wrap items-center gap-2"><span class="font-mono text-sm font-semibold">${escapeHtml(s.source)}</span>${tag(s.fresh ? 'healthy' : 'degraded', s.fresh ? 'fresh' : 'stale')}${blocks ? tag('deny', 'Blocks remote MCP proxies') : ''}</div>
<dl class="mt-2 grid grid-cols-2 gap-3 text-xs"><div><dt class="font-mono uppercase text-faint">Revision</dt><dd>${s.revision === null ? 'never published' : escapeHtml(String(s.revision))}</dd></div><div><dt class="font-mono uppercase text-faint">Age</dt><dd${ageTitle}>${escapeHtml(age)}</dd></div></dl>
<div class="mt-2 flex flex-wrap gap-1">${chips}</div>
</li>`;
}

function head(action?: string): string {
  return `<div class="mb-6 flex items-end justify-between gap-3"><div><h1 class="text-3xl font-bold tracking-tight sm:text-4xl">Dockwatch</h1><p class="mt-1 text-muted-foreground">Threat-feed freshness gating remote MCP proxies.</p></div>${action ?? ''}</div>`;
}

const REFRESH = linkBtn('/admin/dockwatch', `${icon('refreshCw')} Refresh`, 'outline');

export function renderDockwatchPage(state: DockwatchPageState): string {
  if (state.kind === 'not_configured') {
    return `${head()}${panel({ title: 'Status', body: '<p class="font-semibold">Dockwatch not configured</p><p class="mt-1 text-sm text-muted-foreground">No Dockwatch feeds are configured on this gateway.</p>' })}`;
  }
  if (state.kind === 'disabled') {
    return `${head()}${panel({ title: 'Status', body: `<p class="font-semibold text-warning">Dockwatch enforcement is off</p><p class="mt-1 text-sm text-muted-foreground">Remote MCP proxies are admitted without indicator checks (fail-open). Feed health is not enforced.</p><div class="mt-3">${linkBtn('/admin/config', 'Open Config → Features', 'outline')}</div>` })}`;
  }
  if (state.kind === 'error') {
    return `${head()}${panel({ title: 'Status', body: `<p class="font-semibold text-destructive">Dockwatch unavailable</p><p class="mt-1 text-sm text-muted-foreground">${escapeHtml(state.message)}</p><div class="mt-3">${linkBtn('/admin/dockwatch', 'Retry', 'outline')}</div>` })}`;
  }
  const healthy = state.sources.length > 0 && state.sources.every((s) => !sourceBlocksProxies(s));
  const badge = healthy ? tag('healthy', 'Healthy') : tag('degraded', 'Degraded — remote MCP proxies may be on hold');
  const meta = `stale after ${formatDuration(state.maxAgeMs)} · ${state.sources.length} source${state.sources.length === 1 ? '' : 's'} · checked ${new Date(state.now).toISOString()}`;
  const banner = healthy
    ? ''
    : '<p class="mb-3 border border-warning/60 p-3 text-sm text-warning">At least one source is stale or has never been published. Remote MCP proxies may remain on hold.</p>';
  const rows = state.sources.map((s) => sourceRow(s, state.now)).join('');
  return `<meta http-equiv="refresh" content="60">${head(REFRESH)}${banner}${panel({
    title: 'Sources',
    action: badge,
    body: `<p class="mb-3 font-mono text-[11px] uppercase text-faint">${escapeHtml(meta)}</p><ul class="-mx-3.5 -mb-3.5 border-t border-border-strong">${rows}</ul>`,
    bodyCls: 'p-3.5',
  })}`;
}
