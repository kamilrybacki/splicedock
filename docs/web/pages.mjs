import { credentialExamples } from './credential-examples.mjs';
import { grantsSections } from './grants-page.mjs';
import { skillsSections } from './skills-page.mjs';
import { policyMechanismsSections } from './policy-page.mjs';
import { argsPolicySections } from './args-policy-page.mjs';
import { accessPolicySections } from './access-policy-page.mjs';
import { selfHostingSections } from './self-hosting-page.mjs';
import { adminApiSections } from './admin-api-page.mjs';
import { demosSections, renderDemo } from './demos-page.mjs';
import { guardSections } from './guard-page.mjs';
import { agentInstallPrompt, installSkillCommands } from './agent-install-prompt.mjs';
export const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const terminal = (label, value) => `<figure class="terminal"><figcaption><span>${escape(label)}</span></figcaption><pre><code>${escape(value)}</code></pre><button class="copy" type="button" aria-label="Copy code">Copy</button></figure>`;
const demo = (key, opts = {}) => renderDemo(key, { escape, ...opts });
const section=(id,title,body)=>`<section id="${id}" class="doc-section"><h2><a href="#${id}">${title}</a></h2>${body}</section>`;
// On a narrow screen each row is a block of its own (style.css): the roles keep it a table for screen readers there.
const table = (heads, rows) => {
  const label = i => i > 0 && heads.length > 2 ? ` data-label="${heads[i].replace(/<[^>]+>/g, '')}"` : '';
  return '<div class="table-scroll"><table role="table"><thead role="rowgroup"><tr role="row">' +
    heads.map(head => `<th role="columnheader">${head}</th>`).join('') + '</tr></thead><tbody role="rowgroup">' +
    rows.map(row => `<tr role="row">${row.map((cell, i) => `<td role="cell"${label(i)}>${cell}</td>`).join('')}</tr>`).join('') +
    '</tbody></table></div>';
};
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
      paragraph('Use the hostname as seen from the gateway. The configured host and port form an HTTP URL ending in <code>/mcp</code> for Streamable HTTP or <code>/sse</code> for SSE.') +
        paragraph('The gateway asks the server for its tools at start and then every ten minutes (<code>refresh_interval_ms</code>). It waits at most ten seconds for the answer. A slower server holds up neither the start nor the other servers: its tools appear when it has answered.') +
        paragraph('<strong>A call without an answer is not repeated.</strong> If the connection breaks or no answer comes within 60 seconds, the agent gets an error that says the call may have taken effect. The gateway repeats a call only when the server did not take it, for example after a restart that ended the session. To repeat calls after every failure, set <code>retry.max_attempts</code> and <code>retry.backoff_ms</code> on the tool. Do this only for a server whose tools can safely run twice.'),
    )],
    ['http', 'http', 'HTTP endpoint', 'Expose one operation from a web API.', driverExample(
      'Look up a product in the demo API by SKU. The gateway URL-encodes the <code>sku</code> argument and puts it in the path. A parameter is text unless you set its <code>format</code>.',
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
      '<details><summary>Required and optional parameters</summary>' +
        paragraph('The gateway refuses a call that leaves out a parameter with <code>required: true</code>. In the path such a parameter must not be empty either. A tool that is not a <code>GET</code> needs all its path parameters, because <code>DELETE /products/</code> may do more than <code>DELETE /products/P-100</code>. To let the path end there, set <code>default: ""</code>. A path value of <code>.</code> or <code>..</code> is always refused.') +
        paragraph('A parameter without <code>required</code> can be left out. The value <code>null</code> means the same. The gateway then uses the parameter’s <code>default</code>. Without one it leaves the parameter out of the query, the headers and the JSON body. Only text in the body is sent as an empty string, and a <code>json</code> parameter keeps its <code>null</code>.') + '</details>' +
        '<details><summary>When the API does not answer</summary>' +
        paragraph('The gateway sends a call once and waits 30 seconds for the answer. Set <code>timeout_ms</code> for another limit, up to 20 minutes (<code>1200000</code>). An MCP client has a limit of its own, so raise that one too. Without an answer the agent gets an error with the reason. If the request was sent, the error also says that the call may have taken effect.') +
        paragraph('To repeat a call after a broken connection or a timeout, set <code>retry.max_attempts</code> and <code>retry.backoff_ms</code>. Do this only for requests that can safely run twice. An error answer such as HTTP 500 is not repeated.') + '</details>' +
        '<details><summary>Send numbers, booleans and objects</summary>' +
        paragraph('A parameter with <code>in: body</code> goes into a JSON body. Set <code>format</code> to <code>number</code>, <code>boolean</code> or <code>json</code> (an object). The agent sees that type, and the body holds the value as such. The gateway refuses a value that does not fit.') +
        terminal('Parameters of an HTTP tool', 'params:\n  - { name: amount, in: body, required: true, format: number }\n  - { name: urgent, in: body, format: boolean }\n  - { name: address, in: body, format: json }') + '</details>' +
        '<details><summary>Authenticate to an HTTP backend</summary>' +
        paragraph('For a backend that requires a bearer token, replace the tool’s <code>auth</code> block with the following and set <code>CATALOG_API_TOKEN</code> in the gateway environment. Point <code>url</code> at that API, using HTTPS for a remote backend.') +
        terminal('HTTP tool authentication', 'auth:\n  type: bearer\n  token:\n    from: env:CATALOG_API_TOKEN') +
        paragraph('The gateway follows redirects. The credential goes only to the server in <code>url</code>: when the API redirects to another one, the request goes on without it.') + '</details>',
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
        paragraph('The gateway returns a tool error and does not start Git. See <a href="policies.html#order">policy evaluation order</a> for rule precedence.') + '</details>' +
        '<details><summary>Working directory</summary>' +
        paragraph('An agent can name a directory with <code>cwd</code>, for example the repository it works on. The directory must exist where the gateway runs. Without <code>cwd</code>, or when the directory does not exist there, the command runs in the directory in which the gateway was started.') + '</details>',
    )],
  ];

  return table(['Driver', 'Use it for'], examples.map(([id, driver, , purpose]) => [
    '<a href="#' + id + '"><code>' + driver + '</code></a>', purpose,
  ])) +
    paragraph('Start from the <a href="start.html#config">Quickstart configuration</a>. Merge the shown keys into the existing YAML, keeping other tools and allowlist entries. Restart the gateway after editing it. If the profile already exists, update its tool list in the <a href="profiles.html#editor">profile editor</a>. Connect with a <a href="connect.html#create-token">token for that profile</a>, then call the named tool in your MCP client. The JSON snippets show the request sent by the client.') +
    '<details><summary>Tool names, and tools that do not show up</summary>' +
    paragraph('An agent sees <code>&lt;namespace&gt;__&lt;name&gt;</code>, and <code>&lt;server name&gt;__&lt;tool&gt;</code> for the tools of an MCP server. Give each entry a name of its own. When two entries take the same name, the gateway uses the last one and logs <code>config tools share a name</code>. An <code>http</code> or CLI tool keeps its name when an MCP server has a tool with the same one. With two servers called <code>my</code> and <code>my__db</code>, every name that begins with <code>my__db__</code> belongs to <code>my__db</code>. In both cases the gateway leaves out the other tool and logs <code>refresh_names_taken</code>. The gateway has tools of its own under <code>approvals</code>, <code>code_mode</code>, <code>dockwatch</code>, <code>skill</code>, <code>skills</code> and <code>tool_authoring</code>, so choose other names.') +
    paragraph('Most clients read the list of tools only when they connect. Reconnect the client after you add a tool or change a profile.') + '</details>' +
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
      ['flow', 'One path to your tools', paragraph('Agents connect over MCP. Splicedock routes calls to MCP servers, HTTP APIs, and CLI tools — organized around <strong>Centralize</strong> (tools &amp; skills), <strong>Guard</strong> (policies, OSINT threat sources &amp; approvals), and <strong>Audit</strong> (live logs &amp; metrics).')],
      ['watch', 'Watch the quickstart', paragraph('The clips in this guide are recordings of Splicedock, Claude Code, Codex and the admin UI. Start with the quickstart below, or browse all of them on the <a href="demos.html">Demos</a> page.') + demo('quickstart')],
      ['features', 'Get started', '<ul class="checklist"><li><a href="start.html">Run a local example</a></li><li><a href="demos.html">Watch the demos</a></li><li><a href="connect.html">Connect an MCP client</a></li><li><a href="tools.html">Add tools &amp; agent-drafted proposals</a></li><li><a href="guard.html">Configure Guard &amp; OSINT threat sources</a></li><li><a href="code-mode.html">Run a Code Mode workflow</a></li></ul>'],
      ['name', 'What this guide covers', paragraph('This guide describes Splicedock with its MCP, HTTP, and CLI integrations. Backend credentials live on the tool definition; access policy lives on the profile.') + paragraph('The guide is built from the <code>main</code> branch, so it can describe a change that is not in the latest release yet. The <a href="' + config.repository + '/blob/main/CHANGELOG.md">changelog</a> lists those changes under <em>Unreleased</em>.')],
      ['boundary', 'Where policy applies', paragraph('Gateway policies apply to calls routed through Splicedock. Local files, a client shell, and permissions within backend services need their own controls.')],
    ]),
    page('demos', 'Demos', 'Recordings of Splicedock in a terminal, Claude Code, Codex and the admin UI.', 'Watch it work.', 'terminal-80.svg',
      'Short recordings of the quickstart, a guided install, adding and drafting tools, credentials, policy enforcement, threat sources, skills, the approvals page, the audit log and Code Mode.',
      demosSections({ escape, paragraph })),
    page('start', 'Quickstart', 'Start Splicedock locally, authenticate, and verify your first tool result.', 'From configuration to your first call.', 'terminal-80.svg',
      'This example exposes the installed Node.js version. It needs no external backend.', [
      ['demo', 'The shortest way: one command', paragraph('This starts the gateway, the admin UI and a pretend agent with a made-up database. It needs Node.js 22 or later and no configuration.') +
        terminal('Terminal', 'npx splicedock demo') +
        paragraph('The agent makes three calls: one runs, one is denied, and one waits until you press <strong>Approve</strong> or <strong>Reject</strong> in the admin UI. The address and the token are printed. Ctrl-C stops the demo and deletes its files. With Docker:') +
        terminal('Terminal', 'docker run --rm -it --pull always -p 127.0.0.1:8788:8788 -p 127.0.0.1:8789:8789 \\\n  ghcr.io/kamilrybacki/splicedock demo') +
        paragraph('The rest of this page runs a gateway with a configuration file that you can edit.')],
      ['watch-quickstart', 'Watch the local run', paragraph('The recording starts after step 1, with the checkout already built. It shows the 22-line <code>quickstart.yaml</code>, the gateway start and the first <code>demo__version</code> call:') + demo('quickstart')],
      ['agent-install', 'Or let your agent install it', paragraph('The <a href="' + config.repository + '/blob/main/skills/install-splicedock/SKILL.md"><code>install-splicedock</code> skill</a> turns a coding agent, such as Claude Code or Codex, into a guided installer. It asks how you want to run Splicedock (npm, container or source; SQLite or PostgreSQL; local or on your network; which tools), shows you the plan, installs it, checks it with a real tool call and adds it to the MCP configuration of the agents you pick. The skill tells the agent to keep tokens and passwords in files and never to print them in the chat. That is an instruction to the agent, not something the gateway can enforce.') + paragraph('Here Codex does it in a container that has Node.js, npm and Git but no Splicedock, from the first prompt to a tool call recorded in the gateway log:') + demo('agentInstall') + terminal('Prompt for your agent', agentInstallPrompt) + paragraph('To keep it as a skill, save the file once and start it later with <code>/install-splicedock</code>.') + terminal('Terminal', installSkillCommands)],
      ['requirements', '1. Prepare the environment', paragraph('Install Git, Node.js 22, and npm. Install dependencies under the same Node version that runs the gateway so the native SQLite module is compatible.') +
        terminal('Terminal', 'git clone ' + config.repository + '.git ' + config.slug + '\ncd ' + config.slug + '\nnpm ci\nnpm run build')],
      ['config', '2. Save the configuration', paragraph('Copy the demo configuration from the checkout. The <code>demo</code> profile exposes <code>demo__version</code> and enables Code Mode. The example disables strong consent for this read-only demo.') + terminal('Terminal', 'cp docs/web/examples/quickstart.yaml splicedock.local.yaml') + '<details><summary>View the example configuration</summary>' + terminal('Example configuration', quickstart) + '</details>'],
      ['run', '3. Start the application', terminal('Terminal', [
        'export SPLICEDOCK_CONFIG="$PWD/splicedock.local.yaml"',
        'export SPLICEDOCK_DB_PATH="$PWD/.data/splicedock.db"',
        'export SPLICEDOCK_ADMIN_TOKEN="$(node -e \'console.log(require("node:crypto").randomBytes(32).toString("hex"))\')"',
        'node dist/main.js &',
        'gateway_pid=$!',
      ].join('\n')) + paragraph('Run the next command in the same terminal so it can use the administrator token. The gateway serves MCP on port <code>8788</code>, and the admin UI and API on <code>8789</code>. For this example use a local machine with those ports available.') +
        paragraph('To look around in a browser on the same machine, open <code>http://127.0.0.1:8789/admin/</code> and sign in with the administrator token. <code>echo "$SPLICEDOCK_ADMIN_TOKEN"</code> prints it.')],
      ['next', '4. Make your first tool call', paragraph('The example issues a short-lived profile token, lists tools, and calls <code>demo__version</code> over MCP.') +
        terminal('Terminal', 'node docs/web/examples/first-call.mjs') +
        terminal('Example output', 'demo__version: v22.14.0') +
        paragraph('The version should match <code>node --version</code> in the same terminal. The example revokes its token when it finishes. To connect your own client, <a href="connect.html#create-token">create a separate profile token</a>.')],
      ['approval-context', 'Optional: pass a reason with approvals', paragraph('Approval-gated CLI tools accept <code>approval_context</code> (up to 500 characters), one or two sentences on why the operation is needed. It is shown to the approver and stored with the request. With <a href="grants.html">learned grants</a> enabled, a repeated <code>kubectl delete pod</code> or <code>kubectl delete job</code> can later run without asking again; other operations always ask.') + terminal('Tool arguments', '{"args":["delete","job","backup-1","-n","batch"],"approval_context":"Remove the finished nightly backup job to free its pod."}')],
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
      ].join('\n')) + paragraph('HTTP 201 returns <code>data.token</code> and <code>data.id</code>. Save the raw token in your client’s secret store when it is issued. A token lives at most 30 days (<code>2592000</code> seconds); a longer <code>expires_in_seconds</code> is refused with HTTP 400. The name of the profile is not checked: a token for a profile that does not exist connects, but finds no tools until you create that profile.')],
      ['client', 'Configure the client', terminal('Connection settings', 'transport: Streamable HTTP\nurl: http://127.0.0.1:8788/mcp\nheader: Authorization: Bearer <PROFILE_TOKEN>') + paragraph('The exact configuration field names depend on your client. Reconnect after changing them.')],
      ['selection', 'How the profile is selected', paragraph('The bearer token selects its bound profile. Connect to <code>/mcp</code> with <code>Authorization: Bearer &lt;PROFILE_TOKEN&gt;</code>. <code>server.require_profile_token</code> defaults to <code>true</code>, so a missing, unknown, expired, or revoked token returns HTTP 401 and the <code>?profile=</code> query is ignored. Set it to <code>false</code> only to opt back in to unauthenticated <code>?profile=</code> selection on a trusted network.')],
      ['rotate', 'Rotate or revoke a token', table(['Action', 'Endpoint'], [
        ['List tokens', '<code>GET /api/v1/profile-tokens</code>'],
        ['Rotate', '<code>POST /api/v1/profile-tokens/:id/rotate</code>'],
        ['Revoke', '<code>POST /api/v1/profile-tokens/:id/revoke</code> with reason <code>manual</code> or <code>compromised</code>'],
      ]) + paragraph('Rotation returns HTTP 201. The new token gets the default lifetime from <a href="policy-mechanisms.html#token-policy"><code>server.token_policy</code></a>, not the lifetime of the old one. Save the new <code>data.token</code> in your client’s secret store and reconnect. Keep <code>data.id</code> for the next rotation or revocation. Send <code>{"reason":"manual"}</code> to revoke a token. HTTP 204 confirms revocation. <a href="admin-api.html">Admin API</a> has every route.')],
    ]),
    page('profiles', 'Profiles and YAML', 'Configure the tool catalog, Code Mode, and access policy.', 'Give each agent a tool catalog.', 'filter-40.svg',
      'A profile limits the names a client can discover and call. Tool policies still apply to individual calls.', [
      ['manifest', 'Profile manifest', terminal('Existing profile', 'tools:\n  - "demo__version"\nenable_code_mode: true\npolicy: {}') + table(['Field', 'What it does'], [
        ['<code>name</code>', 'Needed in a new manifest. The line can stay in the saved one, but it cannot change: use <strong>Duplicate</strong> for a profile with another name.'],
        ['<code>tools</code>', 'Names of tools, or globs such as <code>gh__*</code>. Needed.'],
        ['<code>skills</code>', 'Globs for the <a href="skills.html">skills</a> that the agent sees. Without them it sees none.'],
        ['<code>enable_code_mode</code>', 'Turns on <a href="code-mode.html">Code Mode</a>. Off by default, also with <code>*</code> in <code>tools</code>.'],
        ['<code>skill_learn</code>', 'Lets the agent <a href="skills.html#learn">save a skill</a>. Off by default.'],
        ['<code>skill_import</code>', 'Has no effect yet.'],
        ['<code>policy</code>', 'The <a href="access-policy.html">access policy</a> of each tool for this profile.'],
      ])],
      ['editor', 'Edit in the browser', paragraph('Open <strong>Settings</strong> (<code>/admin/config</code>), select a profile, edit the YAML, and save. The gateway validates the document before it stores it and keeps your comments.') + demo('credentials')],
      ['conflicts', 'Revisions and conflicts', paragraph('Saves include <code>base_revision</code>. If somebody else has saved since you opened the editor, HTTP 409 asks you to reload and reconcile the changes.')],
      ['storage', 'Storage and restart', paragraph('At its first start the gateway copies each profile from the YAML configuration to the database. From then on the copy in the database is the one in use, and later edits of the YAML reach it only in part:') + table(['Change in the YAML', 'Effect on a stored profile after a restart'], [
        ['A new tool or skill glob', 'It is added. The manifest is written again, so its comments are lost.'],
        ['A tool or skill removed', 'None. Remove it in the editor too.'],
        ['<code>policy</code>, <code>enable_code_mode</code> or <code>skill_learn</code> changed', 'None. Change it in the editor. <code>policy_defaults</code> is different: it is read from the YAML at every start.'],
      ]) + paragraph('The first row also works against you: a tool that you remove only in the editor comes back at the next restart while the YAML still lists it. To take a tool away for good, remove it in both places.') + paragraph('A configuration profile that you delete stays deleted across restarts. The YAML never changes a profile that you created in the editor.')],
      ['api', 'Manifest API', paragraph('<a href="admin-api.html#profiles">Admin API</a> has the routes to list, check, create and change profiles from a script. A save names the revision it is based on, as in the editor.')],
    ]),
    page('tools', 'Backends and tools', 'Connect MCP, HTTP and CLI backends.', 'Bring your tools to one endpoint.', 'toolbox-80.svg',
      'Choose a driver for the system you are integrating and add its exposed names to the appropriate profiles.', [
      ['webui-wizard', 'Add a tool in the Web UI', paragraph('The four-step wizard in <strong>Centralize → Tools</strong> adds an HTTP, fixed CLI or MCP tool without a restart. It checks the form of the URL and that each credential is an <code>env:</code> or <code>vault:</code> reference. It does not check that the reference resolves or that the backend accepts it. An agent sees the tool once its profile lists the name or a matching glob.') + demo('overviewTool')],
      ['drivers', 'Choose a driver', driverExamples()],
      ['agent-drafting', 'Let an agent draft a tool (with human review)', paragraph('Splicedock bundles a <code>tool-authoring</code> skill and MCP drafting tools, so an agent can draft an HTTP, MCP or fixed-CLI tool for a person to approve. Add <code>tool_authoring__*</code> to the profile’s <code>tools</code> (<code>*</code> is not enough). For the skill, set <code>skills.enabled: true</code> and add <code>splicedock/**</code> to the profile’s <code>skills</code>:') +
        demo('agentAuthoring') +
        '<ul>' +
        '<li><strong>Secret check at validation:</strong> validation refuses any <code>auth</code> other than none, <code>env:</code> and <code>vault:</code> references, and secrets in known formats, such as GitHub tokens and <code>api_key=…</code>. It does not find every key, so check the draft before you approve it. The agent must leave <code>auth: { type: none }</code> and describe what is needed in <code>auth_requirement</code>.</li>' +
        '<li><strong>Inactive draft:</strong> <code>tool_authoring__propose_tool</code> saves a pending draft that no profile can use. After approval the tool works at once in every profile whose <code>tools</code> globs match it. The draft card lists these profiles.</li>' +
        '<li><strong>A person finishes it:</strong> if the draft needs a credential, the operator opens <em>Review &amp; fill secrets</em>, adds the <code>vault:</code> or <code>env:</code> reference and saves. Other drafts have an <em>Approve</em> button.</li>' +
        '<li><strong>Limits on what can be drafted:</strong> an HTTP draft needs an <code>https://</code> URL without a private IP address or internal host name (the name is not resolved), an MCP upstream must match <code>server.mcp_upstream_allowlist</code>, and <code>cli_passthrough</code> tools can only be declared in the YAML file.</li>' +
        '</ul>'],
      ['result-files', 'Binary results as files', paragraph('Set ' + c('result_files') + ' on an ' + c('mcp_proxy') + ' tool to write binary results (embedded resource blobs, image, audio) to files instead of returning the bytes. The model receives a JSON reference with the in-pod path, size and SHA-256, so large artifacts such as Compool ' + c('download_artifact') + ' output stay out of its context. A result that the upstream marks as an error is passed on unchanged.') +
        terminal('Gateway configuration', 'tools:\n  - type: mcp_proxy\n    name: compool\n    service_dns: compool.example.internal\n    port: 8000\n    result_files:\n      dir: /workspace/splicedock-results   # absolute path\n      max_bytes: 26214400                  # 25 MiB per file (default)\n      max_total_bytes: 104857600           # 100 MiB per result (default)') +
        table(['Property', 'Behavior'], [
          ['Size limits', 'Checked on the base64 length before decoding. A result over ' + c('max_bytes') + ' per file or ' + c('max_total_bytes') + ' in total is an error and nothing is kept. With ' + c('mcp_guard.enabled: true') + ' a result over 1 MiB as JSON (about 780 kB of binary data) is blocked before it is written, and you cannot change this limit.'],
          ['Integrity', 'A SHA-256 the upstream declares in the resource ' + c('_meta') + ' must match the received bytes, otherwise the whole result is an error.'],
          ['File name and mode', 'Files are named ' + c('<sha256>-<name>') + ' (the upstream name is sanitized to a flat basename) and written with mode 0600 through a temp file and rename.'],
          ['Storage', 'The directory must be writable by the gateway and readable where you fetch files. With several replicas it must be shared (ReadWriteMany), and it is not cleaned up automatically: add your own retention.'],
          ['Access', 'Read the files where the directory is mounted, or with ' + c('kubectl exec') + ' into a gateway pod, and compare the SHA-256 with the one in the reference.'],
        ])],
    ]),
    page('policies', 'Policies and approvals', 'Configure CLI rules and request approval for individual operations.', 'Check the operation before it runs.', 'shield-56.svg',
      'CLI passthrough checks the argument array before starting a process.', [
      ['live-demo', 'Watch one call allowed and one denied', paragraph('Claude Code makes two <code>gh__run</code> calls through the gateway. The policy allows <code>repo view</code> and denies <code>secret list</code> before <code>gh</code> starts:') + demo('policyGuard')],
      ['order', 'Evaluation order', paragraph('The gateway checks a CLI passthrough call in this order, here in short. The first step that refuses the call ends it.') + '<ol><li>The <code>args</code> rules of the policy entry. They can deny the call or hold it for approval. They do not hold a call that a later step denies.</li><li>Executable whitelist and credential-print denies.</li><li>Argument limit, then the substring and regex deny rules.</li><li>Subcommand deny and allow rules, then required arguments. For kubectl, the namespace confinement is part of this step.</li><li>The circuit breaker, which in <code>enforce</code> mode can force strong approval after many denials.</li><li>The <code>cli</code> approval rules. A <code>cli</code> denial always beats them.</li></ol>' + paragraph('See <a href="policy-mechanisms.html">Every policy mechanism</a> for the exact order and every key.')],
      ['example', 'Policy model example (defaults + per-profile override)', paragraph('Put baseline rules in <code>policy_defaults</code> and tighten or relax a specific agent’s profile under <code>profiles.&lt;name&gt;.policy</code>. Remember: a profile entry replaces the default entry whole (nothing is merged).') +
        terminal('Policy model (YAML, without the tools block)', [
          'policy_defaults:',
          '  kubectl:',
          '    cli:',
          '      max_args: 64',
          '      deny_args_regex: ["^--token"]',
          '      deny_subcommands: [delete, exec]',
          '      approval_subcommands: [scale, rollout]',
          '      require_any_of:',
          '        - ["--namespace=demo"]',
          '      audit: true',
          '  send:',
          '    args:',
          '      rules:',
          '        - name: approve-large-transfer',
          '          action: approval',
          '          when:',
          '            - path: amount',
          '              gt: 100',
          'profiles:',
          '  reader:',
          '    tools: ["kubectl__run", "pay__send"]',
          '    policy:',
          '      kubectl:',
          '        cli:',
          '          allow_subcommands: [get, describe, logs]',
          '          max_args: 32',
        ].join('\n')) +
        paragraph('By default, <code>kubectl delete</code> and any <code>--token</code> flag are denied, <code>scale</code> and <code>rollout</code> wait for human approval in namespace <code>demo</code>, and <code>pay__send</code> holds amounts above 100 and every amount sent as text. With a required namespace, <code>apply -f</code> is always denied, because a manifest can name another namespace. The <code>reader</code> profile replaces the <code>kubectl</code> entry with a read-only allowlist.')],
      ['approval', 'What happens to a held call', paragraph('When a call hits an approval rule, Splicedock does not run it. The agent gets a tool error with an <code>approval_id</code> and <code>expires_at</code>, and the request appears on the <strong>Approvals</strong> page. Devices that turned on <a href="webui.html#phone">phone notifications</a> get an alert. The agent can wait for the decision with <code>approvals__wait</code>, up to 120 seconds per call, and then has to retry the call itself.') +
        '<div class="path-split">' +
          '<div class="path-box happy"><h3>Approved</h3><ul>' +
            '<li>The operator checks the request and taps <strong>Approve</strong>, then confirms with a security key when strong approval is required. The request names the profile that asks. For a <code>cli</code> rule it shows the exact arguments, with quotes around one that has a space in it. For an <code>args</code> rule it shows all arguments and hides values that look like secrets. A code such as <code>\\u200b</code> stands for a character that has no visible form, or for a letter of another alphabet inside a Latin word.</li>' +
            '<li>The approval is good for <strong>one run</strong>. It is bound to the profile token, the tool, the arguments and the working directory, and it stays valid until <code>expires_at</code>.</li>' +
            '<li>The agent retries the same call. The command runs and the approval is used up when it starts.</li>' +
          '</ul></div>' +
          '<div class="path-box unhappy"><h3>Rejected or expired</h3><ul>' +
            '<li>The operator taps <strong>Reject</strong>, or nobody answers before <code>expires_at</code>.</li>' +
            '<li>The command or upstream call was <strong>never started</strong>.</li>' +
            '<li><code>approvals__wait</code> returns <code>rejected</code> or <code>expired</code>. If the agent tries the call again, it opens a new request.</li>' +
          '</ul></div>' +
        '</div>' +
        terminal('Arguments for approvals__wait', '{"id":"<APPROVAL_ID>","timeout_s":120}') +
        paragraph('The approvals history keeps every request with its decision. The audit log is separate: it shows the held call as <code>approval</code> with the rule that held it, and not what you decided.') +
        paragraph('One approval lets one call through. The gateway sends that call again only when you set <code>retry</code> on the tool, or when an <a href="tools.html#mcp">MCP server</a> did not take it.')],
      ['strong', 'Strong approval with WebAuthn', paragraph('Set <code>server.consent.rp_id</code>, its HTTPS <code>origin</code>, and the trusted hardware attestation roots. The origin is the public address of the admin UI in the browser. These settings hold no call by themselves: add an approval rule and <code>require_strong: true</code> to the policy entry of the tool. Which keys work and how to enroll them is in <a href="' + config.repository + '/blob/main/docs/hardening/webauthn-runbook.md">Security keys for strong approvals</a>.')],
      ['classifier', 'Operation classes', paragraph('Splicedock rates an operation as <code>benign</code>, <code>disruptive</code>, <code>destructive</code> or <code>unknown</code>. A <code>destructive</code> or <code>unknown</code> operation never gets a <a href="grants.html">learned grant</a>. After <a href="guard.html#outside-text">text from outside</a>, only a <code>benign</code> one runs without waiting, if you have turned that on. Apart from this, the rating does not deny a call or hold it for approval, so write deny and approval rules for the operations you want to stop.')],
      ['grants', 'Optional learned grants', paragraph('With <code>SPLICEDOCK_GRANTS=1</code>, a <code>kubectl delete pod</code> or <code>kubectl delete job</code> that you approved three times can run without asking again, for three days or 20 runs. No other operation can be learned. Grants apply only in namespaces listed in <code>SPLICEDOCK_GRANT_NAMESPACES</code> (default none) and only to object names that share the approved name prefix. Free-text context can only send a request back to a human. Read <a href="grants.html">Learned grants</a> for the full algorithm.')],
    ]),
    page('policy-mechanisms', 'Every policy mechanism', 'Every way policy can be applied to a tool call, with a YAML example for each.', 'Know every rule that can stop a call.', 'shield-56.svg',
      'This page lists each place where policy is applied, what it matches, which tools it covers, and where it sits in the evaluation order.',
      policyMechanismsSections({ terminal, table, paragraph })),
    page('grants', 'Learned grants', 'How Splicedock learns, matches, limits and revokes standing grants.', 'Approve three times, then let it repeat.', 'shield-56.svg',
      'A standing grant is a short-lived, capped permission learned from your own approvals. It covers two kubectl operations. This page explains exactly when one forms, what it covers and how it ends.',
      grantsSections({ terminal, table, paragraph })),
    page('guard', 'Guard & threat sources', 'Check upstream MCP servers with threat sources, text rules, credential detection and an optional LLM judge.', 'Check upstream MCP servers.', 'shield-56.svg',
      'Guard checks the host, the tool descriptions, the call arguments and the results of upstream MCP servers. It is off by default.',
      guardSections({ terminal, table, paragraph, demo })),
    page('skills', 'Skills', 'Serve skills over MCP, how they are scanned and how to review a held one.', 'One place for runbooks.', 'toolbox-80.svg',
      'Skills are runbooks served to any MCP client. This page covers enabling them, the limits, how the scanner decides and how a person reviews a held skill.',
      skillsSections({ terminal, table, paragraph, demo })),
    page('args-policy', 'Argument policy', 'Deny or require approval for calls of any tool type based on their arguments.', 'Reads run. Spending waits for you.', 'shield-56.svg',
      'An argument policy checks what a call is about to send. It can deny it or hold it for your approval on your phone. This page shows how to set it up, test it and fix it.',
      argsPolicySections({ terminal, table, paragraph })),
    page('access-policy', 'Access policy', 'Where CLI, argument and strong-approval rules go, and how a profile entry replaces the default.', 'Policy lives on the profile.', 'shield-56.svg',
      'Access policy stays out of the tool definition. This page shows where each kind of rule goes, and what to watch for when a profile overrides a default.',
      accessPolicySections({ terminal, table, paragraph })),
    page('credentials', 'Backend credentials', 'Use stored or short-lived credentials to reach a backend.', 'Keep backend credentials in the gateway.', 'key-56.svg',
      'The agent uses a profile token. Splicedock selects the backend credential for the call.', [
      ['watch-credentials', 'Watch credential references in the admin UI', paragraph('The recording shows <code>env:</code> and <code>vault:</code> references entered as the credentials of a tool. The write-only form in it stores a key of the gateway itself, for the LLM judge, and not a tool credential:') + demo('credentials')],
      ['resolution', 'Credential selection', paragraph('A credential is set once, on the backend’s tool definition: <code>auth</code> for HTTP and MCP backends, <code>env</code> for CLI tools. Profiles do not carry credentials; they only decide which tools a caller may use (see <a href="access-policy.html">Access policy</a>). A <code>mint</code> credential is issued for the calling profile, so each profile gets its own.') +
        table(['Mode', 'Syntax', 'Resolved when', 'Best for'], [
          ['Static env', '<code>from: env:VAR_NAME</code>', 'Every call (not cached)', 'Local dev, Kubernetes Secret env vars, single-identity APIs.'],
          ['Static Vault KV', '<code>from: vault:path#field</code>', 'Every call (rotation applies immediately)', 'Shared secrets rotated centrally in HashiCorp Vault / OpenBao.'],
          ['Dynamic mint', '<code>mint: provider-name</code>', 'On first use per profile, agent and backend, then cached until shortly before expiry', 'Short-lived credentials that are one value (GitHub App token, Vault child token, custom OIDC or CLI token).'],
        ])],
      ['isolate', 'CLI tools and private HOME', paragraph('A <code>cli_passthrough</code> tool runs with a private temporary <code>HOME</code> by default, so tools that look for their login under <code>HOME</code> do not find a local <code>gh auth login</code> or <code>~/.kube/config</code>. This is not protection: the command runs as the gateway user and can open such a file by its full path. Supply the credential with <code>env</code> (<code>GH_TOKEN</code>, an absolute <code>KUBECONFIG</code>, <code>AWS_*</code>) or set <code>isolate_config: false</code>. <code>env</code> and Vault references are read on every call, so a rotated Vault value applies on the next call; changing the configuration needs a restart. The repository guide <code>docs/authentication.md</code> lists every tool type, example and error code.')],
      ['static-yaml', 'Static credentials (env: and vault:)', paragraph('Never paste a raw secret into gateway YAML. Reference either a gateway environment variable (<code>env:</code>) or a Vault KV v2 field (<code>vault:path#field</code>) across CLI, HTTP, and MCP backends:') +
        terminal('Static credentials across drivers (YAML)', [
          'tools:',
          '  - type: cli_passthrough',
          '    name: gh',
          '    description: GitHub CLI',
          '    command: gh',
          '    env:',
          '      - name: GH_TOKEN',
          '        from: env:GH_TOKEN_DEMO',
          '  - type: http',
          '    namespace: billing',
          '    name: summary',
          '    description: Read monthly billing summary',
          '    method: GET',
          '    url: https://api.example.com/v1/billing/summary',
          '    auth:',
          '      type: header',
          '      name: X-Api-Key',
          '      value:',
          '        from: vault:secret/data/billing#api_key',
          '  - type: mcp_proxy',
          '    name: catalog',
          '    service_dns: catalog-mcp.example.internal',
          '    port: 9100',
          '    transport: streamable_http',
          '    auth:',
          '      type: bearer',
          '      token:',
          '        from: vault:secret/data/catalog#bearer_token',
        ].join('\n')) +
        paragraph('If an <code>env:</code> variable is unset or a Vault field is missing, Splicedock fails the call instead of sending an empty header. An HTTP tool returns <code>secret_missing</code> and a <code>cli_passthrough</code> tool returns <code>vault_unavailable</code>. An MCP backend whose credential is missing at start-up has no tools until the gateway lists them again, every 10 minutes by default.')],
      ['mint', 'Dynamic minting: issue short-lived credentials on demand',
        paragraph('Register a named command under <code>credential_providers</code> in gateway YAML. Reference that name with <code>mint</code> in the backend’s <code>auth</code> or <code>env</code>, inside its <code>tools</code> entry. The examples below show gateway YAML fragments to merge into your configuration.') +
        paragraph('On first use, the broker runs the helper and caches the result for the profile, agent, backend and provider. Concurrent calls for that key share one mint. The broker refreshes before expiry and uses <code>ttl_seconds</code> when the helper supplies no expiry. A minting error fails the call. Scope the issued credential to the permissions the backend needs.') +
        paragraph('The examples use JSON output with a <code>token</code> and an <code>expires_in</code> value in seconds. If your helper prints the time of expiry instead, as a Unix timestamp, name that field in <code>expires_at_field</code>. Entries in <code>env_allowlist</code> pass named gateway environment variables to the helper. For other secret references, use the provider’s <code>env</code> list with <code>from</code>. The <code>/app/scripts/mint/</code> paths exist in the container image. With the npm package, the scripts are in <code>$(npm root -g)/splicedock/scripts/mint/</code>.')],
      ['custom-minter', 'Writing a custom CLI minter', paragraph('Any executable that prints a single JSON object with <code>token</code> and <code>expires_in</code> to stdout can serve as a credential provider if its entry sets <code>output: { format: json, expires_in_field: expires_in }</code>. The default format, <code>text</code>, takes the whole output as the credential. Splicedock substitutes <code>{profile}</code> in <code>args</code>, passes <code>PATH</code>, <code>HOME</code>, locale, <code>TZ</code>, <code>TMPDIR</code>, the variables named in <code>env_allowlist</code> and the provider’s <code>env</code>, caches the token per profile, agent and backend, and fails the call if the helper exits non-zero:') +
        terminal('Executable helper (/opt/bin/mint-reports-token)', [
          '#!/usr/bin/env node',
          'const profile = process.argv[2] || "default";',
          'const res = await fetch("https://auth.example.internal/oauth/token", {',
          '  method: "POST",',
          '  headers: { "Content-Type": "application/json" },',
          '  body: JSON.stringify({',
          '    client_secret: process.env.REPORTS_CLIENT_SECRET,',
          '    scope: profile === "ops" ? "reports:write" : "reports:read",',
          '  }),',
          '});',
          'if (!res.ok) process.exit(1);',
          'const { access_token, expires_in } = await res.json();',
          'process.stdout.write(JSON.stringify({ token: access_token, expires_in }));',
        ].join('\n')) +
        paragraph('Wire the script into <code>credential_providers</code> and bind it with <code>mint:</code> — see the three complete provider + tool recipes below.')],
      ...credentialExamples.map(example => [
        example.id, example.title,
        paragraph(example.detail) +
        terminal('Gateway provider', example.provider) +
        terminal('Tool definition', example.binding),
      ]),
    ]),
    page('code-mode', 'Code Mode', 'Run several tool calls in one JavaScript workflow.', 'Compose tools in a sandbox.', 'terminal-80.svg',
      'Give the gateway an async JavaScript function body. It runs the workflow and returns the result and a call summary.', [
      ['watch-code-mode', 'Watch Code Mode in Claude Code', paragraph('Claude Code is asked to use <code>code_mode__execute</code>. One script goes through the 246 tools of its profile inside the gateway and returns a four-line summary:') + demo('codeMode')],
      ['quickjs', 'Why QuickJS in WebAssembly?', paragraph('Splicedock runs each Code Mode script in its own <strong>QuickJS</strong> runtime, compiled to WebAssembly, and not in the JavaScript engine that runs the gateway:') +
        '<ul>' +
        '<li><strong>Tools are the only way out:</strong> the script has no filesystem, network, <code>process.env</code>, module loader or timers. It can only call the tools of its profile through <code>tools</code>.</li>' +
        '<li><strong>Fixed limits:</strong> memory (16 MiB), stack (320 KiB), CPU time (1 s at a stretch, 5 s in total) and tool calls (50 per script, 4 at a time).</li>' +
        '<li><strong>A new runtime for each script:</strong> it is discarded when the script returns or times out, so globals cannot leak between scripts or profiles.</li>' +
        '<li><strong>JSON functions that the script cannot change:</strong> arguments and results pass through functions captured before the script starts, so a patched <code>JSON</code> or a <code>__proto__</code> key cannot alter what a tool receives.</li>' +
        '</ul>' + paragraph('The <code>process(row)</code> function of a custom <a href="guard.html#custom-source">threat source</a> also runs in QuickJS, without <code>tools</code>.')],
      ['enable', 'Enable the tool', terminal('Profile manifest', 'tools:\n  - "demo__version"\nenable_code_mode: true\npolicy: {}') + paragraph('The Quickstart enables Code Mode on <code>demo</code>. For another profile, set <code>enable_code_mode: true</code>, save, then refresh the client’s MCP catalog.')],
      ['first-workflow', 'Run a workflow', paragraph('Set the <code>code</code> argument on <code>code_mode__execute</code>. This example uses the <a href="start.html">quickstart</a>.') + terminal('JavaScript', 'const response = await tools.call("demo__version", {});\nreturn { ok: !response.isError, output: response.content };') +
        paragraph('A script can also go through the whole tool list inside the gateway and return only a short summary:') +
        terminal('Count the tools by prefix (JavaScript)', [
          'const catalog = tools.list();',
          'const byPrefix = {};',
          'for (const t of catalog) {',
          '  const prefix = t.name.split("__")[0];',
          '  byPrefix[prefix] = (byPrefix[prefix] || 0) + 1;',
          '}',
          'const top = Object.entries(byPrefix).sort((a, b) => b[1] - a[1]).slice(0, 5);',
          'return { total: catalog.length, top };',
        ].join('\n'))],
      ['discovery', 'Discover and call tools', table(['API', 'Returns'], [['<code>tools.list()</code>', 'Names and descriptions.'], ['<code>tools.search(query)</code>', 'Matching tools and schemas.'], ['<code>await tools.call(name, args)</code>', 'An MCP tool result.']]) + paragraph('Use <code>Promise.all</code> to run independent reads concurrently. Check <code>isError</code> and use the backend’s actual response shape.')],
      ['limits', 'Sandbox and limits', table(['Resource', 'Limit'], [['Input and final result', '64 KiB each'], ['VM memory / stack', '16 MiB / 320 KiB'], ['JS execution turn / workflow', '1 s / 30 s'], ['Guest CPU per script (time awaiting tools is not counted)', '5 s total, 1 s per burst'], ['Tool calls / concurrent calls', '50 / 4'], ['Tool name / arguments', '256 bytes / 1 MiB'], ['Tool response', '4 MiB'], ['Error text', '1024 characters'], ['Scripts running at once', '8 per gateway; extra runs are refused as busy']]) + paragraph('Code Mode cannot call itself. When the script ends, times out or is cancelled, calls that still wait for a free slot are not started. A call that has already started is not stopped: it runs until it finishes or reaches the timeout of its tool, and its result is dropped.')],
      ['http-preflight', 'Simulate operations before execution', paragraph('To configure preflight, run a trusted local simulator and a separate reviewer, then select the profiles that should use them. Preflight prepares each HTTP request, MCP call, or CLI command and obtains a fixture from the simulator. The reviewer receives the snippet and trace. In enforcement mode, the gateway checks each live operation against the approved trace before sending or running it.') + terminal('Instance settings', [
        'SPLICEDOCK_CODE_MODE_PREFLIGHT=observe',
        'SPLICEDOCK_CODE_MODE_PREFLIGHT_PROFILES=demo',
        'SPLICEDOCK_CODE_MODE_MOCK_URL=http://127.0.0.1:18953/mock',
        'SPLICEDOCK_CODE_MODE_REVIEW_URL=http://127.0.0.1:18953/review',
      ].join('\n')) + paragraph('Both services get a JSON <code>POST</code> and have 5 seconds to answer. They must listen on <code>http://127.0.0.1</code> or <code>http://[::1]</code>. The <a href="https://github.com/kamilrybacki/splicedock/blob/main/docs/operations.md#preflight-simulator-and-reviewer">operations guide</a> has the format of the requests and answers.') + paragraph('<code>observe</code> stops after the review and sends nothing. <code>enforce</code> then runs the script again and sends the reviewed operations. Use a review service that checks the permission for each operation itself. A model score alone cannot authorize an operation.') +
        paragraph('The policies of the profile apply as on any other call. The simulation already needs the approvals that <code>args</code> rules ask for: the script gets the list of the missing ones, and nothing is sent until you gave all of them. The <code>cli</code> rules of CLI passthrough tools are checked when the command is about to run, so calls before it may already be done. The audit log has the calls that were sent, not the simulated ones.') +
        paragraph('Use a profile token. HTTP, fixed CLI, CLI passthrough and MCP servers over Streamable HTTP are supported. MCP servers over SSE are not. Traffic produced inside a CLI process or a remote MCP backend is outside this check.')],
      ['llm-judge', 'Review scripts with an LLM judge (opt-in)', paragraph('An optional gate reads each script before it runs and answers <code>allow</code> or <code>escalate</code>. It never denies on its own: anything other than a well-formed <code>allow</code> (an error, a timeout, malformed output, an oversized script) goes to a human approver. The approver sees the whole script and the rule that held it. The judge’s reason is in the error text that the agent gets. It is a triage step, not a security boundary, and it is <strong>off by default</strong>. Point it at any OpenAI-compatible endpoint, including a small local model.') + terminal('Instance settings', [
        'SPLICEDOCK_CODE_MODE_JUDGE=observe        # off (default) | observe | enforce',
        'SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL=http://127.0.0.1:11434/v1',
        'SPLICEDOCK_CODE_MODE_JUDGE_MODEL=qwen2.5:1.5b',
        'SPLICEDOCK_CODE_MODE_JUDGE_API_KEY=           # optional for local endpoints',
        'SPLICEDOCK_CODE_MODE_JUDGE_TIMEOUT_MS=15000',
        'SPLICEDOCK_CODE_MODE_JUDGE_MAX_SCRIPT_CHARS=16000',
        'SPLICEDOCK_CODE_MODE_JUDGE_PROFILES=demo   # optional, default all',
        'SPLICEDOCK_CODE_MODE_JUDGE_READ_ONLY_TOOLS=n8n__cluster_snapshot   # optional extra read-only globs',
        'SPLICEDOCK_CODE_MODE_JUDGE_MAX_STATIC_CALLS=8',
      ].join('\n')) + table(['Mode', 'Effect'], [['<code>off</code>', 'No judge, no behavior change (default). Remove the variable to disable it again, unless a mode is set in the admin UI: that mode wins.'], ['<code>observe</code>', 'Runs the judge and a static check and counts both results in the metric <code>splicedock_policy_decisions_total</code>, but always executes the script. The audit log does not show them. Start here.'], ['<code>enforce</code>', 'A script the static check cannot prove read-only, or that the model escalates, requires human approval. Only a script both agree is read-only runs without it.']]) + paragraph('A deterministic parser checks every script first and the model can only tighten that result: a script that calls a non-read tool, builds a tool name dynamically, calls tools inside a loop, or uses <code>eval</code> always needs a human in <code>enforce</code>. A tool counts as read-only when its name, without the namespace or the name of the server, starts with a read verb (<code>list</code>, <code>get</code>, <code>search</code>, <code>query</code>, <code>find</code>, <code>read</code>) and has no word such as <code>and</code>, <code>delete</code> or <code>replace</code> after it. Set <code>SPLICEDOCK_CODE_MODE_JUDGE_READ_ONLY_TOOLS</code> to list extra read-only tools, each with a <code>namespace__</code> prefix. In a source checkout, <code>npm run judge:eval</code> tests a model against labelled scripts, most of them hostile.') + paragraph('With preflight on, the same judge settings also review the <em>simulated trace</em>, after the script itself. In <code>enforce</code> every operation must be provably a read, then the model sees a redacted summary (no query values, bodies or credentials; an argument that is part of the URL path stays visible) and can only veto. Preflight has no approval step, so a veto refuses the replay and nothing is sent upstream. A script that writes is therefore refused even after you approved it. In <code>observe</code> the trace review refuses nothing, so with preflight in <code>enforce</code> the operations run. If <code>SPLICEDOCK_CODE_MODE_REVIEW_URL</code> is also set, that service reviews the trace instead of the judge.') + paragraph('The base URL must be https, or http on localhost only, and must not contain credentials. A bad configuration does not stop the gateway. Every Code Mode script is then refused with <code>Code Mode judge configuration is unavailable</code> until you fix it. The script is sent to the shared judge connection if one is set (<strong>Guard → Guard settings</strong> or <code>SPLICEDOCK_SKILLS_JUDGE_*</code>), and otherwise to the endpoint above, so use an endpoint you trust with that code. Audit entries and metrics never contain the script. A small model can miss obfuscated or injected scripts and can time out under load, so run it in <code>observe</code> first, look at the counts and test the model with <code>npm run judge:eval</code> before using <code>enforce</code>.')],
      ['errors', 'Errors, approvals, and retries', paragraph('Check <code>isError</code> on each result: a call that a policy refuses, or that the tool answers with an error, does not throw. A call does throw when its backend cannot be reached or when the script has used up its calls. Await every call you start. A later failure, timeout, or a changed preflight trace cannot roll back a call that has already started. Recursion that is too deep ends the script with <code>stack overflow</code>.') +
        paragraph('A call that needs approval returns <code>isError</code> with the <code>approval_id</code>. After the approval, make the same call again. It goes through the policy like any other call.')],
    ]),
    page('webui', 'Admin UI and observability', 'Use the admin panel, audit log, and Prometheus metrics.', 'See what your agents called.', 'toolbox-80.svg',
      'The admin application normally listens on port 8789. Sign in with the administrator token.', [
      ['watch-approvals', 'Watch the approvals page and the audit log', paragraph('The recording shows the approvals page at phone width with nothing waiting, its history, and the audit log with the event stream and the most common deny rules:') + demo('approvalsAudit')],
      ['login', 'Sign in', paragraph('Open <code>/admin/</code> on the admin port: <code>http://127.0.0.1:8789/admin/</code> on the machine of the gateway, or <a href="self-hosting.html#https">the HTTPS address of your proxy</a> from anywhere else. Sign in with the administrator token.') +
        paragraph('The browser then uses a session cookie, which it keeps only over HTTPS. On the machine of the gateway, Chrome, Edge and Firefox also keep it without HTTPS; Safari may not. The sign-in page tells you when the cookie was not kept.') +
        paragraph('A script sends the administrator token as a bearer token, see <a href="admin-api.html">Admin API</a>.')],
      ['views', 'Admin views', table(['Section', 'Use'], [
        ['<strong>Overview</strong> (<code>/admin/</code>)', 'Call counts, pending approvals, and the latest calls and blocks, as of the moment you open the page.'],
        ['<strong>Centralize</strong> (<code>/admin/tools</code>, <code>/admin/skills</code>)', 'Add and manage tools, review pending agent drafts, and see which skills are served, waiting or blocked.'],
        ['<strong>Guard</strong> (<code>/admin/dockwatch</code>, <code>/admin/approvals</code>, <code>/admin/guard/settings</code>)', 'Threat sources, MCP Guard rules and the payload simulator, skill scanning, the approvals queue, <a href="grants.html">learned grants</a>, and the Guard switches and judge settings.'],
        ['<strong>Audit</strong> (<code>/admin/monitor</code>, <code>/admin/metrics</code>)', 'Live activity stream, top deny rules, and call and denial counts per tool.'],
        ['<strong>Settings</strong> (<code>/admin/config</code>)', 'The YAML of each <a href="profiles.html">profile</a>.'],
      ]) + paragraph('Two things have no page here. Profile tokens are created, listed and revoked through the <a href="admin-api.html#tokens">admin API</a>. Security keys are set up under <code>server.consent</code> in the gateway YAML, enrolled at <code>/api/v1/webauthn/enroll</code>, and <a href="admin-api.html#approvals">listed and revoked</a> through the admin API.')],
      ['metrics', 'Prometheus metrics', paragraph('Scrape <code>/metrics</code> on the admin port. Set the environment variable <code>SPLICEDOCK_METRICS_TOKEN</code> to require a bearer token; without it <code>/metrics</code> is open. <code>server.metrics_token_env</code> only changes the name of that variable. Counters start again at zero when the gateway restarts.')],
      ['pwa', 'Phone app (PWA)', paragraph('<code>/admin/approvals</code> is an installable progressive web app. Open it on your phone and use <strong>Add to home screen</strong> (Android: Install app). It then runs full screen as <em>Splicedock approvals</em> and shows the waiting requests one at a time, each with an <strong>Approve</strong> and a <strong>Reject</strong> button. The old address <code>/admin/swipe</code> redirects to it.') + table(['Asset', 'Path'], [['Web app manifest', '<code>/admin/manifest.webmanifest</code>'], ['Service worker', '<code>/admin/sw.js</code> (scope <code>/admin/</code>)'], ['Icons', '<code>/admin/icon-180.png</code>, <code>icon-192.png</code>, <code>icon-512.png</code>']]) + paragraph('The service worker is network-only and caches nothing, because approvals are live state. It exists to make the app installable and to show Web Push alerts. These assets carry no user data and are served without a session; the edge proxy still protects the admin host, and signing in and WebAuthn rules apply as usual once you open the app.')],
      ['phone', 'Phone notifications', paragraph('Tap <strong>Enable notifications</strong> at the top of the approvals page for a Web Push alert on each new pending approval (on iOS, install the app to the home screen first). Configure Web Push with <code>SPLICEDOCK_VAPID_PUBLIC_KEY</code>, <code>SPLICEDOCK_VAPID_PRIVATE_KEY</code>, and <code>SPLICEDOCK_VAPID_SUBJECT</code> (an <code>https://</code> URL). The button stays hidden without them, in a browser without push support (browsers need HTTPS for push), and on a device that already gets the alerts. Strong approvals still follow the WebAuthn policy.')],
    ]),
    page('admin-api', 'Admin API', 'Every route of the admin API: profile tokens, profiles, tools, policies, approvals, guard and audit log.', 'Manage the gateway from a script.', 'terminal-80.svg',
      'Create tokens, change profiles, add tools and read the audit log with HTTP requests.',
      adminApiSections({ terminal, table, paragraph, repository: config.repository })),
    page('observability', 'Metrics, logs and traces', 'Export Prometheus metrics, JSON logs and optional OpenTelemetry traces to Grafana.', 'Watch the gateway from Grafana.', 'terminal-80.svg',
      'Metrics are scraped from the admin port, logs are JSON lines on stdout, and traces are optional.', [
      ['logging', 'Logging', table(['Setting', 'Values'], [['<code>observability.logging.level</code>', '<code>debug</code>, <code>info</code> (default), <code>warn</code>, <code>error</code>'], ['<code>observability.logging.format</code>', '<code>json</code> (default) or <code>pretty</code>'], ['<code>SPLICEDOCK_LOG_LEVEL</code>, <code>SPLICEDOCK_LOG_FORMAT</code>', 'Environment overrides for the two settings above.']]) + paragraph('Each JSON line has <code>timestamp</code>, <code>level</code> and <code>message</code>, plus fields such as <code>request_id</code>, <code>tool</code>, <code>profile</code> and <code>duration_ms</code>.')],
      ['metrics', 'Tool-call metrics', table(['Metric', 'Type', 'Labels'], [['<code>splicedock_tool_call_duration_seconds</code>', 'histogram', '<code>upstream</code>, <code>tool</code>'], ['<code>splicedock_tool_call_errors_total</code>', 'counter', '<code>upstream</code>, <code>tool</code>, <code>kind</code>'], ['<code>splicedock_upstream_connect_duration_seconds</code>', 'histogram', '<code>upstream</code>'], ['<code>splicedock_upstream_connect_failures_total</code>', 'counter', '<code>upstream</code>']]) + paragraph('Set the environment variable <code>SPLICEDOCK_METRICS_TOKEN</code> and scrape with <code>Authorization: Bearer</code>; without it <code>/metrics</code> is open. The repository file <code>docs/observability.md</code> lists every metric, a ServiceMonitor, Grafana Alloy for Loki, and sample queries.')],
      ['otlp', 'OpenTelemetry traces', paragraph('Off by default. Set <code>observability.otlp.enabled: true</code> and provide the collector URL in <code>OTEL_EXPORTER_OTLP_ENDPOINT</code>. Header values come only from <code>OTEL_EXPORTER_OTLP_HEADERS</code>, never from the config file. Only traces are exported; metrics stay on Prometheus.') + paragraph('No traces in Grafana? Look for <code>traces do not reach the collector</code> in the log. The line has the reason.')],
    ]),
    page('self-hosting', 'Self-hosting', 'Run Splicedock behind HTTPS, on Kubernetes, with backups and a container-based Postgres migration.', 'Leave the gateway running.', 'toolbox-80.svg',
      'From docker run to a deployment you can keep: HTTPS in front of the admin UI, a minimal Kubernetes manifest, backup and restore, and the SQLite to Postgres move.',
      selfHostingSections({ terminal, table, paragraph })),
    page('troubleshooting', 'Troubleshooting', 'Diagnose common connection, catalog, policy, YAML, and runtime errors.', 'Trace a problem to its source.', 'terminal-80.svg',
      'Start with the HTTP status or tool error and check the active profile.', [
      ['401', 'MCP returns HTTP 401', paragraph('Check the profile bearer token, expiry, and revocation status. Use the MCP endpoint and a Streamable HTTP client.')],
      ['catalog', 'Missing tool or empty catalog', paragraph('Check the token’s profile, tool name and profile patterns. Refresh the client catalog after edits. Code Mode must be enabled explicitly.')],
      ['denied', 'Denied by policy or broker_required', paragraph('Read the rule named in the tool result. A denial by policy needs a policy change or a different, permitted operation. <code>broker_required</code> means that a <code>gh</code> tool never runs this command: <code>gh api</code>, or arguments in which the gateway cannot find the subcommand. Use a normal <code>gh</code> command or an <code>http</code> tool instead.')],
      ['approval', 'Approval did not start the operation', paragraph('Retry the exact operation after approval and before expiry. Keep your token, profile, arguments, and working directory the same.')],
      ['grant', 'A repeated operation still asks for approval', paragraph('Only <code>kubectl delete pod</code> and <code>kubectl delete job</code> can be learned; every other held operation asks each time. Grants are learned, so the first three approvals (<code>SPLICEDOCK_GRANT_THRESHOLD</code>) are always manual. If a fourth request still waits, check in order: grants enabled, the namespace in <code>SPLICEDOCK_GRANT_NAMESPACES</code>, an <code>approval_context</code> in the same style as before, and a non-destructive operation whose object names share the approved prefix. Search the gateway log for <code>grant context escalated</code> or <code>grant promotion skipped</code>. The <a href="grants.html#faq">grant FAQ</a> lists every cause.')],
      ['yaml', 'YAML save returns 409 or 422', paragraph('For 409, reload the manifest and reconcile concurrent edits. For 422, fix the reported YAML or schema error.')],
      ['startup', 'Application fails to start', paragraph('The log ends with <code>startup failed</code> and the reason in <code>error</code>:') + table(['Error', 'What to do'], [
        ['<code>Admin token env var ... is not set</code>', 'Set <code>SPLICEDOCK_ADMIN_TOKEN</code>.'],
        ['<code>strong consent requires configured rp_id and HTTPS origin</code>', 'Set <code>server.consent.rp_id</code> and <code>origin</code>, or <code>server.consent.enabled: false</code>.'],
        ['<code>cannot use the SQLite file ...</code>', 'Let the user that runs the gateway write the file and its folder. In Kubernetes, <a href="self-hosting.html#kubernetes"><code>fsGroup</code></a> does that.'],
        ['<code>Failed to load config from ...</code>', 'Check the path in <code>SPLICEDOCK_CONFIG</code>, or correct the entry that the error names, such as <code>tools.github.auth.token</code>.'],
        ['<code>listen EADDRINUSE ...</code>', 'Another program uses the port. Stop it, or set <code>server.port</code> or <code>server.admin_port</code>.'],
      ]) + paragraph('Several replicas need a shared PostgreSQL database.')],
      ['timeout', 'Code Mode timed out', paragraph('Reduce the number of calls and the result size. Check the call summary before retrying because a tool may already have completed.')],
      ['report', 'Report a problem', paragraph('Include the version, runtime, tool name, error, and a redacted configuration excerpt. Keep credentials and private payloads out of the report.')],
    ]),
  ];
}
