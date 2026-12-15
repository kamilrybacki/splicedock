// Approvals page (/admin/approvals & /admin/approvals/:id).
//
// Modern filter bar + master-detail layout matching the SpliceDock redesign
// (Space Grotesk, rounded-xl cards, status pills, command-first decision card).
// On the plain pending tab, small screens (< md) render the mobile swipe deck.
//
// Security:
//   - Every user-controlled value (id, tool, rule, matched, argv, cwd) is
//     HTML-escaped server-side via escapeHtml().
//   - The approval id is encodeURIComponent'd on the client before being
//     embedded into the API path, and read from data-* attributes only.
//   - Inline scripts use DOM APIs only (never innerHTML).
//
// Endpoints used by client JS:
//   POST /api/v1/approvals/:id/approve
//   POST /api/v1/approvals/:id/reject

import { escapeHtml } from '../components.js';
import { btnCls, icon, linkBtn, pageHead, panel, strongConsentHint, tag } from '../ui.js';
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
    var buttons = card ? card.querySelectorAll('button[data-id]') : [btn];
    var statusEl = card ? card.querySelector('[data-approval-error]') : null;
    if (statusEl) statusEl.textContent = '';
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
        var msg = 'Decision failed (HTTP ' + res.status + ').';
        try {
          var j = await res.json();
          if (j && j.error && j.error.message) msg = j.error.message;
        } catch (_) {}
        if (statusEl) statusEl.textContent = msg;
        else btn.textContent = 'Failed';
      }
    } catch (_) {
      for (var k = 0; k < buttons.length; k++) buttons[k].disabled = false;
      if (statusEl) statusEl.textContent = 'Could not reach the gateway.';
      else btn.textContent = 'Failed';
    }
  };
})();
`;

const PRIMARY_TABS: ReadonlyArray<string> = ['pending', 'approved', 'rejected', 'expired', 'all'];
const SECONDARY_TABS: ReadonlyArray<string> = ['reserved', 'consumed', 'failed', 'grant'];
const TABS: ReadonlyArray<string> = [...PRIMARY_TABS, ...SECONDARY_TABS, 'automatic'];

const TAB_LABEL: Readonly<Record<string, string>> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired',
  reserved: 'Reserved',
  consumed: 'Consumed',
  failed: 'Failed',
  all: 'All',
  grant: 'Grant history',
  automatic: 'Automatic approvals',
};

function tabLabel(t: string): string {
  return TAB_LABEL[t] ?? t;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function iso(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts)) return '—';
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function formatCommand(tool: string, argv: readonly string[]): string {
  return argv.length > 0 ? `${tool} ${argv.join(' ')}` : tool;
}

function findingsBlock(view: SkillReviewView): string {
  if (view.findings.length === 0) return '<p class="text-xs text-muted-foreground">No findings recorded.</p>';
  return `<ul class="mt-2 space-y-2 text-xs">${view.findings
    .slice(0, 20)
    .map(
      (finding) => `<li class="rounded-lg border border-border bg-card p-2.5">
<div class="flex flex-wrap items-center justify-between gap-2">
  <span class="font-mono font-semibold text-foreground">${escapeHtml(truncate(finding.ruleId, 80))}</span>
  ${tag(finding.severity === 'critical' || finding.severity === 'high' ? 'deny' : 'suspicious', finding.severity)}
</div>
<div class="mt-1 font-mono text-[11px] text-faint">${escapeHtml(truncate(finding.file || '(skill)', 160))}:${escapeHtml(String(finding.line))}</div>
<pre class="mt-1.5 whitespace-pre-wrap break-all rounded-md bg-secondary/60 p-2 font-mono text-[11px] text-muted-foreground">${escapeHtml(truncate(finding.excerpt, 160))}</pre>
</li>`,
    )
    .join('')}</ul>`;
}

function filterPill(t: string, activeTab: string, count: number): string {
  const active = t === activeTab;
  const cls = active
    ? 'bg-accent text-accent-foreground font-semibold border-primary/35'
    : 'border-transparent text-muted-foreground hover:bg-secondary hover:text-foreground';
  const badge = active
    ? `<span class="rounded-full bg-background/70 px-1.5 py-px font-mono text-[11px] font-semibold text-foreground">${count}</span>`
    : '';
  const current = active ? ' aria-current="page"' : '';
  return `<a href="/admin/approvals?status=${encodeURIComponent(t)}"${current} class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors ${cls}">${escapeHtml(tabLabel(t))}${badge}</a>`;
}

function renderFilterBar(activeTab: string, count: number): string {
  const primary = PRIMARY_TABS.map((t) => filterPill(t, activeTab, count)).join('');
  const secondary = SECONDARY_TABS.map((t) => filterPill(t, activeTab, count)).join('');
  return `<div class="mb-4 sm:mb-5 space-y-2">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <nav aria-label="Status" class="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">${primary}</nav>
    <div class="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div class="flex items-center gap-0.5 rounded-xl border border-border bg-card/60 p-1">${secondary}</div>
    </div>
  </div>
</div>`;
}

function listItem(row: ApprovalRowSummary, activeTab: string, selected: boolean): string {
  const href = `/admin/approvals?status=${encodeURIComponent(activeTab)}&id=${encodeURIComponent(row.id)}`;
  const cls = selected
    ? 'border-primary/50 bg-accent/35 shadow-sm'
    : 'border-border bg-background/50 hover:border-border-strong hover:bg-secondary/60';
  const cmd = formatCommand(row.tool, row.argv);
  const countdown =
    row.status === 'pending'
      ? `<span class="countdown shrink-0 font-mono text-[11px] font-medium text-warning" data-expires="${escapeHtml(String(row.expires_at))}">pending</span>`
      : `<span class="shrink-0 font-mono text-[11px] text-faint">${escapeHtml(iso(row.requested_at).slice(5, 16))}</span>`;
  return `<li id="approval-${escapeHtml(row.id)}"><a href="${escapeHtml(href)}" class="block rounded-xl border p-3 transition-colors ${cls}"${selected ? ' aria-current="true"' : ''}>
  <div class="flex items-center justify-between gap-2">
    <span class="truncate font-mono text-sm font-semibold text-foreground">${escapeHtml(row.tool)}</span>
    ${tag(row.status)}
  </div>
  <code class="mt-2 block truncate rounded-lg bg-secondary/70 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">${escapeHtml(cmd)}</code>
  <div class="mt-2 flex items-center justify-between gap-2 text-xs">
    <span class="truncate text-faint">${escapeHtml(row.rule)}</span>
    ${countdown}
  </div>
</a></li>`;
}

function listPanel(rows: ApprovalRowSummary[], activeTab: string, selectedId: string | undefined): string {
  const body = rows.length
    ? `<ul class="space-y-2">${rows.map((r) => listItem(r, activeTab, r.id === selectedId)).join('')}</ul>`
    : `<div class="py-8 text-center">
        <p class="text-sm font-medium text-foreground">No ${escapeHtml(tabLabel(activeTab).toLowerCase())} requests</p>
        <p class="mt-1 text-xs text-muted-foreground">Try another filter above or view all approval history.</p>
      </div>`;
  return panel({
    title: `${escapeHtml(tabLabel(activeTab))} requests`,
    action: tag(activeTab === 'pending' && rows.length > 0 ? 'pending' : 'off', String(rows.length)),
    body,
  });
}

function metaField(label: string, valueHtml: string, full = false): string {
  return `<div class="${full ? 'sm:col-span-2 ' : ''}min-w-0">
  <dt class="text-[11.5px] font-medium text-faint">${label}</dt>
  <dd class="mt-0.5 min-w-0 break-words text-[13px] text-foreground">${valueHtml}</dd>
</div>`;
}

/** The cwd is part of what the operator approves, so it is always shown.
 *  Legacy rows (created before the cwd binding) have none and can never be
 *  consumed. */
function cwdValue(cwd: string | null | undefined): string {
  return cwd
    ? `<code class="font-mono text-xs">${escapeHtml(cwd)}</code>`
    : `<code class="font-mono text-xs text-warning">(legacy: none recorded; cannot be consumed)</code>`;
}

function isDetail(row: ApprovalRowSummary | ApprovalRowDetail): row is ApprovalRowDetail {
  return 'approved_at' in row;
}

function detailBody(row: ApprovalRowSummary | ApprovalRowDetail, redirect: string): string {
  const id = escapeHtml(row.id);
  const pending = row.status === 'pending';
  const cmd = formatCommand(row.tool, row.argv);
  const expires = pending
    ? `<span class="countdown font-mono text-xs font-semibold text-warning" data-expires="${escapeHtml(String(row.expires_at))}">expires in …</span>`
    : `<span class="font-mono text-xs text-muted-foreground">${escapeHtml(iso(row.expires_at))}</span>`;
  const consent = `<span class="inline-flex items-center gap-1.5">${escapeHtml(row.consent_method ?? 'Standard')}${strongConsentHint()}</span>`;

  const metaItems = [
    metaField('Rule', `<code class="font-mono text-xs">${escapeHtml(row.rule)}</code>`),
    row.matched ? metaField('Matched', `<code class="font-mono text-xs">${escapeHtml(row.matched)}</code>`) : '',
    metaField('Consent', consent),
    metaField('Requested', `<span class="font-mono text-xs">${escapeHtml(iso(row.requested_at))}</span>`),
    metaField('Expires', expires),
    metaField('Working directory (cwd)', cwdValue(row.cwd), true),
    row.approval_context ? metaField('Context', escapeHtml(row.approval_context), true) : '',
  ];
  if (isDetail(row)) {
    if (row.approved_at) {
      metaItems.push(
        metaField(
          'Decided',
          `<span class="font-mono text-xs">${escapeHtml(iso(row.approved_at))}</span>${row.approved_by ? ` by <code class="font-mono text-xs">${escapeHtml(row.approved_by)}</code>` : ''}`,
          true,
        ),
      );
    }
    if (row.consumed_at) {
      metaItems.push(metaField('Consumed', `<span class="font-mono text-xs">${escapeHtml(iso(row.consumed_at))}</span>`));
    }
  }

  const skillSection = row.skill_review
    ? `<div class="mt-4 rounded-xl border border-warning/40 bg-warning/10 p-3.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-semibold text-warning">Skill review · Findings</span>
          <code class="font-mono text-xs text-foreground">${escapeHtml(truncate(row.skill_review.skill_path, 160))}</code>
        </div>
        ${findingsBlock(row.skill_review)}
      </div>`
    : '';

  const json = escapeHtml(JSON.stringify({ tool: row.tool, argv: row.argv }, null, 2));
  const data = `data-id="${id}" data-redirect="${escapeHtml(redirect)}"`;
  const actions = pending
    ? `<p data-approval-error role="status" aria-live="polite" class="mt-3 empty:hidden text-xs font-medium text-destructive"></p>
<div class="mt-4 grid grid-cols-2 gap-2.5">
  <button type="button" class="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-destructive/70 px-4 py-2 text-sm font-semibold text-destructive transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40" ${data} onclick="handleApproval(this, 'reject')">${icon('x', 'size-4')}Reject</button>
  <button type="button" class="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40" ${data} onclick="handleApproval(this, 'approve')">${icon('check', 'size-4')}Approve</button>
</div>`
    : `<div class="mt-4 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs text-faint">This request is <strong>${escapeHtml(row.status)}</strong> — no further actions are available.</div>`;

  return `<div class="flex flex-wrap items-center justify-between gap-2">
  <div class="flex min-w-0 flex-wrap items-center gap-2">
    <span class="truncate font-mono text-lg font-bold text-foreground">${escapeHtml(row.tool)}</span>
    ${tag(row.status)}
  </div>
  ${pending ? expires : ''}
</div>
<div class="mt-3 rounded-xl border border-border bg-background p-3.5">
  <div class="text-[11px] font-medium text-faint">Command to execute</div>
  <pre class="mt-1.5 whitespace-pre-wrap break-all font-mono text-[13px] leading-relaxed text-foreground">${escapeHtml(cmd)}</pre>
</div>
${actions}
${skillSection}
<dl class="mt-4 grid gap-3 rounded-xl border border-border bg-secondary/35 p-3.5 sm:grid-cols-2">${metaItems.join('')}</dl>
<details class="mt-3 rounded-xl border border-border bg-background/50">
  <summary class="cursor-pointer px-3.5 py-2 text-xs font-medium text-muted-foreground select-none">Raw payload JSON</summary>
  <pre class="overflow-x-auto border-t border-border p-3 font-mono text-xs text-muted-foreground">${json}</pre>
</details>`;
}

function detailPanel(row: ApprovalRowSummary | ApprovalRowDetail, redirect: string): string {
  const shortId = row.id.length > 14 ? `${row.id.slice(0, 8)}…${row.id.slice(-4)}` : row.id;
  return `<article class="approval-card">${panel({
    title: `Request <span class="font-mono text-sm font-normal text-faint" title="${escapeHtml(row.id)}">${escapeHtml(shortId)}</span>`,
    action: `<a href="/admin/approvals/${escapeHtml(encodeURIComponent(row.id))}" class="text-[13px] font-medium text-primary hover:underline">Permalink</a>`,
    body: detailBody(row, redirect),
  })}</article>`;
}

function emptyQueue(): string {
  return `<div class="sd-card flex flex-col items-center px-6 py-14 text-center">
  <span class="inline-flex size-12 items-center justify-center rounded-full bg-success/15 text-success">${icon('shieldCheck', 'size-6')}</span>
  <h2 class="mt-4 text-lg font-semibold text-foreground">All caught up</h2>
  <p class="mt-1 max-w-sm text-sm text-muted-foreground">No tool calls are waiting for human approval right now.</p>
  <div class="mt-5 flex flex-wrap items-center justify-center gap-2">
    <a href="/admin/approvals?status=all" class="${btnCls('outline', true)}">View approval history</a>
    <a href="/admin/approvals?status=automatic" class="${btnCls('ghost', true)}">Automatic approvals →</a>
  </div>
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
    const grid = `<div class="${swipe ? 'hidden md:grid' : 'grid'} gap-4 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.25fr)] lg:items-start">
${listPanel(rows, active, selected?.id)}
${selected ? detailPanel(selected, redirect) : ''}
</div>`;
    content = swipe ? `<div class="md:hidden">${renderSwipePage()}</div>${grid}` : grid;
  }
  const headAction = linkBtn('/admin/approvals?status=automatic', `${icon('slidersHorizontal')}Automatic approvals`, 'outline');
  return `<script>${ACTION_SCRIPT}</script>
${pageHead('Approvals', 'Sensitive tool calls paused for your decision before execution.', headAction)}
${renderFilterBar(active, rows.length)}
${content}`;
}

export function renderApprovalDetail(view: ApprovalDetailInput): string {
  const row = view.row;
  const redirect = `/admin/approvals/${encodeURIComponent(row.id)}`;
  return `<script>${ACTION_SCRIPT}</script>
<p class="mb-3"><a href="/admin/approvals?status=pending" class="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary">${icon('chevronLeft', 'size-3.5')}Back to approvals</a></p>
${pageHead('Approval request', 'Review the full command, working directory, and policy context before deciding.')}
<div class="max-w-3xl">${detailPanel(row, redirect)}</div>`;
}
