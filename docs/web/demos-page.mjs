/**
 * Catalog of the recorded demos (admin UI, Claude Code, Codex and terminal)
 * and the "Demos" gallery page. A caption says only what its recording shows.
 */
export const DEMOS = {
  quickstart: {
    id: 'demo-quickstart',
    file: 'demo-09-easy-setup-and-quickstart.mp4',
    poster: 'demo-09-easy-setup-and-quickstart.jpg',
    title: 'The quickstart, from a built checkout to the first tool call',
    kind: 'Terminal',
    duration: '50s',
    summary: 'The checkout is already installed and built. Look at the 22-line quickstart.yaml, start Splicedock, and run first-call.mjs to call demo__version over MCP.',
    guideHref: 'start.html',
    guideLabel: 'Quickstart guide',
  },
  agentInstall: {
    id: 'demo-agent-install',
    file: 'demo-12-agent-installs-from-zero.mp4',
    poster: 'demo-12-agent-installs-from-zero.jpg',
    title: 'Codex installs Splicedock from one prompt',
    kind: 'Codex',
    duration: '143s',
    summary: 'An isolated container with Codex, Node.js, npm and Git, but no Splicedock. Codex gets one prompt pointing at the install-splicedock skill, asks how to set it up, installs Splicedock with npm and SQLite, checks it with demo__version and adds itself as an MCP client. A new Codex session then calls the tool, and the gateway log shows the call. Normal speed, long pauses shortened.',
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
    summary: 'See recent calls in Overview, then use the four-step wizard to add a GET request to a public status API as a tool.',
    guideHref: 'tools.html',
    guideLabel: 'Backends & tools',
  },
  agentAuthoring: {
    id: 'demo-agent-authoring',
    file: 'demo-02-agent-tool-authoring.mp4',
    poster: 'demo-02-agent-tool-authoring.jpg',
    title: 'Claude Code drafts a tool, and a token in the draft is refused',
    kind: 'Claude Code + Web UI',
    duration: '64s',
    summary: 'Claude Code is asked to put a dummy token into a draft, and validation refuses it. It then submits an inactive draft without the token, and an operator fills in the vault: reference in the admin UI.',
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
    summary: 'Enter env: and vault: references as the credentials of a tool, see the write-only form for API keys, and open the YAML of a profile in the editor.',
    guideHref: 'credentials.html',
    guideLabel: 'Backend credentials',
  },
  policyGuard: {
    id: 'demo-policy-guard',
    file: 'demo-10-claude-policy-guard-live.mp4',
    poster: 'demo-10-claude-policy-guard-live.jpg',
    title: 'One call allowed, one denied, in Claude Code',
    kind: 'Claude Code',
    duration: '30s',
    summary: 'Claude Code runs gh repo view, which the policy allows, and gh secret list, which policy.deny_subcommands denies before gh starts.',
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
    summary: 'The disk-report skill links itself to demo__disk in its frontmatter. Turning on skills.discoveryHints adds a Related skills line to that tool in tools/list. Codex is asked about the disk and told to use the Splicedock tools, but not which skill. It picks disk-report, calls demo__disk and answers in the runbook format. The hint metric and the logged demo__disk call are shown at the end.',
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
    title: 'Reading a skill over MCP in Claude Code',
    kind: 'Claude Code',
    duration: '54s',
    summary: 'Claude Code is asked to list the skills with skills__list, read the bundled tool-authoring skill with skills__read and sum it up. The skill stays on the gateway; nothing is copied into the client.',
    guideHref: 'skills.html',
    guideLabel: 'Skills over MCP',
  },
  guardSources: {
    id: 'demo-guard-sources',
    file: 'demo-03-guard-sources-policies-settings.mp4',
    poster: 'demo-03-guard-sources-policies-settings.jpg',
    title: 'Threat sources, payload simulator and LLM judge settings',
    kind: 'Web UI',
    duration: '25s',
    summary: 'See the configured threat feeds, run a hostile test text through the payload simulator, and see where the endpoint of an optional LLM judge is set.',
    guideHref: 'guard.html',
    guideLabel: 'Guard & threat sources',
  },
  approvalsAudit: {
    id: 'demo-approvals-audit',
    file: 'demo-04-approvals-and-audit.mp4',
    poster: 'demo-04-approvals-and-audit.jpg',
    title: 'The approvals page on a phone, and the audit log',
    kind: 'Web UI',
    duration: '13s',
    summary: 'The approvals page at phone width with nothing waiting and its History drawer, then the Audit page with the event stream and the most common deny rules. No request is approved in this clip.',
    guideHref: 'webui.html',
    guideLabel: 'Admin UI & audit',
  },
  codeMode: {
    id: 'demo-code-mode',
    file: 'demo-06-claude-code-mode.mp4',
    poster: 'demo-06-claude-code-mode.jpg',
    title: 'Code Mode in Claude Code',
    kind: 'Claude Code',
    duration: '29s',
    summary: 'Claude Code is asked to use code_mode__execute. One script goes through the 246 tools of its profile inside the sandbox and returns a 4-line summary.',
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
    ['browse', 'Jump to a recording', paragraph('These are screen recordings of a terminal, Claude Code, Codex and the admin UI. Where long pauses were shortened, the caption says so. The admin UI clips show an earlier look, so colours and some labels differ from the current version. Click a thumbnail to jump to its player, or use the <code>1x</code> button on a player to change the playback speed.') + indexGrid],
    ['setup', 'Quickstart and guided install', paragraph('Start the gateway from a 22-line configuration and make the first tool call, or let a coding agent install Splicedock with the install skill.') + player('quickstart') + player('agentInstall')],
    ['centralize', 'Centralize: tools, drafts and credentials', paragraph('Add a tool in the admin UI, let an agent draft one for your review, and set credential references and profile YAML.') + player('overviewTool') + player('agentAuthoring') + player('credentials')],
    ['guard', 'Guard and skills', paragraph('A CLI policy denies a subcommand. Two clips cover threat sources, the payload simulator and a custom source. The last three show skills: reading one over MCP, finding one through a discovery hint, and skills as slash commands in Claude Code.') + player('policyGuard') + player('guardSources') + player('customSource') + player('skillsMcp') + player('skillHints') + player('skillSlash')],
    ['audit-code', 'Audit and Code Mode', paragraph('The approvals page and the audit log, and a script that runs in the Code Mode sandbox.') + player('approvalsAudit') + player('codeMode')],
  ];
}
