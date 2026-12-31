/** Recipes, the decision table and troubleshooting for the policy mechanisms page. */
export function policyGuideSections({ terminal, table, paragraph }) {
  const c = text => `<code>${text.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</code>`;
  const DENIED = 'Denied by policy.';
  return [
    ['choose', 'Choosing a mechanism', paragraph('Start from what you want to happen, then pick the row.') +
      table(['I want to...', 'Use', 'Why'], [
        ['Hide a whole tool from an agent', 'Profile ' + c('tools') + ' globs', 'The tool is not listed at all.'],
        ['Allow only a few verbs', c('allow_subcommands') + ' or ' + c('allow_subcommand_paths'), 'Anything new is denied by default.'],
        ['Block a few verbs', c('deny_subcommands') + ' or ' + c('deny_subcommand_paths'), 'Good for an open tool with a few dangerous verbs.'],
        ['Block a flag', c('deny_args'), 'Simple. It matches any argument that contains the text.'],
        ['Block a pattern', c('deny_args_regex') + ' or ' + c('deny_argv_regex'), 'Matches a shape, or a word anywhere in the call.'],
        ['Force a flag on every call', c('require_args') + ' or ' + c('require_any_of'), 'The call is denied when it is missing.'],
        ['Keep kubectl in one namespace', c('require_args') + ': ' + c('--namespace=<name>'), 'Namespace confinement checks the whole call. Resources without a namespace, such as nodes, are not limited.'],
        ['Let a person decide each time', c('approval_subcommands') + ' or ' + c('approval_subcommand_paths'), 'Pressing Approve on the approvals page approves one call.'],
        ['Need a hardware key to approve', c('server.consent') + ' with ' + c('require_strong: true'), 'WebAuthn consent in the browser.'],
        ['Slow down an agent that keeps probing', c('server.breaker'), 'In ' + c('enforce') + ' mode, forces strong approval for CLI passthrough calls after many denials.'],
        ['Change a rule right now', 'A policy override', 'No restart. Test it with the dry-run first.'],
        ['Limit runtime MCP upstream hosts', c('server.mcp_upstream_allowlist'), 'Deny by default.'],
        ['See every allowed CLI passthrough call', c('audit: true'), 'Allowed calls of other tool types are always in the audit log.'],
      ])],
    ['recipes', 'Recipes', paragraph('Five starting points. Add what an example does not show: your ' + c('server.consent') + ' settings (or ' + c('enabled: false') + '), the command in ' + c('server.cli_whitelist') + ' and a profile that lists the tool. Then adapt the names.') +
      '<h3>Recipe 1: read-only gh, with approval for pr merge</h3>' +
      paragraph('The agent can look at pull requests and issues. A person must approve each merge. The merge path is in the allow list too, because approval is the last step and a call that is not allowed never gets that far.') +
      terminal('splicedock.yaml', 'tools:\n  - type: cli_passthrough\n    name: gh\n    description: GitHub CLI\n    command: gh\n\npolicy_defaults:\n  gh:\n    cli:\n      allow_subcommand_paths:\n        - [pr, list]\n        - [pr, view]\n        - [pr, diff]\n        - [pr, checks]\n        - [issue, list]\n        - [issue, view]\n        - [repo, view]\n        - [pr, merge]\n      approval_subcommand_paths:\n        - [pr, merge]\n      audit: true\nprofiles:\n  agent:\n    tools: ["gh__*"]') +
      paragraph('Test it. ' + c('{"args": ["pr","list"]}') + ' runs. ' + c('{"args": ["pr","close","12"]}') + ' returns ' + c(DENIED + 'allow_subcommand_paths') + '. ' + c('{"args": ["pr","merge","12"]}') + ' returns ' + c('Approval required: ...') + '. Approve it, call ' + c('approvals__wait') + ', then send the same merge call again.') +
      '<h3>Recipe 2: kubectl in one namespace</h3>' +
      paragraph('The agent may read resources that have a namespace only in ' + c('dev') + '. Resources without one, such as nodes, are not limited.') +
      terminal('splicedock.yaml', 'tools:\n  - type: cli_passthrough\n    name: kubectl\n    description: kubectl for dev only\n    command: kubectl\n\npolicy_defaults:\n  kubectl:\n    cli:\n      allow_subcommands: [get, describe, logs]\n      require_args: ["--namespace=dev"]\n      deny_args_regex:\n        - "^--(token|as)(=|$)"') +
      paragraph('Test it. ' + c('{"args": ["get","pods","-n","dev"]}') + ' runs. ' + c('{"args": ["get","pods","-A"]}') + ' and ' + c('{"args": ["get","pods","-n","prod"]}') + ' are denied. A bare ' + c('--namespace') + ' in the policy fails the load, so write ' + c('--namespace=dev') + '.') +
      '<h3>Recipe 3: stop dangerous writes with deny_argv_regex</h3>' +
      paragraph(c('gh api') + ' is already refused by a built-in rule, so use this pattern on a tool where it is not. Here ' + c('kubectl') + ' may not have a delete verb or a force flag anywhere in the call.') +
      terminal('policy_defaults', 'policy_defaults:\n  kubectl:\n    cli:\n      deny_argv_regex:\n        - "\\\\b(delete|destroy)\\\\b"\n        - "(^| )--force(=| |$)"') +
      paragraph('Test it with the dry-run: ' + c('POST /api/v1/policies/<tool>/dry-run') + ' and ' + c('{"argv": ["rm","--force","x"]}') + '. The answer names the rule ' + c('deny_argv_regex') + '.') +
      '<h3>Recipe 4: phone approval for terraform apply</h3>' +
      paragraph('Planning is free. Applying needs a person. Set ' + c('require_strong: true') + ' on its policy entry if pressing Approve is not enough.') +
      terminal('splicedock.yaml', 'server:\n  cli_whitelist: [terraform]\ntools:\n  - type: cli_passthrough\n    name: terraform\n    description: Terraform with approval for apply\n    command: terraform\n\npolicy_defaults:\n  terraform:\n    cli:\n      allow_subcommands: [init, validate, plan, apply]\n      approval_subcommands: [apply]\n      audit: true') +
      paragraph('Test it. ' + c('{"args": ["plan"]}') + ' runs. ' + c('{"args": ["apply"]}') + ' returns ' + c('Approval required: ...') + ' and a push message reaches each phone with <a href="webui.html#phone">notifications enabled</a>. Press Approve on ' + c('/admin/approvals') + ', call ' + c('approvals__wait') + ', then repeat the same ' + c('apply') + ' call.') +
      '<h3>Recipe 5: roll out gradually in observe mode, then enforce</h3>' +
      paragraph('Go in small steps. Look at what the observers say first, then enforce.') +
      '<ol>' +
      '<li>Leave the breaker and the token inactivity sweep in ' + c('observe') + ' mode, the default.</li>' +
      '<li>Turn on ' + c('audit: true') + ' for the tools you care about.</li>' +
      '<li>Test each new rule with the dry-run before you save it.</li>' +
      '<li>After a week, read the audit page and ' + c('/metrics') + '. The audit log keeps the latest 2000 entries. Fix rules that deny normal work.</li>' +
      '<li>Switch ' + c('breaker.mode') + ' and ' + c('token_policy.inactivity_mode') + ' to ' + c('enforce') + '.</li>' +
      '</ol>' +
      terminal('server YAML', 'server:\n  breaker:\n    mode: observe\n  token_policy:\n    inactivity_mode: observe')],
    ['troubleshooting', 'Troubleshooting and FAQ', paragraph('Start with the text the agent got. It tells you which kind of problem this is.') +
      table(['The agent sees', 'It means', 'What to do'], [
        [c(DENIED + '<rule>'), 'A policy rule denied the call. The name after the dot is the rule.', 'For a ' + c('cli') + ' rule, run the same argv in the dry-run to read the full message. ' + c('args_policy.<rule>') + ' is a rule in the ' + c('args') + ' part.'],
        [c('Approval required: ...'), 'A person must approve, then the agent retries.', 'Approve on ' + c('/admin/approvals') + '. Retry the SAME argv.'],
        [c(DENIED + 'approval_requires_profile_token'), 'The call needs approval but has no profile token.', 'Connect with a profile token.'],
        [c(DENIED + 'outside_text: ...'), 'The call changes something after <a href="guard.html#outside-text">text from outside</a>, and it cannot wait for a person: it has no profile token, or its arguments are too long to show.', 'Connect with a profile token, or send less at once.'],
        [c('broker_required'), 'A ' + c('gh api') + ' call. It is never run through a gh tool.', 'Use a normal gh command instead.'],
        [c('credential_print_denied:<id>'), 'The call would print a credential.', 'Do not print the token. Use the tool as it is.'],
        [c(DENIED + 'unknown_subcommand'), 'The first word is not a known command.', 'Check the spelling with the help tool.'],
        [c('breaker_unavailable'), 'The breaker could not read its state in enforce mode.', 'Check the gateway database. ' + c('/metrics') + ' counts the failures in ' + c('splicedock_breaker_events_total{event="storage_error"}') + '.'],
        [c('401 profile_token_required'), 'No bearer token was sent.', 'Add the profile token to the MCP client.'],
      ]) +
      '<h3>Why was my call denied?</h3>' +
      '<ol>' +
      '<li>Read the rule name after ' + c(DENIED) + '.</li>' +
      '<li>Look it up in the order of checks above. An earlier rule hides a later one.</li>' +
      '<li>For a ' + c('cli') + ' rule, run ' + c('POST /api/v1/policies/<tool>/dry-run') + ' with the same argv. The answer holds the rule and the full message.</li>' +
      '<li>Check for an override. An override replaces the file policy for that tool whole. Use ' + c('?profile=<name>') + ' on the dry-run to test a profile.</li>' +
      '</ol>' +
      '<h3>How do I read the audit log?</h3>' +
      paragraph('The audit log has a row for each denied or held call, and for each allowed call of an ' + c('http') + ', ' + c('mcp_proxy') + ' or ' + c('cli') + ' tool. Allowed CLI passthrough calls, also approved ones, are there only when ' + c('audit: true') + ' is set. The gateway log then also has a line ' + c('cli_passthrough audit accept') + ', with the argument count and no values. The admin audit page can be filtered by decision: ' + c('allow') + ', ' + c('deny') + ' or ' + c('approval') + ' for a held call. A denied or held call shows the rule. What is never in the audit log is listed under <a href="#audit">Audit</a>.') +
      '<h3>Why does the approved call still fail?</h3>' +
      '<ul>' +
      '<li>The retry used a different argument array, cwd or token. Send the exact same call.</li>' +
      '<li>The approval is used up. It works once.</li>' +
      '<li>The approval expired. Ask for a new one.</li>' +
      '<li>A deny rule also matches. Deny always beats approval.</li>' +
      '</ul>' +
      '<h3>Why is a tool missing from the list?</h3>' +
      paragraph('The profile of the token does not list it. Check the ' + c('tools') + ' globs of that profile. An MCP server that the gateway cannot reach, or that has not answered yet, has no tools in the list either.') +
      '<h3>Can I allow gh api?</h3>' +
      paragraph('No. It is refused as ' + c('broker_required') + ' and as a hard deny. Use specific gh commands instead.')],
  ];
}
