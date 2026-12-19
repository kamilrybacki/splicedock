/**
 * Catalog of real recorded demos (Web UI + raw Claude Code + raw terminal)
 * and the dedicated "Live demos" gallery page.
 */
export const DEMOS = {
  quickstart: {
    id: 'demo-quickstart',
    file: 'demo-09-easy-setup-and-quickstart.mp4',
    poster: 'demo-09-easy-setup-and-quickstart.jpg',
    title: 'Zero to live MCP gateway in 30 seconds',
    kind: 'Terminal',
    duration: '50s',
    summary: 'Inspect the 22-line quickstart.yaml, boot Splicedock locally, check /api/v1/health, and run first-call.mjs to call demo__version over MCP.',
    guideHref: 'start.html',
    guideLabel: 'Quickstart guide',
  },
  agentInstall: {
    id: 'demo-agent-install',
    file: 'demo-12-agent-installs-from-zero.mp4',
    poster: 'demo-12-agent-installs-from-zero.jpg',
    title: 'A fresh agent installs Splicedock from zero',
    kind: 'Codex',
    duration: '143s',
    summary: 'An isolated container with nothing installed and no route to a private network. Codex gets one prompt pointing at the install-splicedock skill, interviews you, installs Splicedock with npm and SQLite, checks it with demo__version and adds itself as an MCP client. A fresh Codex session then calls the tool, and the gateway log shows the call. Normal speed, long pauses shortened.',
    guideHref: 'start.html#agent-install',
    guideLabel: 'Let your agent install it',
  },
  overviewTool: {
    id: 'demo-overview-tool',
    file: 'demo-01-overview-and-add-tool.mp4',
    poster: 'demo-01-overview-and-add-tool.jpg',
    title: 'Overview & adding a tool in the Web UI',
    kind: 'Web UI',
    duration: '33s',
    summary: 'Inspect live gateway activity in Overview, then walk through the four-step Centralize wizard to register a read-only REST endpoint.',
    guideHref: 'tools.html',
    guideLabel: 'Backends & tools',
  },
  agentAuthoring: {
    id: 'demo-agent-authoring',
    file: 'demo-02-agent-tool-authoring.mp4',
    poster: 'demo-02-agent-tool-authoring.jpg',
    title: 'Claude Code drafts a tool — and gets caught leaking a key',
    kind: 'Claude Code + Web UI',
    duration: '64s',
    summary: 'Raw Claude Code triggers live secret rejection when proposing a hardcoded token, submits an inactive draft instead, and an operator fills the vault: reference in the Web UI.',
    guideHref: 'tools.html#agent-drafting',
    guideLabel: 'Agent tool drafting',
  },
  credentials: {
    id: 'demo-credentials',
    file: 'demo-05-credentials-and-profiles.mp4',
    poster: 'demo-05-credentials-and-profiles.jpg',
    title: 'Credential backends & editable profile YAML',
    kind: 'Web UI',
    duration: '48s',
    summary: 'Bind env: and vault: credential references on a tool definition, inspect write-only API key storage, and validate live profile YAML.',
    guideHref: 'credentials.html',
    guideLabel: 'Backend credentials',
  },
  policyGuard: {
    id: 'demo-policy-guard',
    file: 'demo-10-claude-policy-guard-live.mp4',
    poster: 'demo-10-claude-policy-guard-live.jpg',
    title: 'Live Policy Guard: Allow vs Deny in Claude Code',
    kind: 'Claude Code',
    duration: '30s',
    summary: 'Real Claude Code runs gh repo view (allowed with a short-lived minted token) and gh secret list (blocked immediately by policy.deny_subcommands).',
    guideHref: 'policies.html',
    guideLabel: 'Policies & approvals',
  },
  skillHints: {
    id: 'demo-skill-hints',
    file: 'demo-13-skill-discovery-hints.mp4',
    poster: 'demo-13-skill-discovery-hints.jpg',
    title: 'Codex picks up a skill without being told',
    kind: 'Codex',
    duration: '62s',
    summary: 'The disk-report skill links itself to demo__disk in its frontmatter. Turning on skills.discoveryHints adds a Related skills line to that tool in tools/list. Codex is asked about the disk without naming the skill, reads disk-report with skills__get, calls demo__disk and answers in the runbook format. The hint metric and the gateway log prove it.',
    guideHref: 'skills.html#hints',
    guideLabel: 'Discovery hints',
  },
  skillSlash: {
    id: 'demo-skill-slash',
    file: 'demo-14-claude-skill-slash-suggestions.mp4',
    poster: 'demo-14-claude-skill-slash-suggestions.jpg',
    title: 'Splicedock skills as /splicedock: commands in Claude Code',
    kind: 'Claude Code',
    duration: '17s',
    summary: 'Claude Code connects over MCP 2026-07-28, sees the skills extension in the server capabilities and calls skills/list. Typing /sp suggests every Splicedock skill with its description; Tab completes /splicedock:review-checklist. Long idle pauses are shortened.',
    guideHref: 'skills.html#client',
    guideLabel: 'Client usage',
  },
  skillsMcp: {
    id: 'demo-skills-mcp',
    file: 'demo-07-claude-mcp-skills.mp4',
    poster: 'demo-07-claude-mcp-skills.jpg',
    title: 'Pulling verified skills over MCP in Claude Code',
    kind: 'Claude Code',
    duration: '54s',
    summary: 'Real Claude Code discovers bundled skills via skills__list and pulls verified runbooks on demand via skills__read — zero per-client config duplication.',
    guideHref: 'skills.html',
    guideLabel: 'Skills over MCP',
  },
  guardSources: {
    id: 'demo-guard-sources',
    file: 'demo-03-guard-sources-policies-settings.mp4',
    poster: 'demo-03-guard-sources-policies-settings.jpg',
    title: 'Threat sources, payload simulator & LLM Judge',
    kind: 'Web UI',
    duration: '25s',
    summary: 'Inspect active OSINT threat feeds, test an adversarial payload in the live Payload Simulator, and configure an OpenAI-compatible LLM Judge endpoint.',
    guideHref: 'guard.html',
    guideLabel: 'Guard & threat sources',
  },
  approvalsAudit: {
    id: 'demo-approvals-audit',
    file: 'demo-04-approvals-and-audit.mp4',
    poster: 'demo-04-approvals-and-audit.jpg',
    title: 'Mobile Approvals Queue & Audit Activity',
    kind: 'Web UI',
    duration: '13s',
    summary: 'Walk through the thumb-first mobile Approvals Queue, slide-up History drawer, live Audit stream, and decision rate metrics.',
    guideHref: 'webui.html',
    guideLabel: 'Admin UI & audit',
  },
  codeMode: {
    id: 'demo-code-mode',
    file: 'demo-06-claude-code-mode.mp4',
    poster: 'demo-06-claude-code-mode.jpg',
    title: 'Code Mode live in Claude Code',
    kind: 'Claude Code',
    duration: '29s',
    summary: 'One sandboxed QuickJS script inspects 246 tools inside the gateway and returns a compact 4-line summary instead of flooding the model context.',
    guideHref: 'code-mode.html',
    guideLabel: 'Code Mode',
  },
  customSource: {
    id: 'demo-custom-source',
    file: 'demo-11-custom-osint-source.mp4',
    poster: 'demo-11-custom-osint-source.jpg',
    title: 'Add a custom OSINT source from scratch',
    kind: 'Web UI',
    duration: '98s',
    summary: 'Build a threat source in the Dockwatch wizard: HTTPS URL with SSRF check, JSON parser preview, then a process() function in the TypeScript editor: what the sandbox allows, opt-in type checking, completion for dw.* helpers and sample fields, hover types, snippet chips and determinism lint. Live Validate/Test, Save in Audit mode, then Activate and watch the first indicators arrive.',
    guideHref: 'guard.html#custom-source',
    guideLabel: 'Add a custom source',
  },
};

export function renderDemo(key, { escape, showGuideLink = false, id } = {}) {
  const d = DEMOS[key];
  if (!d) throw new Error('Unknown demo key: ' + key);
  const idAttr = id ? ` id="${escape(id)}"` : '';
  const guideLink = showGuideLink
    ? `<a href="${escape(d.guideHref)}">${escape(d.guideLabel)} →</a>`
    : `<a href="demos.html#${escape(d.id)}">All demos →</a>`;
  return `<figure class="demo-card"${idAttr}>` +
    `<figcaption class="demo-bar">` +
      `<span class="demo-bar-title"><span class="demo-tag">${escape(d.kind)}</span><span>${escape(d.title)}</span></span>` +
      `<span class="demo-bar-controls"><span class="demo-dur">${escape(d.duration)}</span>` +
        `<button class="demo-btn" type="button" data-demo-speed aria-label="Change playback speed">1x</button>` +
        `<button class="demo-btn" type="button" data-demo-restart aria-label="Restart recording">Restart</button>` +
      `</span>` +
    `</figcaption>` +
    `<div class="demo-stage">` +
      `<video controls muted playsinline preload="none" poster="assets/demos/${escape(d.poster)}">` +
        `<source src="assets/demos/${escape(d.file)}" type="video/mp4">` +
      `</video>` +
    `</div>` +
    `<div class="demo-caption"><span>${escape(d.summary)}</span>${guideLink}</div>` +
  `</figure>`;
}

export function demosSections({ escape, paragraph }) {
  const order = [
    'quickstart', 'agentInstall', 'overviewTool', 'agentAuthoring',
    'credentials', 'policyGuard', 'skillsMcp', 'skillHints', 'skillSlash',
    'guardSources', 'customSource', 'approvalsAudit', 'codeMode',
  ];
  const indexGrid = '<div class="demo-index">' + order.map((key, idx) => {
    const d = DEMOS[key];
    return `<a class="demo-thumb" href="#${escape(d.id)}">` +
      `<img src="assets/demos/${escape(d.poster)}" alt="${escape(d.title)}" loading="lazy">` +
      `<span class="demo-thumb-meta">` +
        `<span class="demo-thumb-kicker">${String(idx + 1).padStart(2, '0')} · ${escape(d.kind)} · ${escape(d.duration)}</span>` +
        `<strong>${escape(d.title)}</strong>` +
      `</span>` +
    `</a>`;
  }).join('') + '</div>';

  const player = key => renderDemo(key, { escape, showGuideLink: true, id: DEMOS[key].id });

  return [
    ['browse', 'Jump to a recording', paragraph('Every video below is a real capture — raw bash, raw Claude Code sessions, and the live Splicedock Web UI. Click a thumbnail to jump straight to that player, or use the <code>1x</code> button on any player to speed up playback.') + indexGrid],
    ['setup', 'Quickstart & local boot', paragraph('Start from a 22-line YAML config and run a real MCP tool call end to end, or let a coding agent install Splicedock on an empty machine with the install skill.') + player('quickstart') + player('agentInstall')],
    ['centralize', 'Centralize: tools, agent drafting & credentials', paragraph('Register tools through the Web UI wizard, let an agent propose a new tool safely behind secret rejection, and wire up vault/env references with live profile YAML.') + player('overviewTool') + player('agentAuthoring') + player('credentials')],
    ['guard', 'Guard: live policy enforcement, threat sources & skills', paragraph('Watch CLI policy block disallowed subcommands live, inspect OSINT threat sources and the Payload Simulator, build a custom source from scratch, and pull scanned skills over MCP, watch an agent pick up the right skill from a discovery hint, and get skills suggested as slash commands in Claude Code.') + player('policyGuard') + player('guardSources') + player('customSource') + player('skillsMcp') + player('skillHints') + player('skillSlash')],
    ['audit-code', 'Audit & Code Mode', paragraph('Approve gated calls on mobile, inspect live audit metrics, and fan out tool calls inside a QuickJS WebAssembly sandbox.') + player('approvalsAudit') + player('codeMode')],
  ];
}
