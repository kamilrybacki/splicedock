// Tools list page: port of the redesign's routes/tools.index.tsx. The
// redesign's Health column has no backend and is omitted; the Policy tag is
// derived from the effective rule lists. The add-tool wizard lives at
// /admin/tools/new.
//
// Returns the inner body for /admin/tools (between <main>...</main>); the
// caller is responsible for HEAD, NAV, and FOOT.
//
// All user-controlled values are HTML-escaped. Client-side filtering uses
// Alpine.js with a `data-tool` attribute, so no tool name is ever embedded
// in a JS string literal.

import type { ToolProposalView } from '../../../../../tools/adapters/proposals.js';
import { escapeHtml } from '../components.js';
import { FIELD, icon, linkBtn, pageHead, panel, tag } from '../ui.js';
import { renderProposedToolsPanel, renderToolAuthoringBanner } from './tool-authoring-banner.js';

interface ToolRow {
  tool: string;
  driver?: string;
  source?: string;
  /** What the tool does, from its config `description` (optional for mcp_proxy). */
  description?: string;
  file_policy: unknown;
  override: unknown;
  effective: unknown;
}

interface Metric {
  tool: string;
  total: number;
  allow: number;
  deny: number;
  /** Optional 24 hourly buckets covering the past 24h. Empty/absent when unavailable. */
  buckets_24h?: number[];
}

interface DenyEntry {
  ts: number;
  tool: string;
  rule?: string;
}

export interface ToolsViewInput {
  policies: ToolRow[];
  recent_denies: DenyEntry[];
  metrics: Metric[];
  /** Caller passes the pending approvals count; 0 if approvals are not wired. */
  pending_approvals_count?: number;
  /** Agent-proposed runtime tool drafts awaiting operator review. */
  proposals?: readonly ToolProposalView[];
}

const FILTER_EXPR =
  "!q || ($el.dataset.tool + ' ' + ($el.dataset.desc || '')).toLowerCase().includes(q.toLowerCase())";

/** Descriptions are often long; the table shows the first line, the full text sits in the tooltip. */
const DESC_MAX = 160;

function firstLine(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? '';
  return line.length > DESC_MAX ? `${line.slice(0, DESC_MAX - 1).trimEnd()}…` : line;
}

function descriptionCell(description: string | undefined): string {
  const full = description?.trim();
  if (!full) {
    return '<p class="mt-0.5 text-[11px] italic text-faint">No description — add <code>description</code> to the tool config.</p>';
  }
  return `<p class="mt-0.5 max-w-xl text-[11px] leading-snug text-muted-foreground" title="${escapeHtml(full)}">${escapeHtml(firstLine(full))}</p>`;
}

/** Fallback driver label when an older test fixture omits `driver`. */
const DEFAULT_DRIVER = 'cli_passthrough';

function hasEntries(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0;
}

/** The redesign shows one policy mode; ours is derived from the effective rule lists. */
function policyMode(effective: unknown): string {
  if (!effective || typeof effective !== 'object') return '—';
  const p = effective as Record<string, unknown>;
  if (hasEntries(p['allow_subcommands']) || hasEntries(p['allow_subcommand_paths'])) return 'allowlist';
  if (hasEntries(p['deny_subcommands']) || hasEntries(p['deny_subcommand_paths'])) return 'denylist';
  return 'open';
}

const MODE_TONE: Readonly<Record<string, string>> = { allowlist: 'allow', denylist: 'deny' };

function policyTag(mode: string): string {
  return tag(MODE_TONE[mode] ?? mode, mode);
}

function denyRate(m: Metric | undefined): string {
  const decided = (m?.allow ?? 0) + (m?.deny ?? 0);
  return decided === 0 ? '—' : `${(((m?.deny ?? 0) / decided) * 100).toFixed(1)}%`;
}

function calls24h(m: Metric | undefined): string {
  const buckets = m?.buckets_24h;
  if (!buckets || buckets.length === 0) return '—';
  return buckets.reduce((a, b) => a + b, 0).toLocaleString('en');
}

function renderToolRow(p: ToolRow, m: Metric | undefined): string {
  const toolEsc = escapeHtml(p.tool);
  const href = `/admin/tools/${encodeURIComponent(p.tool)}`;
  const driverLabel = escapeHtml(p.driver ?? DEFAULT_DRIVER);
  const sourceLabel = p.override ? 'override' : escapeHtml(p.source ?? 'file');
  return `<tr data-tool="${toolEsc}" data-desc="${escapeHtml(p.description?.trim() ?? '')}" x-show="${FILTER_EXPR}" class="border-b border-border hover:bg-secondary">
<td class="px-3 py-2.5"><a href="${escapeHtml(href)}" class="font-mono text-sm text-foreground hover:text-primary">${toolEsc}</a>${descriptionCell(p.description)}</td>
<td class="px-3 py-2.5 font-mono">${driverLabel}</td>
<td class="px-3 py-2.5">${policyTag(policyMode(p.effective))}</td>
<td class="px-3 py-2.5 text-right font-mono tabular-nums">${calls24h(m)}</td>
<td class="px-3 py-2.5 text-right font-mono tabular-nums">${denyRate(m)}</td>
<td class="px-3 py-2.5 font-mono text-faint">${sourceLabel}</td>
</tr>`;
}

const TH = 'px-3 py-2.5 font-normal';
const TH_NUM = 'px-3 py-2.5 text-right font-normal';

function searchBox(): string {
  return `<label class="relative w-48">
<span class="sr-only">Search tools</span>
<span class="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-faint">${icon('search')}</span>
<input type="search" placeholder="search…" x-model="q" class="${FIELD} py-1 pl-7 text-xs" />
</label>`;
}

function emptyTools(): string {
  return `<div class="py-10 text-center">
<p class="text-muted-foreground">No tools yet.</p>
<a href="/admin/tools/new" class="mt-2 inline-block font-mono text-xs uppercase text-primary">Add your first tool →</a>
</div>`;
}

function toolsTable(rows: string): string {
  return `<div class="overflow-x-auto"><table class="w-full text-xs">
<thead class="text-left font-mono uppercase text-faint"><tr class="border-b border-border-strong">
<th class="${TH}">Tool</th><th class="${TH}">Driver</th><th class="${TH}">Policy</th><th class="${TH_NUM}">24h</th><th class="${TH_NUM}">Deny rate</th><th class="${TH}">Source</th>
</tr></thead>
<tbody>${rows}</tbody>
</table></div>`;
}

function renderToolsPanel(view: ToolsViewInput): string {
  const metricsByTool = new Map(view.metrics.map((m) => [m.tool, m]));
  const rows = view.policies
    .slice()
    .sort((a, b) => a.tool.localeCompare(b.tool))
    .map((p) => renderToolRow(p, metricsByTool.get(p.tool)))
    .join('');
  const count = `${view.policies.length} tool${view.policies.length === 1 ? '' : 's'}`;
  if (view.policies.length === 0) return panel({ title: count, body: emptyTools() });
  return `<div x-data="{ q: '' }">${panel({ title: count, action: searchBox(), body: toolsTable(rows) })}</div>`;
}

export function renderToolsPage(view: ToolsViewInput): string {
  return `${pageHead('Tools', 'Register, inspect and govern the tools your agents can reach.', linkBtn('/admin/tools/new', `${icon('plus')}Add tool`))}
${renderToolAuthoringBanner()}
${renderProposedToolsPanel(view.proposals)}
${renderToolsPanel(view)}`;
}
