/** Sections of the "Skills" page. Helpers come from pages.mjs to avoid a circular import. */
export function skillsSections({ terminal, table, paragraph }) {
  return [
    ['idea', 'The idea in one minute', paragraph('A skill is a directory with a <code>SKILL.md</code> and optional bundled files: a runbook, a checklist, a set of gotchas. Splicedock serves skills to any MCP client as <code>skill://</code> resources, so they live in one place instead of in per-client files. Each profile sees only the skills its globs match.') +
      paragraph('Skills are prompt content, so they are untrusted until scanned. Splicedock never executes bundled scripts. It scans every skill, blocks dangerous ones and holds suspicious ones for a person to decide.')],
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
      ['<code>skills.ttlMs</code>', '<code>300000</code>', 'Freshness hint returned to clients. It does not schedule a rescan; the catalog is scanned at startup, after each review decision and on <strong>Rescan</strong> in the admin UI.'],
      ['<code>skills.scan.enabled</code>', '<code>true</code>', 'Scan every served file. Turning it off serves skills unscanned.'],
      ['<code>skills.scan.onSuspicious</code>', '<code>review</code>', '<code>review</code> asks a person; <code>reject</code> blocks without asking.'],
      ['<code>skills.scan.semantic</code>', '<code>false</code>', 'Also ask a model. It can only escalate to review, never clear or block. Needs <code>SPLICEDOCK_SKILLS_JUDGE_*</code>.'],
    ])],
    ['scan', 'How scanning decides', table(['Verdict', 'Result'], [
      ['<code>clean</code>', 'Served.'],
      ['<code>suspicious</code>', 'Held as <code>pending_review</code> until a person decides, or blocked when <code>onSuspicious: reject</code>.'],
      ['<code>dangerous</code>', 'Always blocked, for example a <code>curl … | sh</code> line or a destructive disk command.'],
    ]) + paragraph('The scanner fails closed: if it cannot read, scan or reach the review store, the skill is not served.')],
    ['review', 'Reviewing a held skill', paragraph('A suspicious skill creates an approval of kind <code>skill_review</code>. Approve it to serve the skill, reject it to keep it blocked. The decision is stored against a digest of all of the skill’s files, so unchanged content keeps its decision and any changed byte needs a fresh review.')],
    ['client', 'Client usage', '<ul>' +
      '<li>Read skills with <code>resources/list</code> and <code>resources/read</code> at <code>skill://&lt;path&gt;/SKILL.md</code>.</li>' +
      '<li><code>skills/list</code> returns the catalog; <code>skills/get</code> returns frontmatter and a manifest of uri, digest and size.</li>' +
      '<li>Tool-only clients call <code>skills__list</code> and <code>skills__get</code>.</li></ul>'],
    ['observe', 'Metrics and audit', paragraph('Every hold-back and every review decision increments <code>splicedock_skill_events_total{event}</code> with <code>event</code> one of <code>scan_blocked</code>, <code>scan_pending_review</code>, <code>review_approved</code>, <code>review_rejected</code>. Each also writes a log line, <code>skill scan outcome</code> or <code>skill review decision</code>, with the skill path, digest and rule ids. Findings content never appears in either.')],
    ['faq', 'Why is my skill missing?', '<ul>' +
      '<li><code>skills.enabled</code> is off, or the profile has no matching glob.</li>' +
      '<li>The frontmatter <code>name</code> does not match the directory.</li>' +
      '<li>The skill is over <code>maxFiles</code> or <code>maxTotalBytes</code>, or a symlink escapes the root.</li>' +
      '<li>The scanner blocked it, or it is waiting for review. Check the <code>skill scan outcome</code> log line for the rule ids.</li></ul>'],
  ];
}
