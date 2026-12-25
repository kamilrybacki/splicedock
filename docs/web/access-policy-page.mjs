/** Sections of the "Access policy" page. Helpers come from pages.mjs to avoid a circular import. */
export function accessPolicySections({ terminal, table, paragraph }) {
  return [
    ['what', 'Where a policy goes', paragraph('Access policy lives on the profile side. A tool under <code>tools:</code> holds only its usage and its authentication. Rules that allow, deny or hold a call live in <code>policy_defaults</code> and <code>profiles.&lt;profile&gt;.policy</code>. The gateway refuses to start when a tool carries <code>policy</code>, or <code>args_policy</code> on any type but <code>cli</code>, and the error names the place to put it. Other policy keys on a tool, such as <code>require_strong</code> or <code>deny_args</code>, have no effect. The log line <code>config keys ignored</code> names them at start.') +
      table(['What', 'Where'], [
        ['CLI rules', '<code>policy_defaults.&lt;tool&gt;.cli</code> or <code>profiles.&lt;p&gt;.policy.&lt;tool&gt;.cli</code>'],
        ['Argument rules', '<code>policy_defaults.&lt;tool&gt;.args</code> or the profile equivalent'],
        ['Strong approval', '<code>require_strong: true</code> on the policy entry'],
      ]) +
      paragraph('An entry has the shape <code>{cli, args, require_strong}</code>. <code>args</code> and <code>require_strong</code> work for any tool type, <code>cli</code> for <code>cli_passthrough</code> only. The key is the <code>name</code> from the tool config, such as <code>gh</code> or <code>send</code>, not the exposed name with its namespace. Flag arity (<code>value_flags</code>, <code>boolean_flags</code>) is set on the <code>cli_passthrough</code> tool.')],
    ['cli', 'CLI policy', terminal('Example', `tools:
  - type: cli_passthrough
    name: kubectl
    description: kubectl for dev only
    command: kubectl

policy_defaults:
  kubectl:
    cli:
      allow_subcommands: [get, describe, logs]
      require_args: ["--namespace=dev"]`)],
    ['args', 'Argument policy', terminal('Example', `tools:
  - type: http
    namespace: pay
    name: send
    description: Send a payment
    method: POST
    url: https://pay.example.com/send
    params:
      - name: amount
        in: body
        required: true
        format: number

policy_defaults:
  send:
    args:
      rules:
        - name: big-payment
          when: { path: amount, gt: 100 }
          action: approval`) + paragraph('The rule reads the call arguments, so the tool must declare the parameter it tests. An <code>http</code> tool sends only declared <code>params</code>, and <code>in: body</code> puts <code>amount</code> in the JSON body. <code>format: number</code> tells the agent to send a number, and the body then holds a number. A call with <code>{"amount": 40}</code> runs; <code>{"amount": 250}</code> is held for approval. So is every amount sent as text, such as <code>{"amount": "40"}</code>.') + paragraph('A denial reads <code>Denied by policy.args_policy.&lt;rule&gt;</code>.')],
    ['strong', 'Strong approval', terminal('Example', `server:
  consent:
    rp_id: example.com
    origin: https://splicedock.example.com
    hardware_roots:
      - |
        -----BEGIN CERTIFICATE-----
        ...vendor attestation root for your key model...
        -----END CERTIFICATE-----

policy_defaults:
  gh:
    cli:
      allow_subcommand_paths: [[repo, delete]]
      approval_subcommand_paths: [[repo, delete]]
    require_strong: true`) + paragraph('<code>server.consent</code> holds the WebAuthn settings (<code>rp_id</code>, an HTTPS <code>origin</code> and the <code>hardware_roots</code> of your key model; a restart applies changes). The policy must also route the call to approval, here with <code>approval_subcommand_paths</code>. Enroll a key once at <code>/api/v1/webauthn/enroll</code>. A pending strong approval is confirmed on a one-time consent page: pressing <strong>Approve</strong> on the approvals page opens it.') +
      table(['Setting of <code>server.consent</code>', 'Default', 'What it does'], [
        ['<code>enabled</code>', '<code>true</code>', '<code>false</code> turns off approval with security keys. Calls that need one are still held, and nobody can approve them.'],
        ['<code>approval_ttl_seconds</code>', '<code>600</code>', 'How long a request can wait, from the held call to its repetition. At most 600; the variable <code>APPROVAL_TTL_SEC</code> wins and can be longer.'],
        ['<code>link_ttl_seconds</code>', '<code>600</code>', 'How long the link to the consent page works. At most 600.'],
        ['<code>max_attempts</code>', '<code>3</code>', 'Failed checks of a key until the request is rejected. At most 3.'],
        ['<code>rate_limit_per_minute</code>', '<code>10</code>', 'Requests per minute and IP address to the consent page.'],
        ['<code>weak.enabled</code>', '<code>false</code>', '<a href="https://github.com/kamilrybacki/splicedock/blob/main/docs/hardening/webauthn-runbook.md#one-time-credentials-for-scripts">One-time credentials for scripts</a>.'],
      ]) + paragraph('Which keys work, how to enroll, test and revoke them, and what to do when they are lost: <a href="https://github.com/kamilrybacki/splicedock/blob/main/docs/hardening/webauthn-runbook.md">Security keys for strong approvals</a>.')],
    ['profile', 'A profile entry replaces the default whole', paragraph('Resolution, most specific first: the stored override for the tool and profile, the stored override for all profiles, <code>profiles.&lt;p&gt;.policy.&lt;tool&gt;</code>, then <code>policy_defaults.&lt;tool&gt;</code>. The first one found wins and <strong>nothing is merged</strong>. A profile entry that only sets <code>args</code> drops the default <code>cli</code> rules and <code>require_strong</code>. Repeat every part the profile should keep.') +
      terminal('Per-profile entry', `policy_defaults:
  gh:
    cli:
      deny_subcommands: [repo]
    require_strong: true

profiles:
  reader:
    tools: ["gh__*"]
    policy:
      gh:
        cli:
          deny_subcommands: [repo]
        require_strong: true`)],
    ['stored', 'Profiles stored by an earlier deployment', paragraph('A stored manifest from an earlier deployment may carry a <code>credentials</code> block, which a profile no longer has. At start-up the gateway removes that key from every stored manifest once, before the catalog loads. Comments in a migrated manifest are lost and the revision goes up by one. A manifest that is still invalid for another reason is left unchanged and logged as not migrated.')],
    ['api', 'Admin API', paragraph('<code>GET</code>, <code>PUT</code> and <code>DELETE /api/v1/policies/:name</code> (with <code>?profile=</code>) manage the stored overrides. The <code>PUT</code> body is <code>{"policy": {"cli": {...}}}</code>. Every reply is <code>{"data": {...}}</code> with the file policy, the overrides and, in <code>effective</code>, the policy that applies. Dry-run accepts a full entry or a bare <code>cli</code> policy. The <a href="admin-api.html#policies">Admin API</a> page has all routes.') +
      paragraph('A stored override that holds a flat CLI policy is read as <code>{cli: ...}</code>.')],
  ];
}
