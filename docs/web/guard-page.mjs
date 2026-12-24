/** Sections of the "Guard & threat sources" page. */
export function guardSections({ terminal, table, paragraph, demo }) {
  return [
    ['overview', 'What Guard protects', paragraph('<strong>Guard</strong> is Splicedock’s active defense layer for MCP tool catalogs, arguments, and skills. It combines deterministic OSINT threat feeds, regex and heuristic MCP Guard rules, skill scanning, and an optional OpenAI-compatible LLM Judge — all managed under <strong>Guard</strong> in the Admin UI.') +
      demo('guardSources')],
    ['categories', 'Threat source categories', paragraph('Instead of hardcoding one-off providers, Splicedock models every threat intelligence integration by how it delivers data. You can seed starter sources at deploy time or add your own in <strong>Guard → Threat Sources</strong>.') +
      table(['Category', 'Transport & format', 'Typical use'], [
        ['<code>static-dataset</code>', 'HTTPS plain text or CSV snapshots', 'Domain/host blocklists (one indicator per line or tabular CSV).'],
        ['<code>api</code>', 'Authenticated HTTPS JSON REST endpoints', 'Partner or internal threat intel APIs with optional <code>secretRef</code> headers.'],
        ['<code>feed</code>', 'Polling HTTPS JSONL / advisory streams', 'Package and supply-chain advisories (e.g. npm/PyPI malware feeds).'],
      ])],
    ['pipeline', 'How an OSINT source becomes a decision', paragraph('Every threat source follows the same four-stage pipeline:') +
      '<div class="lifecycle"><div class="lane"><h3>OSINT pipeline</h3><ol>' +
      '<li><strong>Fetch + SSRF guard</strong><small>HTTPS-only public host check, byte cap, timeout, secretRef header.</small></li>' +
      '<li><strong>Parse</strong><small>Text lines, CSV rows, JSONPath array, or JSONL stream.</small></li>' +
      '<li><strong>QuickJS process(row)</strong><small>Sandboxed transform emits structured OSINT indicators &amp; labels.</small></li>' +
      '<li class="hit"><strong>Snapshot &amp; Verdict</strong><small>Atomic snapshot activates in AUDIT, REVIEW, or BLOCK mode.</small></li>' +
      '</ol></div></div>' +
      paragraph('New sources always start in <code>audit</code> mode (findings are logged and visible without blocking). Promoting a source to <code>review</code> (holds for human approval) or <code>block</code> (fails closed) requires explicit confirmation.')],
    ['custom-source', 'Add a custom source', paragraph('You do not need a manifest to add a source. In <strong>Dockwatch → Sources</strong>, open the wizard and walk through its steps: give the source an id and category, enter the HTTPS URL (the SSRF guard checks it before any fetch), pick a parser and preview the parsed rows, then write the <code>process(row)</code> function in TypeScript and run <strong>Validate</strong> and <strong>Test</strong> against live data inside the QuickJS sandbox.') +
      paragraph('<strong>Save</strong> stores the source as an inactive version in <code>audit</code> mode. Click <strong>Activate</strong> to start polling; once the first snapshot lands the row shows it as fresh with its indicator count. Promote it to <code>review</code> or <code>block</code> when you trust it.') +
      demo('customSource')],
    ['manifest', 'Example: Authenticated REST API threat source', paragraph('Define a source declaratively with <code>apiVersion: dockwatch.splicedock/v1</code>. Secrets are referenced by name via <code>secretRef</code> and resolved from gateway environment variables (<code>SPLICEDOCK_SOURCE_SECRET_*</code>) — never stored in YAML or shown back in the UI.') +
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
      paragraph('The <code>process(row)</code> function runs inside an isolated QuickJS WebAssembly VM (no filesystem, network, or environment access). Return an array of structured indicators (<code>{ kind, value, label }</code>) or an empty array to ignore a record.') +
      paragraph('Besides the ECMAScript built-ins, the sandbox ships a small library: <code>URL</code> and <code>URLSearchParams</code>, <code>atob</code>/<code>btoa</code>, UTF-8 <code>TextEncoder</code>/<code>TextDecoder</code>, a <code>console</code> whose output goes nowhere, and <code>dw</code> helpers (<code>dw.host(row.url)</code>, <code>dw.pkg(ecosystem, name, version)</code>, <code>dw.refang</code>, <code>dw.isIP</code>, <code>dw.str</code>, <code>dw.list</code>) that return values in the gateway\'s normalized form or <code>null</code>. There is no <code>fetch</code>, timers, <code>crypto</code> or <code>Buffer</code>, and no <code>import</code>/<code>require</code> or <code>async</code>. Keep <code>process</code> deterministic: avoid <code>Math.random()</code>, <code>Date.now()</code> and <code>new Date()</code> without an argument. The wizard editor flags all of these and lists them under <em>What runs in the sandbox</em>.')],
    ['feed-example', 'Example: Polling package advisory feed (JSONL)', paragraph('For supply-chain feeds such as package advisories, parse JSONL lines and emit <code>package</code> indicators normalized as <code>ecosystem:name</code>:') +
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
    ['simulator', 'MCP Guard & live Payload Simulator', paragraph('Under <strong>Guard → Protection</strong>, MCP Guard inspects tool descriptions, manifests, and arguments against pattern rules (prompt injection tags, hidden instructions, exfiltration attempts, and credential-leak shapes).') +
      paragraph('Before promoting a regex or scoring rule, paste a real prompt, tool description, or JSON argument payload into the <strong>Payload Simulator</strong>. It shows the exact matched rule IDs, score contribution, and verdict (<code>ALLOW</code>, <code>REVIEW</code>, or <code>BLOCK</code>) immediately without touching live traffic.')],
    ['llm-judge', 'OpenAI-compatible LLM Judge', paragraph('Guard can optionally escalate ambiguous manifests, skills, or Code Mode scripts to an external or self-hosted model via any OpenAI-compatible <code>/v1</code> endpoint (Ollama, vLLM, LiteLLM, OpenAI, etc.). Configure the <strong>Base URL</strong>, <strong>Model</strong>, and write-only <strong>API Key</strong> in <strong>Guard → Settings</strong> or via environment variables:') +
      terminal('LLM Judge settings', [
        'SPLICEDOCK_CODE_MODE_JUDGE=observe',
        'SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL=https://llm.example.internal/v1',
        'SPLICEDOCK_CODE_MODE_JUDGE_MODEL=qwen2.5:7b-instruct',
        'SPLICEDOCK_CODE_MODE_JUDGE_API_KEY=<optional-key>',
      ].join('\n')) +
      paragraph('The LLM Judge is a triage step, never a standalone allowlist: deterministic checks run first, and any timeout, error, or escalation fails closed to human review.')],
    ['bundled-skills', 'Authoring new sources with an agent', paragraph('Splicedock bundles a <code>dockwatch-authoring</code> skill (see <a href="skills.html">Skills</a>) and <code>dockwatch__*</code> tools, so an agent can draft a threat source. The profile needs <code>dockwatch__*</code> in <code>tools</code>, and for the skill <code>skills.enabled: true</code> and <code>splicedock/**</code> in <code>skills</code>. A regex rule the agent only writes as text; you paste it into the admin UI:') +
      '<ul>' +
      '<li>The agent can check a draft with <code>dockwatch__validate_source</code> and run it on a sample with <code>dockwatch__test_source</code>. A test is not required before it submits the draft.</li>' +
      '<li>A new source, or a change to a source in <code>audit</code> mode, is active at once in <code>audit</code> mode. A change to a source in <code>review</code> or <code>block</code> mode stays inactive until an operator activates it. An agent cannot change the mode. Secrets in known formats are refused, but not every key is found.</li>' +
      '<li>The operator activates the new version or changes the mode in the admin UI. The page shows version numbers, not what changed. A <code>secretRef</code> reads the environment variable <code>SPLICEDOCK_SOURCE_SECRET_&lt;NAME&gt;</code>, which you set on the gateway.</li>' +
      '</ul>'],
  ];
}
