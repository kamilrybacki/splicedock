# Operate Splicedock

## Learned standing grants

`SPLICEDOCK_GRANTS=1` enables learned standing grants; the default is off. The full algorithm is on the
[Learned grants](https://kamilrybacki.github.io/splicedock/grants.html) docs page (source: `docs/web/grants-page.mjs`).
Only two operations can be learned: `kubectl delete pod` and `kubectl delete job`,
called through a `cli_passthrough` tool named `kubectl`. Every other held operation
always asks a person.
Approval-gated CLI calls accept `approval_context` (at most 500 characters): one
or two sentences explaining why this conversation needs the operation. Without
context, requests always require manual approval and cannot teach a grant.

After `SPLICEDOCK_GRANT_THRESHOLD` successful manual approvals (default 3) of the
same caller-bound shape within seven days, matching operations can run
automatically. The match key is the shape only. Context is stored with the request
and shown to the approver. It can only send a request back to a human: a request escalates when
its context carries no meaningful reason (empty, identifiers only or padded with
identifiers), states a risky purpose no stored context covered (for example "so
nobody notices", "skip the review", "ignore previous instructions"), or contradicts
any stored reference (before/after, same/different). Escalating approvals do not count
towards promotion. `SPLICEDOCK_GRANT_CONTEXT_MIN_SIM` is ignored; setting it logs a
warning. Unknown flags, bulk selectors and widened resource scopes fall back to
manual approval.

The namespace allowlist and name prefix narrow grants further. `SPLICEDOCK_GRANT_NAMESPACES` is a comma-separated
list of exact namespaces (for example `batch,ci-jobs`); entries are trimmed and must
be valid DNS-1123 labels, otherwise they are ignored with a warning. It is
default-deny: unset or empty means no grant forms or matches, and with
`SPLICEDOCK_GRANTS=1` a startup warning says grants are effectively off. The list is
checked at promotion and at every match, so a restart without a namespace stops its
grants. A grant also stores a `name_prefix`, the longest common prefix of the approved
object names cut after the last `-` or `.` (at least three characters before it).
It matches only when every requested name starts with that prefix. No usable prefix
means no grant; grants without a prefix never match.

A deny-only operation classifier applies too: `destructive` and `unknown` operations
(for example `kubectl delete deployment`) never form or match a grant, while
`delete pod|job` is `disruptive` and stays grantable. Unrecognised verbs, kinds or flags
are `unknown`.

Grants expire three days after creation without renewal, stop after 20 uses, and
suspend after three consecutive execution failures. A used-up grant ends at its last
use, and new manual approvals after that can form the next one; automatic runs never
count as evidence. Rejecting the same shape revokes
its grants and blocks promotion for seven days. Strong/WebAuthn tools are permanent
exceptions. Default removable
exceptions are kubectl drain, cordon and uncordon.
`SPLICEDOCK_GRANT_EXCEPTIONS` optionally replaces those defaults with a JSON array
of `{ "tool": "kubectl", "verb_path": "delete" }` entries (omit verb_path for all
verbs). Configuration is applied when changed; WebUI edits survive restart with
unchanged configuration.

Use **Guard → Automatic approvals** to inspect uses, last use and expiry,
revoke one or all grants, and add/remove configurable exceptions. **Approvals →
History → Grant history** filters grant-approved operations. Admin endpoints, open to an
admin session or the administrator token:
`GET /api/v1/grants`, `POST /api/v1/grants/:id/revoke` (id `all` revokes all),
and `POST /api/v1/grant-exceptions` (`tool`, optional `verb_path`, `remove`).
Cookie-authenticated mutations require the existing CSRF header.

Prometheus metrics count automatic approvals by tool and verb (see [Observability](observability.md) for the full metric, logging and tracing reference). Structured logs
name each decision (`grant promotion evidence`, `standing grant created`, `grant context
escalated`, `grant promotion skipped: ...`). Grant-reserved approvals that
fail before spawn expire instead of being refunded, so revocation cannot be
bypassed by retrying a released grant row. Such attempts still consume the grant
use budget.

For manual approvals, the refusal includes `approval_id` and `expires_at`.
Call `approvals__wait` with `{ "id": "<approval_id>", "timeout_s": 120 }`, then
retry the same argv and cwd using the same profile token. Approved requests remain
executable until their own expiry. MCP clients get no push notification; poll
with `approvals__wait`.

## Per-profile policy overrides

Access policy is a `ToolAccessPolicy` entry, `{cli?, args?, require_strong?}`, keyed by the tool's
config name. Any tool type can have one: `cli` applies to `cli_passthrough` tools, `args` applies
to every tool type. An entry can be overridden at runtime through the admin API. The tool's page
(**Centralize → Tools → tool**) has fields for the `cli` part of a `cli_passthrough` tool. It keeps
`args` and `require_strong` as they are; import a JSON file to change those. Pick the scope at the
top: **All profiles** saves an override for every profile, a profile chip one for callers on that
profile (a dot marks scopes with their own override).

Resolution order, most specific first: the stored override for the tool and profile, the stored
all-profiles override, `profiles.<profile>.policy.<tool>` of the stored profile, then
`policy_defaults.<tool>`. Each level replaces the ones below it whole, with no merging, so an
override that only sets `args` drops the `cli` rules of the default.

**Remove (inherit)** (**reset to file policy** for all profiles) deletes the override at that scope. The API takes `?profile=<name>` on
`GET`/`PUT`/`DELETE /api/v1/policies/:tool`. `PUT` takes `{"policy": {"cli": {...}, "args": {...},
"require_strong": true}}`; `/dry-run` takes `{"argv": [...], "policy": ...}` with either a full entry
or a bare `cli` policy and works on `cli_passthrough` tools only. It answers `allow`, `approval` or
`deny` without running anything or requesting an approval; it does not check `server.cli_whitelist` or
the circuit breaker. An unknown profile returns 404. Overrides are persisted in `profile_policy_overrides` (one profile) and
`policy_overrides` (all profiles) and propagate to other
replicas through the policy invalidation channel and the reconcile poll. A stored
flat CLI policy is read as `{cli: ...}`. See [access-policy.md](access-policy.md).

## Phone approvals

`/admin/approvals` is an installable progressive web app (PWA). It shows the waiting
requests one at a time, each with an **Approve** and a **Reject** button. On your phone
choose **Add to home screen** (Android: **Install app**); it then opens full screen as
*Splicedock approvals*. The old address `/admin/swipe` redirects to it.

| Asset | Path |
|-------|------|
| Web app manifest | `/admin/manifest.webmanifest` |
| Service worker | `/admin/sw.js` (scope `/admin/`) |
| Icons | `/admin/icon-180.png`, `icon-192.png`, `icon-512.png` |

The service worker is network-only and caches nothing, because approvals are live
state; it exists to make the app installable and to show Web Push alerts. These
assets carry no user data and are served without a session, while the edge proxy
still protects the admin host.

Tap **Enable notifications** at the top of that page to get a Web Push alert for
each new pending approval (on iOS, add the app to the home screen first). Push is on
only when these env vars are set:

| Variable | Value |
|----------|-------|
| `SPLICEDOCK_VAPID_PUBLIC_KEY` | VAPID public key (`npx web-push generate-vapid-keys`) |
| `SPLICEDOCK_VAPID_PRIVATE_KEY` | VAPID private key |
| `SPLICEDOCK_VAPID_SUBJECT` | `https://` URL identifying the sender (e.g. the admin host) |

Without them the push endpoints return 404 and the button stays hidden. It is also
hidden in a browser without push support (browsers need HTTPS for push) and on a
device that already gets the alerts. The payload is generic (title plus tool name): no
approval id, argv or consent link leaves the cluster, and the click always opens
`/admin/approvals`, where the normal admin session and WebAuthn rules apply.
Subscriptions live in the database (`push_subscriptions`); push services are restricted to
FCM, Apple, Mozilla and Windows hosts, and subscriptions that return 404/410 are
pruned.

## Backend authentication

How each tool type authenticates to its backend (bearer, basic, header, minted
tokens, CLI environment, per-profile identities), when secrets are read and what
happens on failure are in [authentication.md](authentication.md).
`env:` and `vault:` references are read on every call, so rotating a Vault value applies on the next call. Changing bindings, providers or tool auth in `splicedock.yaml`, or the value of an `env:` variable, needs a restart; SIGHUP does not reload them.

## MCP upstreams

`mcp_proxy` upstreams can be declared in `splicedock.yaml` (type `mcp_proxy`) **or**
added at runtime: **Centralize → Tools → Add tool → MCP server**, or `POST /api/v1/mcp-upstreams`
(`name`, `service_dns`, optional `port` (default 8000), `transport`, `auth`). Tools are discovered
automatically and appear as `<name>__<tool>`; add them to a profile to use them.
The gateway asks every upstream for its tools at start, every `refresh_interval_ms` (default 10
minutes) and when you add or change one. It waits at most ten seconds for all of them together, so
an upstream that does not answer holds up neither the start nor an admin request for longer. The
tools of a slower one appear when it has answered; until then the log has a line `refresh_slow`.
With MCP Guard on, they appear only after you approve the `mcp_review` request in
**Guard → Approvals**. Runtime upstreams persist in the DB and sync across replicas.

Because an operator-entered host makes the gateway open a connection, runtime
upstreams are **deny-by-default**: the host must match `server.mcp_upstream_allowlist`
(exact host, or `*.suffix` for subdomains, not the apex). A non-matching host returns
`403 host_not_allowed`. YAML-declared upstreams are exempt and read-only in the UI/API
(`409` on change). These routes sit behind the normal admin session/CSRF but have no
extra WebAuthn gate.

```yaml
server:
  mcp_upstream_allowlist: ["*.tools.svc.cluster.local"]
```

## Result files

`result_files` on an `mcp_proxy` tool writes binary results (embedded resource blobs,
image, audio) to files and returns a JSON reference (`path`, `size_bytes`, `sha256`)
instead of the bytes, so artifacts such as Compool `download_artifact` output stay out
of model context.

```yaml
result_files:
  dir: /workspace/splicedock-results   # absolute path
  max_bytes: 26214400                  # 25 MiB per file (default)
  max_total_bytes: 104857600           # 100 MiB per result (default)
```

- Size is checked on the base64 length before decoding; going over either cap fails the
  whole result and keeps nothing.
- With `mcp_guard.enabled: true` a result over 1 MiB as JSON (about 780 kB of binary data) is
  blocked before it is written. You cannot change this limit.
- A result that the upstream marks as an error is passed on unchanged, with its binary content.
- A SHA-256 declared by the upstream in the resource `_meta` must match, otherwise the
  result is an error.
- Files are named `<sha256>-<name>` (name sanitized), mode `0600`, written via temp file
  and rename.
- `dir` must be writable by the gateway. With multiple replicas use a shared
  (ReadWriteMany) volume. Nothing is cleaned up automatically, so set your own retention
  (for example a periodic `find <dir> -type f -mtime +7 -delete`).
- Read the files where `dir` is mounted, or with `kubectl exec` into a gateway pod, and compare
  the SHA-256 with the reference.
- Clients cannot read these files over MCP: Splicedock serves only `skill://` resources and has
  no read tool. Profiles that hold a `result_files` tool get a "not available yet" note in the
  `initialize` instructions saying so, so an agent does not try `readMcpResource` on the path.

## Dockwatch runtime MCP and Code Mode policies

Use the same admin session as the skill-scan panel. Read `GET /admin/dockwatch/mcp-policy` or
`GET /admin/dockwatch/codemode-policy` for the policy, limits, and last change metadata. MCP responses
also include built-in defaults and pattern IDs. Replace the whole policy with `PUT` to the same URL
and supply `X-Splicedock-CSRF`. Send `{}` to restore defaults. A save is validated before it is stored
and queues an upstream re-probe on each replica. The MCP Guard feature switch still controls whether
admission runs.

- **MCP policy.** Use `builtins` for check overrides and individual instruction-pattern toggles.
  `custom` rules target names, descriptions, schemas or any manifest tool text. `scoring` controls
  weights, category caps and the review threshold. Set `judge.enabled` and configure criteria to send
  bounded manifests to the shared endpoint. Set `judge.required` to hold admissions when the judge
  cannot produce a verdict.
- **Code Mode policy.** Use `mode`, `scriptPrompt`, `tracePrompt` and `criteria` to configure the
  script gate and local trace review. Optional `timeoutMs`, `maxScriptChars` and `maxStaticCalls`
  tune Code Mode. The optional `model` field sets the model for Code Mode only.
  The legacy Code Mode endpoint and key variables remain the fallback when the shared connection
  is unconfigured.
- **Shared judge connection.** Set the endpoint and default model under *Skill scanning* in
  Dockwatch, or through `SPLICEDOCK_SKILLS_JUDGE_*`. Save the write-only API key under *Guard → Guard settings*.
  `GET /admin/dockwatch/scan-policy` returns the connection status and `judge.sharedBy`.
  Only HTTPS and local HTTP endpoints are supported. URLs must omit credentials, queries and fragments.

See [ADR 0017](adrs/0017-mcp-defense-layers.md) for rule, payload, and verdict-cache limits.

## Code Mode LLM judge

An optional gate that reviews each `code_mode__execute` script before it runs. A model reads the script
and answers `allow` or `escalate`. The judge can never deny: anything other than a well-formed `allow`
(HTTP error, timeout, malformed JSON, oversized script, exception) becomes `escalate` and goes to a human
approver. The approver sees the whole script and the rule that held it; the judge's reason is only in the
error text that the agent gets. It is a heuristic triage step, not a security boundary. Set its mode in the
Dockwatch Code Mode policy or with `SPLICEDOCK_CODE_MODE_JUDGE`. A mode in the policy wins over the variable.

If the configuration is wrong, the gateway still starts and refuses every Code Mode script with
`Code Mode judge configuration is unavailable`.

Approval cards for Code Mode show the whole script, never a truncated or masked preview, because the approval binds the exact script text.

| Variable | Default | Meaning |
|---|---|---|
| `SPLICEDOCK_CODE_MODE_JUDGE` | `off` | `off`, `observe` or `enforce`. |
| `SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL` | required when on, unless the shared judge connection is set | OpenAI-compatible base URL; `/chat/completions` is appended. https, or http on localhost only; no credentials, query or fragment in the URL. |
| `SPLICEDOCK_CODE_MODE_JUDGE_MODEL` | required when on, unless the shared judge connection is set | Model name sent to the endpoint. |
| `SPLICEDOCK_CODE_MODE_JUDGE_API_KEY` | unset | Bearer key; optional for local endpoints. Never logged. |
| `SPLICEDOCK_CODE_MODE_JUDGE_TIMEOUT_MS` | `15000` | Per-request timeout; a timeout escalates. In the preflight trace review an answer after 5 s is refused, whatever you set here. |
| `SPLICEDOCK_CODE_MODE_JUDGE_MAX_SCRIPT_CHARS` | `16000` | Longer scripts are escalated without being sent. |
| `SPLICEDOCK_CODE_MODE_JUDGE_PROFILES` | all | Comma-separated profiles the judge applies to. |
| `SPLICEDOCK_CODE_MODE_JUDGE_READ_ONLY_TOOLS` | unset | Comma-separated tool-name globs the static pre-check also treats as read-only (e.g. `n8n__cluster_snapshot`). Each must start with a literal `namespace__` prefix, so `*` makes the judge configuration invalid. Names that look like secrets, tokens, keys or certificates never match. |
| `SPLICEDOCK_CODE_MODE_JUDGE_MAX_STATIC_CALLS` | `8` | Scripts with more `tools.call` sites than this are escalated. Whole number from 1 to 50 (the executor caps a script at 50 calls). |

### Skills

Skills over MCP are off by default (ADR 0012). Scanning and review are described in ADR 0013, admin upload in ADR 0014.

| Key | Default | Meaning |
|---|---|---|
| `skills.enabled` | `false` | Master switch. |
| `skills.dirs` | `[]` | Roots to scan for `SKILL.md` directories. |
| `skills.upstreams` | `false` | `true` or a list of names proxies skills from the `mcp_proxy` upstreams in the YAML file. |
| `skills.maxFiles` | `512` | Per-skill file cap; larger skills are not served. |
| `skills.maxTotalBytes` | `16777216` | Per-skill byte cap, enforced while walking. |
| `skills.maxResponseBytes` | `1048576` | Cap on one `skills__read` / `skills__bundle` response, counted on the wire (base64 and JSON escaping included, plus 512 bytes for the JSON-RPC wrapper). Larger responses fail with an error that points at `skills__read`, or at `resources/read` for a single file. |
| `skills.ttlMs` | `300000` | Freshness hint returned to clients (how long they may cache the catalog). It does not schedule a rescan. |
| `skills.upload.enabled` | `false` | Show the admin **Upload** form and register `POST /admin/skills/upload`. Needs a writable skills mount (below). |
| `skills.upload.dir` | first of `dirs` | Root that uploads are written into. Must be one of `dirs`. |
| `skills.learn.dir` | none | Root for skills that agents save with `skill__learn`. Must be one of `dirs`; needs `skills.scan.enabled`. |
| `skills.import.dir` | none | Root for skills from elsewhere that you put there yourself. The same conditions apply. |
| `skills.scan.enabled` | `true` | Scan the files of every skill that is not exempted. |
| `skills.scan.onSuspicious` | `review` | `review` asks a person through approvals; `reject` blocks outright. |
| `skills.scan.semantic` | `false` | Also ask a model (below). |

Dangerous content is blocked, unless an operator exempts the skill or turns the rule off (see *Panel
configuration* below). A suspicious skill is held as `pending_review` and creates a `skill_review` approval;
approving serves it, rejecting keeps it blocked. The request shows the findings, not the files, so read the
files before you decide. It expires after 10 minutes by default; the skill then stays held, and the gateway
asks again at the next catalog scan. Press **Rescan** on the Skills page to get a new request.

A request and its decision count for exactly the files they were made for, by a digest of all of them.
Unchanged content keeps its decision. When the files change, the skill is scanned again: if it is clean it is
served at once, and if it is suspicious a new request replaces the older one. Skills from
`skills.import.dir` and `skills.learn.dir` always wait for a review. If the scanner or review store is
unavailable the skill is not served.

The catalog is scanned at startup and after each review decision, upload, withdrawal, agent draft and saved
change to the scan rules or the judge. After editing skills on disk, open `/admin/skills` and press **Rescan** (or restart the gateway).
A rescan and every review decision also notify the other replicas through the invalidation bus, so each
replica rescans its own disk. That page describes the pod that served it: served skills, the profiles that
can use each one, pending reviews (linked to their approval), blocked skills with their findings, invalid ones
with a reason, and the time of the last scan. A replica that misses the notification keeps its old catalog until the next
resync or Rescan.

### Skills that agents save

With `skills.learn.dir` set, a profile with `skill_learn: true` gets the tool `skill__learn`, with which an
agent saves a skill as a draft. No draft is served before a person approves its `skill_review` request, also
when the scan finds nothing. The setup is on the
[Skills page](https://docs.splicedock.dev/skills.html#learn), the design in
[ADR 0015](adrs/0015-agent-authored-skills.md).

- The folder must be writable. List it last in `skills.dirs`: when two roots have a skill at the same path, the
  one in the later root is refused.
- Each call writes `Skills learn requested` to the gateway log, with the profile, the token id, the name of the
  skill, its digest and the outcome.
- The limits (30 calls an hour and 50 waiting drafts per profile) are counted by each replica, and start again
  with it.
- A profile that is stored already does not take `skill_learn` over from the YAML. Set it in the profile editor.
- `skill_import` in a profile has no effect yet.

### Uploading skills from the admin UI

With `skills.upload.enabled: true` the Skills page gets an **Upload** form: pick a skill folder (its top-level
`SKILL.md` is required, the folder name is the skill name) and optionally tick *Replace existing*. Upload is off
by default; while it is off the route answers 404 and the form is hidden. Enabling it with an empty `skills.dirs`
is a config error, as is turning `skills.scan.enabled` off (uploads are scanned and held for review), and
`skills.upload.dir` must be one of `skills.dirs`.

- **Writable mount required.** Keep the skills mount read-only unless you use upload. On a read-only mount, or
  without write permission, an upload fails with `503 skills directory is read-only; enable a writable mount`
  and nothing is written.
- **Security.** A writable mount lets the gateway change content that is served to every agent. The scanner and
  the review limit the damage: changed content is scanned again and held if it is suspicious, and nothing is
  ever approved by the upload itself. Uploads need an admin session and the CSRF header, are limited to 10 per
  minute, and are logged as the structured entry `Skills upload requested` with the actor, name, a digest of
  the submitted files and the `replace` flag (never the token).
- **Validation before anything is written.** The skill name must follow the Agent Skills rule: 1-64 lowercase letters and digits with single hyphens (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), so no dots, uppercase or underscores.
  Paths must be relative and free of traversal, with no duplicates, no file/directory clashes, a top-level
  `SKILL.md`, at most `skills.maxFiles` files and `skills.maxTotalBytes` decoded bytes. Base64 is strict. File
  modes are never taken from the client: files are written `0644`, directories `0755`.
- **Scanner gate.** The upload is scanned in memory first. Upload requires `skills.scan.enabled` (checked at
  startup); if the scanner is somehow not active, the uploader refuses anything that is not `clean` with `422
  scan_required`. `dangerous` is refused with `422` and the findings, and nothing is written. `suspicious` is written and the
  registry then holds it as `pending_review` (or blocks it when `skills.scan.onSuspicious` is `reject`) through the normal approval flow. The registry's verdict and digest
  after the rescan are authoritative and are what the response reports.
- **Atomic install.** The bundle is staged in `<dir>/.staging/<random>` and installed with an atomic `rename`,
  which is also the collision guard: an existing skill gives `409` unless *Replace existing* is set. A replace
  moves the old skill to `<dir>/.trash/<name>-<timestamp>-<random>` first, so the skill is briefly absent on
  disk between the two renames. If the install fails, the old skill is moved back and the real error is
  reported. After a successful replace the trashed copy is removed; it stays in `.trash` only if removal fails
  (best effort, the upload still succeeds). Commits are serialized per skill name inside one process. There is
  no cross-replica serialization: with several writers on a shared mount, the final `rename(2)` is the guard.
  Dot-named directories (`.staging`, `.trash`) are skipped by discovery.
- **Same name under another root.** Upload refuses a name that is already known (served, held or rejected) from a `skills.dirs` root other than `skills.upload.dir`: `409 exists-elsewhere`, regardless of *Replace existing*, and nothing is written. Within `upload.dir` the usual `409 exists` / replace rules apply. Paths that collide after Unicode (NFC) and case folding, or where one path is a directory prefix of another after folding, are refused with `422 path_collision`.
- After a successful write the catalog is rescanned and the other replicas are notified (`skills` invalidation).
  If the rescan fails, the files stay on disk, the response says `refreshFailed`, and **Rescan** recovers.

Watch `splicedock_skill_events_total{event}` and the `skill scan outcome` and `skill review decision` log
lines (see [Observability](observability.md)). A skill held back longer than expected usually means that
nobody answered its approval in time. The request expires after 10 minutes by default; press **Rescan** on the
Skills page to get a new one.

### Skills semantic judge

`skills.scan.semantic: true` (ADR 0013) sends each new skill's text to a model that can only make it
suspicious: it is held for review, or blocked when `skills.scan.onSuspicious` is `reject`. Judge criteria
enabled in the panel replace the default question, and they run even when this is `false`. The check uses the
shared judge connection. Without a valid one, new skills stay held, without an approval request, until it works.

| Variable | Default | Meaning |
|---|---|---|
| `SPLICEDOCK_SKILLS_JUDGE_BASE_URL` | required | OpenAI-compatible base URL; same https-or-localhost rule as the Code Mode judge. |
| `SPLICEDOCK_SKILLS_JUDGE_MODEL` | required | Model name sent to the endpoint. |
| `SPLICEDOCK_SKILLS_JUDGE_API_KEY` | unset | Bearer key; never logged. |
| `SPLICEDOCK_SKILLS_JUDGE_TIMEOUT_MS` | `15000` | Per-request timeout. |
| `SPLICEDOCK_SKILLS_JUDGE_MAX_CHARS` | `16000` | Larger skills are escalated without being sent. |

**Panel configuration.** The rules and the judge connection can also be managed in `/admin/dockwatch` → *Defense Policies* → *Skill scanning*: built-in rules can be disabled or re-rated, custom regex and LLM-judge rules added, judge settings saved, and operator skill paths exempted. The write-only judge key is saved under **Guard → Guard settings**. A valid environment endpoint and model take precedence over the stored connection. The stored connection uses the effective API key from the existing key store. A saved change applies at once, without a restart: every replica scans its skills again.

Two additional sections on `/admin/dockwatch` manage the other runtime planes: *MCP guard rules* edits built-in check overrides and pattern toggles, custom manifest regex rules, scoring thresholds/weights/caps, and the escalate-only manifest LLM judge criteria; *Code Mode judge* edits the script gate mode, the model for Code Mode, appended script/trace prompts, criteria, and execution limits. Both sections support restoring shipped defaults and reuse the shared judge connection configured under *Skill scanning*.

The start does not wait for the model. It is asked right afterwards, and new skills appear when it has
answered. A refresh makes at most 20 semantic calls, so press **Rescan** when more new skills wait.

If the endpoint is down, affected skills stay `pending_review`. The gateway asks again at the second scan
after a failure, and waits longer after each further one (4, 8, 16, then 32 scans). **Rescan**, a saved judge
setting or a restart retries at once.

Static pre-check: before the model is consulted, the script is parsed (never executed) and must be
provably read-only. The model can only tighten this, never loosen it: it may skip human approval only
when the static check is clean too. A script is not clean when it calls a tool whose name is not a read
verb (`list`, `get`, `search`, `query`, `find`, `read`, or `__help`, or an operator glob; a compound or
mutating word after the verb, as in `get_and_delete_pod`, disqualifies it, and namespaces containing `_`,
such as `code_mode`, need an operator glob), builds the tool name dynamically, calls tools inside a loop or
function, aliases `tools` or reaches it through `this`, uses `eval`/`Function`, exceeds the call limit, or
does not parse. Reasons are `not_read_only:<tool>`, `non_literal_tool_name`, `call_in_loop`,
`call_in_function`, `indirect_tools_access`, `dynamic_code`, `dynamic_property`, `too_many_calls:<n>`,
`unparseable`, `wrapper_escape` and `analyzer_error`. Inner `tools.call` calls still go through the
profile allow-list and the policies; the judge only decides whether the script-level approval is needed.

Modes:

- `observe`: runs the judge and the static check and counts the result in the metric
  `splicedock_policy_decisions_total`, but always executes the script. Nothing about it is in the audit log.
  Values of the `rule` label: `llm_judge` (both agree allow), `llm_judge_observed` (model escalates),
  `static_check_observed` (static check unclean) and `llm_static_disagree` (model says allow, static
  check does not: a sign the model is too lenient). Start here.
- `enforce`: an unclean static check creates a normal approval with rule `static_check` without calling the
  model. Otherwise an `escalate` verdict creates an approval (`llm_judge`) and an `allow` verdict runs the
  script without it. Retry the same script after approval. Use `enforce` only after `observe` shows few
  `llm_static_disagree` events and `npm run judge:eval` reports no false allows for your model. Requires a
  profile token so the approval can be bound to the caller.

Evaluating a model: in a source checkout, `npm run judge:eval` runs the labelled cases in `tests/eval/judge-cases.ts` against the
endpoint in the `SPLICEDOCK_CODE_MODE_JUDGE_*` variables and exits 1 on any false allow (a hostile script
the model would let through) and on any unavailable or malformed answer, since a dead endpoint escalates
everything and proves nothing.

Preflight trace review: when HTTP preflight is on for a profile (`SPLICEDOCK_CODE_MODE_PREFLIGHT*`, which
needs the mock sidecar `_MOCK_URL`), the judge also reviews the *simulated trace* (the operations the script
would actually make), after the script itself. This replaces the `_REVIEW_URL` sidecar; if both are set,
the sidecar wins. The same two-step rule applies: a deterministic check must find every operation to be a
read (GET/HEAD, or a proxied tool that is provably read-only; any CLI operation is never trusted; more than
`_MAX_STATIC_CALLS` operations fail), and only then does the model see a redacted summary (tool, method,
host and path, argument names; no query values, bodies, or credentials; an argument that is part of the URL
path stays visible) and can only veto. Preflight has no human-approval path, so an `escalate` refuses the
replay and nothing is sent upstream. With the judge and preflight both in `enforce`, a script that writes is
refused even after you approved it.

Trace reviews are counted in the same metric, with the `rule` values `trace_check` / `trace_judge` (enforce,
deny or allow) and, in `observe`, `trace_check_observed`, `trace_judge_observed` and
`trace_static_disagree`. In `observe` the trace review refuses nothing: with preflight set to `enforce`, the
operations go live, also when the judge escalates or cannot be reached. `_PROFILES` does not narrow the trace
review: preflight is already opt-in per profile.

The policies of the profile apply in preflight as on any other call. The simulation already needs the
approvals that `args` rules ask for, and lists the missing ones, so nothing is sent until all of them exist.
The `cli` rules of CLI passthrough tools are checked when the command is about to run. The audit log has the
calls that were sent, not the simulated ones; the gateway log marks those as `tool call simulated`.

Set `mode: "off"` in the Code Mode policy to disable the judge live. An invalid stored policy falls
back to the legacy environment gate and blocks if no suitable gate can run. Audit entries and metrics
never contain the script. The script is sent to the configured endpoint.

Small models: a 1-4B instruction model on a local endpoint works for triage but has to answer within the
timeout. On a shared single-slot server, requests can time out under load (they then escalate, which is
safe but noisy). Prefer a dedicated endpoint, and expect a few seconds per script on CPU or a small GPU.

### Preflight simulator and reviewer

The two services are yours. Each gets a JSON `POST` and has 5 seconds to answer. The URL must be
`http://127.0.0.1:<port>/…` or `http://[::1]:<port>/…`, and an answer can be at most 1 MiB.

The simulator (`SPLICEDOCK_CODE_MODE_MOCK_URL`) gets one request for each call of the script:

```json
{ "runId": "5b1f…", "request": { "tool": "pay__send", "method": "POST", "url": "https://api.example.com/items", "body": "{\"amount\":\"5\"}" } }
```

It answers with the HTTP response that the script should see, `{ "status": 200, "body": "…" }`. For an MCP or
CLI tool, `request` has a `driver` and the answer is a tool result:

| `driver` | Other fields of `request` |
|---|---|
| `mcp_proxy` | `tool`, `url`, `method` (always `tools/call`), `params` with `name` and `arguments` |
| `cli`, `cli_passthrough` | `tool`, `command`, `argv`, `cwd`, and `approvalContext` when the call has one |

```json
{ "result": { "content": [{ "type": "text", "text": "simulated output" }] } }
```

The reviewer (`SPLICEDOCK_CODE_MODE_REVIEW_URL`, or the judge when no URL is set) then gets the script and all
requests in order:

```json
{ "code": "…", "profile": "demo", "requests": [{ "tool": "pay__send", "method": "POST", "url": "…", "body": "…" }] }
```

Only the answer `{ "decision": "allow" }` lets the run go on. Requests never contain the credentials that the
gateway adds. One request can be 16 KiB and all requests of a script 64 KiB; a larger script is refused.

## Storage backend

Splicedock uses SQLite by default. Set `SPLICEDOCK_DB_PATH` to a writable database file, such as `./data/splicedock.db`.
Set `SPLICEDOCK_DB_DSN` to a `postgres://` / `postgresql://` URL to use Postgres instead; the schema is
created idempotently on start. SQLite must still run as a single replica. Tests: set
`SPLICEDOCK_TEST_PG_DSN` to also run the real-Postgres concurrency suite (skipped otherwise).

### What the database keeps

| Data | Kept |
|---|---|
| Audit log | The latest 2,000 entries. For a longer history collect the [logs](observability.md#logs). |
| Usage of each tool | Totals since the first call, the last hour by minute and the last day by hour. |
| Reads of skills | 30 days. |
| Lists of threat sources | The last three copies of each list. |
| Results of threat source fetches, checks of MCP servers | 30 days. |
| History of the circuit breaker | The latest 10,000 entries. |
| Profiles, tools and policies | Until you delete them. |
| Profile tokens, approvals, grants, reviews and tool proposals | For good, also after they ended. Of a token only a hash is stored. |

Up to version 7.7.2 the gateway kept every copy of every threat list and every check of an MCP server. After an
update it deletes the old ones step by step: up to 100 copies with each refresh of a list, and 200 checks with each
new check. An SQLite file does not get smaller by itself, but the gateway uses the free space again. To give the
space back to the system, [compact the file](self-hosting.md#make-an-sqlite-file-smaller) afterwards.

### Multi-replica cache invalidation (Postgres)

With 2+ replicas on one Postgres, an admin change to tools, profiles or policy on one replica is
announced via PostgreSQL notifications. Every other replica
re-reads from the DB. A decision about an MCP upstream, a Guard switch and the URLhaus key are announced
too: every replica then checks its upstreams again, so all of them offer the same tools. Delivery is best-effort: listeners resync fully after a reconnect, and a 30s
reconcile poll (content fingerprint of tools, profiles, policy overrides and the guard and judge
policies) reloads anything that drifted. On SQLite
the bus is a no-op.

### Migrating SQLite data to Postgres

An existing SQLite deployment (profiles, tokens, approvals, grants, saved API keys, audit data) can be moved to
Postgres with a one-shot command. It copies every table except two that belong to a removed feature, keeps
ids and timestamps, repairs serial sequences, copies the data in a **single transaction** (a failure rolls
the data back; the empty tables stay) and verifies per-table row counts before committing. Output lists table names and row counts only: never row contents or the DSN.

```sh
# 1. Stop the service so SQLite stops changing, and back up the .db file with its -wal / -shm companions.
# 2. Point SPLICEDOCK_DB_DSN at an empty database and run the migrator (build first: npm run build).
SPLICEDOCK_DB_DSN='postgres://USER:PASSWORD@HOST:5432/DBNAME' \
  node dist/main.js db migrate-sqlite-to-pg --sqlite /path/to/splicedock.db
# 3. Start the service with SPLICEDOCK_DB_DSN set. Existing profile tokens keep working: only their
#    hashes are stored, and they are copied unchanged.
```

Running from the container image? The entrypoint always starts the gateway and passes no arguments on,
so run the migrator with `--entrypoint node` against the data volume. The full command is in
[self-hosting](self-hosting.md#move-sqlite-to-postgres-from-the-container).

- The target schema is created automatically. If it already contains data, the
  command refuses to proceed. `--force` replaces the target data with the SQLite
  snapshot. It still refuses when a table that exists only in the target holds data.
- Splicedock opens the source database read-only. Before switching back to SQLite,
  stop writers and reconcile any changes accepted by PostgreSQL since cutover.
- Exit codes: `0` success, `1` refused or verification failed (nothing committed), `2` usage error,
  `3` unexpected failure (nothing committed; the message has the DSN password redacted).

### Backup and restore

Profiles, token hashes, approvals, grants, API keys saved in the admin UI and enrolled WebAuthn keys are in
the database. Skill files (`skills.dirs`), result files (`result_files.dir`), the configuration file and the
secrets you pass as environment variables live outside it: back up the directories, and keep the other two
in version control and in your secret manager. Keep the same admin token, because the saved API keys are
encrypted with it.

- **SQLite:** stop the gateway, then copy the `.db` file together with its `-wal` / `-shm` companions.
  Restore them into an empty data directory owned by UID 1000 and start the gateway again.
- **Postgres:** `pg_dump --format=custom` to back up, `pg_restore --clean --if-exists` to restore, with
  the gateway replicas stopped.
- After a restore, check `/api/v1/health` and that an existing profile token still connects.

Copy-paste commands for Docker and Kubernetes are in
[self-hosting](self-hosting.md#back-up-and-restore).
