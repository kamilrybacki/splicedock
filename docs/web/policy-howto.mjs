/** "How to use it" blocks for the policy mechanisms page. Each entry follows the same five points. */
const c = text => `<code>${text}</code>`;
const DENIED = 'Denied by policy.';

/** Render one how-to block. */
export function howto({ when, yaml, sees, verify, mistakes }, { terminal }) {
  return '<h3>How to use it</h3>' +
    '<h4>1. When to use it</h4><p>' + when + '</p>' +
    '<h4>2. Example</h4>' + (yaml ? terminal(yaml[0], yaml[1]) : '<p>No setting is needed.</p>') +
    '<h4>3. What the agent sees</h4>' + sees +
    '<h4>4. How to verify it</h4>' + verify +
    '<h4>5. Common mistakes</h4><ul>' + mistakes.map(m => '<li>' + m + '</li>').join('') + '</ul>';
}

const denied = rule => '<p>The call returns an error result with the text ' + c(DENIED + rule) + '. The agent gets the rule name only. The longer message goes to the gateway log and to the dry-run answer.</p>';
const gh = args => 'Call ' + c('gh__run') + ' with ' + c('{"args": ' + JSON.stringify(args) + '}') + '.';
const dry = 'You can also test without running anything. Send ' + c('POST /api/v1/policies/<tool>/dry-run') + ' with ' + c('{"argv": [...]}') + ' for a CLI tool. It returns ' + c('{ok: true}') + ' or the rule and message that hit.';

export const HOWTO = {
  profile: {
    when: 'Use it to give each agent only the tools it needs. It is the first and cheapest limit. It hides tools. It never reads arguments.',
    yaml: ['profile YAML', 'profiles:\n  reader:\n    tools: ["gh__*", "kubectl__help"]\n  operator:\n    tools: ["gh__*", "kubectl__*"]'],
    sees: '<p>A tool outside the profile is not listed. A direct call to it fails as an unknown tool. There is no denial text, because the tool does not exist for that token.</p>',
    verify: '<p>Connect with a ' + c('reader') + ' token and list the tools. You should see ' + c('gh__help') + ', ' + c('gh__run') + ' and ' + c('kubectl__help') + ', and no ' + c('kubectl__run') + '.</p>',
    mistakes: [
      'A glob such as ' + c('gh__*') + ' includes ' + c('gh__run') + '. If you only want help text, list ' + c('gh__help') + ' alone.',
      'Globs do not look at arguments. Use the ' + c('cli') + ' or ' + c('args') + ' part of a policy entry for that.',
    ],
  },
  whitelist: {
    when: 'Use it as a fixed list of programs the gateway may start. Every CLI tool needs its command listed here.',
    yaml: ['server YAML', 'server:\n  cli_whitelist: [kubectl, gh, terraform]'],
    sees: '<p>A command that is not listed is refused before any policy runs. The tool cannot run.</p>',
    verify: '<p>Remove a command from the list, restart, and call the tool. It must fail. Add it back and the call is judged by the policy entry.</p>',
    mistakes: [
      'Adding a tool but forgetting its command here.',
      'The entry must equal the tool ' + c('command') + ' exactly. If the tool uses ' + c('command: /usr/bin/git') + ', list ' + c('/usr/bin/git') + ', not ' + c('git') + '.',
    ],
  },
  'limits-args': {
    when: 'Use ' + c('max_args') + ' to stop very long calls. Use ' + c('deny_args') + ' to ban an exact flag that is always unsafe.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl for the reader profile\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      max_args: 64\n      deny_args: ["--token", "--insecure-skip-tls-verify"]'],
    sees: denied('max_args') + '<p>A banned argument gives ' + c(DENIED + 'deny_args') + '.</p>',
    verify: '<p>Call ' + c('kubectl__run') + ' with ' + c('{"args": ["get","pods","--token=x"]}') + '. Expect ' + c(DENIED + 'deny_args') + '. ' + dry + '</p>',
    mistakes: [
      'Writing only the long form of a flag. A short alias needs its own entry.',
      'Setting ' + c('max_args') + ' so low that normal calls fail. Count a typical call first.',
    ],
  },
  regex: {
    when: 'Use ' + c('deny_args_regex') + ' for a shape of one argument. Use ' + c('deny_argv_regex') + ' for a pattern across the whole call, such as a word that may appear anywhere.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl without secrets\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      deny_args_regex:\n        - "^--(token|as)(=|$)"\n      deny_argv_regex:\n        - "\\\\bsecrets?\\\\b"'],
    sees: denied('deny_args_regex') + denied('deny_argv_regex'),
    verify: '<p>Call with ' + c('{"args": ["get","secrets","-n","dev"]}') + '. Expect ' + c(DENIED + 'deny_argv_regex') + '. Call ' + c('{"args": ["get","pods","--as=admin"]}') + ' and expect ' + c(DENIED + 'deny_args_regex') + '. ' + dry + '</p>',
    mistakes: [
      'Patterns are not anchored. ' + c('secret') + ' also matches ' + c('secretary') + '. Add anchors or ' + c('\\\\b') + '.',
      'Inside YAML double quotes a backslash must be doubled. Single quotes need no doubling.',
      'An invalid pattern stops the load with ' + c('policy.deny_args_regex: invalid regex "(": ...') + '. The same text is returned when an override is saved.',
    ],
  },
  subcommands: {
    when: 'Use an allow list for a read-only tool. It is safer, because anything new is denied. Use a deny list only to remove a few verbs from an otherwise open tool.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: Read-only kubectl\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get, describe, logs]'],
    sees: denied('allow_subcommands') + '<p>A deny list gives ' + c(DENIED + 'deny_subcommands') + '. A path rule gives ' + c(DENIED + 'deny_subcommand_paths') + ' or ' + c(DENIED + 'allow_subcommand_paths') + '.</p>',
    verify: '<p>Call ' + c('{"args": ["get","pods"]}') + ' and expect success. Call ' + c('{"args": ["delete","pod","x"]}') + ' and expect ' + c(DENIED + 'allow_subcommands') + '.</p>',
    mistakes: [
      'Setting both lists of one kind fails with ' + c('policy: cannot set both allow_subcommands and deny_subcommands') + '. For paths the text is ' + c('policy: cannot set both allow_subcommand_paths and deny_subcommand_paths') + '.',
      'An approval entry that a deny rule already covers fails with ' + c('is unreachable') + ' in the message, because deny always wins.',
    ],
  },
  require: {
    when: 'Use it to force an argument to be present on every call, for example a namespace.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl confined to dev or staging\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get]\n      require_any_of:\n        - ["--namespace=dev", "--namespace=staging"]'],
    sees: denied('require_args') + denied('require_any_of'),
    verify: '<p>Call ' + c('{"args": ["get","pods","-n","dev"]}') + ' and expect success. Call ' + c('{"args": ["get","pods"]}') + ' and expect a ' + c(DENIED + 'require_any_of') + ' denial.</p>',
    mistakes: [
      'A bare value flag fails the load with ' + c('policy.require_any_of: bare requirement "--namespace" names a value-taking flag and can never be satisfied; use "--namespace=<value>"') + '.',
      'Alternatives go inside one group. Two groups mean both are needed.',
      'A flag the gateway cannot read is refused as ' + c('ambiguous_argv') + '. Declare it in ' + c('value_flags') + ' or ' + c('boolean_flags') + '.',
    ],
  },
  namespace: {
    when: 'Use it to keep kubectl inside named namespaces. You set it with the same ' + c('require_args') + ' key, so no extra setting is needed.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl for dev only\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get, describe, logs]\n      require_args: ["--namespace=dev"]'],
    sees: denied('require_args') + '<p>The log message says why. Flags that move the request elsewhere are refused too, such as another server, context, identity or kubeconfig.</p>',
    verify: '<p>Call ' + c('{"args": ["get","pods","-A"]}') + ' and ' + c('{"args": ["get","pods","-n","prod"]}') + '. Both must be denied. Call ' + c('{"args": ["get","pods","-n","dev"]}') + ' and expect success.</p>',
    mistakes: [
      'Writing ' + c('-n') + ' in the policy. The load fails with ' + c('"-n" sets the namespace; spell it "--namespace=<name>"') + '.',
      'A bad name fails with ' + c('does not name a valid namespace (lowercase RFC 1123 label)') + '.',
      'A bare ' + c('--namespace') + ' fails with the bare requirement error shown above.',
    ],
  },
  'approval-rules': {
    when: 'Use it when a verb is useful but risky, such as ' + c('apply') + ' or ' + c('pr merge') + '. A person decides each time, on the phone page ' + c('/admin/swipe') + ' or in ' + c('/admin/approvals') + '.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl with approval for rollout restart\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get, describe, rollout]\n      approval_subcommand_paths:\n        - [rollout, restart]'],
    sees: '<p>The first call returns an error result like this:</p><pre><code>Approval required: {...payload...}. Retry the SAME argv within 300s after approval (approval id: ID).</code></pre><p>The number of seconds is the time left. A caller with no profile token gets ' + c(DENIED + 'approval_requires_profile_token') + '.</p>',
    verify: '<ol><li>Call ' + c('kubectl__run') + ' with ' + c('{"args": ["rollout","restart","deploy/web","-n","dev"]}') + '. Expect ' + c('Approval required') + '.</li><li>Approve on ' + c('/admin/swipe') + ' or ' + c('/admin/approvals') + '.</li><li>Call ' + c('approvals__wait') + ' with the approval id.</li><li>Send the SAME call again, with the same argv, cwd and token. It runs once.</li></ol>',
    mistakes: [
      'Changing the argument array on retry. A different array is a new request.',
      'Putting the verb in the approval list but not in the allow list. The allow list is checked first, so the call is denied.',
      'Expecting approval to beat a deny rule. Deny always wins.',
    ],
  },
  strong: {
    when: 'Use it for actions where a swipe is not enough. A person must confirm with a hardware key or passkey (WebAuthn). Use it for deletes, or for every approval of a sensitive tool.',
    yaml: ['YAML', 'server:\n  consent:\n    rp_id: example.com\n    origin: https://splicedock.example.com\n    hardware_roots:\n      - |\n        -----BEGIN CERTIFICATE-----\n        ...vendor attestation root for your key model...\n        -----END CERTIFICATE-----\n\npolicy_defaults:\n  gh:\n    cli:\n      allow_subcommand_paths: [[repo, delete]]\n      approval_subcommand_paths: [[repo, delete]]\n    require_strong: true'],
    sees: '<p>The same ' + c('Approval required: ...') + ' result as any approval. The phone swipe is not enough. A browser must complete the WebAuthn check.</p>',
    verify: '<p>Enrol a hardware key once: log in to the admin UI on the HTTPS origin and open ' + c('/api/v1/webauthn/enroll') + '. Then call a tool that needs strong approval. Open the approval in the admin page, press <em>get consent link</em>, open that URL and touch your key. Call ' + c('approvals__wait') + ', then retry the same call. The full walkthrough is in the Access policy page, section Strong approval.</p>',
    mistakes: [
      'The origin must be HTTPS and its host must be ' + c('rp_id') + ' or a subdomain of it. Otherwise the load fails with ' + c('consent origin must be HTTPS and bound to rp_id') + '.',
      c('hardware_roots') + ' must list the PEM CA certificates of your key model. Without them enrolment fails with ' + c('hardware_trust_unconfigured') + '. Synced passkeys are refused.',
      c('rp_id') + ' needs ' + c('origin') + '. Otherwise: ' + c('consent rp_id requires origin') + '.',
      'A built-in strong path such as ' + c('gh repo delete') + ' is denied unless the policy entry routes it to approval. Add ' + c('approval_subcommand_paths: [[repo, delete]]') + ' under ' + c('cli') + '. Set ' + c('require_strong: true') + ' on the same entry to make the confirmation a strong one.',
    ],
  },
  builtin: {
    when: 'These need no setup. Know them so you are not surprised. They protect you even when your own policy is loose.',
    yaml: null,
    sees: '<p>A credential-print deny returns ' + c('Denied: <reason> (credential_print_denied:<id>)') + '. The ids are ' + c('gh_auth_token') + ', ' + c('gh_auth_status_show_token') + ', ' + c('gh_jq_env') + ' and ' + c('gh_api_template_env') + '. A ' + c('gh api') + ' call returns the plain text ' + c('broker_required') + '.</p>',
    verify: '<p>' + gh(['auth', 'token']) + ' Expect ' + c('Denied: `gh auth token` prints a credential (credential_print_denied:gh_auth_token)') + '. ' + gh(['api', 'user']) + ' Expect ' + c('broker_required') + '.</p>',
    mistakes: [
      'Trying to allow ' + c('gh api') + ' in a policy. It is never run through a gh tool.',
    ],
  },
  known: {
    when: 'Keep it on for tools with a command table such as gh and kubectl. It catches typos and unknown verbs early.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: gh\n    description: GitHub CLI\n    command: gh\n    known_subcommands: enforce\n\npolicy_defaults:\n  gh:\n    cli:\n      allow_subcommands: [pr, issue]'],
    sees: denied('unknown_subcommand'),
    verify: '<p>' + gh(['not-a-command']) + ' Expect ' + c(DENIED + 'unknown_subcommand') + '.</p>',
    mistakes: [
      'Putting the setting inside ' + c('policy_defaults.<tool>.cli') + '. It belongs on the tool under ' + c('tools:') + '.',
    ],
  },
  audit: {
    when: 'Turn it on while you tune a policy, or for tools you want a full trail of. Denials are logged either way.',
    yaml: ['tool YAML', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: Audited kubectl\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      audit: true\n      allow_subcommands: [get]'],
    sees: '<p>Nothing changes for the agent. The effect is on the operator side.</p>',
    verify: '<p>Run an allowed call. The gateway log then has a line ' + c('cli_passthrough audit accept') + '. The log holds the argument count, not the values. The admin audit page filters by decision: ' + c('allow') + ', ' + c('deny') + ' or ' + c('approval') + '.</p>',
    mistakes: [
      'Looking for allowed calls without ' + c('audit: true') + '. They are not logged then.',
    ],
  },
  breaker: {
    when: 'Use it as a safety net. An agent that keeps hitting denials is probably lost or probing. The breaker then forces strong approval until things calm down.',
    yaml: ['server YAML', 'server:\n  breaker:\n    enabled: true\n    mode: observe\n    window_seconds: 60\n    deny_threshold: 10\n    cooldown_seconds: 1800\n    half_open_probes: 3\n    scopes: [global]\n    read_allowlist:\n      - tool: kubectl\n        argv: [get, pods]'],
    sees: '<p>While the breaker is open, a call that policy would allow needs strong approval. If its storage fails in ' + c('enforce') + ' mode, the call returns the text ' + c('breaker_unavailable') + '.</p>',
    verify: '<p>Start in ' + c('observe') + ' mode. Send ten denied calls inside a minute and read the gateway log for what the breaker would have done. Then set ' + c('mode: enforce') + ' and repeat.</p>',
    mistakes: [
      'Going straight to ' + c('enforce') + '. Watch ' + c('observe') + ' first so a noisy tool does not lock you out.',
      'A scope must be ' + c('global') + ', ' + c('token') + ' or ' + c('profile:<name>') + '.',
    ],
  },
  upstreams: {
    when: 'Use it when operators can add MCP upstreams at runtime. It limits which hosts those may point at.',
    yaml: ['server YAML', 'server:\n  mcp_upstream_allowlist:\n    - mcp.example.com\n    - "*.internal.example.com"'],
    sees: '<p>This is an admin API call, not an agent call. A host that is not listed gets HTTP 403 with the code ' + c('host_not_allowed') + '.</p>',
    verify: '<p>Create a runtime upstream with a listed host and expect success. Use an unlisted host and expect 403 ' + c('host_not_allowed') + '.</p>',
    mistakes: [
      'Expecting this to check upstreams written in YAML. Only runtime ones are checked.',
      'Leaving the list empty. It denies every runtime upstream.',
    ],
  },
  overrides: {
    when: 'Use it to change the access policy of a tool without a restart, for one profile or for all. Good for a quick tighten during an incident.',
    yaml: ['admin API', 'PUT /api/v1/policies/kubectl?profile=reader\n{\n  "policy": {\n    "cli": {\n      "allow_subcommands": ["get"],\n      "require_args": ["--namespace=dev"]\n    }\n  }\n}'],
    sees: '<p>Agents see the new policy with the same denial texts as before. The API answers 400 ' + c('invalid_policy') + ' for a bad body, 404 ' + c('not_found') + ' for an unknown tool and 404 ' + c('unknown_profile') + ' for an unknown profile.</p>',
    verify: '<p>Send the draft to ' + c('POST /api/v1/policies/kubectl/dry-run') + ' with ' + c('{"argv": ["get","pods","-n","dev"], "policy": {"cli": {...}}}') + ' before you save. Add ' + c('?profile=reader') + ' to test a profile.</p>',
    mistakes: [
      'An override replaces the file policy. It is not merged. Copy the rules you want to keep.',
      'A profile override beats an all-profiles override.',
      'A contradictory policy returns the same compile errors as in the file.',
    ],
  },
  'profile-token': {
    when: 'Keep it on (the default). Approval needs an identity, and a bearer token is the only safe one.',
    yaml: ['server YAML', 'server:\n  require_profile_token: true'],
    sees: '<p>The MCP endpoint answers HTTP 401 with ' + c('{"error":"profile_token_required"}') + ' when no bearer is sent, or ' + c('{"error":"invalid_profile_token"}') + ' for a bad one.</p>',
    verify: '<p>Call the MCP endpoint with no ' + c('Authorization') + ' header and expect 401 ' + c('profile_token_required') + '.</p>',
    mistakes: [
      'Setting it to ' + c('false') + '. Callers with no token cannot be approved, and they get ' + c(DENIED + 'approval_requires_profile_token') + '.',
    ],
  },
  'token-policy': {
    when: 'Use it so profile tokens have a maximum life and unused ones are caught.',
    yaml: ['server YAML', 'server:\n  token_policy:\n    max_ttl_seconds: 2592000\n    default_ttl_seconds: 604800\n    inactivity_days: 30\n    inactivity_mode: observe\n    touch_interval_seconds: 60\n    sweep_interval_seconds: 3600'],
    sees: '<p>A token the gateway rejects gets the 401 ' + c('invalid_profile_token') + '.</p>',
    verify: '<p>Start with ' + c('inactivity_mode: observe') + ' and look at which tokens would be hit. Then switch to ' + c('enforce') + '.</p>',
    mistakes: [
      'A default longer than the maximum fails the load.',
      'Switching to ' + c('enforce') + ' before you looked at the observe results.',
    ],
  },
  shadow: {
    when: 'Use it to watch decisions without risk before you tighten rules. It never changes a decision.',
    yaml: ['server YAML', 'server:\n  shadow:\n    enabled: true\n    sample_rate: 0.5\n    queue_max: 1000\n    timeout_ms: 300\n    retention_days: 30\n    endpoint: http://shadow-model.internal:9000/predict'],
    sees: '<p>Nothing. It is silent for the agent.</p>',
    verify: '<p>Make a few calls and read the gateway log. Set ' + c('SPLICEDOCK_SHADOW=off') + ' to switch it off at once.</p>',
    mistakes: [
      'Expecting it to block anything. It only observes.',
      'A ' + c('sample_rate') + ' must be between 0 and 1.',
      'No ' + c('endpoint') + ': every observation is then ' + c('unavailable') + ' and there is no agreement to read.',
    ],
  },
};
