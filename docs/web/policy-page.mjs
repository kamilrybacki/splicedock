/** Sections of the "Every policy mechanism" page. Helpers come from pages.mjs to avoid a circular import. */
import { HOWTO, howto } from './policy-howto.mjs';
import { policyGuideSections } from './policy-recipes.mjs';
export function policyMechanismsSections({ terminal, table, paragraph }) {
  const c = text => `<code>${text}</code>`;
  const sections = [
    ['overview', 'All mechanisms at a glance', paragraph('Policy is applied in several places. Most of it works on CLI passthrough tools, because Splicedock can read their argument array before it starts a process. Other tool types are covered by the profile tool globs, the MCP upstream allowlist and the argument rules in the ' + c('args') + ' part of a policy entry. Policy entries live in ' + c('policy_defaults.<tool>') + ' or ' + c('profiles.<profile>.policy.<tool>') + ', and a profile entry replaces the default whole.') +
      table(['Mechanism', 'Matches on', 'Applies to', 'Configured in', 'Result'], [
        ['Profile ' + c('tools') + ' globs', 'Tool name', 'All tools', 'Profile YAML', 'Tool is hidden'],
        [c('server.cli_whitelist'), 'Executable', 'CLI', 'Server YAML', 'Deny'],
        [c('max_args'), 'Argument count', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny'],
        [c('deny_args'), 'Substring of one argument', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny'],
        [c('deny_args_regex'), 'Regex on one argument', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny'],
        [c('deny_argv_regex'), 'Regex on the joined arguments', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny'],
        [c('deny_subcommands') + ', ' + c('deny_subcommand_paths'), 'Subcommand or path', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny'],
        [c('allow_subcommands') + ', ' + c('allow_subcommand_paths'), 'Subcommand or path', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny if not listed'],
        [c('require_args') + ', ' + c('require_any_of'), 'Required arguments', 'CLI', c('policy_defaults.<tool>.cli'), 'Deny if missing'],
        [c('approval_subcommands') + ', ' + c('approval_subcommand_paths'), 'Subcommand or path', 'CLI', c('policy_defaults.<tool>.cli'), 'Approval'],
        [c('args.rules'), 'JSON arguments of a call', 'Any tool type', c('policy_defaults.<tool>.args') + ' or the profile equivalent', 'Deny or approval'],
        ['Namespace confinement', 'Namespace arguments', 'kubectl', 'The ' + c('require_*') + ' keys', 'Deny'],
        ['Built-in hard denies', 'Fixed paths such as ' + c('gh api'), 'gh', 'Built in', 'Deny'],
        ['Credential-print denies', 'Calls that print a credential', 'gh', 'Built in', 'Deny'],
        ['Unknown subcommand check', 'First subcommand', 'CLI with a command table', c('known_subcommands'), 'Deny'],
        ['Strong approval', 'Tool or path', 'Any tool type', c('require_strong: true') + ', ' + c('server.consent') + ', built-in paths', 'Stronger approval'],
        ['Circuit breaker', 'Rate of denials', 'CLI', c('server.breaker'), 'Strong approval forced'],
        ['Fixed template', 'Template and parameters', c('cli') + ' tools', 'Tool YAML', 'Fixed command only'],
        ['Profile token requirement', 'Bearer token', 'All MCP calls', c('server.require_profile_token'), 'Deny'],
        ['Token lifetime', 'Token age and last use', 'Profile tokens', c('server.token_policy'), 'Expire or revoke'],
        ['Shadow observer', 'Feature summary of a decision', 'CLI', c('server.shadow'), 'Log only'],
        ['Learned grants', 'Shape of an approved call', 'kubectl', 'Environment variables', 'Skips a human'],
        ['MCP upstream allowlist', 'Host name', 'Runtime MCP upstreams', c('server.mcp_upstream_allowlist'), 'Deny'],
        ['Policy overrides', 'Whole policy entry (cli, args, require_strong)', 'Any tool type', 'Admin API and WebUI', 'Replaces the file policy for that tool'],
      ])],
    ['order', 'Evaluation order', paragraph('A CLI call goes through these steps in this order. The first step that refuses the call ends it. Approval is always last, so a deny rule always beats an approval rule.') +
      '<ol>' +
      '<li>The profile must list the tool. Otherwise it is not visible.</li>' +
      '<li>The executable must be in ' + c('server.cli_whitelist') + '.</li>' +
      '<li>The argument array is made canonical. The help call accepts command words only.</li>' +
      '<li>Credential-print denies. They run before any policy and no approval can override them.</li>' +
      '<li>Brokered paths (' + c('gh api') + ' gives ' + c('broker_required') + ') and strong-approval paths such as ' + c('gh repo delete') + '.</li>' +
      '<li>The policy is compiled. Invalid regexes and contradictory rules fail here.</li>' +
      '<li>The circuit breaker may mark the call as needing strong approval.</li>' +
      '<li>The policy runs in this order: ' + c('max_args') + ', ' + c('deny_args') + ', ' + c('deny_args_regex') + ', ' + c('deny_argv_regex') + ', unknown subcommand check, built-in hard denies, ' + c('deny_subcommands') + ', ' + c('deny_subcommand_paths') + ', ' + c('allow_subcommands') + ', ' + c('allow_subcommand_paths') + ', namespace confinement, ' + c('require_args') + ', ' + c('require_any_of') + ', then approval.</li>' +
      '<li>A strong-approval path that the policy did not route to approval is denied.</li>' +
      '<li>If the breaker forced approval and the policy allowed the call, a strong approval is demanded.</li>' +
      '<li>Every denial is logged. Allowed calls are logged when ' + c('audit: true') + ' is set.</li>' +
      '</ol>' + paragraph('If the flag layout of a call is ambiguous, the call is refused with ' + c('ambiguous_argv') + '. Declare the flags with ' + c('value_flags') + ' and ' + c('boolean_flags') + ' to remove the ambiguity.')],
    ['profile', 'Profile tool globs', paragraph('A profile lists the tools its token can see, as exact names or globs. This limits visibility only. It does not look at arguments. It applies to every tool type.') +
      terminal('profile YAML', 'profiles:\n  reader:\n    tools: ["gh__*", "kubectl__help"]')],
    ['whitelist', 'Executable whitelist', paragraph('The command of a CLI tool must match an entry in ' + c('server.cli_whitelist') + '. A call that fails this check is refused before any policy runs.') +
      terminal('server YAML', 'server:\n  cli_whitelist: [kubectl, gh]')],
    ['limits-args', 'Argument count and substrings', paragraph(c('max_args') + ' caps the number of arguments (1 to 10000, default 256). ' + c('deny_args') + ' denies a call when any single argument contains one of the listed strings. The match is a plain substring test on one argument.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      max_args: 64\n      deny_args: ["--token", "--insecure-skip-tls-verify"]')],
    ['regex', 'Regex rules', paragraph(c('deny_args_regex') + ' tests each argument on its own. ' + c('deny_argv_regex') + ' tests all arguments joined with single spaces. A match denies the call.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      deny_args_regex:\n        - "^--(token|as)(=|$)"\n      deny_argv_regex:\n        - "\\\\bsecrets?\\\\b"') +
      paragraph('Rules of use:') +
      '<ul>' +
      '<li>Regex rules only deny. They never allow or request approval.</li>' +
      '<li>They apply to CLI passthrough tools only. Splicedock does not regex-check the JSON arguments of MCP or HTTP tools.</li>' +
      '<li>Patterns use JavaScript ' + c('RegExp') + ' syntax with no flags. They are not anchored, so add ' + c('^') + ' and ' + c('$') + ' when you need that.</li>' +
      '<li>' + c('deny_args') + ', ' + c('deny_args_regex') + ' and ' + c('deny_argv_regex') + ' see the argument array exactly as it was sent, even with ' + c('known_subcommands: enforce') + '. An alias such as ' + c('gh ext uninstall') + ' is not rewritten to ' + c('extension remove') + ' for them. Only the subcommand rules and the unknown subcommand check use canonical names. Write a pattern for every spelling you want to block, or use a subcommand path rule.</li>' +
      '<li>' + c('deny_argv_regex') + ' cannot tell a space between two arguments from a space inside one argument.</li>' +
      '<li>An invalid pattern is rejected when the config loads or an override is saved. Limits: 200 patterns for ' + c('deny_args_regex') + ' and 50 for ' + c('deny_argv_regex') + '.</li>' +
      '<li>Avoid nested quantifiers such as ' + c('(a+)+') + '. A pattern that backtracks badly can stall the gateway.</li>' +
      '<li>The deny message shows a redacted preview of the matching text.</li>' +
      '</ul>'],
    ['subcommands', 'Deny and allow subcommands', paragraph('A subcommand rule matches the first command word. A path rule matches a sequence of command words. Deny rules win over allow rules. You cannot set both an allow list and a deny list of the same kind. With an allow list, anything not listed is denied.') +
      terminal('deny list', 'policy_defaults:\n  kubectl:\n    cli:\n      deny_subcommands: [delete, exec]\n      deny_subcommand_paths:\n        - [rollout, undo]') +
      terminal('allow list', 'policy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get, describe, logs]\n      # or, for finer control:\n      # allow_subcommand_paths:\n      #   - [rollout, status]\n      #   - [get]')],
    ['require', 'Required arguments', paragraph(c('require_args') + ' lists arguments that must all be present. ' + c('require_any_of') + ' is a list of groups. Every group needs at least one match, so put alternatives inside one group. An entry for a flag that takes a value must be written as ' + c('--flag=value') + '. A bare flag name is rejected when the policy is compiled.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get]\n      require_any_of:\n        - ["--namespace=dev", "--namespace=staging"]') +
      paragraph('This allows ' + c('get pods --namespace=dev') + ' and ' + c('get pods -n staging') + '. It refuses other namespaces, ' + c('-A') + ' and calls with no namespace.')],
    ['namespace', 'Namespace confinement (kubectl)', paragraph('For kubectl, a ' + c('--namespace=name') + ' entry in ' + c('require_args') + ' or ' + c('require_any_of') + ' also works as a boundary. The call must name a namespace in the set you wrote. The example in the previous section shows it.')],
    ['approval-rules', 'Approval rules', paragraph(c('approval_subcommands') + ' and ' + c('approval_subcommand_paths') + ' send a match to a person instead of running it. Approval is the last step, so every deny and require rule still applies first. Without an approval hook, a match is denied. The caller needs an authenticated profile token. See <a href="policies.html#approval">Request and consume approval</a>.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      approval_subcommands: [apply]\n      approval_subcommand_paths:\n        - [rollout, restart]')],
    ['strong', 'Strong approval', paragraph('A strong approval needs a WebAuthn confirmation. A policy entry with ' + c('require_strong: true') + ' always needs it, for both CLI and argument approvals. Some built-in paths need it, for example ' + c('gh repo delete') + '. The circuit breaker can also force it.') +
      terminal('policy_defaults', 'policy_defaults:\n  gh:\n    require_strong: true')],
    ['builtin', 'Built-in denies', paragraph('Some rules are built into the tool profile and cannot be turned off. ' + c('gh api') + ' is never allowed, even if you list it in ' + c('allow_subcommands') + '. Credential-print denies refuse calls that would print a credential. They run before your policy, and approval cannot override them. The deny rule ends with ' + c('credential_print_denied:id') + '.')],
    ['flags', 'Flag declarations', paragraph('Policy has to know which flags take a value to find the real subcommand. When two readings of a call disagree, it is refused as ' + c('ambiguous_argv') + '. List the flags of your tool to remove the doubt.') +
      terminal('policy_defaults', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl\n    command: kubectl\n    value_flags: ["--output-dir"]\n    boolean_flags: ["--dry"]')],
    ['known', 'Unknown subcommands', paragraph('For tools with a known command table, a first subcommand that is not in the table is refused as ' + c('unknown_subcommand') + '. Set ' + c('known_subcommands') + ' to ' + c('off') + ' only for a tool you cannot describe this way.') +
      terminal('tool YAML', 'known_subcommands: enforce')],
    ['audit', 'Audit', paragraph('Denials are always logged. Set ' + c('audit') + ' to log allowed calls too.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      audit: true')],
    ['breaker', 'Circuit breaker', paragraph('The breaker counts denials per scope in a time window. When the count reaches ' + c('deny_threshold') + ' inside ' + c('window_seconds') + ', it opens. While it is open, a call that policy would allow needs strong approval. In ' + c('observe') + ' mode (the default) it only records what it would have done. Commands in ' + c('read_allowlist') + ' are exempt. If its storage fails in ' + c('enforce') + ' mode, calls are refused.') +
      terminal('server YAML', 'server:\n  breaker:\n    enabled: true\n    mode: enforce\n    window_seconds: 60\n    deny_threshold: 10\n    cooldown_seconds: 1800\n    half_open_probes: 3\n    scopes: [global]\n    read_allowlist:\n      - tool: kubectl\n        argv: [get, pods]') +
      paragraph('How it closes again:') +
      '<ol>' +
      '<li>Open. The breaker stays open for ' + c('cooldown_seconds') + '. The cooldown is not extended by further denials.</li>' +
      '<li>Half open. After the cooldown, the next call moves it to half open. It still forces strong approval. Any denial in this state opens it again and the cooldown restarts.</li>' +
      '<li>Closed. It closes when at least ' + c('window_seconds') + ' have passed in half open and ' + c('half_open_probes') + ' different strong approvals have been used. Each probe must be a WebAuthn approval for a CLI call by an authenticated token. Calls that are not approved do not count.</li>' +
      '<li>An operator can also open or close a scope by hand from the admin side. Every transition is written to an audit table.</li>' +
      '</ol>' + paragraph(c('scopes') + ' takes ' + c('global') + ', ' + c('profile:name') + ' or ' + c('token') + '. The breaker keeps no argument values.')],
    ['grants', 'Learned grants', paragraph('An approval can be learned and repeated without a person, within strict limits. It is off by default. See <a href="grants.html">Learned grants</a>.') +
      terminal('environment', 'SPLICEDOCK_GRANTS=1\nSPLICEDOCK_GRANT_NAMESPACES=staging')],
    ['upstreams', 'MCP upstream allowlist', paragraph('MCP upstreams created at runtime may only point at hosts on this list. An entry is an exact host name or ' + c('*.suffix') + ', which matches subdomains but not the bare domain. Upstreams written in YAML are not checked.') +
      terminal('server YAML', 'server:\n  mcp_upstream_allowlist:\n    - mcp.example.com\n    - "*.internal.example.com"')],
    ['overrides', 'Policy overrides', paragraph('An operator can replace the policy of a CLI tool at runtime, for all profiles or for one. The override is stored in the database. It replaces the file policy completely and is not merged with it. A profile override beats an all-profiles override, which beats the file policy. Invalid regexes and contradictory rules are rejected when it is saved.') +
      terminal('admin API', 'PUT    /api/v1/policies/kubectl?profile=reader\nDELETE /api/v1/policies/kubectl?profile=reader\nPOST   /api/v1/policies/kubectl/dry-run') +
      paragraph('The dry-run call tests an argument array against the current or a draft policy without running anything. The tool page in the WebUI offers the same. The PUT body is {"policy": {"cli": ..., "args": ..., "require_strong": ...}}. An override replaces the file entry whole. The dry-run covers the CLI part only.')],
    ['profile-token', 'Profile token requirement', paragraph(c('server.require_profile_token') + ' is ' + c('true') + ' by default. A call to the MCP endpoint then needs a valid profile token as a bearer token, and the ' + c('?profile=') + ' query is ignored. Approval also needs an authenticated token. Setting it to ' + c('false') + ' brings back the old unauthenticated ' + c('?profile=') + ' selection. Splicedock logs a warning at start when it is off.') +
      terminal('server YAML', 'server:\n  require_profile_token: true')],
    ['token-policy', 'Token lifetime and inactivity', paragraph(c('server.token_policy') + ' sets how long profile tokens live. A new token gets ' + c('default_ttl_seconds') + ' and an admin cannot ask for more than ' + c('max_ttl_seconds') + '. Both are at most 30 days (2592000 seconds), and the default may not exceed the maximum. A background sweep, every ' + c('sweep_interval_seconds') + ', looks for tokens not used for ' + c('inactivity_days') + ' days. In ' + c('observe') + ' mode (the default) it only counts them. In ' + c('enforce') + ' mode it revokes them. ' + c('touch_interval_seconds') + ' limits how often the last-used time is written.') +
      terminal('server YAML', 'server:\n  token_policy:\n    max_ttl_seconds: 2592000\n    default_ttl_seconds: 604800\n    inactivity_days: 30\n    inactivity_mode: enforce\n    touch_interval_seconds: 60\n    sweep_interval_seconds: 3600')],
    ['shadow', 'Shadow observer', paragraph(c('server.shadow') + ' is off by default. When on, it passes a small feature summary of each CLI decision to an observer model and logs whether the model would have agreed. It never changes a decision and nothing waits for it. It sees tool and profile names, the argument count and a read, write or other class of the first word. It does not see argument values. A full queue drops new items, and a slow model is cut off after ' + c('timeout_ms') + '. Rows older than ' + c('retention_days') + ' are deleted. Set ' + c('SPLICEDOCK_SHADOW=off') + ' in the environment to stop it at once, whatever the YAML says.') +
      paragraph('The model is a self-hosted HTTP service named by ' + c('endpoint') + '. Splicedock POSTs ' + c('{"features": {...}}') + ' to it, with no credentials and no redirects, and expects ' + c('{"label": "allow" | "escalate", "confidence": 0..1}') + ' back, at most 4 KiB. Without an endpoint every observation is logged as ' + c('unavailable') + ' and ' + c('splicedock_shadow_agreement_total') + ' stays empty. A config reload picks up a new or removed endpoint.') +
      terminal('server YAML', 'server:\n  shadow:\n    enabled: true\n    sample_rate: 0.5\n    queue_max: 1000\n    timeout_ms: 300\n    retention_days: 30\n    endpoint: http://shadow-model.internal:9000/predict')],
    ['fixed-cli', 'Fixed-template cli tools', paragraph('A tool of type ' + c('cli') + ' is not a passthrough. It runs one command with a fixed argument template, and the caller only fills the named parameters. There are no argument rules for it: the template is the control. The command must be in ' + c('server.cli_whitelist') + ' and must be a bare executable name. The process starts with no shell, a reduced environment (only ' + c('PATH') + ', ' + c('HOME') + ' and the variables listed in ' + c('env') + '), a timeout and a 10 MiB output cap per stream. A parameter value replaces its ' + c('{name}') + ' placeholder as one single argument, so it cannot add flags by containing spaces. It can still start with a dash, so do not use a parameter as the only content of an argument when that matters.') +
      terminal('tool YAML', 'tools:\n  - type: cli\n    namespace: demo\n    name: version\n    description: Read the Node.js version\n    command: node\n    args: ["--version"]') +
      paragraph('Need caller-chosen arguments with rules? Use ' + c('cli_passthrough') + ' with a policy.')],
    ['limits', 'Limits to remember', '<ul>' +
      '<li>Only CLI passthrough tools have argument rules. Splicedock does not inspect the JSON arguments of MCP or HTTP tools.</li>' +
      '<li>Regex rules deny only, and they are CLI only.</li>' +
      '<li>Deny always beats approval. Approval is always the last step.</li>' +
      '<li>Profile globs limit visibility, not arguments.</li>' +
      '<li>An override replaces the file policy. Copy the rules you want to keep.</li>' +
      '<li>The shadow observer never changes a decision.</li>' +
      '<li>An allow list is a safer base than a deny list.</li>' +
      '</ul>'],
  ];
  const withHowto = sections.map(([id, title, html]) =>
    [id, title, HOWTO[id] ? html + howto(HOWTO[id], { terminal }) : html]);
  const guide = policyGuideSections({ terminal, table, paragraph });
  const limitsAt = withHowto.findIndex(([id]) => id === 'limits');
  return [...withHowto.slice(0, limitsAt), ...guide, ...withHowto.slice(limitsAt)];
}
