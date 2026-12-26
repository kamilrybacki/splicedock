/** Sections of the "Skills" page. Helpers come from pages.mjs to avoid a circular import. */
export function skillsSections({ terminal, table, paragraph, demo }) {
  return [
    ['idea', 'The idea in one minute', paragraph('A skill is a directory with a <code>SKILL.md</code> and optional bundled files: a runbook, a checklist, a set of gotchas. Splicedock serves skills to any MCP client as <code>skill://</code> resources, so they live in one place instead of in per-client files. Each profile sees only the skills its globs match.') +
      paragraph('Skills are prompt content, so they are untrusted until scanned. Splicedock never executes bundled scripts. By default it scans every skill, blocks dangerous ones and holds suspicious ones for a person to decide.') +
      demo('skillsMcp')],
    ['enable', 'Turn it on', paragraph('Skills are off by default. Name the roots to scan and give each profile the globs it may see.') + terminal('Gateway configuration', [
      'skills:',
      '  enabled: true',
      '  dirs:',
      '    - /srv/splicedock/skills',
      '',
      'profiles:',
      '  default:',
      '    tools: ["demo__*"]',
      '    skills: ["hello-skill", "acme/**"]',
    ].join('\n')) + paragraph('The frontmatter <code>name</code> must equal the directory name. A profile with no <code>skills</code> list sees none.')],
    ['limits', 'Settings', table(['Setting', 'Default', 'Meaning'], [
      ['<code>skills.enabled</code>', '<code>false</code>', 'Master switch.'],
      ['<code>skills.dirs</code>', 'empty', 'Roots to scan; each directory below them with a <code>SKILL.md</code> is a skill.'],
      ['<code>skills.upstreams</code>', '<code>false</code>', '<code>true</code> proxies skills from every <code>mcp_proxy</code> tool in the YAML file; a list selects them by name. Upstream content is fetched and re-hashed by the gateway.'],
      ['<code>skills.maxFiles</code>', '<code>512</code>', 'Per-skill file cap. A skill over the cap is not served.'],
      ['<code>skills.maxTotalBytes</code>', '<code>16777216</code>', 'Per-skill byte cap (16 MiB), enforced while walking.'],
      ['<code>skills.maxResponseBytes</code>', '<code>1048576</code>', 'Cap on one <code>skills__read</code> / <code>skills__bundle</code> response, counted on the wire (base64 and JSON escaping included, plus 512 bytes for the JSON-RPC wrapper). Larger responses fail with an error that points at <code>skills__read</code>, or at <code>resources/read</code> for a single file.'],
      ['<code>skills.ttlMs</code>', '<code>300000</code>', 'Freshness hint returned to clients. It does not schedule a rescan; the catalog is scanned at startup, after each review decision, upload, withdrawal, agent draft or saved scan rule, when an entry or the mode of <a href="guard.html#miswires">Miswires</a> changes, and on <strong>Rescan</strong> in the admin UI.'],
      ['<code>skills.upload.enabled</code>', '<code>false</code>', 'Adds an <strong>Upload</strong> form to the admin Skills page (<code>POST /admin/skills/upload</code>). Needs a writable skills mount; see <a href="#upload">Uploading from the admin UI</a>.'],
      ['<code>skills.upload.dir</code>', 'first of <code>dirs</code>', 'Root that uploads are written into. Must be one of <code>skills.dirs</code>.'],
      ['<code>skills.learn.dir</code>', 'none', 'Root for <a href="#learn">skills that an agent saves</a>. Must be one of <code>skills.dirs</code>, and needs <code>skills.scan.enabled</code>.'],
      ['<code>skills.import.dir</code>', 'none', 'Root for skills from elsewhere that you put there yourself. Each one waits for a review, also when the scan finds nothing. The same two conditions apply.'],
      ['<code>skills.scan.enabled</code>', '<code>true</code>', 'Scan the files of every skill that is not exempted. Turning it off serves skills unscanned.'],
      ['<code>skills.scan.onSuspicious</code>', '<code>review</code>', '<code>review</code> asks a person; <code>reject</code> blocks without asking.'],
      ['<code>skills.scan.semantic</code>', '<code>false</code>', 'Also ask a model. It can make a skill <code>suspicious</code>, never clear one. Needs <code>SPLICEDOCK_SKILLS_JUDGE_*</code> or the settings in <strong>Guard → Protections → Defense Policies → Skill scanning</strong>, where custom regex and judge rules and exemptions are also managed. Judge criteria enabled there run even when this is <code>false</code>.'],
      ['<code>skills.discoveryHints.maxToolsPerSkill</code>', '<code>12</code>', 'A skill that references more tools than this gets no links from its references, and is logged by path.'],
      ['<code>skills.discoveryHints.maxSkillsPerTool</code>', '<code>3</code>', 'Most skill names appended to one tool description.'],
      ['<code>skills.discoveryHints.instructionsBudget</code>', '<code>1500</code>', 'Character budget for the skills block in the <code>initialize</code> instructions (minimum 200). If no description fits, the plain name list is sent instead.'],
      ['<code>skills.discoveryHints.pin</code>', 'empty', 'Skill path globs that are always ranked first, with their description, when the skill is an operator skill. Pins use the budget; pins that do not fit drop to name only and a warning is logged once.'],
      ['<code>skills.discoveryHints.overrides</code>', 'empty', 'List of <code>{skill, attach, detach}</code>. <code>skill</code> is a path glob; <code>attach</code> and <code>detach</code> take tool names or <code>ns__*</code> globs. <code>detach</code> wins.'],
    ])],
    ['scan', 'How scanning decides', table(['Verdict', 'Result'], [
      ['<code>clean</code>', 'Served. Skills from <code>skills.import.dir</code> and <code>skills.learn.dir</code> still wait for a review.'],
      ['<code>suspicious</code>', 'Held as <code>pending_review</code> until a person decides, or blocked when <code>onSuspicious: reject</code>.'],
      ['<code>dangerous</code>', 'Blocked, for example a <code>curl … | sh</code> line or a destructive disk command, unless an operator exempts the skill or turns the rule off.'],
    ]) + paragraph('If the gateway cannot scan the skill or reach the review store, the skill is not served. A supporting file that cannot be read is left out.') +
      paragraph('With the built-in threat source <a href="guard.html#miswires">Miswires</a> switched on, the gateway also looks up which packages, repositories and hosts the files mention. Depending on its mode, a match is only reported, waits for a review or blocks the skill. The rule is then called <code>listed:miswires</code>.')],
    ['upload', 'Uploading from the admin UI', paragraph('With <code>skills.upload.enabled: true</code> the Skills page can take a skill folder (top-level <code>SKILL.md</code> required; the folder name is the skill name). It is off by default, the route answers 404 while off, and the skills mount must be writable: on a read-only mount the upload fails and nothing is written.') +
      paragraph('<strong>Security:</strong> a writable mount lets the gateway change content served to every agent. The scanner and the review limit the damage: <code>dangerous</code> bundles are refused with their findings and nothing is written, <code>suspicious</code> ones are written and held as <code>pending_review</code> (or blocked with <code>onSuspicious: reject</code>), and nothing is ever approved by the upload itself. Upload requires <code>skills.scan.enabled</code> (a config error otherwise); a non-clean bundle is refused when the scanner is not active.') +
      '<ul>' +
      '<li>Everything is validated before the disk is touched: safe name and paths, no duplicates, file and byte caps, strict base64. Modes are never taken from the client (files <code>0644</code>, directories <code>0755</code>).</li>' +
      '<li>The bundle is staged and installed with an atomic rename. An existing skill gives <code>409</code> unless <em>Replace existing</em> is ticked; a replace moves the old skill to <code>.trash/</code>, so it is briefly absent from disk, and removes that copy once the new one is installed. Commits are serialized per name within one process; there is no cross-replica serialization and the final rename is the guard.</li>' +
      '<li>A name already served from a <code>skills.dirs</code> root other than <code>skills.upload.dir</code> is refused with <code>409 exists-elsewhere</code>, whether or not <em>Replace existing</em> is ticked. Paths that collide after case and Unicode folding are refused with <code>422</code>.</li>' +
      '<li>Uploads need the admin session and CSRF header, are limited to 10 per minute, and write <code>Skills upload requested</code> and <code>Skills upload completed</code> to the gateway log (never the token).</li></ul>'],
    ['learn', 'Let an agent save a skill', paragraph('An agent that has worked something out can keep it as a skill. You read it before any agent gets it. Name a folder that the gateway may write to, last in the list, and allow it in the profile:') +
      terminal('splicedock.yaml', [
        'skills:',
        '  enabled: true',
        '  dirs: [/etc/splicedock/skills, /var/splicedock/data/learned]',
        '  learn:',
        '    dir: /var/splicedock/data/learned',
        'profiles:',
        '  coding:',
        '    tools: ["gh__*"]',
        '    skills: ["**"]',
        '    skill_learn: true',
      ].join('\n')) +
      paragraph('The agent then has the tool <code>skill__learn</code>. It sends a name, a description and the text, and up to nine more files that end in <code>.md</code> or <code>.txt</code>, 64 KB in all. A text with a known kind of key or token in it is refused.') +
      paragraph('The draft waits under <strong>Guard → Approvals</strong> as a <code>skill_review</code>, also when the scan finds nothing. Read its files in the folder, then approve or reject it. After the approval every profile whose <code>skills</code> globs match can use it, not only the one that wrote it.') +
      paragraph('An agent cannot change a skill that it saved. To make room for a new version, delete the folder of the old one and press <strong>Rescan</strong>. A profile can call the tool 30 times an hour and have 50 drafts waiting.')],
    ['hints', 'Discovery hints', paragraph('Clients that never read the skill list miss skills that would help. With the runtime toggle <code>skills.discoveryHints</code> on (<strong>Guard → Guard settings</strong>, off by default) Splicedock points at them in two places. Off, both outputs are exactly what they were before.') +
      demo('skillHints') +
      '<ul>' +
      '<li><strong>Tool descriptions.</strong> A tool linked to a skill gets one extra line in <code>tools/list</code>: <code>Related skills: &lt;name&gt;, &lt;name&gt;. Read one with skills__get before using this tool for that work.</code> Only names, never skill text, and only for profiles that have the <code>skills__*</code> tools and can see the skill.</li>' +
      '<li><strong>Initialize instructions.</strong> A ranked block replaces the plain name list: pinned skills first, then skills covering the most tools the profile can see, then recent reads, then name. The first skills, at most 8, show <code>name: description</code>; the rest are names until the budget runs out, then <code>+N more</code>.</li></ul>' +
      paragraph('Links come only from the operator and from the skill itself: frontmatter <code>tools</code> or <code>allowed-tools</code> (names or <code>ns__*</code> globs) and <code>ns__tool</code> tokens in the SKILL.md body that match a registered tool exactly, plus <code>overrides</code>. Only operator-origin skills are linked or described; imported, learned and third-party upstream skills are listed by name only.') +
      terminal('Gateway configuration', [
        'skills:',
        '  discoveryHints:',
        '    pin: ["style/*"]',
        '    overrides:',
        '      - skill: "ops/vault-help"',
        '        attach: ["vault__*"]',
        '        detach: ["vault__delete"]',
      ].join('\n'))],
    ['review', 'Reviewing a held skill', paragraph('A suspicious skill creates an approval of kind <code>skill_review</code>. Approve it to serve the skill, reject it to keep it blocked. The request shows the findings, not the files, so read the files before you decide.') +
      paragraph('The request expires after 10 minutes by default. The skill then stays held, and the gateway asks again at the next catalog scan: press <strong>Rescan</strong> on the Skills page.') +
      paragraph('A request and its decision count for exactly the files they were made for, by a digest of all of them. Unchanged content keeps its decision. When the files change, the skill is scanned again: if it is clean it is served at once, and if it is suspicious a new request replaces the older one.')],
    ['client', 'Client usage', demo('skillSlash') + '<ul>' +
      '<li>Read skills with <code>resources/list</code> and <code>resources/read</code> at <code>skill://&lt;path&gt;/SKILL.md</code>.</li>' +
      '<li><code>skills/list</code> returns the catalog; <code>skills/get</code> returns frontmatter and a manifest of uri, digest and size.</li>' +
      '<li>Splicedock declares the <code>io.modelcontextprotocol/skills</code> extension in the server capabilities. Claude Code, over MCP <code>2026-07-28</code>, calls <code>skills/list</code> itself and offers the skills as <code>/splicedock:&lt;name&gt;</code> slash commands with their descriptions.</li>' +
      '<li>Tool-only clients call <code>skills__list</code> and <code>skills__get</code>; <code>skills__read</code> and <code>skills__bundle</code> return file contents as base64, with a <code>bundleDigest</code> of the whole manifest.</li></ul>'],
    ['observe', 'Metrics and audit', paragraph('Every hold-back (once per content) and every review decision increments <code>splicedock_skill_events_total{event}</code> with <code>event</code> one of <code>scan_blocked</code>, <code>scan_pending_review</code>, <code>review_approved</code>, <code>review_rejected</code>. Each also writes a log line, <code>skill scan outcome</code> or <code>skill review decision</code>, with the skill path and digest; the first adds the rule ids, the second the decision and who made it. Findings content never appears in either.') +
      paragraph('With discovery hints on, <code>splicedock_skill_hints_total{surface,skill}</code> counts the skills described in the initialize instructions (<code>surface="instructions"</code>) and in tool descriptions (<code>surface="tool"</code>, once per skill per <code>tools/list</code>).')],
    ['faq', 'Why is my skill missing?', '<ul>' +
      '<li><code>skills.enabled</code> is off, or the profile has no matching glob.</li>' +
      '<li>The frontmatter <code>name</code> does not match the directory.</li>' +
      '<li>The skill is over <code>maxFiles</code> or <code>maxTotalBytes</code>, or its directory or <code>SKILL.md</code> is a symlink.</li>' +
      '<li>The scanner blocked it, or it is waiting for review. Check the <code>skill scan outcome</code> log line for the rule ids. If its request has expired, press <strong>Rescan</strong> on the Skills page to get a new one.</li></ul>'],
  ];
}
