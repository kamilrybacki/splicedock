/** Sections of the "Argument policy" page. Helpers come from pages.mjs to avoid a circular import. */
const PAY_TOOL = `tools:
  - type: http
    namespace: pay
    name: send
    description: Send a payment
    method: POST
    url: https://payments.example.internal/v1/payments
    params:
      - { name: amount, in: body, required: true, format: number }
      - { name: recipient, in: body, required: true }
      - { name: note, in: body }
    auth: { type: none }`;

export function argsPolicySections({ terminal, table, paragraph }) {
  return [
    ['idea', 'What it does', paragraph('The <code>args</code> part of an access policy looks at the arguments of a call before the gateway sends it. It works on every tool type. A rule can <strong>deny</strong> the call or hold it until you <strong>approve</strong> it on your phone. Calls that match no rule run as before.') +
      paragraph('Use it so reads run freely and anything that spends money or messages a new person waits for your yes. CLI passthrough tools also have <code>cli</code> rules that read the argument array. They are on <a href="policy-mechanisms.html">Every policy mechanism</a>. This page covers <code>args</code>, which reads the JSON arguments of a call.') +
      paragraph('<strong>Where it lives.</strong> The tool definition under <code>tools:</code> holds only usage and authentication. Access policy goes under <code>policy_defaults.&lt;tool&gt;</code> for every profile, or <code>profiles.&lt;profile&gt;.policy.&lt;tool&gt;</code> for one profile. The key is the <code>name</code> from the tool config, such as <code>send</code> or <code>crm</code>, not the exposed name <code>pay__send</code>. A profile entry replaces the default whole. See <a href="access-policy.html">Access policy</a>. For <code>mcp_proxy</code> the policy covers every tool of that backend, so each rule can carry a <code>tool</code> glob.')],

    ['quickstart', 'Quick start', '<ol><li><strong>Add the policy.</strong> Define the tool under <code>tools:</code> and put the rule under <code>policy_defaults</code>, keyed by the tool name. Here a payment tool needs approval above 100. <code>format: number</code> tells the agent to send a number, and the body then holds a number.</li></ol>' +
      terminal('Gateway configuration', PAY_TOOL + `

policy_defaults:
  send:
    args:
      rules:
        - name: big-payment
          when: { path: amount, gt: 100 }
          action: approval`) +
      '<ol start="2"><li><strong>Restart the gateway.</strong> The policy is compiled at startup. A bad path or regex stops the startup with a message (see Troubleshooting).</li>' +
      '<li><strong>Add <code>pay__send</code> to the profile manifest</strong> as usual.</li>' +
      '<li><strong>The agent calls the tool with the number 50 (<code>amount: 50</code>).</strong> No rule matches, so it runs. An amount sent as text (<code>"50"</code>) always matches a numeric rule and is held. Without <code>format: number</code> the gateway describes the parameter as text, so an agent sends it that way.</li>' +
      '<li><strong>The agent calls it with <code>amount: 500</code>.</strong> The call does not reach the API. The agent gets an error result:</li></ol>' +
      terminal('Result seen by the agent (isError: true)', 'Approval required: {"approval_id":"7b1c…","op_hash":"…","canonical_argv":["{\\"amount\\":500,\\"recipient\\":\\"acme\\"}"],"cwd":"args:v1","level":"weak","expires_at":1767000000000,"retry_hint":"Retry the SAME arguments with the same profile token after operator approval; any change to the arguments needs a new approval"}. Retry the SAME arguments within 600s after approval (approval id: 7b1c…).') +
      paragraph('The agent then waits for you with the approvals tool, up to 120 seconds per call:') +
      terminal('Arguments for approvals__wait', '{"id":"7b1c…","timeout_s":120}') +
      '<ol start="6"><li><strong>You approve on your phone</strong> in the approvals page. The card shows the tool, the rule name and all arguments. Values that look like secrets are hidden.</li>' +
      '<li><strong>The agent retries the exact same call.</strong> It runs. The approval is spent when the request leaves the gateway, so a third call needs a new one.</li></ol>' +
      paragraph('A rule with <code>action: deny</code> never waits. The agent sees this and the call is not sent:') +
      terminal('Result seen by the agent (isError: true)', 'Denied by policy.args_policy.secret')],

    ['rules', 'How rules work', '<ul>' +
      '<li>A policy is a list of <code>rules</code> (1 to 200). Each rule has <code>when</code> and <code>action</code>, and optionally <code>name</code> and <code>tool</code>.</li>' +
      '<li>Rules are checked in order. <strong>Deny wins over approval</strong>, even if the approval rule comes first.</li>' +
      '<li>No match means the call is allowed.</li>' +
      '<li><code>when</code> is one condition or a list. A list is ANDed: every condition must match.</li>' +
      '<li><code>name</code> is the label in errors and logs. Without it the label is the position counted from 0, so <code>#2</code> is the third rule.</li>' +
      '<li><code>tool</code> is a glob on the full tool name, such as <code>mail__send*</code>. It matters for <code>mcp_proxy</code>, where one config covers many upstream tools. Upstream tool names are not known at startup, so a glob that matches nothing is not reported.</li>' +
      '<li>Key order, spacing and Unicode escapes in the JSON do not change the result. The policy reads the parsed values.</li></ul>'],

    ['paths', 'Path syntax', paragraph('A path is dotted keys plus array indexes. It starts from the top of the tool arguments.') + table(['Path', 'Reads', 'Example arguments'], [
      ['<code>amount</code>', 'A top-level key.', '<code>{"amount": 500}</code>'],
      ['<code>payment.amount</code>', 'A nested key.', '<code>{"payment":{"amount":500}}</code>'],
      ['<code>to[0]</code>', 'An array element by index.', '<code>{"to":["a@x.com","b@y.com"]}</code>'],
      ['<code>items[2].price</code>', 'A key inside an array element.', '<code>{"items":[{},{},{"price":9}]}</code>'],
      ['<code>a.b[0].c</code>', 'Any mix of the above.', '<code>{"a":{"b":[{"c":1}]}}</code>'],
    ]) + paragraph('Only keys that the caller sends are read, so a name such as <code>constructor</code> does not resolve by itself. There are no wildcards. To check every element of an array, list each index you accept, or use <code>regex</code> on the array itself, which is tested as JSON text.')],

    ['operators', 'Operator reference', paragraph('A condition is a <code>path</code> plus at least one operator. Several operators in one condition are ANDed too.') + table(['Operator', 'Matches when', 'Value type', 'Missing path', 'Example'], [
      ['<code>equals</code>', 'The value is equal. Strings, numbers and booleans compare by their text, so the string <code>"5"</code> equals the number 5. A number rule also matches a numeric string such as <code>"100.0"</code> or <code>" 0100"</code>. Backends often parse those, so this closes a bypass. Objects and arrays never equal a scalar.', 'string, number, boolean, null', 'No match', '<code>{ path: currency, equals: "EUR" }</code>'],
      ['<code>in</code>', 'The value equals any listed item (same text rule as <code>equals</code>).', 'list of 1 to 1000 scalars', 'No match', '<code>{ path: region, in: [eu, us] }</code>'],
      ['<code>not_in</code>', 'The value equals none of the listed items (same comparison as <code>equals</code>).', 'list of 1 to 1000 scalars', '<strong>Matches</strong>', '<code>{ path: to, not_in: ["a@corp.example"] }</code>'],
      ['<code>regex</code>', 'The value matches (unanchored search). A number, boolean, null, array or object is tested as its JSON text.', 'string up to 500 chars, optional <code>flags</code>', 'No match', '<code>{ path: body, regex: "password", flags: i }</code>'],
      ['<code>gt</code>, <code>gte</code>, <code>lt</code>, <code>lte</code>', 'The number compares as stated. Text or another non-number counts as a match, so the action of the rule applies.', 'finite number', 'No match', '<code>{ path: amount, gt: 100 }</code>'],
      ['<code>exists</code>', '<code>true</code>: the path is present, even if its value is null. <code>false</code>: the path is absent. For an <code>http</code> or <code>cli</code> tool, null counts as absent, except in a <code>json</code> parameter.', 'boolean', '<code>exists: false</code> matches', '<code>{ path: cc, exists: true }</code>'],
    ]) + paragraph('<strong>Fail closed.</strong> A missing path never matches, with two exceptions: <code>not_in</code> and <code>exists: false</code>. So an allowlist written as <code>not_in</code> also catches calls that leave the field out. Numeric operators count a non-number (for example <code>"500"</code> sent as text) as a match, so a number sent as text cannot slip under a limit. An approval rule then holds the call, and a deny rule denies it.') +
      paragraph('<code>flags</code> may use <code>i</code>, <code>m</code>, <code>s</code>, <code>u</code>, each once. Inline <code>(?i)</code> is not supported. Regexes are compiled at startup. As with the CLI regexes, a pattern that backtracks badly can be slow, so keep patterns simple.')],

    ['recipes', 'Recipes', paragraph('Each recipe is a starting point. Add your <code>server.consent</code> settings (or <code>enabled: false</code>) and a profile that lists the tool, change the names and restart the gateway.') + '<h3>1. Spend limit</h3>' +
      paragraph('Payments up to 100 run. Above 100 you approve. Above 10000 the call is denied. Deny wins, so the order does not matter. An amount sent as text is always denied here.') +
      terminal('Gateway configuration', PAY_TOOL + `

policy_defaults:
  send:
    args:
      rules:
        - name: huge-payment
          when: { path: amount, gt: 10000 }
          action: deny
        - name: big-payment
          when: { path: amount, gt: 100 }
          action: approval`) +
      '<h3>2. Recipient allowlist for a mail tool</h3>' +
      paragraph('Mail to known addresses runs. Any other recipient needs approval. <code>not_in</code> also catches a call with no <code>to</code> field.') +
      terminal('Gateway configuration', `tools:
  - type: http
    namespace: mail
    name: send_email
    description: Send an email
    method: POST
    url: https://mail.example.internal/v1/send
    params:
      - { name: to, in: body, required: true }
      - { name: subject, in: body }
      - { name: body, in: body }
    auth: { type: none }

policy_defaults:
  send_email:
    args:
      rules:
        - name: new-recipient
          when: { path: to, not_in: ["alice@corp.example", "bob@corp.example"] }
          action: approval`) +
      '<h3>3. Deny a secret-looking body</h3>' +
      paragraph('Block messages that look like they carry a key or a private block, whatever the recipient. This rule goes in the same <code>args.rules</code> list as recipe 2. A policy entry replaces the whole entry below it, so list both rules together.') +
      terminal('Replace policy_defaults.send_email', `policy_defaults:
  send_email:
    args:
      rules:
        - name: secret-in-body
          when: { path: body, regex: "(api[_-]?key|secret|password|BEGIN [A-Z ]*PRIVATE KEY)", flags: i }
          action: deny
        - name: new-recipient
          when: { path: to, not_in: ["alice@corp.example", "bob@corp.example"] }
          action: approval`) +
      '<h3>4. Reads run freely, writes need approval</h3>' +
      paragraph('An <code>mcp_proxy</code> backend named <code>crm</code> exposes <code>crm__list_contacts</code>, <code>crm__get_contact</code>, <code>crm__create_contact</code> and <code>crm__delete_contact</code>. The profile lists the whole backend with a glob. The policy holds back the writes by tool name. Reads match no rule, so they run.') +
      terminal('Gateway configuration', `tools:
  - type: mcp_proxy
    name: crm
    service_dns: crm.internal
    port: 9100
    transport: streamable_http

policy_defaults:
  crm:
    args:
      rules:
        - name: crm-delete
          tool: "crm__delete_*"
          when: { path: id, exists: true }
          action: deny
        - name: crm-create
          tool: "crm__create_*"
          when: { path: email, exists: true }
          action: approval`) +
      terminal('Profile manifest', 'tools:\n  - "crm__*"\nenable_code_mode: false\npolicy: {}') +
      paragraph('A rule needs a condition, so each write rule tests a field that the write always sends (<code>id</code> or <code>email</code> here). If a write tool does not send that field, the rule does not match and the call runs. Check each write tool, and add one rule per tool you care about.') +
      '<h3>5. Stricter rules for one profile</h3>' +
      paragraph('Give the profile <code>ops</code> a different policy for the payment tool. A profile entry <strong>replaces</strong> the default whole, so repeat every rule that profile should keep. An entry that only sets <code>args</code> also drops the default <code>cli</code> part, which matters only for CLI tools. Add <code>require_strong: true</code> to ask for a hardware-key approval whenever a rule holds the call.') +
      terminal('Gateway configuration', `profiles:
  ops:
    tools: ["pay__*"]
    policy:
      send:
        args:
          rules:
            - name: any-payment
              when: { path: amount, gt: 0 }
              action: approval
        require_strong: true`)],

    ['test', 'Test a policy before you enable it', paragraph('<strong>There is no shadow mode.</strong> A policy that applies to a tool is always enforced, and you cannot switch it to a dry run. For a CLI passthrough tool you can ask what a draft would decide: the <a href="policy-mechanisms.html#overrides">dry-run call</a> runs nothing.') +
      '<p>Safe ways to try a rule:</p><ol>' +
      '<li>Point a copy of the tool at a harmless URL, such as a local echo server, and give the copy its own policy entry there.</li>' +
      '<li>Start with <code>action: approval</code>. Nothing is sent until you approve, you can reject the card, and the audit log shows which rule fired.</li>' +
      '<li>Change to <code>deny</code> once the audit log shows only the calls you expect.</li></ol>' +
      paragraph('Unit tests for your own rules are easy to write against <code>compileArgsPolicy</code> and <code>evaluateArgsPolicy</code> in <code>src/services/policy/args</code>. The repository tests in <code>tests/unit/policy/args-policy.test.ts</code> are a good template.') +
      '<h3>Reading the audit log</h3>' +
      table(['Entry', 'Meaning'], [
        ['<code>decision: deny</code>, rule <code>args_policy.huge-payment</code>', 'That rule denied the call.'],
        ['<code>decision: approval</code>, rule <code>args_policy.big-payment</code>', 'That rule held the call for approval. It did not run. The request is on the approvals page.'],
        ['<code>decision: allow</code>, rule <code>args_policy.big-payment</code>', 'An approval for that rule was used. The call itself can still fail.'],
        ['rule <code>args_policy.unevaluable</code>', 'The arguments are longer than 65536 characters as JSON or nested deeper than 32 levels, so the rules cannot check them. The call is denied, and the agent is told why.'],
        ['<code>argv_len</code>', 'The number of top-level argument keys. Argument values are never written to the audit log or metrics.'],
      ])],

    ['approval', 'How approval is bound to the call', paragraph('An approval is one-shot and tied to the exact call. The hash covers the tool id and the arguments as canonical JSON with sorted keys. Key order does not matter, but any changed value does. The approval is spent when the request leaves the gateway or the command starts, even if the backend then fails. When nothing left, for example because a credential was missing or another rule held the call, you can still use it until it expires.') +
      paragraph('Nobody is asked to approve a call that cannot run, for example one without a required parameter, or a CLI call that a <code>cli</code> rule denies. The agent gets the reason at once.') +
      paragraph('The approvals card shows all arguments. Values that look like secrets are hidden, and so are the values of keys such as <code>password</code> or <code>api_key</code>. The approval always covers the real values, so reject a call when a hidden part matters for your decision. A code such as <code>\\u200b</code> stands for a character that has no visible form, or for a letter of another alphabet inside a Latin word. The agent gets back only the first 1000 characters of its arguments.')],

    ['troubleshooting', 'Troubleshooting', table(['Startup message', 'Cause and fix'], [
      ['<code>invalid path: …</code>', 'The path does not parse. Check dots, brackets and empty segments, for example <code>a..b</code> or <code>a[</code>.'],
      ['<code>condition needs at least one operator (equals, in, not_in, regex, gt, gte, lt, lte, exists)</code>', 'A condition has only <code>path</code>. Add an operator.'],
      ['<code>flags requires regex</code>', '<code>flags</code> was set without <code>regex</code>.'],
      ['<code>invalid flags: use only i, m, s, u, each once</code>', 'Remove unknown or repeated flags. Use <code>flags: i</code> instead of <code>(?i)</code>.'],
      ['<code>regex longer than 500 characters</code>', 'Split the rule or simplify the pattern.'],
      ['<code>invalid regex: …</code>', 'The pattern does not compile. Escape special characters.'],
      ['<code>\'args_policy\' moved in 3.0</code> or <code>\'policy\' moved in 3.0</code>', 'The old key is still on the tool. Move the rules to <code>policy_defaults.&lt;tool&gt;.args</code> or <code>.cli</code>. See <a href="access-policy.html">Access policy</a>.'],
      ['<code>no tool named …</code>', 'A key under <code>policy_defaults</code> or a profile <code>policy</code> is not a tool <code>name</code> from <code>tools:</code>. Use the config name, not the exposed name with its namespace.'],
    ]) + paragraph('Messages the agent can see:') + table(['Message', 'Meaning'], [
      ['<code>Denied by policy.args_policy.&lt;rule&gt;</code>', 'A deny rule matched, or the call needs approval and the caller has no profile token.'],
      ['<code>Approval required: …</code>', 'An approval rule matched. Wait for the decision, then send the same call again.'],
    ])],

    ['faq', 'FAQ and limits', '<h3>Does matching normalize Unicode?</h3>' + paragraph('No. Matching is exact by code point. A precomposed "é" and an "e" with a combining accent are different strings. If a backend normalizes text, list both forms, or write a <code>regex</code> that covers both.') + '<h3>Why does a retry with changed arguments need a new approval?</h3>' +
      paragraph('Because you approved those exact arguments. If the agent changes the amount or the recipient, it is a different operation. A retry with the same arguments is accepted, in any key order.') +
      '<h3>Can I set it per profile?</h3>' + paragraph('Yes. Use <code>profiles.&lt;profile&gt;.policy.&lt;tool&gt;.args</code>. It replaces <code>policy_defaults.&lt;tool&gt;</code> for that profile, with no merging. Overrides saved from the admin API replace the file policy in the same way, and the most specific one wins: a stored override for the tool and profile, then a stored override for all profiles, then the profile entry, then the default.') +
      '<h3>Does it work for CLI tools?</h3>' + paragraph('Yes. <code>args</code> applies to any tool type. For a <code>cli_passthrough</code> tool the guard reads the JSON arguments of the call (for example <code>{"args": [...]}</code>), and the <code>cli</code> part of the same entry reads the argument array. Both must allow the call.') +
      '<h3>Which name do I use as the key?</h3>' + paragraph('The <code>name</code> from the tool config. For an <code>http</code> tool that is <code>send</code>, not <code>pay__send</code>. Two <code>http</code> tools with the same <code>name</code> in different namespaces share one key, so give them different names. An unknown name stops the gateway at startup.') +
      '<h3>What is require_strong?</h3>' + paragraph('<code>require_strong: true</code> on the policy entry makes every approval for that tool a strong one (WebAuthn), for both <code>cli</code> and <code>args</code> approvals.') +
      '<h3>What if no approval service is running?</h3>' + paragraph('An <code>approval</code> rule then acts as a deny.') +
      '<h3>Other limits</h3><ul>' +
      '<li>The arguments of a call may have at most 65536 characters as JSON and 32 levels. A larger call is denied as soon as one rule covers its tool, also when no rule matches it.</li>' +
      '<li>There are no wildcards in paths.</li>' +
      '<li>The <code>tool</code> glob in a rule is for <code>mcp_proxy</code> only. On any other tool type the gateway refuses to start.</li>' +
      '<li>For <code>mcp_proxy</code>, upstream tool names are not checked at startup.</li>' +
      '<li>For <code>http</code>, the policy checks the arguments the agent sent, not the final request after URL building.</li>' +
      '<li>It does not read the response.</li></ul>'],
  ];
}
