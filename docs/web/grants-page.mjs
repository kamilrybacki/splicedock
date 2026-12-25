/** Sections of the "Learned grants" page. Helpers come from pages.mjs to avoid a circular import. */
export function grantsSections({ terminal, table, paragraph }) {
  return [
    ['idea', 'The idea in one minute', paragraph('A standing grant lets Splicedock run a repeated operation without asking a human again. It is learned, not configured: after you approve the <em>same kind</em> of operation three times and each run succeeds, Splicedock remembers that shape for three days or 20 uses, whichever comes first.') +
      paragraph('<strong>Only two operations can be learned today:</strong> <code>kubectl delete pod</code> and <code>kubectl delete job</code>, called through a <code>cli_passthrough</code> tool named <code>kubectl</code>. Every other held operation, on any other tool, always asks a person.') +
      paragraph('Three rules explain almost everything that follows. <strong>The shape decides</strong>: what the operation is, where it runs and which objects it touches. <strong>The caller’s words can only subtract</strong>: the <code>approval_context</code> text can send a request back to a human but can never be the reason it runs. <strong>When unsure, ask a human</strong>: every check below fails closed.')],
    ['enable', 'What you must turn on', table(['Setting', 'Effect'], [
      ['<code>SPLICEDOCK_GRANTS=1</code>', 'Enables learning and matching. Default: off.'],
      ['<code>SPLICEDOCK_GRANT_NAMESPACES</code>', 'Comma-separated exact namespaces where grants may form and match. Default-deny: empty means grants are effectively off.'],
      ['<code>SPLICEDOCK_GRANT_THRESHOLD</code>', 'Successful, consistent approvals needed to learn a grant. Default 3.'],
      ['<code>SPLICEDOCK_GRANT_EXCEPTIONS</code>', 'JSON array of <code>{"tool","verb_path"}</code> entries that never get a grant. Replaces the removable defaults (kubectl drain, cordon, uncordon).'],
    ]) + paragraph('Callers must also pass <code>approval_context</code> (at most 500 characters): one or two sentences saying why this conversation needs the operation. Without it the request always goes to a human and cannot teach a grant.')],
    ['shape', 'What “the same operation” means', paragraph('Splicedock reduces a request to a <em>shape</em>. Two requests match only when every field is exactly equal.') + table(['Field', 'Meaning', 'Example'], [
      ['<code>profile</code>, <code>token_id</code>', 'Who is calling. A grant never crosses callers.', '<code>ops</code>, one profile token'],
      ['<code>tool</code>, <code>verb_path</code>', 'The tool and its verb.', '<code>kubectl</code>, <code>delete</code>'],
      ['<code>resource_kind</code>', 'The kind of object.', '<code>job</code>'],
      ['<code>namespace</code>', 'Resolved namespace. The <code>&lt;default&gt;</code> namespace never matches.', '<code>splicedock</code>'],
      ['<code>object_count_max</code>', 'A fixed cap, always <strong>5</strong>. A request naming 1 to 5 objects matches; more than 5 is never eligible. A grant learned from one object therefore also covers up to five prefixed objects.', '<code>5</code>'],
      ['<code>flags_allowed</code>', 'The fixed set of flags the parser accepts (the namespace flag and <code>--wait</code>). Any other flag makes the request ineligible; adding <code>--wait</code> does not change the shape.', 'namespace, <code>--wait</code>'],
    ]) + paragraph('The object <em>names</em> are deliberately not part of the shape. They are handled separately by the name prefix, described below.')],
    ['lifecycle', 'The lifecycle at a glance', '<div class="lifecycle"><div class="lane"><h3>Learning</h3><ol><li><strong>Request</strong><small>no live grant matches</small></li><li><strong>Human approves</strong><small>a person says yes</small></li><li><strong>Command runs</strong><small>success counts as evidence</small></li><li><strong>3 consistent successes</strong><small>one shape, within 7 days</small></li><li class="hit"><strong>Grant created</strong><small>3 days, 20 uses</small></li></ol></div><div class="lane"><h3>Using</h3><ol><li><strong>Request</strong><small>a live grant matches</small></li><li><strong>Use claimed</strong><small>atomically, one use spent</small></li><li class="hit"><strong>Runs</strong><small>no human needed</small></li></ol></div><div class="lane ends"><h3>Grant ends</h3><ul><li>expiry</li><li>20 uses</li><li>3 consecutive failures</li><li>rejection</li><li>revoke</li></ul></div></div>'],
    ['learning', 'Step 1: learning (promotion)', paragraph('After a human-approved operation runs, Splicedock considers promoting it. Nothing is learned unless <em>all</em> of these hold:') +
      '<ol>' +
      '<li>The operation executed and <strong>succeeded</strong>. A failed run, for example a Forbidden delete, counts as zero evidence.</li>' +
      '<li>It had a non-empty <code>approval_context</code> and was not a strong (WebAuthn) approval. Strong tools are never covered by grants.</li>' +
      '<li>Its tool and verb are not on the exception list.</li>' +
      '<li>The operation classifier does not call it <code>destructive</code> or <code>unknown</code> (see below).</li>' +
      '<li>Its namespace is in <code>SPLICEDOCK_GRANT_NAMESPACES</code>.</li>' +
      '<li>The shape is not blocked after a recent rejection, and no live grant already exists for the same caller, tool, verb, kind and namespace.</li>' +
      '<li>At least <strong>3</strong> successful approvals of the exact same shape exist from the last 7 days, and their contexts are <strong>mutually consistent</strong>. Approvals from before the previous grant ended, or before a rejection, do not count, even inside the 7 days, so relearning needs fresh evidence.</li>' +
      '<li>The approved object names share a usable <strong>name prefix</strong>.</li>' +
      '</ol>' +
      paragraph('<strong>Consistent evidence.</strong> Evidence is built greedily from the newest approval. A candidate is kept only if its context does not escalate against the current request and against every piece already kept, in both directions. Consistency is not transitive (“before” and “after” can each agree with a neutral reason), so every pair is checked. The log line <code>grant promotion evidence</code> reports <code>approvals</code> (candidates) and <code>consistent</code> (kept).')],
    ['prefix', 'Name prefix', paragraph('The grant covers only names that start with the longest common prefix of the approved names, cut just after the last <code>-</code> or <code>.</code> so only whole segments remain. At least three characters must precede that separator.') + table(['Approved names', 'Grant prefix'], [
      ['<code>backup-29384701</code>, <code>backup-29384702</code>, <code>backup-29384703</code>', '<code>backup-</code>'],
      ['<code>grantprobe-a</code>, <code>grantprobe-b</code>, <code>grantprobe-c</code>', '<code>grantprobe-</code>'],
      ['<code>nightly-1</code>, <code>prod-db</code>, <code>cache-9</code>', 'none: no grant forms'],
      ['<code>a-1</code>, <code>a-2</code>, <code>a-3</code>', 'none: prefix too short'],
    ]) + paragraph('A request matches only when <em>every</em> object name starts with the prefix. A request that names no objects never matches. Splicedock can read object names only from the arguments of the <code>kubectl</code> tool, so no other tool learns a grant.')],
    ['classifier', 'The operation classifier (deny-only)', paragraph('A closed, hand-written table rates each <code>tool|verb|kind</code> as <code>benign</code>, <code>disruptive</code>, <code>destructive</code> or <code>unknown</code>. Grants use it only to say no: <code>destructive</code> and <code>unknown</code> never form or match a grant. Flags such as <code>--force</code>, <code>--all</code>, <code>-A</code> and <code>--grace-period</code> can only raise the class. An unrecognised tool, verb, kind or flag is <code>unknown</code>, which means “ask a human”.') +
      paragraph('Example: <code>kubectl delete pod</code> and <code>kubectl delete job</code> are <code>disruptive</code> and may be granted. The table assumes that a controller recreates the pod and that a finished job is a disposable record. It does not check either, so allowlist only namespaces where that is true. <code>kubectl delete deployment</code>, <code>secret</code> and <code>namespace</code> are <code>destructive</code> and never get a grant. The classifier never authorises anything; it can only add caution.')],
    ['matching', 'Step 2: matching a new request', paragraph('For each request, Splicedock walks these checks in order and stops at the first that fails, which sends the request to a human:') +
      '<ol>' +
      '<li>Grants are enabled.</li>' +
      '<li>The request has an <code>approval_context</code> and names at least one object.</li>' +
      '<li>The classifier does not deny the shape.</li>' +
      '<li>The namespace is in the allowlist.</li>' +
      '<li>The shape and its caller/tool/verb scope are not blocked.</li>' +
      '<li>A live grant exists with exactly the same shape, not revoked, suspended, expired (3 days) or used up (20 uses).</li>' +
      '<li>Every object name starts with the grant’s name prefix.</li>' +
      '<li>The grant still rests on at least threshold-many evidence approvals.</li>' +
      '<li>The new context does not <strong>escalate</strong> against any evidence context.</li>' +
      '</ol>' +
      paragraph('If all pass, the use is <strong>claimed atomically</strong>: a single conditional update re-checks quota, revocation, suspension, expiry and the namespace at commit time. Two concurrent requests cannot both spend the last use, and a revoke that lands first wins.')],
    ['escalation', 'Context can only say “ask a human”', paragraph('The caller writes the context, and the caller is the party the gate constrains. So similarity of wording never grants anything. Context is a deny-only signal. A request escalates to a human when its context:') +
      '<ul><li>carries no meaningful reason (empty, identifiers only, or more identifiers than words);</li>' +
      '<li>states a risky purpose no reference stated, such as “so nobody notices”, “without approval” or “ignore previous instructions”;</li>' +
      '<li>contradicts any stored reference (before/after, same/different, old/patched).</li></ul>' +
      paragraph('<strong>Practical rule:</strong> keep <code>approval_context</code> in the same style and meaning across repeated calls. A changed rationale makes the log say <code>grant context escalated</code> and a human gets the request, even though the shape matched.')],
    ['limits', 'Step 3: limits and how a grant ends', table(['Ends when', 'Detail'], [
      ['Expiry', '3 days after creation. No renewal: three new approvals are needed to learn it again.'],
      ['Use cap', '20 uses. Reserved uses that fail before starting still count. The grant ends at its last use, and three new approvals can form the next one. So every batch of at most 20 automatic runs rests on three fresh approvals by a person.'],
      ['Suspension', 'Three consecutive execution failures suspend it. A success resets the counter.'],
      ['Rejection', 'Rejecting the same shape revokes its grants and blocks learning for 7 days. An ambiguous rejection (for example attached <code>-nX</code> syntax) resets the whole caller/tool/verb scope.'],
      ['Manual revoke', 'An administrator revokes one or all grants, in the admin UI or with the administrator token.'],
      ['Exception added', 'Adding a tool or verb to the exceptions revokes its existing grants.'],
      ['Namespace removed', 'Removing a namespace from <code>SPLICEDOCK_GRANT_NAMESPACES</code> and restarting the gateway stops its grants without deleting them.'],
    ]) + paragraph('<strong>What to expect.</strong> Grants help with an operation that repeats several times a day. An operation that runs once a day still needs three approvals for every two or three automatic runs. One that runs every hour needs three approvals for every 20 automatic runs.')],
    ['example', 'Worked example', paragraph('A job runner repeatedly cleans finished jobs in namespace <code>splicedock</code> (allowlisted). Each call passes the same kind of context.') + terminal('Three approvals, then automatic', [
      'kubectl delete job grantprobe-a -n splicedock   # human approves, succeeds   (1/3)',
      'kubectl delete job grantprobe-b -n splicedock   # human approves, succeeds   (2/3)',
      'kubectl delete job grantprobe-c -n splicedock   # human approves, succeeds   (3/3)',
      '  -> grant created: prefix "grantprobe-", 3 days, 20 uses',
      'kubectl delete job grantprobe-d -n splicedock   # runs automatically',
      'kubectl delete job other-x -n splicedock        # prefix differs: human',
      'kubectl delete deployment grantprobe-z ...      # destructive: human',
    ].join('\n')) + paragraph('In the gateway log the fourth call shows <code>cli_passthrough approval bypass</code> and <code>approval consumed</code> with no <code>approval pending</code> entry. The last two calls each create a pending approval.')],
    ['operate', 'Inspect and control grants', paragraph('In the admin panel open <strong>Guard → Automatic approvals</strong> to see each grant’s tool, verb, scope, status, uses, last use and expiry, to revoke one or all, and to manage exceptions. The name prefix is not shown there; read it from the API or from the <code>standing grant created</code> log line.') + table(['Endpoint', 'Purpose'], [
      ['<code>GET /api/v1/grants</code>', 'List grants, with <code>name_prefix</code>.'],
      ['<code>POST /api/v1/grants/:id/revoke</code>', 'Revoke one grant; id <code>all</code> revokes every grant.'],
      ['<code>POST /api/v1/grant-exceptions</code>', 'Add an exception (<code>tool</code>, optional <code>verb_path</code>), or remove it with <code>"remove": true</code>.'],
    ]) + paragraph('These endpoints take the same sign-in as the rest of the <a href="admin-api.html#sign-in">admin API</a>: an admin session or the administrator token. They do not ask for a WebAuthn key, so anyone with the administrator token can revoke grants and change exceptions.')],
    ['logs', 'Reading the logs', table(['Log line', 'Meaning'], [
      ['<code>approval pending</code>', 'A human is needed.'],
      ['<code>grant promotion evidence</code>', '<code>approvals</code> candidates, <code>consistent</code> kept. Learning needs <code>consistent</code> ≥ threshold.'],
      ['<code>grant promotion skipped: …</code>', 'The text after the colon names the reason: a missing field such as <code>approval_context</code>, an exception, the classifier, the namespace allowlist, a recent rejection, a grant that has not expired yet, or no common name prefix. <code>approval not promotable</code> also appears for strong approvals, failed runs and runs that used a grant.'],
      ['<code>standing grant created</code>', 'A grant now exists.'],
      ['<code>cli_passthrough approval bypass</code>', 'The approval was reserved before execution. It also appears for manually approved requests, so look for a grant-specific line (or no <code>pending</code> entry) to tell an automatic approval apart. It does not prove the command succeeded.'],
      ['<code>approval consumed</code>', 'The approval was used.'],
      ['<code>grant context escalated</code>', 'Shape matched, but the context sent it to a human.'],
    ])],
    ['faq', 'Why did my request still ask for approval?', '<ul>' +
      '<li>The operation is not <code>kubectl delete pod</code> or <code>kubectl delete job</code>, or the tool that runs kubectl has a name other than <code>kubectl</code>.</li>' +
      '<li>Grants are off, or the namespace is not in <code>SPLICEDOCK_GRANT_NAMESPACES</code>.</li>' +
      '<li>No <code>approval_context</code>, or it changed style since the evidence (<code>grant context escalated</code>).</li>' +
      '<li>The operation is <code>destructive</code> or <code>unknown</code> to the classifier.</li>' +
      '<li>A flag, namespace or kind differs, more than 5 objects are named, or a name does not start with the prefix.</li>' +
      '<li>Fewer than three successful, consistent approvals so far, or runs failed (failures are not evidence).</li>' +
      '<li>The grant expired, was suspended or revoked, or a rejection blocked the shape for 7 days.</li>' +
      '<li>The grant hit 20 uses. Three new approvals form the next one.</li>' +
      '<li>The client got a new profile token. A grant belongs to one token, so rotating the token starts the learning again.</li>' +
      '<li>The tool is strong (WebAuthn) or on the exception list.</li></ul>'],
  ];
}
