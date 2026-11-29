/** Recipes, the decision table and troubleshooting for the policy mechanisms page. */
export function policyGuideSections({ terminal, table, paragraph }) {
  const c = text => `<code>${text}</code>`;
  const DENIED = 'Denied by policy.';
  return [
    ['choose', 'Choosing a mechanism', paragraph('Start from what you want to happen, then pick the row.') +
      table(['I want to...', 'Use', 'Why'], [
        ['Hide a whole tool from an agent', 'Profile ' + c('tools') + ' globs', 'The tool is not listed at all.'],
        ['Allow only a few verbs', c('allow_subcommands') + ' or ' + c('allow_subcommand_paths'), 'Anything new is denied by default.'],
        ['Block a few verbs', c('deny_subcommands') + ' or ' + c('deny_subcommand_paths'), 'Good for an open tool with a few dangerous verbs.'],
        ['Block a flag', c('deny_args'), 'Exact and simple.'],
        ['Block a pattern', c('deny_args_regex') + ' or ' + c('deny_argv_regex'), 'Matches a shape, or a word anywhere in the call.'],
        ['Force a flag on every call', c('require_args') + ' or ' + c('require_any_of'), 'The call is denied when it is missing.'],
        ['Keep kubectl in one namespace', c('require_args') + ': ' + c('--namespace=<name>'), 'Namespace confinement checks the whole call.'],
        ['Let a person decide each time', c('approval_subcommands') + ' or ' + c('approval_subcommand_paths'), 'A swipe on the phone page approves one call.'],
        ['Need a hardware key to approve', c('server.consent') + ' with ' + c('require_strong: true'), 'WebAuthn consent in the browser.'],
        ['Stop an agent that keeps probing', c('server.breaker'), 'Forces strong approval after many denials.'],
        ['Try a rule without risk', c('server.shadow'), 'Observes only. It never changes a decision.'],
        ['Change a rule right now', 'A policy override', 'No restart. Test it with the dry-run first.'],
        ['Limit runtime MCP upstream hosts', c('server.mcp_upstream_allowlist'), 'Deny by default.'],
        ['See every allowed call', c('audit: true'), 'Allowed calls are logged too.'],
      ])],
    ['recipes', 'Recipes', paragraph('Five complete setups. Each one is copy and paste, then adapt the names.') +
      '<h3>Recipe 1: read-only gh, with approval for pr merge</h3>' +
      paragraph('The agent can look at pull requests and issues. A person must approve each merge. The merge path is in the allow list too, because approval is the last step and a call that is not allowed never gets that far.') +
      terminal('splicedock.yaml', 'tools:\n  - type: cli_passthrough\n    name: gh\n    description: GitHub CLI\n    command: gh\n\npolicy_defaults:\n  gh:\n    cli:\n      allow_subcommand_paths:\n        - [pr, list]\n        - [pr, view]\n        - [pr, diff]\n        - [pr, checks]\n        - [issue, list]\n        - [issue, view]\n        - [repo, view]\n        - [pr, merge]\n      approval_subcommand_paths:\n        - [pr, merge]\n      audit: true\nprofiles:\n  agent:\n    tools: ["gh__*"]') +
      paragraph('Test it. ' + c('{"args": ["pr","list"]}') + ' runs. ' + c('{"args": ["pr","close","12"]}') + ' returns ' + c(DENIED + 'allow_subcommand_paths') + '. ' + c('{"args": ["pr","merge","12"]}') + ' returns ' + c('Approval required: ...') + '. Approve it, call ' + c('approvals__wait') + ', then send the same merge call again.') +
      '<h3>Recipe 2: kubectl in one namespace</h3>' +
      paragraph('The agent may read, but only in ' + c('dev') + '.') +
      terminal('splicedock.yaml', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl for dev only\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get, describe, logs]\n      require_args: ["--namespace=dev"]\n      deny_args_regex:\n        - "^--(token|as)(=|$)"') +
      paragraph('Test it. ' + c('{"args": ["get","pods","-n","dev"]}') + ' runs. ' + c('{"args": ["get","pods","-A"]}') + ' and ' + c('{"args": ["get","pods","-n","prod"]}') + ' are denied. A bare ' + c('--namespace') + ' in the policy fails the load, so write ' + c('--namespace=dev') + '.') +
      '<h3>Recipe 3: stop dangerous writes with deny_argv_regex</h3>' +
      paragraph(c('gh api') + ' is already refused by a built-in rule, so use this pattern on a tool where it is not. Here a shell-style tool may not touch a delete verb or a force flag anywhere in the call.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      deny_argv_regex:\n        - "\\\\b(delete|destroy)\\\\b"\n        - "(^| )--force( |$)"') +
      paragraph('Test it with the dry-run: ' + c('POST /api/v1/policies/<tool>/dry-run') + ' and ' + c('{"argv": ["rm","--force","x"]}') + '. The answer names the rule ' + c('deny_argv_regex') + '.') +
      '<h3>Recipe 4: phone approval for terraform apply</h3>' +
      paragraph('Planning is free. Applying needs a person. Set ' + c('require_strong: true') + ' on its policy entry if a swipe is not enough.') +
      terminal('splicedock.yaml', 'server:\n  cli_whitelist: [terraform]\ntools:\n  - type: cli_passthrough\n    name: terraform\n    description: Terraform with approval for apply\n    command: terraform\n\npolicy_defaults:\n  terraform:\n    cli:\n      allow_subcommands: [init, validate, plan, apply]\n      approval_subcommands: [apply]\n      audit: true') +
      paragraph('Test it. ' + c('{"args": ["plan"]}') + ' runs. ' + c('{"args": ["apply"]}') + ' returns ' + c('Approval required: ...') + ' and a push message reaches the phone. Swipe to approve on ' + c('/admin/swipe') + ', call ' + c('approvals__wait') + ', then repeat the same ' + c('apply') + ' call.') +
      '<h3>Recipe 5: roll out gradually with shadow mode, then enforce</h3>' +
      paragraph('Go in small steps. Turn on the observers first, look at what they say, then enforce.') +
      '<ol>' +
      '<li>Turn on the breaker in ' + c('observe') + ' mode and the shadow observer.</li>' +
      '<li>Turn on ' + c('audit: true') + ' for the tools you care about.</li>' +
      '<li>Test each new rule with the dry-run before you save it.</li>' +
      '<li>After a week, read the log and the audit page. Fix rules that deny normal work.</li>' +
      '<li>Switch ' + c('breaker.mode') + ' and ' + c('token_policy.inactivity_mode') + ' to ' + c('enforce') + '.</li>' +
      '</ol>' +
      terminal('server YAML', 'server:\n  breaker:\n    mode: observe\n  shadow:\n    enabled: true\n    sample_rate: 0.5\n  token_policy:\n    inactivity_mode: observe')],
    ['troubleshooting', 'Troubleshooting and FAQ', paragraph('Start with the text the agent got. It tells you which kind of problem this is.') +
      table(['The agent sees', 'It means', 'What to do'], [
        [c(DENIED + '<rule>'), 'A policy rule denied the call. The name after the dot is the rule.', 'Run the same argv in the dry-run to read the full message.'],
        [c('Approval required: ...'), 'A person must approve, then the agent retries.', 'Approve on ' + c('/admin/swipe') + ' or ' + c('/admin/approvals') + '. Retry the SAME argv.'],
        [c(DENIED + 'approval_requires_profile_token'), 'The call needs approval but has no profile token.', 'Connect with a profile token.'],
        [c('broker_required'), 'A ' + c('gh api') + ' call. It is never run through a gh tool.', 'Use a normal gh command instead.'],
        [c('credential_print_denied:<id>'), 'The call would print a credential.', 'Do not print the token. Use the tool as it is.'],
        [c(DENIED + 'unknown_subcommand'), 'The first word is not a known command.', 'Check the spelling with the help tool.'],
        [c('breaker_unavailable'), 'The breaker could not read its state in enforce mode.', 'Check the gateway storage and logs.'],
        [c('401 profile_token_required'), 'No bearer token was sent.', 'Add the profile token to the MCP client.'],
      ]) +
      '<h3>Why was my call denied?</h3>' +
      '<ol>' +
      '<li>Read the rule name after ' + c(DENIED) + '.</li>' +
      '<li>Look it up in the order of checks above. An earlier rule hides a later one.</li>' +
      '<li>Run ' + c('POST /api/v1/policies/<tool>/dry-run') + ' with the same argv. The answer holds the rule and the full message.</li>' +
      '<li>Check for an override. An override replaces the file policy for that tool whole. Use ' + c('?profile=<name>') + ' on the dry-run to test a profile.</li>' +
      '</ol>' +
      '<h3>How do I read the audit log?</h3>' +
      paragraph('Denials are always logged. Allowed calls are logged only when ' + c('audit: true') + ' is set. The gateway log has a line ' + c('cli_passthrough audit accept') + ' for each allowed call, with the argument count and no values. The admin audit page can be filtered by decision: ' + c('allow') + ', ' + c('deny') + ' or ' + c('approval') + '. Each row shows the rule.') +
      '<h3>Why does the approved call still fail?</h3>' +
      '<ul>' +
      '<li>The retry used a different argument array, cwd or token. Send the exact same call.</li>' +
      '<li>The approval is used up. It works once.</li>' +
      '<li>The approval expired. Ask for a new one.</li>' +
      '<li>A deny rule also matches. Deny always beats approval.</li>' +
      '</ul>' +
      '<h3>Why is a tool missing from the list?</h3>' +
      paragraph('The profile of the token does not list it. Check the ' + c('tools') + ' globs of that profile.') +
      '<h3>Can I allow gh api?</h3>' +
      paragraph('No. It is refused as ' + c('broker_required') + ' and as a hard deny. Use specific gh commands instead.')],
  ];
}
