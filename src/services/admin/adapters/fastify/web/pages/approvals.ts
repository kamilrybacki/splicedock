// Approvals page (/admin/approvals & /admin/approvals/:id).
//
// SpliceDock · Mono Flat Decision Queue:
//   - One request at a time directly on the canvas (no nested cards).
//   - Horizontal queue strip, live countdown + 4px proportional drain bar,
//     full unwrapped command with highlighted rule match, dotted key-value facts,
//     collapsed Raw payload, fixed thumb-level Reject/Approve bar on mobile
//     (static under content on desktop), "Up next" rows, and History bottom sheet.
//   - The pending queue also offers Web Push alerts (./approvals/push-opt-in.ts).
//
// Security:
//   - Every user-controlled value (id, tool, rule, matched, argv, cwd, context,
//     skill_review findings) is HTML-escaped server-side via escapeHtml().
//   - Approval id is encodeURIComponent'd on the client before being embedded
//     into the API path, and read from data-* attributes only.
//   - Inline scripts use DOM APIs only (never innerHTML).
//
// Endpoints used by client JS:
//   POST /api/v1/approvals/:id/approve
//   POST /api/v1/approvals/:id/reject
//   POST /api/v1/approvals/:id/consent-link (when webauthn_required)

import { ARGS_POLICY_RULE } from '../../../../../policy/args/preview.js';
import { sourceIn } from '../../../../../policy/outside-text.js';
import { callHtml, commandParts, commandStart, commandText, directoryText, isolateRtl, showExactly } from '../../../../../policy/call-text.js';
import { escapeHtml } from '../components.js';
import { btnCls, icon, strongConsentHint, tag } from '../ui.js';
import type { SkillReviewView } from '../types.js';
import { renderPushOptIn } from './approvals/push-opt-in.js';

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
  profile?: string | null;
  /** Resolved working directory the approval is bound to; null for legacy rows. */
  cwd?: string | null;
  approval_context?: string | null;
  level?: 'weak' | 'strong';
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
  /** Row shown on the canvas; defaults to the first row. */
  selectedId?: string;
  /** Optional status counts shown in the History bottom sheet. */
  counts?: Partial<Record<ApprovalStatus | 'all', number>>;
  /** Optional most recent decided request shown in the footer line. */
  lastDecision?: ApprovalRowSummary | null;
  /** MCP Guard subjects held for operator review (decided on /admin/dockwatch). */
  heldReviews?: number;
}

/** Points the operator at held MCP Guard reviews, which are decided on Protections, not here. */
function heldReviewsLabel(n: number): string {
  return `${n} MCP ${n === 1 ? 'subject' : 'subjects'} held for review`;
}

function renderHeldReviewsNotice(n: number): string {
  return `<p class="mb-3 text-sm text-muted-foreground" role="status"><strong>${heldReviewsLabel(n)}.</strong> Approve or reject them under <a class="text-primary hover:underline" href="/admin/dockwatch">Guard → Protections</a>; your decision then comes back here for confirmation.</p>`;
}

export interface ApprovalDetailInput {
  row: ApprovalRowDetail;
}

const ACTION_SCRIPT = `
(function () {
  function fmtMMSS(ms) {
    if (ms <= 0) return '0:00';
    var total = Math.ceil(ms / 1000);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function updateCountdowns() {
    var now = Date.now();
    var timers = document.querySelectorAll('[data-q-countdown][data-expires]');
    for (var i = 0; i < timers.length; i++) {
      var el = timers[i];
      var exp = Number(el.getAttribute('data-expires'));
      if (!isFinite(exp)) continue;
      var diff = exp - now;
      var urgent = diff < 60000;
      el.textContent = diff <= 0 ? 'expired' : fmtMMSS(diff);
      if (urgent) el.classList.add('is-urgent');
      else el.classList.remove('is-urgent');
      var wrap = el.closest('.q-timer');
      if (wrap) {
        var label = wrap.querySelector('.q-timer-l');
        if (label) label.textContent = diff <= 0 ? '' : 'left';
        if (diff <= 0) wrap.setAttribute('aria-label', 'Expired');
        else {
          var total = Math.ceil(diff / 1000);
          var mm = Math.floor(total / 60);
          var ss = total % 60;
          wrap.setAttribute('aria-label', 'Expires in ' + mm + ' minutes ' + ss + ' seconds');
        }
      }
    }

    var drains = document.querySelectorAll('[data-q-drain][data-expires]');
    for (var d = 0; d < drains.length; d++) {
      var bar = drains[d];
      var dexp = Number(bar.getAttribute('data-expires'));
      var dreq = Number(bar.getAttribute('data-requested'));
      if (!isFinite(dexp)) continue;
      var rem = Math.max(0, dexp - now);
      var span = isFinite(dreq) && dexp > dreq ? (dexp - dreq) : 600000;
      var p = Math.max(0, Math.min(1, rem / span));
      bar.style.setProperty('--p', p.toFixed(4));
      if (rem < 60000) bar.classList.add('is-urgent');
      else bar.classList.remove('is-urgent');
    }

    var rels = document.querySelectorAll('[data-q-rel]');
    if (typeof window.timeAgo === 'function') {
      for (var r = 0; r < rels.length; r++) {
        var ts = Number(rels[r].getAttribute('data-q-rel'));
        if (isFinite(ts)) {
          var ago = window.timeAgo(ts);
          if (ago) rels[r].textContent = ago;
        }
      }
    }
  }

  function setSheetOpen(open) {
    document.body.classList.toggle('sheet-open', open);
    var btns = document.querySelectorAll('[data-q-sheet-open]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }

  document.addEventListener('click', function (ev) {
    var target = ev.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-q-sheet-open]')) { setSheetOpen(true); return; }
    if (target.closest('[data-q-sheet-close]')) { setSheetOpen(false); return; }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && document.body.classList.contains('sheet-open')) {
      setSheetOpen(false);
    }
  });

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
        return;
      }
      var msg = 'Decision failed (HTTP ' + res.status + ').';
      var code = '';
      try {
        var j = await res.json();
        if (j && j.error) {
          if (j.error.message) msg = j.error.message;
          if (j.error.code) code = j.error.code;
        }
      } catch (_) {}
      if (action === 'approve' && code === 'webauthn_required') {
        try {
          var cRes = await fetch('/api/v1/approvals/' + encodeURIComponent(id) + '/consent-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
          });
          var cJson = await cRes.json().catch(function () { return {}; });
          if (cRes.ok && cJson && cJson.data && cJson.data.url) {
            location.assign(cJson.data.url);
            return;
          }
          if (cJson && cJson.error && cJson.error.message) msg = cJson.error.message;
        } catch (_) {}
      }
      for (var k = 0; k < buttons.length; k++) buttons[k].disabled = false;
      if (statusEl) statusEl.textContent = msg;
      else btn.textContent = 'Failed';
    } catch (_) {
      for (var m = 0; m < buttons.length; m++) buttons[m].disabled = false;
      if (statusEl) statusEl.textContent = 'Could not reach the gateway.';
      else btn.textContent = 'Failed';
    }
  };
})();
`;

const TABS: ReadonlyArray<string> = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'reserved',
  'consumed',
  'failed',
  'all',
  'grant',
  'automatic',
];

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

function utcClock(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts)) return '—';
  return new Date(ts).toISOString().slice(11, 19) + ' UTC';
}

function relAge(ts: number | null | undefined, now = Date.now()): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts)) return '';
  const diff = Math.max(0, now - ts);
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function fmtMMSS(ms: number): string {
  if (ms <= 0) return 'expired';
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function drainRatio(requestedAt: number, expiresAt: number, now: number): string {
  if (!Number.isFinite(expiresAt)) return '0';
  const rem = Math.max(0, expiresAt - now);
  const span = Number.isFinite(requestedAt) && expiresAt > requestedAt ? expiresAt - requestedAt : 600_000;
  return Math.max(0, Math.min(1, rem / span)).toFixed(4);
}

const exactHtml = (text: string): string => callHtml(showExactly(text), escapeHtml);

const isSkillReview = (row: ApprovalRowSummary): boolean => row.rule === 'skill_review';

/** The text that made a rule hold the call. A skill review has none: it stores the start of the digest there. */
const matchedText = (row: ApprovalRowSummary): string | null => isSkillReview(row) || sourceIn(row.matched) !== undefined ? null : row.matched;

/** The whole command as HTML, with muted flags and the text that matched the rule in one `<mark>`. */
function renderCommandHtml(row: ApprovalRowSummary): string {
  const { tool, rule, argv } = row;
  const matched = matchedText(row);
  const cmd = [showExactly(tool), ...(argv.length > 0 ? [commandText(rule, argv)] : [])].join(' ');
  const wordHtml = (word: string): string => isolateRtl(escapeHtml(word));
  const from = matched ? cmd.indexOf(matched) : -1;
  const to = from + (matched?.length ?? 0);
  let end = 0;
  return commandParts(cmd).map((word) => {
    const start = end;
    end += word.length;
    if (from < 0 || end <= from || start >= to) {
      return word.length > 1 && word.startsWith('-') ? `<span class="q-flag">${wordHtml(word)}</span>` : wordHtml(word);
    }
    const part = (a: number, b: number): string => wordHtml(cmd.slice(Math.max(a, start), Math.min(b, end)));
    return part(start, from) + (from >= start ? '<mark>' : '') + part(from, to) + (to <= end ? '</mark>' : '') + part(to, end);
  }).join('');
}

/** What it takes to approve a request, or what approved it. */
function consentValue({ level, consent_method: method }: ApprovalRowSummary): string {
  if (level === 'strong') return `${icon('keyRound', 'size-3.5')}<span>Hardware key tap</span>${strongConsentHint()}`;
  return `<span>${method === 'grant' ? 'Learned grant' : method === 'weak_credential' ? 'One-time credential' : 'Standard'}</span>`;
}

/** Who asks, and the directory a command would run in: both are part of what the operator approves.
 *  The gateway's own review requests have neither, and a tool call has no directory.
 *  Legacy rows (created before the cwd binding) have none and can never be consumed. */
function callerFacts({ rule, profile, cwd }: ApprovalRowSummary): string[] {
  if (rule === 'skill_review' || rule === 'mcp_review') return [];
  const facts = profile ? [`<div><dt>Profile</dt><dd><code>${escapeHtml(profile)}</code></dd></div>`] : [];
  if (rule === ARGS_POLICY_RULE) return facts;
  const where = cwd
    ? `<code>${callHtml(directoryText(cwd), escapeHtml)}</code>`
    : `<code class="text-warning">(legacy: none recorded; cannot be consumed)</code>`;
  return [...facts, `<div><dt title="Working directory (cwd)">Where</dt><dd>${where}</dd></div>`];
}

function isDetail(row: ApprovalRowSummary | ApprovalRowDetail): row is ApprovalRowDetail {
  return 'approved_at' in row;
}

function findingsBlock(view: SkillReviewView): string {
  if (view.findings.length === 0) {
    return '<p class="mt-2 text-xs text-muted-foreground">No findings recorded.</p>';
  }
  return `<ul class="mt-2.5 space-y-2 text-xs">${view.findings
    .slice(0, 20)
    .map(
      (finding) => `<li class="border-l-2 border-warning pl-3 py-1">
<div class="flex flex-wrap items-center justify-between gap-2">
  <span class="font-mono font-semibold text-foreground">${escapeHtml(truncate(finding.ruleId, 80))}</span>
  ${tag(finding.severity === 'critical' || finding.severity === 'high' ? 'deny' : 'suspicious', finding.severity)}
</div>
<div class="mt-1 font-mono text-[11px] text-faint">${escapeHtml(truncate(finding.file || '(skill)', 160))}:${escapeHtml(String(finding.line))}</div>
<pre class="mt-1 whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">${escapeHtml(truncate(finding.excerpt, 160))}</pre>
</li>`,
    )
    .join('')}</ul>`;
}

function renderActiveRequest(
  row: ApprovalRowSummary | ApprovalRowDetail,
  redirect: string,
  now: number,
  showPermalink = true,
): string {
  const id = escapeHtml(row.id);
  const shortId = row.id.length > 14 ? `${row.id.slice(0, 8)}…${row.id.slice(-4)}` : row.id;
  const pending = row.status === 'pending';
  const remMs = row.expires_at - now;
  const urgentCls = remMs < 60_000 ? ' is-urgent' : '';
  const mmss = fmtMMSS(remMs);
  const ratio = drainRatio(row.requested_at, row.expires_at, now);

  const rightHeader = pending
    ? `<div class="q-timer" aria-label="Time remaining">
        <span class="q-timer-v${urgentCls}" data-q-countdown data-expires="${escapeHtml(String(row.expires_at))}">${escapeHtml(mmss)}</span><span class="q-timer-l">${remMs > 0 ? 'left' : ''}</span>
      </div>`
    : tag(row.status);

  const drainBar = pending
    ? `<div class="q-drain" role="presentation"><i class="${urgentCls.trim()}" data-q-drain data-expires="${escapeHtml(String(row.expires_at))}" data-requested="${escapeHtml(String(row.requested_at))}" style="--p:${ratio}"></i></div>`
    : '';

  const matched = matchedText(row);
  const source = sourceIn(row.matched);
  const whyHtml = isSkillReview(row) && pending
    ? 'No agent gets this skill before you approve it. Read its files first: this page shows only what the scan found.'
    : source !== undefined
    ? `This call changes something, and the agent has read text from <mark>${escapeHtml(source)}</mark> before. Others have written that text, and it can contain an order. Approve the call only if it is what you want.`
    : `Held by <code>${escapeHtml(row.rule)}</code>${matched ? ` because it matched <mark>${escapeHtml(matched)}</mark>` : ''}.`;

  const ctxHtml = row.approval_context
    ? `<blockquote class="q-ctx">${escapeHtml(row.approval_context)}</blockquote>`
    : '';

  const skillSection = row.skill_review
    ? `<div class="q-findings">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-warning">Skill review · Findings</span>
          <code class="text-xs text-foreground">${escapeHtml(truncate(row.skill_review.skill_path, 160))}</code>
        </div>
        ${findingsBlock(row.skill_review)}
      </div>`
    : '';

  const facts: string[] = [
    ...callerFacts(row),
    `<div><dt>Asked</dt><dd><code>${escapeHtml(utcClock(row.requested_at))}</code> · <span data-q-rel="${escapeHtml(String(row.requested_at))}">${escapeHtml(relAge(row.requested_at, now))}</span></dd></div>`,
    `<div><dt>Consent</dt><dd>${consentValue(row)}</dd></div>`,
  ];

  if (isDetail(row)) {
    if (row.approved_at) {
      facts.push(
        `<div><dt>Decided</dt><dd><code>${escapeHtml(iso(row.approved_at))}</code>${row.approved_by ? ` by <code>${escapeHtml(row.approved_by)}</code>` : ''}</dd></div>`,
      );
    }
    if (row.consumed_at) {
      facts.push(`<div><dt>Consumed</dt><dd><code>${escapeHtml(iso(row.consumed_at))}</code></dd></div>`);
    }
  }

  const json = exactHtml(JSON.stringify({ tool: row.tool, argv: row.argv }, null, 2));
  const permalinkHtml = showPermalink
    ? `<div class="pb-2 pl-[18px] text-xs"><a href="/admin/approvals/${escapeHtml(encodeURIComponent(row.id))}" class="font-mono text-primary hover:underline">Permalink →</a></div>`
    : '';

  const data = `data-id="${id}" data-redirect="${escapeHtml(redirect)}"`;
  const decisionBar = pending
    ? `<div class="q-decide" role="group" aria-label="Decision for ${escapeHtml(showExactly(row.tool))}">
        <button type="button" class="q-btn q-reject" ${data} onclick="handleApproval(this,'reject')">${icon('x', 'size-[18px]')}Reject</button>
        <button type="button" class="q-btn q-approve" ${data} onclick="handleApproval(this,'approve')">${icon('check', 'size-[18px]')}Approve${row.level === 'strong' ? icon('keyRound', 'size-[15px]') : ''}</button>
      </div>`
    : `<p class="q-done">Status · <b class="${row.status === 'rejected' || row.status === 'failed' ? 'is-no' : ''}">${escapeHtml(row.status)}</b> — no further actions are available.</p>`;

  return `<article class="q-req approval-card" aria-labelledby="req-active">
  <div class="q-req-top">
    <h2 id="req-active" class="q-tool">${exactHtml(row.tool)}</h2>
    ${rightHeader}
  </div>
  ${drainBar}
  <pre class="q-cmd"><span class="q-ps">$</span> ${renderCommandHtml(row)}</pre>
  <p class="q-why">${whyHtml}</p>
  ${ctxHtml}
  ${skillSection}
  <dl class="q-facts">${facts.join('')}</dl>
  <details class="q-more">
    <summary>Raw payload <span title="${id}">${escapeHtml(shortId)}</span></summary>
    ${permalinkHtml}
    <pre>${json}</pre>
  </details>
  <p data-approval-error role="status" aria-live="polite" class="q-err"></p>
  ${decisionBar}
</article>`;
}

function renderQueueStrip(rows: readonly ApprovalRowSummary[], activeTab: string, selectedId: string, now: number): string {
  if (rows.length === 0) return '';
  const items = rows
    .map((r, idx) => {
      const on = r.id === selectedId;
      const href = `/admin/approvals?status=${encodeURIComponent(activeTab)}&id=${encodeURIComponent(r.id)}`;
      const rem = r.expires_at - now;
      const timeHtml =
        r.status === 'pending'
          ? `<span class="q-strip-t${rem < 60_000 ? ' is-urgent' : ''}" data-q-countdown data-expires="${escapeHtml(String(r.expires_at))}">${escapeHtml(fmtMMSS(rem))}</span>`
          : `<span class="q-strip-n">${escapeHtml(r.status)}</span>`;
      return `<li id="approval-${escapeHtml(r.id)}"${on ? ' class="is-on"' : ''}><a href="${escapeHtml(href)}" class="q-strip-a"${on ? ' aria-current="true"' : ''}><span class="q-strip-n">${idx + 1}</span><span>${exactHtml(r.tool)}</span>${timeHtml}</a></li>`;
    })
    .join('');
  return `<ol class="q-strip" aria-label="Requests in queue">${items}</ol>`;
}

function renderUpNext(rows: readonly ApprovalRowSummary[], activeTab: string, selectedId: string, now: number): string {
  const rest = rows
    .map((r, idx) => ({ row: r, num: idx + 1 }))
    .filter(({ row }) => row.id !== selectedId);
  if (rest.length === 0) return '';
  const items = rest
    .map(({ row, num }) => {
      const href = `/admin/approvals?status=${encodeURIComponent(activeTab)}&id=${encodeURIComponent(row.id)}`;
      const cmd = row.argv.length > 0 ? commandStart(row.rule, row.argv, 80) : row.rule;
      const rem = row.expires_at - now;
      const timeHtml =
        row.status === 'pending'
          ? `<span class="q-row-t${rem < 60_000 ? ' is-urgent' : ''}" data-q-countdown data-expires="${escapeHtml(String(row.expires_at))}">${escapeHtml(fmtMMSS(rem))}</span>`
          : `<span class="q-row-t is-muted">${escapeHtml(utcClock(row.requested_at).slice(0, 5))}</span>`;
      return `<a href="${escapeHtml(href)}" class="q-row">
  <span class="q-row-n">${num}</span>
  <span class="q-row-main"><b>${exactHtml(row.tool)}</b><code>${callHtml(cmd, escapeHtml)}</code></span>
  ${timeHtml}${icon('chevronRight', 'size-4')}
</a>`;
    })
    .join('');
  return `<section class="q-next" aria-label="Up next">
  <h3>${activeTab === 'pending' ? 'Up next' : 'More in ' + escapeHtml(tabLabel(activeTab).toLowerCase())}</h3>
  ${items}
</section>`;
}

function renderLastDecision(last: ApprovalRowSummary | null | undefined, now: number): string {
  if (!last) return '';
  const cmd = `${exactHtml(last.tool)} ${callHtml(commandStart(last.rule, last.argv, 56), escapeHtml)}`;
  const verbCls = last.status === 'rejected' || last.status === 'failed' ? ' class="is-no"' : '';
  return `<p class="q-done">Last decision · <b${verbCls}>${escapeHtml(last.status)}</b> <code>${cmd}</code> · <span data-q-rel="${escapeHtml(String(last.requested_at))}">${escapeHtml(relAge(last.requested_at, now))}</span></p>`;
}

function renderHistorySheet(
  activeTab: string,
  counts: Partial<Record<ApprovalStatus | 'all', number>> | undefined,
  currentCount: number,
): string {
  const countFor = (key: ApprovalStatus | 'all'): string => {
    const val = counts?.[key] ?? (key === activeTab ? currentCount : undefined);
    return val !== undefined ? `<span>${val}</span>` : '';
  };
  const rowLink = (key: string, label: string, dot: '' | 'plain' | 'ok' | 'no', showCount: boolean): string => {
    const on = key === activeTab ? ' is-on' : '';
    const dotHtml = dot === 'ok' ? '<i class="ok"></i>' : dot === 'no' ? '<i class="no"></i>' : dot === 'plain' ? '<i></i>' : '';
    const right = showCount
      ? countFor(key as ApprovalStatus | 'all')
      : icon('chevronRight', 'size-4');
    return `<a class="q-hrow${on}" href="/admin/approvals?status=${encodeURIComponent(key)}">${dotHtml}${escapeHtml(label)}${right}</a>`;
  };

  return `<div class="q-sheet" role="dialog" aria-label="History">
  <div class="q-scrim" data-q-sheet-close></div>
  <div class="q-sheet-p">
    <div class="q-grab"></div>
    <h3>History</h3>
    ${rowLink('pending', 'Pending', '', true)}
    ${rowLink('approved', 'Approved', 'ok', true)}
    ${rowLink('rejected', 'Rejected', 'no', true)}
    ${rowLink('expired', 'Expired', 'plain', true)}
    <div class="q-sep">Execution</div>
    ${rowLink('reserved', 'Reserved', '', true)}
    ${rowLink('consumed', 'Consumed', '', true)}
    ${rowLink('failed', 'Failed', '', true)}
    ${rowLink('all', 'All requests', '', true)}
    ${rowLink('grant', 'Grant history', '', false)}
  </div>
</div>`;
}

export function renderApprovalsPage(view: ApprovalsPageInput): string {
  const active = TABS.includes(view.activeTab) ? view.activeTab : 'pending';
  const rows = view.rows;
  const now = Date.now();
  const selected = rows.find((r) => r.id === view.selectedId) ?? rows[0];
  const redirect = `/admin/approvals?status=${encodeURIComponent(active)}`;

  const eyebrow = active === 'pending' ? 'Approval queue' : `Approval history · ${tabLabel(active)}`;
  const held = active === 'pending' ? Math.max(0, Math.trunc(view.heldReviews ?? 0)) : 0;
  const titleHtml =
    active === 'pending'
      ? rows.length > 0
        ? `<span class="q-count">${rows.length}</span> waiting for you`
        : held > 0
          ? escapeHtml(heldReviewsLabel(held))
          : 'Nothing waiting'
      : `<span class="q-count">${rows.length}</span> ${escapeHtml(tabLabel(active).toLowerCase())}`;

  const bodyContent = selected
    ? `${renderQueueStrip(rows, active, selected.id, now)}
${renderActiveRequest(selected, redirect, now, true)}
${renderUpNext(rows, active, selected.id, now)}
${renderLastDecision(view.lastDecision, now)}`
    : `<div class="q-empty">
  <p>${active === 'pending' ? 'No tool calls are waiting for your decision right now.' : `No ${escapeHtml(tabLabel(active).toLowerCase())} requests recorded.`}</p>
  <div class="q-empty-actions">
    ${held > 0 ? `<a href="/admin/dockwatch" class="${btnCls('primary', true)}">Review held subjects →</a>` : ''}
    <button type="button" class="${btnCls('outline', true)}" data-q-sheet-open>Browse history</button>
    ${active !== 'pending' ? `<a href="/admin/approvals?status=pending" class="${btnCls('ghost', true)}">Back to pending</a>` : `<a href="/admin/approvals?status=automatic" class="${btnCls('ghost', true)}">Automatic approvals →</a>`}
  </div>
</div>
${renderLastDecision(view.lastDecision, now)}`;

  return `<script>${ACTION_SCRIPT}</script>
<div class="q">
  <div class="q-head">
    <div>
      <div class="q-eyebrow">${escapeHtml(eyebrow)}</div>
      <h1 class="q-title">${titleHtml}</h1>
    </div>
    <button class="q-history" type="button" data-q-sheet-open aria-haspopup="dialog" aria-expanded="false">History ${icon('chevronDown', 'size-4')}</button>
  </div>
  ${active === 'pending' ? renderPushOptIn() : ''}
  ${held > 0 ? renderHeldReviewsNotice(held) : ''}
  ${bodyContent}
</div>
${renderHistorySheet(active, view.counts, rows.length)}`;
}

export function renderApprovalDetail(view: ApprovalDetailInput): string {
  const row = view.row;
  const now = Date.now();
  const redirect = `/admin/approvals/${encodeURIComponent(row.id)}`;
  return `<script>${ACTION_SCRIPT}</script>
<div class="q">
  <p class="mb-3"><a href="/admin/approvals?status=pending" class="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-primary">${icon('chevronLeft', 'size-3.5')}Back to queue</a></p>
  <div class="q-head">
    <div>
      <div class="q-eyebrow">Approval request</div>
      <h1 class="q-title">${exactHtml(row.tool)}</h1>
    </div>
  </div>
  ${renderActiveRequest(row, redirect, now, false)}
</div>`;
}
