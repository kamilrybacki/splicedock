/** Sections of the "Guard & threat sources" page. */
export function guardSections({ terminal, table, paragraph, demo }) {
  return [
    ['overview', 'What Guard checks', paragraph('<strong>Guard</strong> checks upstream MCP servers (<code>mcp_proxy</code> tools). Before it offers their tools, it compares the host of the server with your threat sources and scans the tool descriptions. On each call it looks for credentials in the arguments and in the result.') +
      paragraph('Guard is off by default: set <code>mcp_guard.enabled: true</code> in the gateway YAML and restart. From then on each new or changed server stays hidden until you approve it. Guard does not check HTTP and CLI tools. Skills have their own scanner, which does not need this setting.') +
      demo('guardSources')],
    ['categories', 'Threat source categories', paragraph('A threat source belongs to one of three categories, depending on how it delivers its data. Add your own under <strong>Guard → Protections → Sources &amp; Wizard</strong>, or start with two prepared sources: <code>mcp_guard.starter_pack: true</code>.') +
      table(['Category', 'Transport & format', 'Typical use'], [
        ['<code>static-dataset</code>', 'HTTPS plain text or CSV snapshots', 'Blocklists of hosts and domains, one per line or as CSV columns.'],
        ['<code>api</code>', 'Authenticated HTTPS JSON REST endpoints', 'An API of your own or of a partner, with a key from <code>secretRef</code> if it needs one.'],
        ['<code>feed</code>', 'Polling HTTPS JSONL / advisory streams', 'Advisories that arrive as a stream, for example about malicious npm or PyPI packages.'],
      ]) + paragraph('Only <code>host</code> indicators take part in a decision. <code>package</code> indicators are stored, but Guard does not compare them with anything yet.')],
    ['pipeline', 'How a source becomes a decision', paragraph('Every custom threat source goes through the same four steps:') +
      '<div class="lifecycle"><div class="lane"><h3>From source to decision</h3><ol>' +
      '<li><strong>Fetch</strong><small>HTTPS and public hosts only, with a size limit, a timeout and the key from secretRef.</small></li>' +
      '<li><strong>Parse</strong><small>Text lines, CSV rows, a JSON array or JSONL.</small></li>' +
      '<li><strong>process(row)</strong><small>Your function turns each row into labelled indicators, in a QuickJS sandbox.</small></li>' +
      '<li class="hit"><strong>Snapshot</strong><small>The new snapshot replaces the old one. The mode decides what a match does.</small></li>' +
      '</ol></div></div>' +
      table(['Mode', 'Match labelled <code>malicious</code>', 'Match labelled <code>suspicious</code>'], [
        ['<code>audit</code>', 'A line in the gateway log', 'A line in the gateway log'],
        ['<code>review</code>', 'The server is hidden until you approve it', 'The server is hidden until you approve it'],
        ['<code>block</code>', 'The server is denied', 'The server is hidden until you approve it'],
      ]) +
      paragraph('<code>informational</code> has no effect in any mode. A source that you add in the admin UI starts in <code>audit</code> mode, and the UI asks you to confirm <code>review</code> and <code>block</code>. A source under <code>mcp_guard.custom_sources</code> in the gateway YAML starts in the mode set there.') +
      paragraph('A custom source that cannot be loaded blocks nothing, in every mode. The table shows it as stale.') +
      paragraph('The built-in feeds <code>certpl</code>, <code>threatcafe</code> and <code>urlhaus</code> (<code>mcp_guard.feeds</code>) work differently. They have no mode: a match denies the server, and while a feed has no fresh data every upstream MCP server stays hidden.')],
    ['custom-source', 'Add a custom source', paragraph('You do not need a manifest to add a source. Under <strong>Guard → Protections → Sources &amp; Wizard</strong>, open the wizard: give the source an id and a category, enter the HTTPS URL, pick a parser and paste a sample of the response to preview the parsed rows. Then write the <code>process(row)</code> function in TypeScript, check it with <strong>Validate</strong> and run it on the real data with <strong>Test live</strong>. <strong>Save</strong> refuses a definition with errors and code that cannot be loaded.') +
      paragraph('<strong>Save (Audit)</strong> stores the source as an inactive version in <code>audit</code> mode. Click <strong>Activate</strong> to use it. The gateway fetches active sources only when <code>mcp_guard.enabled</code> is <code>true</code>. Once the first snapshot has arrived, the row shows the source as fresh with its number of indicators.') +
      paragraph('When you trust the source, change its mode to <code>review</code> or <code>block</code>. The gateway then checks the admitted servers again at once.') +
      demo('customSource')],
    ['manifest', 'Example: a REST API with a key', paragraph('You can also define a source in the gateway YAML. Put the manifest under <code>mcp_guard.custom_sources</code> as <code>- definition:</code>, with the optional keys <code>mode</code> and <code>active</code> next to it. The gateway adds it at start if its database has no source with this id. A <code>secretRef</code> only names the key: the value comes from the environment variable <code>SPLICEDOCK_SOURCE_SECRET_&lt;NAME&gt;</code> of the gateway, so it is neither in the YAML nor in the UI.') +
      terminal('Threat source manifest (YAML)', [
        'apiVersion: dockwatch.splicedock/v1',
        'id: rest-threat-api',
        'title: Authenticated Threat Intel REST API',
        'category: api',
        'fetch:',
        '  url: https://intel.example.org/api/v1/indicators',
        '  secretRef: threat-api-key',
        '  secretHeader: Authorization',
        '  intervalMs: 1800000',
        '  maxAgeMs: 43200000',
        '  timeoutMs: 15000',
        '  maxBytes: 5242880',
        'parser:',
        '  type: json',
        '  path: $.items',
        'defaultLabel: suspicious',
        'process:',
        '  language: ts',
        '  source: |',
        '    function process(row) {',
        '      if (!row || row.status === "inactive") return [];',
        '      const label = row.severity === "high" ? "malicious" : "suspicious";',
        '      return [{ kind: "host", value: String(row.domain || ""), label }];',
        '    }',
      ].join('\n')) +
      paragraph('The <code>process(row)</code> function runs in a QuickJS sandbox without access to files, the network or the environment. Return an array of indicators (<code>{ kind, value, label }</code>), or an empty array to skip a row.') +
      paragraph('Besides the ECMAScript built-ins, the sandbox ships a small library: <code>URL</code> and <code>URLSearchParams</code>, <code>atob</code>/<code>btoa</code>, UTF-8 <code>TextEncoder</code>/<code>TextDecoder</code>, a <code>console</code> whose output goes nowhere, and <code>dw</code> helpers (<code>dw.host(row.url)</code>, <code>dw.pkg(ecosystem, name, version)</code>, <code>dw.refang</code>, <code>dw.isIP</code>, <code>dw.str</code>, <code>dw.list</code>). <code>dw.host</code>, <code>dw.pkg</code> and <code>dw.str</code> return <code>null</code> for a value they cannot use, <code>dw.isIP</code> returns 4, 6 or 0, and <code>dw.list</code> always returns an array. There is no <code>fetch</code>, timers, <code>crypto</code> or <code>Buffer</code>, and no <code>import</code>/<code>require</code> or <code>async</code>. Keep <code>process</code> deterministic: avoid <code>Math.random()</code>, <code>Date.now()</code> and <code>new Date()</code> without an argument. The wizard editor flags all of these and lists them under <em>What runs in the sandbox</em>.')],
    ['feed-example', 'Example: a feed of package advisories (JSONL)', paragraph('A feed of package advisories arrives as JSONL and gives <code>package</code> indicators in the form <code>ecosystem:name</code>. Guard stores them but does not compare them yet, so such a source has no effect on admission:') +
      terminal('Package feed manifest (YAML)', [
        'apiVersion: dockwatch.splicedock/v1',
        'id: osint-advisory-feed',
        'title: Polling OSINT Package Feed',
        'category: feed',
        'fetch:',
        '  url: https://feeds.example.org/v1/advisories.jsonl',
        '  intervalMs: 3600000',
        '  maxAgeMs: 86400000',
        '  timeoutMs: 20000',
        '  maxBytes: 8388608',
        'parser:',
        '  type: jsonl',
        'defaultLabel: malicious',
        'process:',
        '  language: ts',
        '  source: |',
        '    function process(row) {',
        '      if (!row || row.withdrawn) return [];',
        '      const label = row.verdict === "known_bad" ? "malicious" : "suspicious";',
        '      return [{ kind: "package", value: `${row.ecosystem}:${row.name}`, label }];',
        '    }',
      ].join('\n'))],
    ['simulator', 'Text rules and the Payload Simulator', paragraph('Under <strong>Guard → Protections → Defense Policies</strong> you set the rules for tool manifests: hidden Unicode characters, four phrases that are typical of prompt injection, and your own regex rules. By default a match hides the server until you approve it.') +
      paragraph('Call arguments and results are checked for six credential formats: private keys, AWS access keys, <code>sk-</code> keys, GitHub tokens, bearer tokens and JWTs. A call or a result that contains one is blocked. There is no built-in rule for descriptions that ask to send data elsewhere, and instructions hidden in arguments are not checked.') +
      paragraph('Before you save a regex rule, paste a tool description into the <strong>Payload Simulator</strong>. It lists the phrases and custom rules that match and shows <code>verdict: allow</code>, <code>verdict: review</code> or <code>verdict: weight +N</code>. It runs in your browser and checks only these text rules, not hidden characters, credentials, threat sources, the scope of a rule or the review threshold. So <code>allow</code> does not mean that Guard would let the server or the call through.')],
    ['sensitive', 'Keep private data away from MCP servers', paragraph('Some of your own tools read data that must not reach an MCP server, for example from a customer database. List them in the gateway YAML: the namespace of an <code>http</code> or <code>cli</code> tool, or the name of a CLI.') +
      terminal('splicedock.yaml', [
        'mcp_guard:',
        '  enabled: true',
        '  sensitive_namespaces: [crm, vault]',
        '  sensitivity_ttl_ms: 3600000 # one hour, the default',
      ].join('\n')) +
      paragraph('When an agent calls such a tool, Guard refuses every call to an MCP server with the same profile token for the next hour. The agent reads <code>Call blocked by MCP Guard: sensitive-session</code>. Each further call to such a tool starts the hour again. <code>crm</code> also stands for namespaces that begin with it and two underscores, such as <code>crm__eu</code>.') +
      paragraph('Guard looks at which tool was called, not at what it returned. Data that an agent reads from an MCP server does not count, and Guard cannot see data that you or the agent carry over to another token.')],
    ['llm-judge', 'Ask a model for a second opinion', paragraph('An optional LLM judge sends tool manifests, new skills and Code Mode scripts to an OpenAI-compatible endpoint, such as Ollama, vLLM, LiteLLM or OpenAI. Each of the three is off by default and has its own switch:') +
      '<ul>' +
      '<li>Manifests: <strong>Enable manifest LLM judge</strong> under Defense Policies, with at least one criterion.</li>' +
      '<li>Skills: <code>skills.scan.semantic: true</code>, or <strong>Enable LLM judge</strong> with a criterion.</li>' +
      '<li>Code Mode: the <a href="code-mode.html#llm-judge">judge mode</a>.</li>' +
      '</ul>' +
      paragraph('Set the connection that they share under <strong>Guard → Guard settings</strong>, or with these variables. The variables win:') +
      terminal('LLM judge settings', [
        'SPLICEDOCK_SKILLS_JUDGE_BASE_URL=https://llm.example.internal/v1',
        'SPLICEDOCK_SKILLS_JUDGE_MODEL=qwen2.5:7b-instruct',
        'SPLICEDOCK_SKILLS_JUDGE_API_KEY=<optional-key>',
      ].join('\n')) +
      paragraph('The <code>SPLICEDOCK_CODE_MODE_JUDGE_*</code> variables belong to the Code Mode judge alone. Its URL, model and key are used only when no shared connection is set.') +
      paragraph('The judge is an extra look, not an allowlist: the fixed checks run first. What a failed or unclear answer does depends on the check. A Code Mode script in <code>enforce</code> mode waits for your approval; in <code>observe</code> mode it runs. A new skill is not served until the judge answers. For a tool manifest the failure is ignored, unless you tick <strong>Required</strong>.')],
    ['bundled-skills', 'Authoring new sources with an agent', paragraph('Splicedock bundles a <code>dockwatch-authoring</code> skill (see <a href="skills.html">Skills</a>) and <code>dockwatch__*</code> tools, so an agent can draft a threat source. The profile needs <code>dockwatch__*</code> in <code>tools</code> (<code>*</code> covers it too), and for the skill <code>skills.enabled: true</code> and <code>splicedock/**</code> in <code>skills</code>. A regex rule the agent only writes as text; you paste it into the admin UI:') +
      '<ul>' +
      '<li>The agent can check a draft with <code>dockwatch__validate_source</code> and run it on a sample with <code>dockwatch__test_source</code>. A test is not required before it submits the draft.</li>' +
      '<li>A new source, or a change to a source in <code>audit</code> mode, is active at once in <code>audit</code> mode. A change to a source in <code>review</code> or <code>block</code> mode stays inactive until an operator activates it. An agent cannot change the mode. Secrets in known formats are refused, but not every key is found.</li>' +
      '<li>The operator reads the new version with <strong>View</strong>, activates it or changes the mode in the admin UI. The page shows who saved a version and its full definition, but does not mark what changed. A <code>secretRef</code> reads the environment variable <code>SPLICEDOCK_SOURCE_SECRET_&lt;NAME&gt;</code>, which you set on the gateway.</li>' +
      '</ul>'],
  ];
}
