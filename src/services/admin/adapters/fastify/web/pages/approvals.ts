// Approvals page: port of the redesign's routes/approvals.tsx.
//
// Status chips, then a master-detail grid (list of rows + detail panel for the
// selected one, chosen with ?id=). On the pending tab, small screens get the
// swipe deck instead of the grid; /admin/swipe redirects here.
//
// Security:
//   - Every user-controlled value (id, tool, rule, matched, argv, cwd) is
//     HTML-escaped server-side via escapeHtml().
//   - The approval id is encodeURIComponent'd on the client before being
//     embedded into the API path, and read from data-* attributes only.
//
// Endpoints used by client JS:
//   POST /api/v1/approvals/:id/approve
//   POST /api/v1/approvals/:id/reject

import { escapeHtml } from '../components.js';
import { icon, pageHead, panel, strongConsentHint, tag } from '../ui.js';
import type { SkillReviewView } from '../types.js';
import { renderSwipePage } from './swipe.js';

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'reserved'
  | 'consumed'
  | 'failed';

export interface ApprovalRowSummary {
  id: string;
  tool: string;
  argv: string[];
  rule: string;
  matched: string | null;
  status: ApprovalStatus;
  requested_at: number;
  expires_at: number;
  /** Resolved working directory the approval is bound to; null for legacy rows. */
  cwd?: string | null;
  approval_context?: string | null;
  consent_method?: string | null;
  /** Scanner findings behind a skill_review request (untrusted; escaped on render). */
  skill_review?: SkillReviewView | null;
}

export interface ApprovalRowDetail extends ApprovalRowSummary {
  approved_at: number | null;
  approved_by: string | null;
  consumed_at: number | null;
}

export interface ApprovalsPageInput {
  rows: ApprovalRowSummary[];
  activeTab: string;
  /** Row shown in the detail panel; defaults to the first row. */
  selectedId?: string;
}

export interface ApprovalDetailInput {
  row: ApprovalRowDetail;
}

const ACTION_SCRIPT = `
(function () {
  function updateCountdowns() {
    var nodes = document.querySelectorAll('.countdown[data-expires]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var exp = +el.dataset.expires;
      var diff = exp - Date.now();
      if (!isFinite(exp)) { el.textContent = ''; continue; }
      if (diff <= 0) { el.textContent = 'expired'; continue; }
      var m = Math.floor(diff / 60000);
      var s = Math.floor((diff % 60000) / 1000);
      el.textContent = 'expires in ' + m + 'm ' + s + 's';
    }
  }
  updateCountdowns();
  setInterval(updateCountdowns, 1000);

  window.handleApproval = async function (btn, action) {
    var id = btn.dataset.id;
    if (!id) return;
    var card = btn.closest('.approval-card');
    var buttons = card ? card.querySelectorAll('button') : [btn];
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = true;
    try {
      var res = await fetch('/api/v1/approvals/' + encodeURIComponent(id) + '/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (res.ok) {
        var redirect = btn.dataset.redirect || '/admin/approvals?status=pending';
        location.href = redirect;
      } else {
        for (var j = 0; j < buttons.length; j++) buttons[j].disabled = false;
        btn.textContent = 'failed';
      }
    } catch (_) {
      for (var k = 0; k < buttons.length; k++) buttons[k].disabled = false;
      btn.textContent = 'failed';
    }
  };
})();
`;

const TABS: ReadonlyArray<string> = [
  'pending', 'approved', 'rejected', 'expired', 'reserved', 'consumed', 'failed', 'all', 'grant', 'automatic',
];

const TAB_LABEL: Readonly<Record<string, string>> = { grant: 'Grant history', automatic: 'Automatic approvals' };

function tabLabel(t: string): string {
  return TAB_LABEL[t] ?? t;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function findingsBlock(view: SkillReviewView): string {
  if (view.findings.length === 0) return '<p class="text-xs text-muted-foreground">No findings recorded.</p>';
  return `<ul class="mt-1 space-y-1 text-xs">${view.findings.slice(0, 20).map(finding => `<li class="border border-border p-2">
<div class="flex flex-wrap items-baseline gap-2"><span class="font-mono text-foreground">${escapeHtml(truncate(finding.ruleId, 80))}</span><span class="font-mono text-[11px] uppercase text-warning">${escapeHtml(finding.severity)}</span></div>
<div class="font-mono text-[11px] text-faint">${escapeHtml(truncate(finding.file || '(skill)', 160))}:${escapeHtml(String(finding.line))}</div>
<pre class="mt-1 whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">${escapeHtml(truncate(finding.excerpt, 160))}</pre>
</li>`).join('')}</ul>`;
}

function iso(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts)) return '—';
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

function renderChips(activeTab: string, count: number): string {
  const chips = TABS.filter((t) => t !== 'automatic').map((t) => {
    const active = t === activeTab;
    const cls = active
      ? 'border-primary bg-primary text-primary-foreground'
      : 'border-border text-muted-foreground hover:bg-secondary';
    const n = active ? ` <span class="opacity-70">${count}</span>` : '';
    const current = active ? ' aria-current="page"' : '';
    return `<a href="/admin/approvals?status=${encodeURIComponent(t)}"${current} class="border px-2.5 py-1 font-mono text-xs uppercase ${cls}">${escapeHtml(tabLabel(t))}${n}</a>`;
  }).join('');
  return `<nav aria-label="Status" class="mb-4 flex flex-wrap gap-1">${chips}
<a href="/admin/approvals?status=automatic" class="ml-auto self-center font-mono text-[11px] uppercase text-faint hover:text-primary">Automatic approvals →</a>
</nav>`;
}

function listItem(row: ApprovalRowSummary, activeTab: string, selected: boolean): string {
  const href = `/admin/approvals?status=${encodeURIComponent(activeTab)}&id=${encodeURIComponent(row.id)}`;
  const cls = selected ? 'border-primary bg-accent' : 'border-border hover:bg-secondary';
  return `<li id="approval-${escapeHtml(row.id)}"><a href="${escapeHtml(href)}" class="block border p-2.5 ${cls}"${selected ? ' aria-current="true"' : ''}>
<div class="flex items-center justify-between gap-2 font-mono text-sm"><span class="truncate">${escapeHtml(row.tool)}</span>${tag(row.status)}</div>
<code class="mt-1 block truncate text-xs text-muted-foreground">${escapeHtml(row.argv.join(' '))}</code>
</a></li>`;
}

function listPanel(rows: ApprovalRowSummary[], activeTab: string, selectedId: string | undefined): string {
  const body = rows.length
    ? `<ul class="space-y-1">${rows.map((r) => listItem(r, activeTab, r.id === selectedId)).join('')}</ul>`
    : `<p class="py-6 text-center text-sm text-muted-foreground">No ${escapeHtml(tabLabel(activeTab))} approvals.</p>`;
  return panel({ title: `${rows.length} ${escapeHtml(tabLabel(activeTab))}`, body });
}

function dtdd(label: string, value: string, ddCls = ''): string {
  return `<dt class="font-mono uppercase text-faint">${escapeHtml(label)}</dt><dd class="min-w-0 break-words ${ddCls}">${value}</dd>`;
}

/** The cwd is part of what the operator approves, so it is always shown.
 *  Legacy rows (created before the cwd binding) have none and can never be
 *  consumed. */
function cwdValue(cwd: string | null | undefined): string {
  return `<code class="font-mono">${cwd ? escapeHtml(cwd) : '(legacy: none recorded; cannot be consumed)'}</code>`;
}

function isDetail(row: ApprovalRowSummary | ApprovalRowDetail): row is ApprovalRowDetail {
  return 'approved_at' in row;
}

function detailBody(row: ApprovalRowSummary | ApprovalRowDetail, redirect: string): string {
  const id = escapeHtml(row.id);
  const pending = row.status === 'pending';
  const expires = pending
    ? `<span class="countdown text-warning" data-expires="${escapeHtml(String(row.expires_at))}">expires in …</span>`
    : escapeHtml(iso(row.expires_at));
  const consent = `<span class="flex items-center gap-1.5">${escapeHtml(row.consent_method ?? '—')}${strongConsentHint()}</span>`;
  const rows = [
    dtdd('Tool', `<span class="font-mono">${escapeHtml(row.tool)}</span>`),
    dtdd('Status', tag(row.status)),
    dtdd('Requested', `<span class="font-mono">${escapeHtml(iso(row.requested_at))}</span>`),
    dtdd('Expires', `<span class="font-mono">${expires}</span>`),
    dtdd('Consent', consent),
    dtdd('Rule', `<span class="font-mono">${escapeHtml(row.rule)}</span>`),
    row.matched ? dtdd('Matched', `<span class="font-mono">${escapeHtml(row.matched)}</span>`) : '',
    dtdd('cwd', cwdValue(row.cwd)),
    row.approval_context ? dtdd('Context', escapeHtml(row.approval_context)) : '',
    row.skill_review ? dtdd('Skill', `<span class="font-mono">${escapeHtml(truncate(row.skill_review.skill_path, 160))}</span>`) : '',
    row.skill_review ? dtdd('Findings', findingsBlock(row.skill_review)) : '',
  ];
  if (isDetail(row)) {
    if (row.approved_at) rows.push(dtdd('Decided', `<span class="font-mono">${escapeHtml(iso(row.approved_at))}</span>${row.approved_by ? ` by <code class="font-mono">${escapeHtml(row.approved_by)}</code>` : ''}`));
    if (row.consumed_at) rows.push(dtdd('Consumed', `<span class="font-mono">${escapeHtml(iso(row.consumed_at))}</span>`));
  }
  const json = escapeHtml(JSON.stringify({ tool: row.tool, argv: row.argv }, null, 2));
  const data = `data-id="${id}" data-redirect="${escapeHtml(redirect)}"`;
  const actions = pending
    ? `<div class="mt-4 grid grid-cols-2 gap-2">
<button type="button" class="inline-flex items-center justify-center gap-1.5 border border-destructive px-3 py-2.5 font-mono text-xs uppercase tracking-wide text-destructive transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40" ${data} onclick="handleApproval(this, 'reject')">${icon('x')}Reject</button>
<button type="button" class="inline-flex items-center justify-center gap-1.5 bg-primary px-3 py-2.5 font-mono text-xs uppercase tracking-wide text-primary-foreground transition-colors hover:bg-primary/85 disabled:pointer-events-none disabled:opacity-40" ${data} onclick="handleApproval(this, 'approve')">${icon('check')}Approve</button>
</div>`
    : '<p class="mt-4 font-mono text-[11px] uppercase text-faint">not pending; no actions available</p>';
  return `<dl class="grid grid-cols-[7rem_minmax(0,1fr)] gap-y-2 text-xs">${rows.join('')}</dl>
<pre class="mt-4 overflow-x-auto border border-border bg-background p-3 font-mono text-xs">${json}</pre>
${actions}`;
}

function detailPanel(row: ApprovalRowSummary | ApprovalRowDetail, redirect: string): string {
  return `<article class="approval-card">${panel({
    title: `Request <span class="text-faint">${escapeHtml(row.id)}</span>`,
    action: `<a href="/admin/approvals/${escapeHtml(encodeURIComponent(row.id))}" class="font-mono text-[11px] uppercase text-primary hover:underline">Permalink</a>`,
    body: detailBody(row, redirect),
  })}</article>`;
}

function emptyQueue(): string {
  return `<div class="sd-card py-16 text-center">
<span class="mx-auto inline-flex size-10 items-center justify-center border border-success/60 text-success">${icon('check', 'size-5')}</span>
<p class="mt-3 text-sm text-muted-foreground">Queue clear. Nothing to swipe.</p>
</div>`;
}

export function renderApprovalsPage(view: ApprovalsPageInput): string {
  const active = TABS.includes(view.activeTab) ? view.activeTab : 'pending';
  const rows = view.rows;
  const selected = rows.find((r) => r.id === view.selectedId) ?? rows[0];
  // A deep link to one request (?id=…) shows that request, not the swipe deck.
  const swipe = active === 'pending' && !rows.some((r) => r.id === view.selectedId);
  const redirect = `/admin/approvals?status=${encodeURIComponent(active)}`;
  let content: string;
  if (swipe && rows.length === 0) {
    content = `<div class="hidden md:block">${emptyQueue()}</div><div class="md:hidden">${renderSwipePage()}</div>`;
  } else {
    const grid = `<div class="${swipe ? 'hidden md:grid' : 'grid'} gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
${listPanel(rows, active, selected?.id)}
${selected ? detailPanel(selected, redirect) : ''}
</div>`;
    content = swipe ? `<div class="md:hidden">${renderSwipePage()}</div>${grid}` : grid;
  }
  return `<script>${ACTION_SCRIPT}</script>
${pageHead('Approvals', 'Calls that wait for a human before they run.')}
${renderChips(active, rows.length)}
${content}`;
}

export function renderApprovalDetail(view: ApprovalDetailInput): string {
  const row = view.row;
  const redirect = `/admin/approvals/${encodeURIComponent(row.id)}`;
  return `<script>${ACTION_SCRIPT}</script>
<p class="mb-4"><a href="/admin/approvals?status=pending" class="inline-flex items-center gap-1 font-mono text-[11px] uppercase text-muted-foreground hover:text-primary">← back to approvals</a></p>
${pageHead('Approval', 'One request, in full.')}
<div class="max-w-3xl">${detailPanel(row, redirect)}</div>`;
}
