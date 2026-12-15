// Agent-assisted tool authoring callout banner + Pending Tool Proposals review panel
// for /admin/tools and /admin/tools/new. Pure server-rendered HTML + small ES5 script
// (DOM APIs only, never innerHTML).

import type { ToolProposalView } from '../../../../../tools/adapters/proposals.js';
import { escapeHtml } from '../components.js';
import { btn, btnCls, icon, panel, tag } from '../ui.js';

const SKILL_URI = 'skill://splicedock/tool-authoring/SKILL.md';
const TOOLS = [
  'tool_authoring__list_tools',
  'tool_authoring__validate_tool',
  'tool_authoring__propose_tool',
] as const;

const AGENT_PROMPT =
  'Load skill://splicedock/tool-authoring/SKILL.md. Inspect existing tools with tool_authoring__list_tools, validate a new http/mcp_proxy/cli tool with tool_authoring__validate_tool (using auth_requirement instead of credentials), and submit an inactive pending draft via tool_authoring__propose_tool for my review in /admin/tools.';

export function renderToolAuthoringBanner(): string {
  const chips = TOOLS.map(
    (t) => `<code class="rounded-md border border-border-strong bg-background px-1.5 py-px font-mono text-[11px] text-foreground">${escapeHtml(t)}</code>`,
  ).join('');

  return `<details data-tool-authoring-banner class="group mb-4 rounded-xl border border-primary/35 bg-accent/25">
  <summary class="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 select-none [&::-webkit-details-marker]:hidden">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      ${tag('bundled', 'Bundled Skill + MCP Tools')}
      <span class="truncate text-sm font-semibold text-foreground">Draft new tools safely with an agent</span>
    </div>
    <span class="shrink-0 text-xs font-medium text-primary group-open:hidden">Details ▾</span>
    <span class="hidden shrink-0 text-xs font-medium text-muted-foreground group-open:inline">Hide ▴</span>
  </summary>
  <div class="border-t border-primary/20 px-3.5 py-3">
    <p class="text-[13.5px] leading-relaxed text-muted-foreground">Ask an agent to load the bundled tool-authoring skill to design, validate (SSRF, secret hygiene, prompt-injection scan, profile blast-radius), and submit an <strong>inactive pending draft</strong> for your review here.</p>
    <div class="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span class="text-faint">Skill:</span>
      <code class="break-all rounded-md border border-primary/35 bg-background px-2 py-0.5 font-mono text-xs text-primary">${escapeHtml(SKILL_URI)}</code>
    </div>
    <div class="mt-2 flex flex-wrap items-center gap-1.5">
      <span class="font-mono text-[10px] uppercase text-faint">MCP tools:</span>${chips}
    </div>
    <div class="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p class="text-xs text-faint">Safety: agents can never activate tools, modify profiles, overwrite existing tools, or pass secrets / env: / vault: refs. You review and fill any credentials in the Add Tool wizard.</p>
      <div class="shrink-0">
        ${btn(`${icon('copy')} Copy agent prompt`, {
          variant: 'outline',
          compact: true,
          attrs: `data-copy-text="${escapeHtml(AGENT_PROMPT)}"`,
        })}
      </div>
    </div>
  </div>
</details>`;
}

function summarizeTarget(p: ToolProposalView): string {
  if (p.config.type === 'http') return `${p.config.method} ${p.config.url}`;
  if (p.config.type === 'mcp_proxy') return `${p.config.service_dns}:${p.config.port} (${p.config.transport})`;
  return `${p.config.command} ${p.config.args.join(' ')}`.trim();
}

function renderProposalCard(p: ToolProposalView): string {
  const idEsc = escapeHtml(p.id);
  const needsAuth = p.authRequirement !== null && p.authRequirement.type !== 'none';
  const wizardHref = `/admin/tools/new?proposal=${encodeURIComponent(p.id)}`;
  const target = summarizeTarget(p);

  const authBadge = needsAuth
    ? tag('review', `Credentials needed (${p.authRequirement!.type})`)
    : tag('allow', 'No credentials');

  const authNote = needsAuth
    ? `<div class="mt-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning"><strong>Operator credential required (${escapeHtml(p.authRequirement!.type)}${p.authRequirement!.headerName ? ` · ${escapeHtml(p.authRequirement!.headerName)}` : ''}):</strong> ${escapeHtml(p.authRequirement!.hint)}. Open in the wizard to enter <code>env:</code> / <code>vault:</code> references.</div>`
    : '';

  const profilesNote =
    p.matchingProfiles.length > 0
      ? `<div class="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span class="font-medium text-warning">Matching profiles:</span>${p.matchingProfiles
          .map((n) => `<code class="rounded-md border border-warning/35 bg-warning/10 px-1.5 py-px font-mono text-[11px] text-warning">${escapeHtml(n)}</code>`)
          .join('')}</div>`
      : `<div class="mt-2 text-xs text-faint">No existing profile globs auto-match this tool — you will assign it to profiles manually after saving.</div>`;

  const findingsNote =
    p.findings.length > 0
      ? `<div class="mt-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning"><strong>Scan notices:</strong> ${p.findings
          .map((f) => `${escapeHtml(f.ruleId)} (${escapeHtml(f.field)})`)
          .join(', ')}</div>`
      : '';

  const rationaleHtml = p.rationale
    ? `<p class="mt-1.5 text-xs text-muted-foreground">${escapeHtml(p.rationale)}</p>`
    : '';

  const approveBtn = needsAuth
    ? ''
    : btn(`${icon('check')} Approve`, {
        variant: 'primary',
        compact: true,
        attrs: `data-tp-approve="${idEsc}"`,
      });

  const wizardBtn = `<a href="${escapeHtml(wizardHref)}" class="${btnCls(needsAuth ? 'primary' : 'outline', true)}">${
    needsAuth ? `${icon('keyRound')} Review &amp; fill secrets` : `${icon('slidersHorizontal')} Open in wizard`
  }</a>`;

  const rejectBtn = btn(`${icon('x')} Reject`, {
    variant: 'danger',
    compact: true,
    attrs: `data-tp-reject="${idEsc}"`,
  });

  return `<div data-tool-proposal="${idEsc}" class="py-3.5 first:pt-1 last:pb-0">
  <div class="flex flex-wrap items-start justify-between gap-2">
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-mono text-sm font-semibold text-foreground">${escapeHtml(p.toolId)}</span>
        ${tag('audit', p.driver)}
        ${authBadge}
      </div>
      <div class="mt-1 break-all font-mono text-xs text-muted-foreground">${escapeHtml(target)}</div>
      <div class="mt-0.5 text-xs text-faint">Proposed by <code class="font-mono">${escapeHtml(p.proposedBy)}</code></div>
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      ${approveBtn}
      ${wizardBtn}
      ${rejectBtn}
    </div>
  </div>
  ${rationaleHtml}
  ${authNote}
  ${findingsNote}
  ${profilesNote}
</div>`;
}

const PROPOSALS_SCRIPT = `
(function () {
  var statusEl = document.getElementById('tool-proposals-status');
  function say(text, isErr) {
    if (!statusEl) return;
    statusEl.className = isErr
      ? 'mb-2 empty:hidden font-mono text-xs text-destructive'
      : 'mb-2 empty:hidden font-mono text-xs text-success';
    statusEl.textContent = text;
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target instanceof Element ? ev.target : null;
    if (!t) return;
    var approve = t.closest('[data-tp-approve]');
    var reject = t.closest('[data-tp-reject]');
    var btn = approve || reject;
    if (!btn) return;
    var id = btn.getAttribute(approve ? 'data-tp-approve' : 'data-tp-reject');
    if (!id) return;
    if (reject && !window.confirm('Reject this proposed tool draft?')) return;
    btn.disabled = true;
    var action = approve ? 'approve' : 'reject';
    window.cApi('POST', '/api/v1/tool-proposals/' + encodeURIComponent(id) + '/' + action, {})
      .then(function () { window.location.reload(); })
      .catch(function (err) {
        btn.disabled = false;
        say((err && err.message) ? err.message : 'Action failed', true);
      });
  });
})();
`;

export function renderProposedToolsPanel(proposals: readonly ToolProposalView[] | undefined): string {
  if (!proposals || proposals.length === 0) return '';
  const body = `<p id="tool-proposals-status" role="status" aria-live="polite" class="mb-2 empty:hidden font-mono text-xs"></p>
<div class="divide-y divide-border">${proposals.map(renderProposalCard).join('')}</div>
<script>${PROPOSALS_SCRIPT}</script>`;
  return panel({
    title: 'Proposed tools awaiting review',
    action: tag('pending', `${proposals.length} pending`),
    cls: 'mb-4 border-warning/50',
    body,
  });
}
