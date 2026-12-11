import { credentialExamples } from './credential-examples.mjs';
import { grantsSections } from './grants-page.mjs';
import { skillsSections } from './skills-page.mjs';
import { policyMechanismsSections } from './policy-page.mjs';
import { argsPolicySections } from './args-policy-page.mjs';
import { accessPolicySections } from './access-policy-page.mjs';
import { selfHostingSections } from './self-hosting-page.mjs';
export const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const terminal = (label, value) => `<figure class="terminal"><figcaption><span>${escape(label)}</span><span aria-hidden="true">[ _ ] [ + ] [ x ]</span></figcaption><pre><code>${escape(value)}</code></pre><button class="copy" type="button" aria-label="Copy code">Copy</button></figure>`;
const section=(id,title,body)=>`<section id="${id}" class="doc-section"><h2><a href="#${id}">${title}</a></h2>${body}</section>`;
const table=(heads,rows)=>`<div class="table-scroll"><table><thead><tr>${heads.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const paragraph = text => '<p>' + text + '</p>';
const c = text => `<code>${text}</code>`;

function page(slug, title, description, heading, art, intro, sections) {
  return {
    slug, title, nav: title, description, heading, art, kicker: 'USER GUIDE',
    body: '<p class="lead">' + intro + '</p>' + sections.map(args => section(...args)).join(''),
  };
}

function toolCall(name, args, id = 1) {
  return terminal('MCP tools/call request', JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args },
  }, null, 2));
}

function driverExample(scenario, config, name, args, output, extra = '') {
  return paragraph(scenario) + terminal('Gateway configuration', config) +
    terminal('Add this tool to the profile manifest', 'tools:\n  - ' + name) +
    toolCall(name, args) + terminal('Example result text', output) + extra;
}

function driverExamples() {
  const examples = [
    ['mcp', 'mcp_proxy', 'MCP server', 'Connect an existing MCP server.', driverExample(
      'The local demo server exposes <code>lookup_product</code>. Splicedock adds the backend name as a prefix, so the client calls <code>catalog__lookup_product</code>.',
      `tools:
  - type: mcp_proxy
    name: catalog
    service_dns: 127.0.0.1
    port: 9001
    transport: streamable_http`,
      'catalog__lookup_product', { sku: 'P-100' }, 'P-100: Desk lamp',
      paragraph('Use the hostname as seen from the gateway. The configured host and port form an HTTP URL ending in <code>/mcp</code> for Streamable HTTP or <code>/sse</code> for SSE.'),
    )],
    ['http', 'http', 'HTTP endpoint', 'Expose one operation from a web API.', driverExample(
      'Look up a product in the demo API by SKU. The gateway URL-encodes the <code>sku</code> argument and puts it in the path.',
      `tools:
  - type: http
    namespace: catalog
    name: product
    description: Look up a product by SKU
    method: GET
    url: http://127.0.0.1:9001/products/{sku}
    params:
      - name: sku
        in: path
        required: true
    auth: { type: none }`,
      'catalog__product', { sku: 'P-100' }, '{"sku":"P-100","name":"Desk lamp"}',
      '<details><summary>Authenticate to an HTTP backend</summary>' +
        paragraph('For a backend that requires a bearer token, replace the tool’s <code>auth</code> block with the following and set <code>CATALOG_API_TOKEN</code> in the gateway environment. Point <code>url</code> at that API, using HTTPS for a remote backend.') +
        terminal('HTTP tool authentication', 'auth:\n  type: bearer\n  token:\n    from: env:CATALOG_API_TOKEN') + '</details>',
    )],
    ['fixed-cli', 'cli', 'Fixed CLI command', 'Run a predefined command with a fixed argument template.', driverExample(
      'Expose <code>node --version</code> as a tool with no arguments. Node.js must be on the gateway’s <code>PATH</code>. If you are using the <a href="start.html">Quickstart</a> configuration, keep its existing entry for this tool.',
      `server:
  cli_whitelist: [node]
tools:
  - type: cli
    namespace: demo
    name: version
    description: Read the installed Node.js version
    command: node
    args: ["--version"]`,
      'demo__version', {}, 'v22.14.0',
      paragraph('Compare the result with <code>node --version</code> in the gateway environment.'),
    )],
    ['cli', 'cli_passthrough', 'CLI passthrough', 'Accept an argument array and apply a policy before running it.', driverExample(
      'Expose Git and allow exactly one argument, <code>version</code>. Run <code>command -v git</code> in the gateway environment and use the resulting executable path in both YAML fields.',
      `server:
  cli_whitelist: [/usr/bin/git]
tools:
  - type: cli_passthrough
    name: git
    description: Show the installed Git version
    command: /usr/bin/git

policy_defaults:
  git:
    cli:
      allow_subcommands: [version]
      max_args: 1`,
      'git__run', { args: ['version'] }, 'git version 2.43.0',
      paragraph('For a local setup, set a writable binary directory before starting the gateway.') +
        terminal('Terminal', 'export SPLICEDOCK_BIN="$PWD/.data/bin"') +
        '<details><summary>Check that the policy denies another command</summary>' +
        toolCall('git__run', { args: ['status'] }, 2) +
        terminal('Policy error text', 'Denied by policy.allow_subcommands') +
        paragraph('The gateway returns a tool error and does not start Git. See <a href="policies.html#order">policy evaluation order</a> for rule precedence.') + '</details>',
    )],
  ];

  return table(['Driver', 'Use it for'], examples.map(([id, driver, , purpose]) => [
    '<a href="#' + id + '"><code>' + driver + '</code></a>', purpose,
  ])) +
    paragraph('Start from the <a href="start.html#config">Quickstart configuration</a>. Merge the shown keys into the existing YAML, keeping other tools and allowlist entries. Restart the gateway after editing it. If the profile already exists, update its tool list in the <a href="profiles.html#editor">profile editor</a>. Connect with a <a href="connect.html#create-token">token for that profile</a>, then call the named tool in your MCP client. The JSON snippets show the request sent by the client.') +
    '<details><summary>Start the local MCP and HTTP demo server</summary>' +
    paragraph('From the repository checkout, after installing dependencies, run this command in a separate terminal. The <a href="examples/driver-backends.mjs">demo server source</a> binds to <code>127.0.0.1:9001</code>. Start it before the gateway on the same machine. Stop it with Ctrl+C.') +
    terminal('Terminal', 'node docs/web/examples/driver-backends.mjs') + '</details>' +
    '<div data-driver-examples>' +
    '<div class="driver-tabs" role="tablist" aria-label="Driver examples" hidden>' +
    examples.map(([id, driver]) => `<button type="button" role="tab" id="tab-${id}" aria-controls="${id}">${driver}</button>`).join('') +
    '</div>' +
    examples.map(([id, , title, , body]) => section(id, title, body)).join('') +
    '</div>';
}

export function makePages(config, quickstart) {
  return [
    page('index', config.name, 'A single MCP gateway for tools, profiles, policies, and Code Mode.', config.tagline, 'gate-120.svg',
      'Connect your agents to one gateway and manage which tools each agent can use.', [
      ['flow', 'One path to your tools', paragraph('Agents connect over MCP. Splicedock routes calls to MCP servers, HTTP APIs, and CLI tools.')],
      ['features', 'Get started', '<ul class="checklist"><li><a href="start.html">Run a local example</a></li><li><a href="connect.html">Connect an MCP client</a></li><li><a href="profiles.html">Configure access profiles</a></li><li><a href="code-mode.html">Run a Code Mode workflow</a></li></ul>'],
      ['name', 'What this guide covers', paragraph('This guide describes the current Splicedock release and its MCP, HTTP, and CLI integrations. Backend credentials live on the tool definition; access policy lives on the profile.')],
      ['boundary', 'Where policy applies', paragraph('Gateway policies apply to calls routed through Splicedock. Local files, a client shell, and permissions within backend services need their own controls.')],
    ]),
    page('start', 'Quickstart', 'Start Splicedock locally, authenticate, and verify your first tool result.', 'From configuration to your first call.', 'terminal-80.svg',
      'This example exposes the installed Node.js version. It needs no external backend.', [
      ['requirements', '1. Prepare the environment', paragraph('Install Git, Node.js 22, and npm. Install dependencies under the same Node version that runs the gateway so the native SQLite module is compatible.') +
        terminal('Terminal', 'git clone ' + config.repository + '.git ' + config.slug + '\ncd ' + config.slug + '\nnpm ci\nnpm run build')],
      ['config', '2. Save the configuration', paragraph('Copy the demo configuration from the checkout. The <code>demo</code> profile exposes <code>demo__version</code> and enables Code Mode. The example disables strong consent for this read-only demo.') + terminal('Terminal', 'cp docs/web/examples/quickstart.yaml splicedock.local.yaml') + '<details><summary>View the example configuration</summary>' + terminal('Example configuration', quickstart) + '</details>'],
      ['run', '3. Start the application', terminal('Terminal', [
        'export SPLICEDOCK_CONFIG="$PWD/splicedock.local.yaml"',
        'export SPLICEDOCK_DB_PATH="$PWD/.data/splicedock.db"',
        'export SPLICEDOCK_ADMIN_TOKEN="$(node -e \'console.log(require("node:crypto").randomBytes(32).toString("hex"))\')"',
        'node dist/main.js &',
        'gateway_pid=$!',
      ].join('\n')) + paragraph('Run the next command in the same terminal so it can use the administrator token. The gateway serves MCP on port <code>8788</code> and the Admin API on <code>8789</code>. For this example use a local machine with those ports available.')],
      ['next', '4. Make your first tool call', paragraph('The example issues a short-lived profile token, lists tools, and calls <code>demo__version</code> over MCP.') +
        terminal('Terminal', 'node docs/web/examples/first-call.mjs') +
        terminal('Example output', 'demo__version: v22.14.0') +
        paragraph('The version should match <code>node --version</code> in the same terminal. The example revokes its token when it finishes. To connect your own client, <a href="connect.html#create-token">create a separate profile token</a>.')],
      ['approval-context', 'Optional: pass a reason with approvals', paragraph('Approval-gated CLI tools accept <code>approval_context</code> (up to 500 characters), one or two sentences on why the operation is needed. It is shown to the approver and audited. If you later enable <a href="grants.html">learned grants</a>, repeated approvals with consistent context can stop asking.') + terminal('Tool arguments', '{"args":["delete","job","backup-1","-n","batch"],"approval_context":"Remove the finished nightly backup job to free its pod."}')],
      ['stop', '5. Stop the demo', paragraph('To stop the local gateway, run the following command in the terminal where it started.') +
        terminal('Terminal', 'kill "$gateway_pid"')],
    ]),
    page('connect', 'MCP clients and tokens', 'Create, rotate, and revoke a token for an MCP client.', 'Connect with a profile token.', 'key-56.svg',
      'Use an MCP client that supports Streamable HTTP and an Authorization header.', [
      ['tokens', 'Two kinds of token', table(['Token', 'Purpose'], [['Administrator', 'Manage profiles, tokens, and approvals.'], ['Profile', 'Authenticate an MCP client and select its permitted tools.']])],
      ['create-token', 'Create a profile token', paragraph('The Quickstart creates the <code>demo</code> profile. To connect with a different profile, replace its name in the request. Run the following with your administrator token.') + terminal('Admin API', [
        'curl --fail-with-body -X POST http://127.0.0.1:8789/api/v1/profile-tokens \\',
        '  -H "Authorization: Bearer $SPLICEDOCK_ADMIN_TOKEN" \\',
        '  -H "Content-Type: application/json" \\',
        '  -d \'{"profile":"demo","agent":"my-agent","expires_in_seconds":3600}\'',
      ].join('\n')) + paragraph('HTTP 201 returns <code>data.token</code> and <code>data.id</code>. Save the raw token in your client’s secret store when it is issued.')],
      ['client', 'Configure the client', terminal('Connection settings', 'transport: Streamable HTTP\nurl: http://127.0.0.1:8788/mcp\nheader: Authorization: Bearer <PROFILE_TOKEN>') + paragraph('The exact configuration field names depend on your client. Reconnect after changing them.')],
      ['selection', 'How the profile is selected', paragraph('The bearer token selects its bound profile. Connect to <code>/mcp</code> with <code>Authorization: Bearer &lt;PROFILE_TOKEN&gt;</code>. <code>server.require_profile_token</code> defaults to <code>true</code>, so a missing, unknown, expired, or revoked token returns HTTP 401 and the <code>?profile=</code> query is ignored. Set it to <code>false</code> only to opt back in to unauthenticated <code>?profile=</code> selection on a trusted network.')],
      ['rotate', 'Rotate or revoke a token', table(['Action', 'Endpoint'], [
        ['List tokens', '<code>GET /api/v1/profile-tokens</code>'],
        ['Rotate', '<code>POST /api/v1/profile-tokens/:id/rotate</code>'],
        ['Revoke', '<code>POST /api/v1/profile-tokens/:id/revoke</code> with reason <code>manual</code> or <code>compromised</code>'],
      ]) + paragraph('Rotation returns HTTP 201. Save the new <code>data.token</code> in your client’s secret store and reconnect. Keep <code>data.id</code> for the next rotation or revocation. Send <code>{"reason":"manual"}</code> to revoke a token. HTTP 204 confirms revocation. Admin UI mutations using a session cookie require <code>X-Splicedock-CSRF</code>.')],
    ]),
    page('profiles', 'Profiles and YAML', 'Configure the tool catalog, Code Mode, and access policy.', 'Give each agent a tool catalog.', 'filter-40.svg',
      'A profile limits the names a client can discover and call. Tool policies still apply to individual calls.', [
      ['manifest', 'Profile manifest', terminal('Existing profile', 'tools:\n  - "demo__version"\nenable_code_mode: true\npolicy: {}') + paragraph('Use exact tool names or globs. A new manifest includes <code>name</code>. Code Mode has an explicit flag and is disabled by default.')],
      ['editor', 'Edit in the browser', paragraph('Open <code>/admin/profiles</code>, select a profile, edit the YAML, and save. The editor validates the document and retains its comments.')],
      ['conflicts', 'Revisions and conflicts', paragraph('Saves include <code>base_revision</code>. If somebody else has saved since you opened the editor, HTTP 409 asks you to reload and reconcile the changes.')],
      ['storage', 'Storage and restart', paragraph('YAML configuration seeds missing profiles at startup. The catalog keeps committed manifests in the database. A deleted configuration profile stays deleted across restarts.')],
      ['api', 'Manifest API', paragraph('List profiles with <code>GET /api/v1/profiles</code>. Request the YAML catalog with <code>?format=yaml</code>. Use the profile editor for revision-aware updates.')],
    ]),
    page('tools', 'Backends and tools', 'Connect MCP, HTTP and CLI backends.', 'Bring your tools to one endpoint.', 'toolbox-80.svg',
      'Choose a driver for the system you are integrating and add its exposed names to the appropriate profiles.', [
      ['drivers', 'Choose a driver', driverExamples()],
      ['result-files', 'Binary results as files', paragraph('Set ' + c('result_files') + ' on an ' + c('mcp_proxy') + ' tool to write binary results (embedded resource blobs, image, audio) to files instead of returning the bytes. The model receives a JSON reference with the in-pod path, size and SHA-256, so large artifacts such as Compool ' + c('download_artifact') + ' output never enter its context.') +
        terminal('Gateway configuration', 'tools:\n  - type: mcp_proxy\n    name: compool\n    service_dns: compool.example.internal\n    port: 8000\n    result_files:\n      dir: /workspace/splicedock-results   # absolute path\n      max_bytes: 26214400                  # 25 MiB per file (default)\n      max_total_bytes: 104857600           # 100 MiB per result (default)') +
        table(['Property', 'Behavior'], [
          ['Size limits', 'Checked on the base64 length before decoding. A result over ' + c('max_bytes') + ' per file or ' + c('max_total_bytes') + ' in total is an error and nothing is kept.'],
          ['Integrity', 'A SHA-256 the upstream declares in the resource ' + c('_meta') + ' must match the received bytes, otherwise the whole result is an error.'],
          ['File name and mode', 'Files are named ' + c('<sha256>-<name>') + ' (the upstream name is sanitized to a flat basename) and written with mode 0600 through a temp file and rename.'],
          ['Storage', 'The directory must be writable by the gateway and readable where you fetch files. With several replicas it must be shared (ReadWriteMany), and it is not cleaned up automatically: add your own retention.'],
          ['Access', 'Read files with ' + c('kubectl exec') + ' into a gateway pod (there is no host mount) and compare the SHA-256 with the one in the reference.'],
        ])],
    ]),
    page('policies', 'Policies and approvals', 'Configure CLI rules and request approval for individual operations.', 'Check the operation before it runs.', 'shield-56.svg',
      'CLI passthrough checks the argument array before starting a process.', [
      ['order', 'Evaluation order', paragraph('The gateway checks a CLI call in this short order. The first step that refuses the call ends it.') + '<ol><li>Executable whitelist and credential-print denies.</li><li>Argument limit, then the regex and substring deny rules.</li><li>Subcommand deny and allow rules, then required arguments. For kubectl, the namespace confinement is part of this step.</li><li>The circuit breaker, which can force strong approval after many denials.</li><li>Approval rules. A denial always beats an approval rule.</li></ol>' + paragraph('See <a href="policy-mechanisms.html">Every policy mechanism</a> for the exact order and every key.')],
      ['example', 'Policy example', terminal('kubectl policy', 'policy_defaults:\n  kubectl:\n    cli:\n      max_args: 64\n      deny_args_regex: ["^--token"]\n      deny_subcommands: [delete]\n      approval_subcommands: [apply]\n      require_any_of:\n        - ["--namespace=demo"]\n      audit: true') + paragraph('<code>delete</code> is denied, and so is any argument that starts with <code>--token</code>. An <code>apply</code> request in the <code>demo</code> namespace requests approval. A call without <code>--namespace=demo</code> is denied.')],
      ['approval', 'Request and consume approval', paragraph('The tool returns <code>approval_id</code> and <code>expires_at</code>. Wait through <code>approvals__wait</code> for up to 120 seconds per call. After approval, submit the same operation with the same token, profile, argument array, and resolved working directory before expiry. Each approval can be used once.') + terminal('Arguments for approvals__wait', '{"id":"<APPROVAL_ID>","timeout_s":120}')],
      ['strong', 'Strong approval with WebAuthn', paragraph('Set <code>server.consent.rp_id</code>, its HTTPS <code>origin</code>, and the trusted hardware attestation roots. Configure the public origin used by the browser.')],
      ['classifier', 'Operation classes', paragraph('For kubectl, Splicedock rates each operation as <code>benign</code>, <code>disruptive</code>, <code>destructive</code> or <code>unknown</code>. Today the rating only limits learned grants: destructive and unrecognised operations always need a person. It never allows anything by itself and does not replace your allow and deny rules.')],
      ['grants', 'Optional learned grants', paragraph('Enable <code>SPLICEDOCK_GRANTS=1</code> to let Splicedock approve a repeated, low-risk operation after you approved the same kind of operation three times successfully. Grants apply only in namespaces listed in <code>SPLICEDOCK_GRANT_NAMESPACES</code> (default none), only to object names sharing the approved name prefix, and never to destructive or unrecognised operations. Free-text context can only send a request back to a human. Read <a href="grants.html">Learned grants</a> for the full algorithm.')],
    ]),
    page('policy-mechanisms', 'Every policy mechanism', 'Every way policy can be applied to a tool call, with a YAML example for each.', 'Know every rule that can stop a call.', 'shield-56.svg',
      'This page lists each place where policy is applied, what it matches, which tools it covers, and where it sits in the evaluation order.',
      policyMechanismsSections({ terminal, table, paragraph })),
    page('grants', 'Learned grants', 'How Splicedock learns, matches, limits and revokes standing grants.', 'Approve once, repeat safely.', 'shield-56.svg',
      'A standing grant is a short-lived, capped permission learned from your own approvals. This page explains exactly when one forms, what it covers and how it ends.',
      grantsSections({ terminal, table, paragraph })),
    page('skills', 'Skills', 'Serve skills over MCP, how they are scanned and how to review a held one.', 'One place for runbooks.', 'toolbox-80.svg',
      'Skills are runbooks served to any MCP client. This page covers enabling them, the limits, how the scanner decides and how a person reviews a held skill.',
      skillsSections({ terminal, table, paragraph })),
    page('args-policy', 'Argument policy', 'Deny or require approval for calls of any tool type based on their arguments.', 'Reads run. Spending waits for you.', 'shield-56.svg',
      'An argument policy checks what a call is about to send. It can deny it or hold it for your approval on your phone. This page shows how to set it up, test it and fix it.',
      argsPolicySections({ terminal, table, paragraph })),
    page('access-policy', 'Access policy', 'Where CLI, argument and strong-approval rules go, and how a profile entry replaces the default.', 'Policy lives on the profile.', 'shield-56.svg',
      'Access policy stays out of the tool definition. This page shows where each kind of rule goes, and what to watch for when a profile overrides a default.',
      accessPolicySections({ terminal, table, paragraph })),
    page('credentials', 'Backend credentials', 'Use stored or short-lived credentials to reach a backend.', 'Keep backend credentials in the gateway.', 'key-56.svg',
      'The agent uses a profile token. Splicedock selects the backend credential for the call.', [
      ['resolution', 'Credential selection', paragraph('A credential is set once, on the backend’s tool definition: <code>auth</code> for HTTP and MCP backends, <code>env</code> for CLI tools. Profiles do not carry credentials; they only decide which tools a caller may use (see Access policy). A <code>mint</code> credential is issued for the calling profile, so each profile gets its own.')],
      ['isolate', 'CLI tools and private HOME', paragraph('A <code>cli_passthrough</code> tool runs with a private temporary <code>HOME</code> by default, so a local <code>gh auth login</code> or <code>~/.kube/config</code> is invisible to it. Supply the credential with <code>env</code> (<code>GH_TOKEN</code>, an absolute <code>KUBECONFIG</code>, <code>AWS_*</code>) or set <code>isolate_config: false</code>. <code>env</code> and Vault references are read on every call, so a rotated Vault value applies on the next call; changing the configuration needs a restart. The repository guide <code>docs/authentication.md</code> lists every tool type, example and error code.')],
      ['env', 'Existing secret', terminal('Tool definition', 'tools:\n  - type: cli_passthrough\n    name: gh\n    description: GitHub CLI\n    command: gh\n    env:\n      - name: GH_TOKEN\n        from: env:GH_TOKEN_DEMO') + paragraph('Declare <code>gh</code> first and set the referenced variable on the gateway. Use an environment or Vault reference to keep the raw secret out of the YAML.')],
      ['mint', 'Issue credentials on demand',
        paragraph('Register a named command under <code>credential_providers</code> in gateway YAML. Reference that name with <code>mint</code> in the backend’s <code>auth</code> or <code>env</code>, inside its <code>tools</code> entry. The examples below show gateway YAML fragments to merge into your configuration.') +
        paragraph('On first use, the broker runs the helper and caches the result for the profile, agent, backend and provider. Concurrent calls for that key share one mint. The broker refreshes before expiry and uses <code>ttl_seconds</code> when the helper supplies no expiry. A minting error fails the call. Scope the issued credential to the permissions the backend needs.') +
        paragraph('The examples use JSON output with a <code>token</code> and an <code>expires_in</code> value in seconds. Entries in <code>env_allowlist</code> pass named gateway environment variables to the helper. For other secret references, use the provider’s <code>env</code> list with <code>from</code>.')],
      ...credentialExamples.map(example => [
        example.id, example.title,
        paragraph(example.detail) +
        terminal('Gateway provider', example.provider) +
        terminal('Tool definition', example.binding),
      ]),
    ]),
    page('code-mode', 'Code Mode', 'Run several tool calls in one JavaScript workflow.', 'Compose tools in a sandbox.', 'terminal-80.svg',
      'Give the gateway an async JavaScript function body. It runs the workflow and returns the result and a call summary.', [
      ['enable', 'Enable the tool', terminal('Profile manifest', 'tools:\n  - "demo__version"\nenable_code_mode: true\npolicy: {}') + paragraph('The Quickstart enables Code Mode on <code>demo</code>. For another profile, set <code>enable_code_mode: true</code>, save, then refresh the client’s MCP catalog.')],
      ['first-workflow', 'Run a workflow', paragraph('Set the <code>code</code> argument on <code>code_mode__execute</code>. This example uses the <a href="start.html">quickstart</a>.') + terminal('JavaScript', 'const response = await tools.call("demo__version", {});\nreturn { ok: !response.isError, output: response.content };')],
      ['discovery', 'Discover and call tools', table(['API', 'Returns'], [['<code>tools.list()</code>', 'Names and descriptions.'], ['<code>tools.search(query)</code>', 'Matching tools and schemas.'], ['<code>await tools.call(name, args)</code>', 'An MCP tool result.']]) + paragraph('Use <code>Promise.all</code> to run independent reads concurrently. Check <code>isError</code> and use the backend’s actual response shape.')],
      ['limits', 'Sandbox and limits', table(['Resource', 'Limit'], [['Input and final result', '64 KiB each'], ['VM memory / stack', '16 MiB / 512 KiB'], ['JS execution turn / workflow', '1 s / 30 s'], ['Guest CPU per script (time awaiting tools is not counted)', '5 s total, 1 s per burst'], ['Tool calls / concurrent calls', '50 / 4'], ['Tool name / arguments', '256 bytes / 1 MiB'], ['Tool response', '4 MiB'], ['Error text', '1024 characters'], ['Scripts running at once', '8 per gateway; extra runs are refused as busy']]) + paragraph('The QuickJS runtime has no direct filesystem, network, process, module loader, or timers. Code Mode cannot invoke itself. Arguments and results cross the boundary through a trusted JSON codec captured before your script runs, so patching <code>JSON</code> or sending a <code>__proto__</code> key cannot alter what a tool receives. The signal passed to each tool call aborts on timeout, cancellation and when the script ends, so in-flight calls stop with the script.')],
      ['http-preflight', 'Simulate operations before execution', paragraph('To configure preflight, run a trusted local simulator and a separate reviewer, then select the profiles that should use them. Preflight prepares each HTTP request, MCP call, or CLI command and obtains a fixture from the simulator. The reviewer receives the snippet and trace. In enforcement mode, the gateway checks each live operation against the approved trace before sending or running it.') + terminal('Instance settings', [
        'SPLICEDOCK_CODE_MODE_PREFLIGHT=observe',
        'SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES=demo',
        'SPLICEDOCK_CODE_MODE_MOCK_URL=http://127.0.0.1:18953/mock',
        'SPLICEDOCK_CODE_MODE_REVIEW_URL=http://127.0.0.1:18953/review',
      ].join('\n')) + paragraph('Observe mode stops at review. Use enforce mode with a trusted review service that independently enforces operation permissions. A model score alone cannot authorize an operation. Use a profile token. HTTP, fixed CLI, CLI passthrough, and already connected Streamable HTTP MCP are supported. CLI passthrough applies its ordinary live policy and approvals. SSE is unsupported. Traffic produced inside a CLI process or remote MCP backend is outside this check.')],
      ['llm-judge', 'Review scripts with an LLM judge (opt-in)', paragraph('An optional gate reads each script before it runs and answers <code>allow</code> or <code>escalate</code>. It never denies on its own: anything other than a well-formed <code>allow</code> (an error, a timeout, malformed output, an oversized script) goes to a human approver, who sees the judge’s reason. It is a triage step, not a security boundary, and it is <strong>off by default</strong>. Point it at any OpenAI-compatible endpoint, including a small local model.') + terminal('Instance settings', [
        'SPLICEDOCK_CODE_MODE_JUDGE=observe        # off (default) | observe | enforce',
        'SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL=http://127.0.0.1:11434/v1',
        'SPLICEDOCK_CODE_MODE_JUDGE_MODEL=qwen2.5:1.5b',
        'SPLICEDOCK_CODE_MODE_JUDGE_API_KEY=           # optional for local endpoints',
        'SPLICEDOCK_CODE_MODE_JUDGE_TIMEOUT_MS=15000',
        'SPLICEDOCK_CODE_MODE_JUDGE_MAX_SCRIPT_CHARS=16000',
        'SPLICEDOCK_CODE_MODE_JUDGE_PROFILES=demo   # optional, default all',
        'SPLICEDOCK_CODE_MODE_JUDGE_READ_ONLY_TOOLS=n8n__cluster_snapshot   # optional extra read-only globs',
        'SPLICEDOCK_CODE_MODE_JUDGE_MAX_STATIC_CALLS=8',
      ].join('\n')) + table(['Mode', 'Effect'], [['<code>off</code>', 'No judge, no behavior change (default). Remove the variable to disable it again.'], ['<code>observe</code>', 'Runs the judge and a static check, records both in the audit log and metrics, but always executes the script. Start here.'], ['<code>enforce</code>', 'A script the static check cannot prove read-only, or that the model escalates, requires human approval. Only a script both agree is read-only runs without it.']]) + paragraph('A deterministic parser checks every script first and the model can only tighten that result: a script that calls a non-read tool, builds a tool name dynamically, calls tools inside a loop, or uses <code>eval</code> always needs a human in <code>enforce</code>. A tool counts as read-only when its name starts with a read verb (<code>list</code>, <code>get</code>, <code>search</code>, <code>query</code>, <code>find</code>, <code>read</code>) and has no compound or mutating word after it. Set <code>SPLICEDOCK_CODE_MODE_JUDGE_READ_ONLY_TOOLS</code> to list extra read-only tools, each with a <code>namespace__</code> prefix. <code>npm run judge:eval</code> tests a model against labelled hostile scripts.') + paragraph('With HTTP preflight on, the same judge settings also review the <em>simulated trace</em> instead of the script: every operation must be provably a read, then the model sees a redacted summary (no values, bodies or credentials) and can only veto. Preflight has no approval step, so a veto refuses the replay and nothing is sent upstream. This replaces <code>_REVIEW_URL</code> when the judge is on.') + paragraph('The base URL must be https, or http on localhost only, and must not contain credentials. A bad configuration stops the gateway at startup instead of silently disabling the gate. The script is sent to the endpoint you configure, so use an endpoint you trust with that code. Audit entries and metrics never contain the script. A small model can miss obfuscated or injected scripts and can time out under load, so run it in <code>observe</code> first and compare its verdicts with your own before using <code>enforce</code>.')],
      ['errors', 'Errors, approvals, and retries', paragraph('Check each tool result and await all started operations. A later failure, timeout, or a changed preflight trace cannot roll back a call that has already started. A separate retry for an approved operation must obey the original policy.')],
    ]),
    page('webui', 'Admin UI and observability', 'Use the admin panel, audit log, and Prometheus metrics.', 'See what your agents called.', 'toolbox-80.svg',
      'The admin application normally listens on port 8789. Sign in with the administrator token.', [
      ['login', 'Sign in', paragraph('Open <code>/admin/login</code> on the admin origin. The browser uses a session cookie. API clients can send the administrator bearer token.')],
      ['views', 'Admin views', table(['View', 'Use'], [['<code>/admin/</code>', 'Tool configuration and status.'], ['<code>/admin/profiles</code>', 'Profile manifests.'], ['<code>/admin/skills</code>', 'Served skills, the profiles that can use them, pending reviews and blocked skills for this pod, with a <strong>Rescan</strong> button.'], ['Audit', 'Recent decisions.'], ['Approvals', 'Pending operations and <a href="grants.html">learned grants</a>.']])],
      ['metrics', 'Prometheus metrics', paragraph('Scrape <code>/metrics</code> on the admin port. Configure <code>server.metrics_token_env</code> for a separate metrics bearer token if required. Process counters can reset on restart.')],
      ['pwa', 'Phone app (PWA)', paragraph('<code>/admin/swipe</code> is an installable progressive web app. Open it on your phone and use <strong>Add to home screen</strong> (Android: Install app). It then runs full screen as <em>Splicedock approvals</em>: swipe a card right to approve, left to reject.') + table(['Asset', 'Path'], [['Web app manifest', '<code>/admin/manifest.webmanifest</code>'], ['Service worker', '<code>/admin/sw.js</code> (scope <code>/admin/</code>)'], ['Icons', '<code>/admin/icon-180.png</code>, <code>icon-192.png</code>, <code>icon-512.png</code>']]) + paragraph('The service worker is network-only and caches nothing, because approvals are live state. It exists to make the app installable and to show Web Push alerts. These assets carry no user data and are served without a session; the edge proxy still protects the admin host, and signing in and WebAuthn rules apply as usual once you open the app.')],
      ['phone', 'Phone notifications', paragraph('Tap <strong>enable notifications</strong> in the app for a Web Push alert on each new pending approval (on iOS, install the app to the home screen first). Configure Web Push with <code>SPLICEDOCK_VAPID_PUBLIC_KEY</code>, <code>SPLICEDOCK_VAPID_PRIVATE_KEY</code>, and <code>SPLICEDOCK_VAPID_SUBJECT</code>. Strong approvals still follow the WebAuthn policy.')],
    ]),
    page('observability', 'Metrics, logs and traces', 'Export Prometheus metrics, JSON logs and optional OpenTelemetry traces to Grafana.', 'Watch the gateway from Grafana.', 'terminal-80.svg',
      'Metrics are scraped from the admin port, logs are JSON lines on stdout, and traces are optional.', [
      ['logging', 'Logging', table(['Setting', 'Values'], [['<code>observability.logging.level</code>', '<code>debug</code>, <code>info</code> (default), <code>warn</code>, <code>error</code>'], ['<code>observability.logging.format</code>', '<code>json</code> (default) or <code>pretty</code>'], ['<code>SPLICEDOCK_LOG_LEVEL</code>, <code>SPLICEDOCK_LOG_FORMAT</code>', 'Environment overrides for the two settings above.']]) + paragraph('Each JSON line has <code>timestamp</code>, <code>level</code> and <code>message</code>, plus fields such as <code>request_id</code>, <code>tool</code>, <code>profile</code> and <code>duration_ms</code>.')],
      ['metrics', 'Tool-call metrics', table(['Metric', 'Type', 'Labels'], [['<code>splicedock_tool_call_duration_seconds</code>', 'histogram', '<code>upstream</code>, <code>tool</code>'], ['<code>splicedock_tool_call_errors_total</code>', 'counter', '<code>upstream</code>, <code>tool</code>, <code>kind</code>'], ['<code>splicedock_upstream_connect_duration_seconds</code>', 'histogram', '<code>upstream</code>'], ['<code>splicedock_upstream_connect_failures_total</code>', 'counter', '<code>upstream</code>']]) + paragraph('Set <code>server.metrics_token_env</code> (default <code>SPLICEDOCK_METRICS_TOKEN</code>) and scrape with <code>Authorization: Bearer</code>. The repository file <code>docs/observability.md</code> lists every metric, a ServiceMonitor, Grafana Alloy for Loki, and sample queries.')],
      ['otlp', 'OpenTelemetry traces', paragraph('Off by default. Set <code>observability.otlp.enabled: true</code> and provide the collector URL in <code>OTEL_EXPORTER_OTLP_ENDPOINT</code>. Header values come only from <code>OTEL_EXPORTER_OTLP_HEADERS</code>, never from the config file. Only traces are exported; metrics stay on Prometheus.')],
    ]),
    page('self-hosting', 'Self-hosting', 'Run Splicedock behind HTTPS, on Kubernetes, with backups and a container-based Postgres migration.', 'Leave the gateway running.', 'toolbox-80.svg',
      'From docker run to a deployment you can keep: HTTPS in front of the admin UI, a minimal Kubernetes manifest, backup and restore, and the SQLite to Postgres move.',
      selfHostingSections({ terminal, table, paragraph })),
    page('troubleshooting', 'Troubleshooting', 'Diagnose common connection, catalog, policy, YAML, and runtime errors.', 'Trace a problem to its source.', 'terminal-80.svg',
      'Start with the HTTP status or tool error and check the active profile.', [
      ['401', 'MCP returns HTTP 401', paragraph('Check the profile bearer token, expiry, and revocation status. Use the MCP endpoint and a Streamable HTTP client.')],
      ['catalog', 'Missing tool or empty catalog', paragraph('Check the token’s profile, tool name and profile patterns. Refresh the client catalog after edits. Code Mode must be enabled explicitly.')],
      ['denied', 'Denied by policy or broker_required', paragraph('Read the rule named in the tool result. A hard denial requires a policy change or a different permitted operation. Use the applicable broker for operations it owns.')],
      ['approval', 'Approval did not start the operation', paragraph('Retry the exact operation after approval and before expiry. Keep your token, profile, arguments, and working directory the same.')],
      ['grant', 'A repeated operation still asks for approval', paragraph('Grants are learned, so the first three approvals are always manual. If a fourth request still waits, check in order: grants enabled, the namespace in <code>SPLICEDOCK_GRANT_NAMESPACES</code>, an <code>approval_context</code> in the same style as before, and a non-destructive operation whose object names share the approved prefix. Search the gateway log for <code>grant context escalated</code> or <code>grant promotion skipped</code>. The <a href="grants.html#faq">grant FAQ</a> lists every cause.')],
      ['yaml', 'YAML save returns 409 or 422', paragraph('For 409, reload the manifest and reconcile concurrent edits. For 422, fix the reported YAML or schema error.')],
      ['startup', 'Application fails to start', paragraph('Check the configured HTTPS consent origin and RP ID, SQLite write permissions, and the Node.js version used to install native modules. Use a shared PostgreSQL database for multiple replicas.')],
      ['timeout', 'Code Mode timed out', paragraph('Reduce the number of calls and the result size. Check the call summary before retrying because a tool may already have completed.')],
      ['report', 'Report a problem', paragraph('Include the version, runtime, tool name, error, and a redacted configuration excerpt. Keep credentials and private payloads out of the report.')],
    ]),
  ];
}
