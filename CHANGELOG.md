# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [8.2.1] - 2026-12-27

### Fixed

- **Ids are no longer masked in links and logs.** MCP Guard took many ids for secrets when they also stood in a link, and ULIDs
  almost everywhere. The agent could not use them in the next call. A value that a result calls an id, a cursor or a page token now stays
  wherever it stands. A UUID, a ULID, an id of MongoDB and the address of a Google document are recognized without a name.
- **JSON in a text stays valid.** When a server answered with JSON in a text, a commit or an id after a line break was often masked, and the
  JSON was broken after that. A key after a line break was missed. Both are fixed.

### Added

- **`allow_secrets: true` on an `mcp_proxy` server** lets agents read the secrets that it returns, for example from Vault. Its results are neither
  masked nor blocked. All other servers stay as they are.

## [8.2.0] - 2026-12-27

### Changed

- **MCP Guard masks secrets in results** instead of blocking the whole result. The agent gets
  `[secret-1a2b]` in place of the secret, the rest of the answer, and a line that explains it.
  [sito](https://github.com/kamilrybacki/sito) finds the secrets, also short passwords and keys
  without a known form, which reached the agent before. It comes with Splicedock, in the image and in the
  npm package. With the new switch **MCP guard masking** off, a result with a credential in one of the six
  known formats is blocked as before. See [ADR 0021](docs/adrs/0021-mask-secrets-in-results.md).

### Added

- **`npx splicedock demo`** starts a gateway with made-up data, no configuration needed. A pretend agent makes
  three calls: one runs, one is denied and one waits for your **Approve** or **Reject** in the Admin UI. It only
  listens on this computer and deletes its files when you stop it. The image takes the same argument:
  `docker run ... ghcr.io/kamilrybacki/splicedock demo`.
- **A review says what to read first.** When a new or changed MCP server waits for approval, the review on the
  Guard page shows the passages of up to three tools that look most like an order to the model, such as "read this
  file first and do not tell the user". A small neural network picks them. It never holds or approves a server. See
  [ADR 0022](docs/adrs/0022-hooks-in-rust.md).
- **Page tokens, cursors, ids and signed links stay.** They look like a secret, but the agent has to send them
  back with the next call.
- **A placeholder cannot be sent back.** With MCP Guard and masking on, a call of any tool with
  `[secret-1a2b]` in its arguments is refused with `outbound-placeholder`, so an agent cannot write it over the real value.
- The log says when the arguments of a call to an MCP server have secrets in them that no pattern
  knows. The call still goes through.
- `splicedock_mcp_guard_events_total` has the events `mask_result_secret`, `mask_unavailable`,
  `deny_outbound_placeholder` and `observe_outbound_secret`.

## [8.1.0] - 2026-12-26

### Added

- **Miswires is a built-in threat source.** [Miswires](https://miswires.fyi) is an open list of
  malicious agent skills and MCP servers, by the author of Splicedock. It has a card with a switch
  at the top of **Guard → Protections → Sources & Wizard**, and it is off until you switch it on.
  Guard then looks up the hosts of your MCP servers in it, and the packages, repositories and sites
  that your skills mention. It starts in `audit` mode, and it needs `mcp_guard.enabled: true`. If you
  added a source with the id `miswires` yourself, it stays as it is until you use the switch. To
  change it, save it under another id.

## [8.0.0] - 2026-12-25

### Upgrade notes

Back up the database, update, and then read the warnings that the log shows after the first
start. Most of them name a setting that the gateway ignored without a word until now.

- **`skills` globs of a profile** match the path and the URI of a skill from an MCP server, not
  its bare name. Name the path, for example `acme/**`.
- **`http` and `cli` calls without a required parameter are refused.** An `http` tool that is
  not a `GET` also needs its path parameters. Set `default: ""` where the path may end there.
- **Two entries under `tools` with one name:** the last one is used. Look for
  `config tools share a name` and `refresh_names_taken` in the log.
- **Held calls in the audit log** have the decision `approval`, not `deny`. Adapt filters and
  alerts.
- **Errors of the admin API** all have the form `{"error": {"code", "message"}}`. Adapt scripts
  that read `statusCode` or `message` at the top.
- **An API that redirects to another server** gets the request without the credential. Point
  `url` at the final server if it needs one.
- **`SPLICEDOCK_REQUIRE_POSTGRES`** is on with every value except `0`, `false`, `off` and `no`.
  The gateway then does not start without `SPLICEDOCK_DB_DSN`.
- **An empty `SPLICEDOCK_DB_PATH`** means the default file,
  `/var/splicedock/data/splicedock.db`. Check that the gateway can write there.
- **`APPROVAL_TTL_SEC`** takes only whole seconds. `10m` used to mean ten seconds; now the
  configuration applies.
- **`splicedock` with an argument that it does not know** does not start.
- **The metrics** `splicedock_sessions_active`, `splicedock_sessions_total` and
  `splicedock_upstream_connections_active` are gone. Nothing ever set them.
- **An SQLite file** keeps its size although old threat lists are deleted. To give the space
  back, see "Make an SQLite file smaller" in [self-hosting](docs/self-hosting.md).

### Added

- **Parameters of `http` and `cli` tools can be numbers and booleans.** `format: number` or
  `format: boolean` tells the agent the type, refuses a value that does not fit, and puts
  it into a JSON body as such. Until now a parameter was text or an object, so an agent that
  followed the description sent an amount as text, and a numeric `args` rule counts text as
  a match.

### Fixed

- **An empty environment variable counts as not set.** With an empty `SPLICEDOCK_DB_PATH`, as
  a compose file without the value passes it, the gateway kept tokens, approvals and settings
  in a temporary database that was gone after a restart. An empty `SPLICEDOCK_BIN` lost the
  folder for installed commands, and an empty `SPLICEDOCK_GRANT_THRESHOLD` stopped the start.
  Only an empty `SPLICEDOCK_DB_DSN` still stops it.
- `splicedock --help` and `splicedock --version` answer, and an argument that the command does
  not know, such as `--config`, ends with the usage text. All of them were ignored and the
  gateway started.
- Profiles and learned-grant exceptions are listed by name. Their order in the admin UI and in
  the exported manifest changed with a restart.
- A mistake in the YAML is one sentence in the log, such as
  `tools.github.auth.token: missing, expected object`. It was a block of JSON, with the number
  of the tool in the list and not its name.
- An error about the SQLite file names the file. `unable to open database file` alone did not
  help to find a volume that the gateway cannot write. An MCP port that is in use ends the start
  with `startup failed` in the log, as every other error does, and not with a bare stack trace.
- **The gateway says which variable it cannot use.** It ignored wrong values without a word,
  or read `APPROVAL_TTL_SEC=10m` as ten seconds. A warning at the start now names the variable
  and what applies instead. That covers the log settings, `SPLICEDOCK_DRAIN_TIMEOUT_MS`,
  `SPLICEDOCK_GRANTS`, `VAULT_ADDR`, the keys for phone notifications and for URLhaus, the
  starter pack and the settings of the review models and of the Code Mode simulation.
  Any value of `SPLICEDOCK_REQUIRE_POSTGRES` except `0`, `false`, `off` and `no` turns it on;
  until now only `1` did.
- **Tokens from a file work.** A Kubernetes Secret made from a file ends with a line break.
  With one in the admin token, nobody could sign in, and nothing said why. The gateway drops
  the line break of the admin, metrics and Authelia values, of `basic` credentials, of the
  AppRole of Vault and of the keys of threat sources.
- `VAULT_ADDR` can end with a slash. The AppRole and Kubernetes logins did not work with one.
- **Traces that do not arrive show up in the log**, once with the reason and once when they
  arrive again. An OTLP endpoint without `http://` or `https://` gives a warning at the start;
  it exported nothing without a word or stopped the start. Header values can be
  percent-encoded, as in `Authorization=Basic%20...` from the guides of many collectors.
- **Phones can turn on approval notifications again.** Since the 7.1.0 redesign
  `/admin/swipe` redirects to `/admin/approvals`, but the button that subscribes a
  device to Web Push stayed behind on the old page, so no new device could subscribe.
  The pending queue on `/admin/approvals` now has an **Enable notifications** button.
  It shows when the browser supports push and the gateway has VAPID keys.
- Tapping an approval notification reloads the approvals window when one is already
  open. It used to only bring that window to the front, still showing the old queue.
- **A used-up learned grant no longer blocks the next one.** A grant that had spent its
  20 uses kept new ones from forming until its three days were over, so an operation
  that runs every hour asked a person each time for about two days. The grant now ends
  at its last use, and three new manual approvals form the next one. Automatic runs
  still never count as evidence, and the limits of a grant stay at three days and 20
  uses (ADR 0009).
- **A skill review counts only for the files it was made for.** The request now names the
  digest of the skill's files, and a decision applies to that digest only. When the files
  change and need a review again, a new request replaces the open one. When a request
  expires, the next catalog scan or **Rescan** creates a new one; until now that took a
  restart.
- A saved scan rule or judge setting makes every replica scan its skills again at once, and
  **Rescan** asks a judge again that did not answer before, without the back-off.
- The Skills page shows the findings of the version it holds, not of a newer or older one,
  and says why a clean imported or learned skill waits. **Withdraw** appears only for skills
  in the folder it can write to. Uploading to a read-only mount answers `503` with the
  reason, not `500`.
- **Code Mode preflight asks for the approvals that `args` rules need.** With
  `SPLICEDOCK_CODE_MODE_PREFLIGHT=enforce` a call that such a rule holds was sent once the
  review service had allowed the script. The simulation now needs the approvals and lists
  the missing ones, and nothing is sent until all of them exist. The calls that are sent are
  in the audit log. A stopped run says which refusal or script error stopped it.
- **A call to an MCP server is not repeated when it may have run.** After a broken
  connection, an answer that did not come within 60 seconds or an error answer, the gateway
  opened a new session and sent the same call again. It now does so only when the server did
  not take the call. Otherwise the agent gets the server's error, or a note that the call may
  have taken effect. The setting `retry` of an `mcp_proxy` tool still allows repeats.
- **An MCP server that does not answer no longer keeps the gateway from starting.** The
  gateway asked its servers one after another and waited a minute for each, up to four times
  during a start. With one silent server the start took 61 seconds, 121 with MCP Guard and
  241 with `skills.upstreams` as well, longer than the liveness probe of the documented
  Kubernetes manifest allows. It now asks all servers at once and waits at most ten seconds
  for all their tools and skills together. Admin requests that check a server have the same
  limit. The tools and skills of a slower server are added when it has answered.
- **The start does not wait for the model that reviews skills.** The gateway asked it about up
  to 40 new skills, one after another, before it served anything. With a model that does not
  answer that took up to ten minutes. The model is now asked right after the start, and new
  skills appear when it has answered.
- **All tools of an MCP server are listed.** A server may send its tools in pages. Without
  MCP Guard the gateway read only the first page, and the other tools were missing without
  a word.
- **Every replica follows a decision about an MCP server.** After an approval, a rejection,
  a changed Guard switch or a new URLhaus key, the other replicas kept their old list of
  tools until their next refresh, up to ten minutes later. They now check their servers at
  once, and two replicas that check a new server at the same moment both list its tools.
- Skills of an upstream stay readable while the gateway scans that upstream again.
- `tools/list` is sorted by name. The order used to depend on which server answered first.
- **An `http` or `cli` tool checks its parameters before it sends or runs anything.** A call
  without a required parameter went out with an empty value, so `DELETE /items/{id}` became
  `DELETE /items/` and `/data/{dir}` became `/data/`. It is now refused. In the path of a
  URL and in a command an empty value counts as missing. A path value of `.` or `..`, which
  would address another resource, is refused as well. An `http` tool that is not a `GET`
  needs its path parameters also without `required: true`, unless they have a `default`;
  `default: ""` lets the path end there.
- For an `http` or `cli` tool the argument `null` means that the parameter is left out, for
  the `args` rules as well. It was sent as the text `null`, for example `DELETE /items/null`.
  A `json` parameter still sends it.
- Two entries under `tools` with the same name no longer mix. With two MCP servers called
  `up`, the gateway listed the tools of one and sent the calls to the other. The last entry
  is used now, and the log says so.
- An `http` or CLI tool keeps its name when an MCP server offers a tool with the same one.
  The tool of the server used to take its place, and when the server dropped that tool, the
  configured one was gone as well until a restart. The log names such tools.
- An MCP server or a namespace whose name contains two underscores, such as `my__db`, works.
  Its calls went to the server `my`, and its tools could disappear from the list. When the
  server `my` offers a tool `db__read` as well, `my__db__read` is still the tool of `my__db`,
  and the log names the other one.
- A tool `db` in the namespace `my` and an MCP server `my__db`, both added in the admin UI,
  no longer replace each other. They would share one saved entry, so the second is refused
  with `409`, and deleting one leaves the other alone.
- The read-only check of the Code Mode judge looks at the name of a tool without its
  namespace or server, also when that contains two underscores. A name such as
  `search_replace` no longer counts as a read.
- A proposed tool that one admin rejects while another approves it is not added.
- The admin UI finds the policy of a CLI when an MCP server has the same name. The YAML
  export has one entry for an MCP server or a CLI, and not one for each of its tools.
- **The skills of an upstream that could not be reached follow by themselves.** They used to
  be missing until the next scan, for example when both started at the same time. The
  gateway asks again after ten seconds, and then less often, down to every ten minutes.
- `tools/list` never names a tool twice. A tool with the name of one of the gateway's own,
  such as `approvals__wait`, made some clients refuse the whole list. Code Mode does not offer
  such a tool to a script either.
- **A credential never shows up in an error.** A `bearer` or `header` value that does not fit
  into an HTTP header, because it has a line break in the middle, is refused with the code
  `secret_invalid`. The value itself is in no error text and no log line. Spaces and line
  breaks around a value are removed. An `http` tool with a user name or a password in its
  `url` cannot work. Its error now points to `auth` with the type `basic` and does not
  repeat the address.
- An `http` tool says why it has no result, for example `ENOTFOUND`, an expired certificate or
  a timeout, where the agent used to read only `fetch failed`. If the request was sent, the
  error adds that the call may have taken effect, also when the API then redirected to a
  dead address or a repeated attempt failed. Such an error is a failed result now and not a
  protocol error, after which some clients send the call again.
- `timeout_ms` of an `http` tool works up to its limit of 20 minutes. Every call ended after
  five, because the HTTP client of Node.js has a limit of its own.
- An `http` tool with a key in a header sends the key only to the server in its `url`, not
  to another server that the API redirects to. A redirect from `http` to `https` on the same
  host keeps the credential, whatever its type.
- A `cli` tool fills in the parameters it declares and nothing else. Other braces in `args`,
  as in `awk '{print}'`, were taken for a parameter. Names with a dash, such as
  `{max-count}`, work now.
- Long output of a `cli` tool keeps its letters. One that is not ASCII sometimes became `�`.
  When a command prints more than 10 MiB, the text ends with a note that it is cut. The rest
  used to be missing without a word, also for `cli_passthrough` tools.
- The `url` of an `http` tool may hold a query of its own, and the same parameter more than
  once.
- `result_files` keeps a file that one result refers to when another result with the same
  file fails, and stores the same file for several calls at once. Such calls used to fail
  with `ENOENT`.
- The log says why Vault is unavailable: no address, no token, a refused login, or no
  connection. The agent still gets only the code.
- A failed call no longer ends the other calls that run on the same MCP session, an error
  answer no longer throws the session away, and a server that was down while the gateway
  renewed its credential works again without a restart. Code Mode preflight opens the
  connection to an MCP server itself, and does not need an earlier call any more.
- **The approver sees the whole call.** The card for an `args` rule cut text after 200
  characters and all arguments after 1000, so the end of a long call was invisible. It now
  shows everything and hides only the parts that look like secrets. Names such as
  `issue_key`, Kubernetes object names and UUIDs stay readable.
- **A request says when it needs a security key.** The approvals page showed **Standard** for
  every waiting request, and the Overview did not tell them apart either. Both now do, and so
  does the **Approve** button. A request also names the profile that asks, puts an argument with
  a space in quotes, and keeps the order of arguments in Hebrew or Arabic. Characters without a
  visible form, and letters of another alphabet inside a Latin word, are written as codes such as
  `\u200b`.
- **The gateway stops while the Audit page is open.** The live feed of the page kept it running
  until Docker or Kubernetes killed it. The feed now ends at once, and other requests to the
  admin port get three more seconds after the last call.
- **Nobody is asked to approve a call that cannot run.** When an `args` rule holds a call that the
  `cli` rules deny, that lacks a required parameter, or that has an argument longer than Linux
  allows (131,071 bytes), the agent gets the reason at once. You used to approve such a call first,
  and then it failed, for example with `spawn E2BIG`. The agent also learns when its arguments are
  too long for the `args` rules, which deny them as before.
- **The pages for security keys work on a phone and give their reasons.** The page that enrolls
  a key says why it refused one, and shows the id of a new key. The page that approves with a key
  says when no enrolled key can approve, the link no longer works, or too many checks failed, and
  when it does not know whether your decision arrived. Only a failed check of a key counts as an
  attempt, not an error inside the gateway. A used link opens a page that explains it, not JSON.
  `GET /api/v1/webauthn/credentials` lists the enrolled keys.
- The order of the certificates in `server.consent.hardware_roots` no longer decides which keys
  can be enrolled. A key that sends its intermediate certificate was refused when the list named
  that one before the root. A certificate that lost its line breaks, as in YAML without `|`, is
  read as well.
- **An approval for an `args` rule is spent when the call leaves the gateway.** For an
  `http` tool it was spent before the credential was read, so a missing credential cost
  the approval. For CLI tools it was never marked as used, and when a `cli` rule held the same
  call as well, the first approval was lost while you gave the second one.
- **A first threat source without data no longer blocks the MCP upstreams.** On a gateway
  that has only custom sources, every call was refused with `evidence-stale` until one of
  them had loaded, also in `audit` mode. A custom source without data now has no effect, as
  documented.
- A changed mode of a threat source takes effect at once, on every replica. Admitted servers
  used to keep the old mode until their next check.
- **A threat list that gets shorter is accepted in the end.** When more than 10% of the entries
  were missing, the gateway refused the new list, and went on refusing it as long as the source
  stayed that short. New entries never arrived, and MCP Guard hid every MCP server once the list
  in use was a day old, if the source was a built-in feed. The gateway now accepts such a list
  after three refresh intervals, or shortly before the one in use gets too old. It accepts it at
  once after you change the source. An empty list never replaces one with entries.
- **The database does not keep every threat list it has ever loaded.** A list with 60,000 entries
  added about 8 MB with each hourly refresh. Three copies of a list are kept now. The results of
  refreshes and the checks of MCP servers are deleted after 30 days. An existing SQLite file
  keeps its size until you compact it, see [operations](docs/operations.md#storage-backend).
- The event log on the Guard page lists a threat source that could not be fetched, with the
  reason. Only the log of the gateway named it. A source that answers `429` is asked again after
  at least a minute and at most an hour.
- **The Deactivate button of a threat source works.** The gateway refused what the page sent, so
  a source could not be switched off. Requests without a body may now name JSON as their type.
- **Validate** and **Test** say why the list of a threat source could not be read, for example
  `http 404`, and name each mistake in the definition. Both used to say "The definition is not
  valid" for everything, and showed `[object Object]` after five tries in a minute.
- The Sources page can show a version before you activate it, with the name of who saved it.
  For a source in `review` or `block` mode an agent can only save a draft, and that draft
  could not be read there. Save refuses code that cannot be loaded, and the page says when
  the gateway does not fetch sources at all.
- **The audit log tells held calls from denied ones.** A call that waits for a person was
  recorded as `deny`. It is `approval` now, so the filter and the "Sent to approval" count
  on the Audit page work, and "Recent blocks" on Overview lists only denied calls.
- Refusals that come before the policy rules are in the audit log: a command outside
  `server.cli_whitelist`, which was recorded as allowed for a `cli` tool, the credential-print
  denies and `broker_required`. A denial by an `args` rule also writes a log line.
- The gateway names the configuration keys that it does not know in the log line
  `config keys ignored`. A key in the wrong place, such as `require_strong` on a tool, was
  dropped without a word. The line also names `server.consent.min_human_latency_ms`, which
  loads as before and never had an effect.
- A circuit breaker that cannot reach its storage writes an error line. The metrics
  `splicedock_sessions_active`, `splicedock_sessions_total` and
  `splicedock_upstream_connections_active` are gone, because nothing ever set them.
- **Each Code Mode script runs in a sandbox of its own.** All scripts used to share one, and
  a script that recursed too deeply could damage it: later scripts then returned `null`
  until the next restart. Too deep recursion now ends only that script, with
  `stack overflow`. The stack limit is 320 KiB instead of 512 KiB, which the sandbox could
  never use.
- **The code of each threat source has a sandbox of its own, too.** A classifier or processor
  that recursed too deeply could stop all other sources until the next restart. Now only
  its own fetch fails, and its last snapshot stays in use.
- **A profile made with "New profile" or "Duplicate" stays after a restart.** Its saved
  manifest kept the `name` line, which the gateway refused when it started, so the
  profile and its tokens stopped working. Profiles that disappeared this way come back
  with the update.
- **The tool page can save a policy.** Its save, reset and dry-run buttons asked the server
  for a tool named `undefined` and failed. What the page saves is now what it loaded plus
  what you edited: `approval_subcommands` and `approval_subcommand_paths` have fields of
  their own, where the page would have dropped them. It refuses to save while a typed value
  is not added yet, and shows no subcommand fields for tools that take named arguments. A
  comma no longer splits an argument or a pattern: `^.{1,40}-prod$` became two patterns that
  match nothing.
- The dry run of a policy gives the answer of a real call. It says `allow`, `approval` or
  `deny`, and covers the `args` rules, the credential-print denies, `gh api` and
  `gh repo delete`. A draft that cannot be saved gets the reason that saving gives.
- **Guard → Automatic approvals** states the limits the gateway enforces, three days or
  20 uses. It used to say seven days. A grant without uses left is listed as "used up"
  instead of "active".
- The admin port opens the admin UI at `/` and `/admin` too. Only `/admin/` worked, and neither
  the README nor the quickstart named it. They do now.
- **The sign-in page says why a browser did not keep the session.** Over plain HTTP a browser
  drops the session cookie, and the right token led back to an empty form without a word. The
  page also names the variable that `server.admin_token_env` sets, not always the default one.
- **Guard → Automatic approvals** says why a change was refused. A failed **Revoke** or **Add**
  used to do nothing that you could see.
- **Every error of the admin API has the same shape**, `{"error": {"code", "message"}}`, also for a
  body that is not JSON, too many requests and an unknown path. When something fails inside the
  gateway, its log has the reason; until now nothing recorded it. The new
  [Admin API](https://docs.splicedock.dev/admin-api.html) page lists every route.
- Revoking a grant that does not exist answers `404` instead of `ok`. Changing a tool that does
  not exist answers `404`, and one from the YAML file or an MCP server `409`; both were `400`. A
  change that cannot be saved no longer stays in use until the next restart.
- The Overview says that its deny rate counts held calls.
- The **Overview** page no longer says "Everything is protected". It said so whenever no
  approval was waiting, even with MCP Guard off. The heading now tells how many calls
  wait for an approval, or that none do, and points to Guard for the protections.
- The **Guard** pages show what is running. On a gateway without `mcp_guard` every switch
  read "On" and the admission gate "Enforced", although nothing was checked. A switch that
  cannot act on this gateway now says "Not running". The admission gate says when MCP Guard
  is off, only audits, or has no built-in feed, and a stale feed is only called blocking
  when it holds something.
- The request for a skill review asks you to read the files of the skill. It used to say that
  the review "matched" the start of a checksum. The metrics page speaks of tool calls, not of
  "CLI calls", because it counts every tool. On a phone the tabs and the approval queue start
  with the current entry in view.
- The texts on the Guard pages match the code: which upstreams wait for a decision and what
  an approval releases, that the model in the Code Mode policy is used for Code Mode only, and
  that the judge key belongs to the shared connection.
- The Dockwatch switches in **Guard settings** no longer mention packages. Only the host
  of an MCP server is compared with the threat feeds.
- The skill pages of the admin UI say what the scan does: suspicious skills can be held
  or blocked, a review request expires, and the model reads 16,000 characters of a skill
  by default, not 32,000. The two bundled authoring skills name the current menu and say
  when a new upstream needs a second approval.
- The description of `code_mode__execute` tells agents that a call throws when its
  backend cannot be reached, and that a call that has started can still finish after an
  error or timeout. It used to promise that no operation is ever repeated.

### Changed

- **The name of an upstream's skill no longer matches a profile's `skills` globs**, only its
  path and URI do. A glob without a slash, such as `refunds`, used to let in
  `acme/billing/refunds` too. If a profile needs a skill of an upstream, name its path, for
  example `acme/**`. Your own skills still match by path, name or URI.
- The documentation and the description of the installed app no longer mention swiping,
  which also ended with the 7.1.0 redesign. Approve or reject with the buttons on
  `/admin/approvals`; `/admin/swipe` still redirects there.
- The documentation describes strong approvals as they work on that page: **Approve**
  opens the one-time consent page. There is no **get consent link** button any more.
- The README and the documentation were checked against the code and corrected where they
  promised more than the gateway does. The main points: what the audit log records and
  what it leaves out, when MCP Guard checks something and what it holds back, how skill
  reviews, credentials and strong approvals work, and what policy rules, the circuit
  breaker and Code Mode preflight do not cover. Configuration examples that did not load
  or start were repaired. The Guard page describes `mcp_guard.sensitive_namespaces`, which
  no page mentioned. Code examples show their title on phones as well.
- New in the documentation: the page **Admin API** with every route, a table of all
  [environment variables](docs/self-hosting.md), the fields of a profile, how an agent saves a
  skill with `skill__learn`, and how a proxy such as Authelia signs people in to the admin UI. A
  test compares the routes, settings and variables with the code. Tables no longer reach past the
  edge of a phone.
- [Security keys for strong approvals](docs/hardening/webauthn-runbook.md) is a guide for the
  person who looks after the keys: which keys work, how to enroll, test and revoke them, and
  what to do when they are lost. `SECURITY.md` says what to do when the button for a private
  report is missing.

## [7.7.2] - 2026-12-22

### Fixed

- MCP Guard no longer flips the admission subject of an upstream with a minted
  credential between discovery and tool calls. Each flip raised the subject
  generation, so a call that reconnected mid-way had its result discarded as
  `not-admitted` after the upstream had already executed it. The digest of such
  an upstream changes once on upgrade; reviews bound to the old digest no longer
  apply.

### Changed

- A call refused before dispatch as `not-admitted` is audited as
  `mcp_guard.not_admitted <subject>` (was `mcp_guard.not-admitted`), and the
  `mcp guard denied call` log line carries the subject.
- A withheld result now says that the call may already have run, why the result was
  discarded and where to look. The cause and subject are in the log and in the
  audit rule (`mcp_guard.not_admitted:<cause> <subject>`).
- The Code Mode tool description and README state that a failed `tools.call`
  returns `{isError:true}` instead of throwing.

## [7.7.1] - 2026-12-22

### Fixed

- **Calls no longer fail right after a threat-feed publish.** When the admission is bound to an older Dockwatch revision, a call or result release now waits (up to 10 s) for that one upstream to be re-assessed instead of being denied as `evidence-stale`. It is still denied if the upstream cannot be re-bound. A replica whose assessment is overtaken by a newer one no longer drops the tools of an upstream that is still admitted.

## [7.7.0] - 2026-12-21

### Added

- **Approvals points at held MCP Guard reviews** (#97). The pending tab shows how many MCP subjects are held and links to Guard → Protections, and a `not-admitted` call denial says where an admin approves the upstream.
- **`server.max_request_bytes`** sets the `/mcp` request body limit (#94). The default rises from 2 MiB to 8 MiB, and 413 logs carry `declared_bytes` and `limit_bytes`.
- **More detail in observability** (#94). `splicedock_skill_reads_total` has a `via` label (`resource` or `tool`), so reads through the skills tools are counted. `evidence-stale` denials carry the cause (`revision` or `snapshot`) and the stale sources.

### Fixed

- **Stale admin CSS bundle** (#92). CI now fails when the committed bundle no longer matches its sources (#93).

## [7.6.0] - 2026-12-19

### Added

- **MCP protocol 2026-07-28** (#88, shipped in #90). The gateway serves the new protocol era (SDK v2) alongside the legacy one on the same endpoint. Clients that negotiate 2026-07-28 get the `io.modelcontextprotocol/skills` extension and can call `skills/list`.
- **Splicedock skills as slash commands in Claude Code** (#90). Over the new protocol, Claude Code lists profile skills as `/splicedock:<name>` commands. Claude Code shows at most 100 skills per server.
- **Dockwatch authoring skill and tools know the sandbox library** (#81). The bundled `dockwatch-authoring` skill documents the sandbox additions and `dw` helpers, and `dockwatch__validate_source` returns advisory `warnings`.
- **Demos 11 to 14 and an agent install prompt** (#82 to #85, #90). These add an interactive `install-splicedock` skill, an agent install from zero, a skill picked up from a discovery hint, and skill slash-command suggestions in Claude Code.

### Fixed

- **The skills extension is advertised under `capabilities.extensions`** as SEP-2640 requires (#87, shipped in #90).

## [7.5.0] - 2026-12-18

### Added

- **TypeScript editor for Dockwatch source processors** (#76). The wizard edits processors in a CodeMirror editor with TypeScript types and checks, and the tool detail page shows the tool's description.
- **A small library in the processor sandbox** (#79). `URL` and `URLSearchParams`, `atob`/`btoa`, UTF-8 `TextEncoder`/`TextDecoder`, a `console` whose output goes nowhere, and `dw` helpers (`dw.host`, `dw.pkg`, `dw.refang`, `dw.isIP`, `dw.str`, `dw.list`). `dw.host` and `dw.pkg` return values in the gateway's normalized form, or `null`.
- **"What runs in the sandbox" panel and editor hints** (#79). The wizard lists what is and is not available, and the editor flags missing globals, `async`/`await` and non-deterministic calls. The hints are advice only.

### Fixed

- **Readable syntax highlighting in dark mode** in the processor editor (#78, shipped in #79).
- **The dry run no longer imports the sandbox adapter** (#78, shipped in #79).

## [7.4.1] - 2026-12-18

### Fixed

- **Quieter admin background** (#74). The contour lines and fill dots are much fainter, and the pointer ripple is softer. The signal glyphs are unchanged.

## [7.4.0] - 2026-12-18

### Added

- **Tool descriptions in the admin Tools table** (#71). Each row shows the tool's description, so you can tell tools apart without opening them.
- **Topographic ASCII background in the admin UI** (#70).

### Documentation

- **Demo: adding a custom OSINT source from scratch** (#72). The recording is in the demos gallery, a new "Add a custom source" section on the Guard page and the README.

## [7.3.0] - 2026-12-18

### Removed

- **System 1 shadow leftovers** (#68).
  - Migrations drop the `s1_shadow_log` table on Postgres and SQLite.
  - `server.shadow` is now rejected at startup with a message saying to delete the key. Remove it from your config before upgrading.

## [7.2.0] - 2026-12-18

### Removed

- **System 1 shadow mode** (#66). It never changed a decision and nothing used its agreement data.
  - Removed: `ShadowObserver`, the `splicedock_shadow_*` metrics, `/api/v1/shadow/summary` and the `SPLICEDOCK_SHADOW` kill switch.
  - New databases no longer get the `s1_shadow_log` table. An existing table is left in place.
  - `server.shadow` is still accepted and ignored for one release, so old configs boot. Remove it from your config.

## [7.1.0] - 2026-12-17

### Added

- **Skill discovery hints** (ADR 0019 phase 1), behind Config → Features → `skills.discoveryHints`, off by default. While it is off, the output is unchanged.
  - Each skill is linked to the tools it references: operator `attach`/`detach` overrides, frontmatter `tools`/`allowed-tools`, and `ns__tool` names in the SKILL.md body.
  - Linked tools in `tools/list` get one line naming related skills. Only names are added, never descriptions.
  - `initialize` `instructions` rank skills within a character budget, by pins, then linked tools in the profile, then 24h reads. The top skills get `name: description`.
  - `pin` globs announce skills that have no tool links.
  - Only operator-origin skills contribute descriptions and links.
  - Caps: 12 tools per skill and 3 skills per tool.
  - Metric: `splicedock_skill_hints_total{surface,skill}`.
- **Shadow model endpoint:** `server.shadow.endpoint` (http/https, optional) names a self-hosted model.
  - It receives only the redacted features, with no credentials and no redirects.
  - Its response is capped at 4 KiB.
  - Without it, shadow observations stay `unavailable`, as before.

### Fixed

- Shadow mode never had a model provider, so `splicedock_shadow_agreement_total` could not fire. `ShadowObserver.summary()` is now typed and returns numbers, not Postgres bigint strings.
- **Policies:** the audit author is taken from the authenticated admin. It used to come from a body field (`updated_by`) that a caller could forge.
- **Tool proposals:** approve or reject on a proposal that was already decided returns 409 `already_decided`. It used to report success. complete returns the row's actual status.
- **Shutdown:**
  - An empty `SPLICEDOCK_DRAIN_TIMEOUT_MS` means the 25 s default, not 0 ms.
  - A failing stop no longer skips the stops after it.
- **Skills:**
  - A local skill over its file or byte cap is recorded as a registry rejection. It used to vanish silently.
  - The startup rejection log line keeps its `message`.
- Upstream MCP results are typed as any content block (image, audio, resource), not text only.

### Changed

- CI typechecks the tests, enforces the 80% coverage thresholds, and runs the e2e suite.

## [7.0.0] - 2026-12-14

### Added

- **MCP guard audit-only mode** (Config → Features → *MCP guard blocking*, `mcp_guard.blocking`, default on). Off, the guard warns without auto-blocking: an upstream whose manifest is new or changed, or that fails a check, is recorded as `audit-only:would-hold` or `audit-only:would-deny`, stays available, and still opens a review in Approvals. The override is logged (subject and reason codes only). An operator's explicit rejection is still enforced, and a failing settings read enforces. This closes the gap where `dockwatch.blocking` covered only the indicator layer and a changed manifest silently disabled an upstream's tools until someone approved it.

- **Dockwatch MCP and Code Mode policies.** Operators can edit manifest rules, scoring, and judge criteria or update the Code Mode gate through the admin API. Manifest judges can only add review, with verdicts cached across replicas. All three judge planes share the skills connection and encrypted API key. Policy saves trigger upstream re-probes across replicas.

- **Skill-scanning policy in Dockwatch** (`/admin/dockwatch`, section *Skill scanning*): the built-in deterministic rules can be disabled or have their severity changed, and custom rules can be added without a redeploy: regex rules (checked for catastrophic backtracking and run with a match budget) and LLM-judge rules (a name plus a criterion prompt). The judge is escalate-only (ADR 0013): it can send a skill to human review, never clear or block one. Judge settings (base URL, model, timeout, max chars) live in the panel; its API key is write-only and encrypted like the URLhaus key (env > saved > none), and `SPLICEDOCK_SKILLS_JUDGE_*` keeps working when nothing is set in the panel. Upload, learn and the registry refresh all read the same effective rules; if the policy store fails they fall back to the shipped rules plus the last good custom rules. Custom regexes run in 2048-character line windows, disabling a rule does not release skills already held (ADR 0013 rescan only worsens), and the judge URL may not carry a query or fragment. Changes apply within 5 s, are audited by log line (actor and counts only) plus "last changed by/at" in the panel.
- **Scan exemptions**: `policy.exemptions` is a list of operator-origin skill paths (exact, or `prefix/*`, each with a required note) that are not scanned.
- **MCP reviews appear in Approvals**: a 60 s sweep opens each pending MCP review (at most 25 per sweep) as an `mcp_review` approval with the findings as context, so it can be approved or rejected from the central queue and the swipe view. The explicit Dockwatch Approve/Reject request keeps its approve-only semantics.

- **Dockwatch page**: KPI tiles, an **Awaiting approval** panel listing pending MCP reviews with Approve/Reject buttons (`POST /admin/dockwatch/reviews/decide`; the buttons only open a consent-flow approval that is confirmed in `/admin/approvals`), a Sources table and an **Event log** of feed runs and guard assessments (newest first, repeated guard decisions folded with a count).

- **URLhaus Auth-Key from the admin UI**: Config → API keys has a write-only field for the abuse.ch key (`PUT`/`DELETE /admin/config/secrets/:id`, admin session and CSRF like the feature toggles). The key is resolved at every fetch: the `auth_key_env` variable wins, then the saved value (AES-256-GCM, key derived with HKDF-SHA256 from the admin token), then none, so it can be set or replaced without a restart. The value is never returned, rendered or logged. With no key the URLhaus feed idles and is no longer counted as a required indicator source, unless `urlhaus:hosts` is listed explicitly in `indicator_sources` (then it stays required, fail closed). The Auth-Key is sent only over https with redirects disabled (non-https `base_url` is rejected), keys shorter than 4 characters are refused, errors are masked with the credential the request used and upstream errors use fixed messages, saving or deleting the key runs the feed immediately, and only one `urlhaus` feed entry is allowed. Admission now binds the indicator revision it evaluated, and a discovery pass triggered while another runs is queued as a follow-up instead of dropped.

### Changed

- The common regex safety module uses `node:vm` to time-limit MCP policy regex matching.

### Fixed

- `publishSnapshot` inserts indicators and assertions with multi-row `INSERT ... ON CONFLICT DO NOTHING` (chunks of at most 30k bound parameters); a ~394k-indicator CERT.pl feed publishes in ~20 s instead of ~4 min.
- Admission now evaluates the indicator facts and binds the evidence token from one captured set of required sources and snapshot revisions, so clearing and restoring the URLhaus key between the two reads can no longer let a stale token match.
- The effective URLhaus key (env or saved) is validated before a request is built: too short, too long or non-header-safe values are treated as no key and never echoed into errors or logs.
- Every Dockwatch feed fetch has a deadline (`FETCH_TIMEOUT_MS`, 120 s) and an abort signal; a hung fetch no longer blocks the queued re-run, and stopping the loop aborts it.
- Overlapping admission assessments of one subject are ordered by a per-subject sequence taken at assessment start (`mcp_generations.assess_seq`/`applied_seq`, added in place on SQLite and Postgres). Admit, evidence refresh and `McpGuardRepository.revokeIfCurrent` (which replaces `revoke`) apply only while no newer-started assessment has applied, and record their sequence in the same UPDATE: the assessment that started last wins, so an older allow can no longer defeat a newer hold (including one that bound a newer evidence revision), and a delayed older hold can no longer revoke a newer allow of the same evidence. A deny/hold on a subject that is not admitted yet is recorded too, so an older allow cannot admit after it.
- A Dockwatch feed run no longer calls the provider when its signal is already aborted, and never publishes a result that arrives after an abort or after its fetch deadline (a provider that blocks the event loop starves the timer, so the deadline is also checked by timestamp before the result is used and again before publishing).
- A Dockwatch feed run checks its deadline after the indicator and assertion arrays are materialized, immediately before publishing, so a large feed that crosses the deadline while they are built is not published.
- A stale allow no longer re-admits after a subject's digest goes A -> B -> A: an admit applies only while its assessment is still the latest-started one for that digest (`assess_seq = seq`), so an older allow that finishes after a newer assessment started does not admit and the newer one decides.
- The MCP call guard decides from ONE read of the generation row (generation, digest and admitted generation together), so a revoke plus re-admit between two reads can no longer pass an old generation.
- A stale hold no longer supersedes the winning hold's pending review: reviews are opened and superseded only while the assessment is still the latest-started one (`openReviewIfLatest`).
- A hold or deny is now recorded (revoke) before its review is opened, so a failing review store still leaves the subject held; the error propagates afterwards.
- **Deployment note:** the assessment-sequence migration must not be rolled out with old and new replicas sharing one Postgres; use a single replica or a recreate strategy (see ADR 0017).
- The tool-discovery follow-up pass starts in the same step that ends the running pass, so a probe can no longer overlap it.
- `mcp_guard.feeds` rejects duplicate entries of any provider type (certpl and threatcafe previously shared one timer and kick slot). A config that lists the same type twice must be merged into one entry per type before upgrading, or startup validation fails.

## [6.5.1] - 2026-12-13

### Fixed

- Skills served by an upstream MCP server now reach the catalog when the upstream declares the skills extension under `capabilities.extensions["io.modelcontextprotocol/skills"]`, as SEP-2640 specifies. Splicedock read only `capabilities.experimental`, so an upstream such as Stylemanach was treated as having no skills. The client now accepts either location and declares the extension in both when it connects. Upstream skills still need `skills.upstreams` (`true`, or a list of upstream names) to be exposed.

## [6.5.0] - 2026-12-13

### Added

- **`skills__read` and `skills__bundle`**: read-only MCP tools that return a skill's files over plain tool calls, for any Agent Skills client. `skills__read` takes one resource uri from the manifest; `skills__bundle` takes a skill's `SKILL.md` uri and returns every file. Both return exact bytes as base64 with `size`, `digest` and a `bundleDigest`. The response is limited to 1 MiB on the wire (base64, JSON escaping and a 512-byte JSON-RPC allowance included), set by the new `skills.maxResponseBytes` key; a bundle over the limit fails before any file is read and points at `skills__read` per file. A refresh during a read gives a retryable `skill changed while it was being read` error, never a partial or mixed bundle. A bundle whose manifest includes a file of a held-back nested skill fails with `bundle unavailable`. Visibility, scanning and review, and integrity checks come from the skill registry. See ADR 0016.
- **`skills__get` returns `bundleDigest`**: a SHA-256 of the whole manifest, the same value as the catalog and review digest (sorted `[path, digest]` pairs, compact JSON, UTF-8). Existing fields are unchanged.

### Fixed

- `vault-token-script` tests no longer read the real `~/.vault-token` of the machine they run on; they use an empty temporary `HOME`, so they pass on workstations that hold a Vault token.

## [6.4.0] - 2026-12-12

### Added

- Skill usage statistics. A read of a skill's `SKILL.md` over MCP `resources/read` is now counted: in Prometheus as `splicedock_skill_reads_total{skill, profile, outcome}`, and in a persistent `skill_usage` table (hourly buckets, 30 days) that is shared by all replicas.
- Admin **Overview**: a "Skill reads · 24h" KPI card and a "Skills · last 24h" panel with the five most-read skills. Both show "skills not enabled" when the gateway has no skill catalog.
- Admin **Skills**: each skill shows its reads in the last 24 hours and when it was last read.

## [6.3.2] - 2026-12-12

### Added

- The MCP `initialize` instructions now say that result files (`result_files`) cannot be read over MCP, for profiles that hold a tool which writes them. Agents no longer try `readMcpResource` on a `file://` path and fail with a confusing client error (`Server "splicedock" does not support resources`).

## [6.3.1] - 2026-12-12

### Changed

- Admin **Skills**: the "Pod" KPI card is now "Last scan" (when this catalog was last refreshed); the pod name moved to the card's hint.

### Fixed

- Admin **Skills** Rescan failed with `HTTP 415`. Behind an HTTP/2 proxy an empty `POST` reaches Fastify 5 chunked and without a content type, and Fastify rejects it before the handler runs. The shared admin `fetch` wrapper now gives every bodyless same-origin `POST` a `{}` JSON body, which also fixes logout and the swipe consent link.

## [6.3.0] - 2026-12-12

### Added

- **`skill__learn`**: an MCP tool that lets an agent submit a skill draft (`name`, `description`, `body` and optional `.md`/`.txt` files). Offered only to profiles with `skill_learn: true` when `skills.learn.dir` is set, and only to authenticated callers. The server composes `SKILL.md` and its frontmatter itself, scans the draft, rejects secrets, and holds it as `pending_review` until a reviewer approves its exact digest. Limits: 10 files and 64 KB per draft, 50 open drafts and 30 calls per hour per profile (in memory, per process). Every authenticated call is audited without the draft content.
- Agent-authored skill roots (ADR 0015): profile flags `skill_import` and `skill_learn`, and directories `skills.import.dir` and `skills.learn.dir`. A skill's origin (`operator`, `import`, `learn`) is derived only from the real directory it lives in. An agent-origin skill is never served on a clean scan alone; it needs an approved review for its exact digest, and is never served without a scanner and review store. Startup refuses an import or learn directory outside `skills.dirs`, equal directories, scanning switched off, or a flag without its directory. `skill__import` is not implemented yet.
- Admin **Skills** page: a contents viewer for each skill and a **Withdraw** action.
- The MCP `initialize` instructions now list the skill names visible to the profile.

### Changed

- The admin profile manifest endpoint accepts `skill_import` and `skill_learn`.

### Fixed

- CI: the npm smoke test retries the Node image pull.

## [6.2.0] - 2026-12-11

### Changed

- Builtin `skills__list` and `skills__get` are exposed automatically to any profile that has `skills` configured. A `skills__*` entry in `tools` is no longer needed (an explicit one still works). Profiles without skills, or with an empty list, neither see nor can call them. `BuiltinTool.availableFor` replaces the `profileGated` flag.

### Fixed

- Admin **Skills** page: the Rescan status message no longer squeezes the page head on narrow screens, and a failed rescan now says why (session expired, HTTP status, or gateway unreachable) instead of a bare "Rescan failed".

## [6.1.1] - 2026-12-11

### Changed

- Admin **Skills** tab restyled to the Lovable design: KPI row (served, pending review, blocked or invalid, pod), expandable skill rows with search and a profile filter, a copy-URI button, pending-review and blocked cards, and a sticky upload panel with a folder picker that shows the selected file count and size. Display only: no new endpoints.

## [6.1.0] - 2026-12-11

### Added

- Admin **Skills** page (`/admin/skills`): lists every served skill with its digest, size and the profiles that can use it, shows pending reviews (linked to their approval) and blocked or invalid skills with scanner findings, and states which pod and scan time it describes. A **Rescan** button (`POST /admin/skills/refresh`, session and CSRF protected, rate limited, audit-logged) rescans the skill directories without a restart.
- Invalidation kind `skills`: a rescan and every skill review decision notify the other replicas, which rescan their own catalog (a full resync also rescans).
- **Skill upload** from the admin Skills page (`skills.upload.enabled`, default off; `skills.upload.dir`, default the first of `skills.dirs`). `POST /admin/skills/upload` takes a skill folder as JSON, validates it before touching disk (safe name and paths, no duplicates, `SKILL.md` required, `maxFiles` and `maxTotalBytes`, strict base64, server-chosen file modes), scans it in memory (`dangerous` is refused with findings, `suspicious` is held as `pending_review`; upload requires `skills.scan.enabled`, which is a config error otherwise, and the uploader refuses non-clean bundles with `422 scan_required` if the scanner is inactive), stages it and installs it with an atomic rename (`409` on collision, or replace via `.trash/`, which is emptied after a successful replace). A name already served from another `skills.dirs` root is refused with `409 exists-elsewhere`; paths colliding after case/NFC folding are refused with `422 path_collision`; commits are serialized per name in-process (no cross-replica lock; the final rename is the guard). It is session, CSRF and rate-limit protected and audit-logged. Upload needs a writable skills mount and returns `503` on a read-only one; see [operations](docs/operations.md).

### Changed

- Skill discovery skips dot-named directories (`.staging`, `.trash`) so upload scratch space is never served.
- When several `skills.dirs` roots hold the same skill name, the filesystem source now keeps the first root, matching the registry's `duplicate-uri` rule (it used to keep the last, so reads failed the integrity check).
- A failed rollback during a skill replace is logged on the server (`skill upload rollback failed`, previous version left in `.trash`) without exposing paths in the HTTP response.
- The uploader's `exists` check queues behind in-flight commits for the same name, so a concurrent replace no longer yields a spurious `409`.

### Fixed

- A skill review decision now reaches the other replicas. Before, only the replica that handled the approval rescanned, so siblings kept serving or hiding the skill until restart.
- Skill catalog refreshes are serialized. Overlapping rescans (the Rescan button, a review decision, a sibling replica's `skills` invalidation) share one in-flight scan and queue at most one follow-up, so scans never run concurrently over the shared source state and a slow stale scan can no longer overwrite a newer catalog or wrongly hold a clean skill for review. A failed scan rejects its callers without blocking later refreshes.
- The Skills page shows scanner findings and the approval link only for skills held or blocked by the scanner, using the newest matching review (newest pending for held skills, newest decision for blocked ones). Structurally invalid skills no longer pick up an unrelated older review. Rejections are listed in path order.

## [6.0.1] - 2026-12-11

### Fixed

- The skill scanner's `sensitive-read` rule now matches credential files (`credentials.json`, `.credentials.json`, a `credentials` file under a dot-directory) instead of the bare word `credential`, so prose such as "micro-credentials" or "second credential" no longer holds a skill for review. Detection of `.ssh`, `.env`, `id_rsa` and `id_ed25519` is unchanged. Skills held only because of this false positive scan as `clean` after the upgrade.

## [6.0.0] - 2026-12-10

### Added

- Skills over MCP ([ADR 0012](docs/adrs/0012-skills-over-mcp.md)): serve directories of `SKILL.md` as `skill://<path>/SKILL.md` resources, gated per profile with `skills` globs. Adds the `skills/list`, `skills/get` and `resources/directory/read` methods under the experimental capability `io.modelcontextprotocol/skills`, and the fallback tools `skills__list` and `skills__get` for tool-only clients. Configure it with the top-level `skills` section (`enabled`, `dirs`, `maxFiles`, `maxTotalBytes`, `ttlMs`); it is off by default. Skills are capped at 512 files and 16 MiB, paths with `..` and symlinks that escape the root are rejected, and bundled scripts are never executed.
- Skill scanning and review ([ADR 0013](docs/adrs/0013-skill-scanning-and-review.md)): every served skill is scanned and receives a `clean`, `suspicious` or `dangerous` verdict. Dangerous content is always blocked; suspicious content is held for an operator decision unless `skills.scan.onSuspicious` is `reject`. Configure it with `skills.scan` (`enabled`, default `true`; `onSuspicious`, `review` or `reject`). Reviews are keyed by an aggregate `sha256` over every file, stored durably in `skill_reviews` so they outlive expiring approvals, deduped and re-requested after expiry with a cap of 20 fresh requests per refresh. Findings are untrusted: escaped and truncated in the admin UI and kept out of push payloads. The gateway fails closed when scanning, reading, or the review store is unavailable, and re-checks a file's digest against the manifest on read.
- Stricter skill scanning: base64 payloads are decoded and rescanned, `allowed-tools` grants of `Bash` or `*` are flagged (`broad-allowed-tools`), `package.json` install-time lifecycle scripts are flagged (`lifecycle-script`), archives are flagged as `archive-file` (replacing `binary-file`), and text is NFKC-normalised with a whole-file prompt-injection pass. Stored reviews that no human has decided are rescanned and upgraded when the verdict gets worse.
- Optional semantic skill review (`skills.scan.semantic`, default `false`, [ADR 0013](docs/adrs/0013-skill-scanning-and-review.md)): a model can only escalate a skill to human review, never clear a finding or produce `dangerous`. Configure the endpoint with `SPLICEDOCK_SKILLS_JUDGE_BASE_URL`, `_MODEL`, `_API_KEY`, `_TIMEOUT_MS` (default 15000) and `_MAX_CHARS` (default 16000). Enabling it without a valid configuration stops startup. At most 20 semantic calls run per refresh; an unreachable model holds the skill as `pending_review` and is retried on the next refresh.
- Skill scanner and judge hardening: bounded NFKC and decoding work, independent linear keyword and IP checks, base64 decoding from the matching representation, typed semantic results with per-skill back-off after judge failures, per-refresh budgets, rescans that apply to approved rows so current critical findings always block, and worst-verdict merging when refreshes overlap. Judge responses are read with a streaming 64 KiB cap, and a judge base URL with a query or fragment is rejected.
- `examples/skills/hello-skill`: a template skill.
- Opt-in upstream skills proxying: `skills.upstreams` (`false` | `true` | a list of `mcp_proxy` tool names) composes skills published by upstream MCP servers into the local catalog. Upstream skills are namespaced by upstream name, so `skill://<path>/SKILL.md` from upstream `acme` is served as `skill://acme/<path>/SKILL.md` and profile globs match the prefixed path. Upstream content is untrusted: Splicedock fetches every file, recomputes `sha256` and size locally, refuses traversal/absolute paths, enforces the same 512-file/16 MiB caps, and skips a failing upstream with a warning instead of failing startup. Off by default.
- Admin profile management now carries `skills` globs end to end. The legacy JSON route
  accepts and preserves them on create and update, `GET` responses and the YAML export
  include them, and the Config page shows a profile's skill globs plus a read-only skills
  summary (enabled flag, loaded count, rejected skills) when the skills service is wired.

## [5.0.0] - 2026-12-05

### Changed

- **Breaking (admin UI):** the admin panel is redesigned (Lovable "splice-gateway-watchtower" design): new theme on Tailwind v4, a gateway overview at `/admin/`, a combined Monitor page for live traffic and the audit log, and a Config page for profiles. The swipe deck and approvals keep the consent link and WebAuthn flow.
- `/admin/audit` redirects to `/admin/monitor`, keeping a valid `decision` filter. Profiles live on the Config page. Bookmarks to the old pages land on their replacements.

## [4.2.0] - 2026-12-01

### Added

- `result_files` on `mcp_proxy` tools: binary results (embedded resource blobs, image, audio) are written to files in a configured directory and replaced by a JSON reference with path, size and SHA-256. Blobs are size-capped before decoding and a SHA-256 declared by the upstream is verified. This is the Splicedock half of fetching Compool artifacts; the upstream needs a download tool that returns the bytes.

### Fixed

- `result_files` now also drops a `structuredContent` that duplicates a spilled blob. Typed upstream returns (FastMCP `-> EmbeddedResource`, as Compool's `download_artifact`) mirror the resource into `structuredContent`, so the blob still reached the caller inline.

## [4.1.0] - 2026-11-30

### Added

- Opt-in LLM-as-judge gate for Code Mode (`SPLICEDOCK_CODE_MODE_JUDGE=off|observe|enforce`). It reads each
  `code_mode__execute` script through any OpenAI-compatible endpoint and returns `allow` or escalates to a
  human approver. It never denies on its own and fails closed: errors, timeouts, malformed output and
  oversized scripts all escalate. Off by default; `observe` records decisions without blocking. Settings:
  `_BASE_URL`, `_MODEL`, `_API_KEY`, `_TIMEOUT_MS`, `_MAX_SCRIPT_CHARS`, `_PROFILES`.
- Approval cards for `code_mode__execute` now show the full script instead of a truncated, redacted preview.
- Code Mode sandbox limits on the host boundary: tool name up to 256 bytes, arguments up to 1 MiB, tool
  response up to 4 MiB and error text up to 1024 characters. Oversized calls are refused before dispatch.
- Cumulative guest CPU budget per script (5 s in total, 1 s per burst). It runs on a monotonic clock and
  does not count time spent waiting for tools, so a script cannot burn CPU in many short bursts between
  awaited calls.
- Concurrency cap of 8 Code Mode runs per gateway. Extra runs are refused as busy instead of queueing.

### Changed

- Code Mode now passes a run-scoped `AbortSignal` to tool dispatch. It aborts on a timeout, a cancellation
  and when the run ends, so in-flight tool calls stop once the script is gone.

### Security

- Code Mode arguments and results cross the sandbox boundary through a JSON codec captured before guest
  code runs. Guest code that patches `JSON` is ignored, and a `__proto__` key stays an own property
  instead of changing the prototype.

## [4.0.3] - 2026-11-30

Documentation only. No code changes since 4.0.2.

### Documentation

- Added a self-hosting guide (`docs/self-hosting.md`) and a matching Self-hosting page on the docs site:
  HTTPS and a reverse proxy (Caddy and nginx), a minimal single-replica Kubernetes manifest, backup and
  restore for SQLite and Postgres, and the SQLite to Postgres migration run from the container image.
- README now says that the admin UI needs HTTPS when opened from another machine and links the guide.
- `docs/operations.md` gained a backup and restore section and a pointer to the container migration.
- Fixed the argument-policy example in `docs/access-policy.md`: the tool now declares the `amount`
  parameter that the rule tests.
- Fixed the Alloy example in `docs/observability.md`: it now sets the `app` label that the Loki queries use.

## [4.0.2] - 2026-11-30

Version number continues the npm history of the package (4.0.1 was the last
release before the move to the `splicedock` repository), so that the newest
version on npm is not a deprecated one. No code changes since 1.0.1.

## [1.0.1] - 2026-11-30

Release from the `splicedock` repository to publish the npm package through its
new trusted publisher. No code changes since 1.0.0.

## [1.0.0] - 2026-11-30

First release from the `splicedock` repository. It continues the code of the
former `splice-dock` repository (last release there: 4.0.1), restarted at 1.0.0
under the simpler name. The earlier release history stays in that repository.

### Upgrade notes

- The container image moves to `ghcr.io/kamilrybacki/splicedock` and the docs to
  <https://kamilrybacki.github.io/splicedock/>.
- Backend credentials live on the tool definition (`auth` for `mcp_proxy` and
  `http`, `env` for `cli_passthrough`). A stale top-level `credential_defaults`
  is silently ignored (the top-level schema is not strict). A stale
  `profiles.<profile>.credentials` is an ordinary unknown-key validation error.
- Profiles already stored in the database with a `credentials` block are
  migrated once at start-up: the key is removed from the stored manifest before
  the catalog loads. Without it such a profile would fail validation and be
  skipped. A manifest that stays invalid for another reason is left unchanged
  and logged as not migrated. Comments in a migrated manifest are lost and the
  profile revision goes up by one.

[Unreleased]: https://github.com/kamilrybacki/splicedock/compare/v4.0.3...HEAD
[4.0.3]: https://github.com/kamilrybacki/splicedock/compare/v4.0.2...v4.0.3
[4.0.2]: https://github.com/kamilrybacki/splicedock/compare/v1.0.1...v4.0.2
[1.0.1]: https://github.com/kamilrybacki/splicedock/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/kamilrybacki/splicedock/releases/tag/v1.0.0
