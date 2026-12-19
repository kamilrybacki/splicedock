/** Sections of the "Skills" page. Helpers come from pages.mjs to avoid a circular import. */
export function skillsSections({ terminal, table, paragraph, demo }) {
  return [
    ['idea', 'The idea in one minute', paragraph('A skill is a directory with a <code>SKILL.md</code> and optional bundled files: a runbook, a checklist, a set of gotchas. Splicedock serves skills to any MCP client as <code>skill://</code> resources, so they live in one place instead of in per-client files. Each profile sees only the skills its globs match.') +
      paragraph('Skills are prompt content, so they are untrusted until scanned. Splicedock never executes bundled scripts. It scans every skill, blocks dangerous ones and holds suspicious ones for a person to decide.') +
      demo('skillsMcp')],
    ['enable', 'Turn it on', paragraph('Skills are off by default. Name the roots to scan and give each profile the globs it may see.') + terminal('Gateway configuration', [
      'skills:',
      '  enabled: true',
      '  dirs:',
      '    - /srv/splicedock/skills',
      '',
      'profiles:',
      '  default:',
      '    skills: ["hello-skill", "acme/**"]',
    ].join('\n')) + paragraph('The frontmatter <code>name</code> must equal the directory name. A profile with no <code>skills</code> list sees none.')],
    ['limits', 'Settings', table(['Setting', 'Default', 'Meaning'], [
      ['<code>skills.enabled</code>', '<code>false</code>', 'Master switch.'],
      ['<code>skills.dirs</code>', 'empty', 'Roots to scan; each child directory with a <code>SKILL.md</code> is a skill.'],
      ['<code>skills.upstreams</code>', '<code>false</code>', '<code>true</code> proxies skills from every <code>mcp_proxy</code> upstream; a list selects upstreams by name. Upstream content is fetched and re-hashed by the gateway.'],
      ['<code>skills.maxFiles</code>', '<code>512</code>', 'Per-skill file cap. A skill over the cap is not served.'],
      ['<code>skills.maxTotalBytes</code>', '<code>16777216</code>', 'Per-skill byte cap (16 MiB), enforced while walking.'],
      ['<code>skills.maxResponseBytes</code>', '<code>1048576</code>', 'Cap on one <code>skills__read</code> / <code>skills__bundle</code> response, counted on the wire (base64 and JSON escaping included, plus 512 bytes for the JSON-RPC wrapper). Larger responses fail with an error that points at <code>skills__read</code>.'],
      ['<code>skills.ttlMs</code>', '<code>300000</code>', 'Freshness hint returned to clients. It does not schedule a rescan; the catalog is scanned at startup, after each review decision and on <strong>Rescan</strong> in the admin UI.'],
      ['<code>skills.upload.enabled</code>', '<code>false</code>', 'Adds an <strong>Upload</strong> form to the admin Skills page (<code>POST /admin/skills/upload</code>). Needs a writable skills mount; see <a href="#upload">Uploading from the admin UI</a>.'],
      ['<code>skills.upload.dir</code>', 'first of <code>dirs</code>', 'Root that uploads are written into. Must be one of <code>skills.dirs</code>.'],
      ['<code>skills.scan.enabled</code>', '<code>true</code>', 'Scan every served file. Turning it off serves skills unscanned.'],
      ['<code>skills.scan.onSuspicious</code>', '<code>review</code>', '<code>review</code> asks a person; <code>reject</code> blocks without asking.'],
      ['<code>skills.scan.semantic</code>', '<code>false</code>', 'Also ask a model. It can only escalate to review, never clear or block. Needs <code>SPLICEDOCK_SKILLS_JUDGE_*</code> or the settings in <strong>Dockwatch → Skill scanning</strong>, where custom regex and judge rules and exemptions are also managed.'],
      ['<code>skills.discoveryHints.maxToolsPerSkill</code>', '<code>12</code>', 'A skill that references more tools than this links to none, and is logged by path.'],
      ['<code>skills.discoveryHints.maxSkillsPerTool</code>', '<code>3</code>', 'Most skill names appended to one tool description.'],
      ['<code>skills.discoveryHints.instructionsBudget</code>', '<code>1500</code>', 'Character budget for the whole skills block in the <code>initialize</code> instructions (minimum 200).'],
      ['<code>skills.discoveryHints.pin</code>', 'empty', 'Skill path globs that are always ranked first, with their description, when the skill is an operator skill. Pins use the budget; pins that do not fit drop to name only and a warning is logged once.'],
      ['<code>skills.discoveryHints.overrides</code>', 'empty', 'List of <code>{skill, attach, detach}</code>. <code>skill</code> is a path glob; <code>attach</code> and <code>detach</code> take tool names or <code>ns__*</code> globs. <code>detach</code> wins.'],
    ])],
    ['scan', 'How scanning decides', table(['Verdict', 'Result'], [
      ['<code>clean</code>', 'Served.'],
      ['<code>suspicious</code>', 'Held as <code>pending_review</code> until a person decides, or blocked when <code>onSuspicious: reject</code>.'],
      ['<code>dangerous</code>', 'Always blocked, for example a <code>curl … | sh</code> line or a destructive disk command.'],
    ]) + paragraph('The scanner fails closed: if it cannot read, scan or reach the review store, the skill is not served.')],
    ['upload', 'Uploading from the admin UI', paragraph('With <code>skills.upload.enabled: true</code> the Skills page can take a skill folder (top-level <code>SKILL.md</code> required; the folder name is the skill name). It is off by default, the route answers 404 while off, and the skills mount must be writable: on a read-only mount the upload fails closed with <code>503</code>.') +
      paragraph('<strong>Security:</strong> a writable mount lets the gateway change content served to every agent. The scanner and digest-bound approvals limit the damage: <code>dangerous</code> bundles are refused with their findings and nothing is written, <code>suspicious</code> ones are written and held as <code>pending_review</code>, and nothing is ever approved by the upload itself. Upload requires <code>skills.scan.enabled</code> (a config error otherwise); a non-clean bundle is refused when the scanner is not active.') +
      '<ul>' +
      '<li>Everything is validated before the disk is touched: safe name and paths, no duplicates, file and byte caps, strict base64. Modes are never taken from the client (files <code>0644</code>, directories <code>0755</code>).</li>' +
      '<li>The bundle is staged and installed with an atomic rename. An existing skill gives <code>409</code> unless <em>Replace existing</em> is ticked; a replace moves the old skill to <code>.trash/</code>, so it is briefly absent from disk, and removes that copy once the new one is installed. Commits are serialized per name within one process; there is no cross-replica serialization and the final rename is the guard.</li>' +
      '<li>A name already served from a <code>skills.dirs</code> root other than <code>skills.upload.dir</code> is refused with <code>409 exists-elsewhere</code>, whether or not <em>Replace existing</em> is ticked. Paths that collide after case and Unicode folding are refused with <code>422</code>.</li>' +
      '<li>Uploads need the admin session and CSRF header, are rate limited and audit-logged (never with the token).</li></ul>'],
    ['hints', 'Discovery hints', paragraph('Clients that never read the skill list miss skills that would help. With the runtime toggle <code>skills.discoveryHints</code> on (<strong>Config → Features</strong>, off by default) Splicedock points at them in two places. Off, both outputs are exactly what they were before.') +
      demo('skillHints') +
      '<ul>' +
      '<li><strong>Tool descriptions.</strong> A tool linked to a skill gets one extra line in <code>tools/list</code>: <code>Related skills: &lt;name&gt;, &lt;name&gt;. Read one with skills__get before using this tool for that work.</code> Only names, never skill text, and only for profiles that have the <code>skills__*</code> tools and can see the skill.</li>' +
      '<li><strong>Initialize instructions.</strong> A ranked block replaces the plain name list: pinned skills first, then skills covering the most tools the profile can see, then recent reads, then name. The top skills show <code>name: description</code>; the rest are names until the budget runs out, then <code>+N more</code>.</li></ul>' +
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
    ['review', 'Reviewing a held skill', paragraph('A suspicious skill creates an approval of kind <code>skill_review</code>. Approve it to serve the skill, reject it to keep it blocked. The decision is stored against a digest of all of the skill’s files, so unchanged content keeps its decision and any changed byte needs a fresh review.')],
    ['client', 'Client usage', demo('skillSlash') + '<ul>' +
      '<li>Read skills with <code>resources/list</code> and <code>resources/read</code> at <code>skill://&lt;path&gt;/SKILL.md</code>.</li>' +
      '<li><code>skills/list</code> returns the catalog; <code>skills/get</code> returns frontmatter and a manifest of uri, digest and size.</li>' +
      '<li>Clients that negotiate MCP <code>2026-07-28</code> see the <code>io.modelcontextprotocol/skills</code> extension in the server capabilities and call <code>skills/list</code> themselves. Claude Code then offers every skill as a <code>/splicedock:&lt;name&gt;</code> slash command with its description.</li>' +
      '<li>Tool-only clients call <code>skills__list</code> and <code>skills__get</code>; <code>skills__read</code> and <code>skills__bundle</code> return file contents as base64, with a <code>bundleDigest</code> of the whole manifest.</li></ul>'],
    ['observe', 'Metrics and audit', paragraph('Every hold-back and every review decision increments <code>splicedock_skill_events_total{event}</code> with <code>event</code> one of <code>scan_blocked</code>, <code>scan_pending_review</code>, <code>review_approved</code>, <code>review_rejected</code>. Each also writes a log line, <code>skill scan outcome</code> or <code>skill review decision</code>, with the skill path, digest and rule ids. Findings content never appears in either.') +
      paragraph('With discovery hints on, <code>splicedock_skill_hints_total{surface,skill}</code> counts the skills named in the initialize instructions (<code>surface="instructions"</code>) and in tool descriptions (<code>surface="tool"</code>, once per skill per <code>tools/list</code>).')],
    ['faq', 'Why is my skill missing?', '<ul>' +
      '<li><code>skills.enabled</code> is off, or the profile has no matching glob.</li>' +
      '<li>The frontmatter <code>name</code> does not match the directory.</li>' +
      '<li>The skill is over <code>maxFiles</code> or <code>maxTotalBytes</code>, or a symlink escapes the root.</li>' +
      '<li>The scanner blocked it, or it is waiting for review. Check the <code>skill scan outcome</code> log line for the rule ids.</li></ul>'],
  ];
}
