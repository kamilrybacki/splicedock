/** Sections of the "Upgrading to 3.0" page. Helpers come from pages.mjs to avoid a circular import. */
export function migrationSections({ terminal, table, paragraph }) {
  return [
    ['what', 'What changed', paragraph('Version 3.0 moves access policy from the tool to the profile side. A tool under <code>tools:</code> holds only its usage and its authentication. Rules that allow, deny or hold a call live in <code>policy_defaults</code> and <code>profiles.&lt;profile&gt;.policy</code>. The gateway refuses to start on an old key, and the error names the new place.') +
      table(['Before 3.0', 'From 3.0'], [
        ['<code>tools[].policy</code>', '<code>policy_defaults.&lt;tool&gt;.cli</code> or <code>profiles.&lt;p&gt;.policy.&lt;tool&gt;.cli</code>'],
        ['<code>tools[].args_policy</code>', '<code>policy_defaults.&lt;tool&gt;.args</code> or the profile equivalent'],
        ['<code>strong_default_tools</code>', '<code>require_strong: true</code> on the policy entry'],
        ['Overrides for CLI tools only', 'Any tool type, shape <code>{cli, args, require_strong}</code>'],
      ]) +
      paragraph('The key is the <code>name</code> from the tool config, such as <code>gh</code> or <code>send</code>, not the exposed name with its namespace. Flag arity (<code>value_flags</code>, <code>boolean_flags</code>) stays on the <code>cli_passthrough</code> tool.')],
    ['cli', 'CLI policy', terminal('Before (legacy)', `tools:
  - type: cli_passthrough
    name: kubectl
    description: kubectl for dev only
    command: kubectl
    policy:
      allow_subcommands: [get, describe, logs]
      require_args: ["--namespace=dev"]`) + terminal('After', `tools:
  - type: cli_passthrough
    name: kubectl
    description: kubectl for dev only
    command: kubectl

policy_defaults:
  kubectl:
    cli:
      allow_subcommands: [get, describe, logs]
      require_args: ["--namespace=dev"]`)],
    ['args', 'Argument policy', terminal('Before (legacy)', `tools:
  - type: http
    namespace: pay
    name: send
    description: Send a payment
    method: POST
    url: https://pay.example.com/send
    args_policy:
      rules:
        - name: big-payment
          when: { path: amount, gt: 100 }
          action: approval`) + terminal('After', `tools:
  - type: http
    namespace: pay
    name: send
    description: Send a payment
    method: POST
    url: https://pay.example.com/send

policy_defaults:
  send:
    args:
      rules:
        - name: big-payment
          when: { path: amount, gt: 100 }
          action: approval`) + paragraph('Rule ids and the denial text <code>Denied by policy.args_policy.&lt;rule&gt;</code> are unchanged.')],
    ['strong', 'Strong approval', terminal('Before (legacy)', `server:
  consent:
    strong_default_tools: [gh]`) + terminal('After', `policy_defaults:
  gh:
    require_strong: true`) + paragraph('<code>server.consent</code> still holds the WebAuthn settings.')],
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
    ['api', 'Admin API', paragraph('<code>GET</code>, <code>PUT</code> and <code>DELETE /api/v1/policies/:name</code> (with <code>?profile=</code>) take and return the access policy shape. The <code>PUT</code> body is <code>{"policy": {"cli": {...}}}</code> where it used to be the bare CLI policy. Dry-run accepts a full entry or a bare <code>cli</code> policy.') +
      paragraph('Overrides stored before 3.0 need no rewrite. A flat stored CLI policy is read as <code>{cli: ...}</code> automatically.')],
    ['steps', 'Upgrade steps', '<ol><li>Move each <code>policy:</code> block to <code>policy_defaults.&lt;tool&gt;.cli</code>.</li><li>Move each <code>args_policy:</code> block to <code>policy_defaults.&lt;tool&gt;.args</code>.</li><li>Replace each <code>strong_default_tools</code> name with <code>require_strong: true</code>.</li><li>Start the gateway, fix each error it names, and check key denials with the dry-run.</li></ol>'],
  ];
}
