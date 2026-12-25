# Access policy

Access policy decides which calls run, which are denied and which wait for approval. It lives on
the profile side. A tool under `tools:` holds only its usage and its authentication. Rules that
allow, deny or hold a call for approval live in `policy_defaults` and in `profiles.<profile>.policy`.

The gateway refuses to start when a tool carries `policy`, or `args_policy` on any type but `cli`,
and the error names the place to put it. Other policy keys on a tool, such as `require_strong` or
`deny_args`, have no effect. The log line `config keys ignored` names them at start.

## Where a policy goes

| What | Where |
|---|---|
| CLI rules | `policy_defaults.<tool>.cli` or `profiles.<profile>.policy.<tool>.cli` |
| Argument rules | `policy_defaults.<tool>.args` or `profiles.<profile>.policy.<tool>.args` |
| Strong approval | `require_strong: true` on the policy entry |

Each entry is `{cli?, args?, require_strong?}`:

- `cli` holds the CLI passthrough rules. It applies to `cli_passthrough` tools only.
- `args` holds the argument rules. It applies to every tool type. A `tool` glob in an args rule is
  for `mcp_proxy` tools only.
- `require_strong: true` makes every approval for the tool a strong one, for both `cli` and `args`.

The key is the `name` from the tool config, such as `gh` or `crm`, not the exposed name with its
namespace. For an `http` tool that means `send`, not `pay__send`. An unknown key stops the gateway
at startup with `no tool named ...`.

Flag arity (`value_flags` and `boolean_flags`) is set on the `cli_passthrough` tool. It is not part
of the `cli` policy. A violation is always denied.

## CLI policy

```yaml
tools:
  - type: cli_passthrough
    name: kubectl
    description: kubectl for dev only
    command: kubectl

policy_defaults:
  kubectl:
    cli:
      allow_subcommands: [get, describe, logs]
      require_args: ["--namespace=dev"]
```

## Argument policy

```yaml
tools:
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
          action: approval
```

The rule reads the call arguments, so the tool must declare the parameter the rule tests. An
`http` tool sends only the declared `params`, and `in: body` puts `amount` in the JSON body.
`format: number` tells the agent to send a number, and the body then holds a number. A call with
`{"amount": 40}` runs. A call with `{"amount": 250}` is held for approval, and so is every amount
sent as text, such as `{"amount": "40"}`: a numeric rule counts text as a match.

A denial reads `Denied by policy.args_policy.<rule>`. Decisions are counted in the metric
`splicedock_policy_decisions_total{rule}`.

## Strong approval

A weak approval is one press of **Approve** in the admin UI. A strong approval needs a hardware security key (WebAuthn), so it proves a person is physically present. Use it for actions that cannot be undone, such as deleting a repository. It is off unless you turn it on for a tool. Two cases always need it: `gh repo delete`, and CLI passthrough calls while the circuit breaker is open in `enforce` mode. Without the consent settings below the gateway does not start, unless you set `server.consent.enabled: false`.

### 1. Configure the consent origin

```yaml
server:
  consent:
    rp_id: example.com
    origin: https://splicedock.example.com
    hardware_roots:
      - |
        -----BEGIN CERTIFICATE-----
        ...vendor attestation root for your key model...
        -----END CERTIFICATE-----
```

- `origin` must be HTTPS, exactly the URL origin (no trailing slash), and its host must equal `rp_id` or be a subdomain of it. Otherwise the load fails with `consent origin must be HTTPS and bound to rp_id`.
- `rp_id` needs `origin`, or the load fails with `consent rp_id requires origin`.
- Serve the admin port through that HTTPS origin.
- `hardware_roots` lists the PEM CA certificates of the key models you accept, one per entry. With no roots, enrollment fails with `hardware_trust_unconfigured`. Only keys with a `packed` attestation and an increasing signature counter work. Synced passkeys are refused.

More settings of `server.consent`, with their defaults:

| Setting | Default | What it does |
|---|---|---|
| `enabled` | `true` | `false` turns off approval with security keys. Calls that need one are still held, and nobody can approve them. |
| `approval_ttl_seconds` | `600` | How long a request can wait, from the held call to its repetition. At most 600; the variable `APPROVAL_TTL_SEC` wins and can be longer. |
| `link_ttl_seconds` | `600` | How long the link to the consent page works. At most 600. |
| `max_attempts` | `3` | Failed checks of a key until the request is rejected. At most 3. |
| `rate_limit_per_minute` | `10` | Requests per minute and IP address to the consent page. |
| `weak.enabled` | `false` | [One-time credentials for scripts](hardening/webauthn-runbook.md#one-time-credentials-for-scripts). |

### 2. Mark the tool

```yaml
policy_defaults:
  gh:
    cli:
      allow_subcommand_paths: [["repo", "delete"], ["pr", "view"]]
      approval_subcommand_paths: [["repo", "delete"]]
    require_strong: true
```

`require_strong: true` makes every approval of this tool strong, for both `cli` and `args`. It holds no call by itself: an approval rule has to do that. `gh repo delete` is a built-in strong path. It is denied unless the entry routes it to approval with `approval_subcommand_paths`, as above. A path that is in `approval_subcommand_paths` must not be in a deny list: deny always wins.

To make only some profiles need a key, put the entry under `profiles.<profile>.policy.<tool>` instead. It replaces the default whole (see below).

SIGHUP reloads `policy_defaults`, so adding or removing `require_strong` needs no restart. `server.consent` needs a restart.

### 3. Enroll two keys (once)

Sign in to the admin UI on the HTTPS origin and open `/api/v1/webauthn/enroll`. Plug in a key, enter a label (`primary`) and press **Enroll security key**. Repeat with the second key (`backup`) and keep it offline. `GET /api/v1/webauthn/credentials` lists the keys, and `DELETE /api/v1/webauthn/credentials/:id` revokes one. [Security keys for strong approvals](hardening/webauthn-runbook.md) covers which keys work, how to test them, and what to do when they are lost.

### 4. What happens on a call

1. The agent calls `gh__run` with `repo delete owner/name --yes` (the gateway runs the command without a terminal, so `gh` needs `--yes` to skip its prompt). The result is `Approval required: {...}` with an `approval_id`. The command did not run.
2. A person opens the pending approval in the admin UI and presses **Approve**. This does not approve it yet: it opens the consent page through a one-time URL. If someone else holds the key, `POST /api/v1/approvals/<id>/consent-link` with the admin token returns a URL you can send them. A URL is valid for the link TTL, and a new one invalidates the previous one. The consent page shows the whole call, the profile, the token and, for a command, its working directory.
3. The person with the key presses **Approve with security key** on the consent page and touches the key (with PIN). That approves exactly that operation.
4. The agent calls `approvals__wait` with `id` (the `approval_id`) and `timeout_s` (0 to 120), then repeats the **same** call. It runs once.

The approval is bound to the caller, the profile, the cwd and the exact argv. A different argument, directory or profile needs a new approval. A used approval cannot run again, and no standing grant covers a strong approval. A link lives for `link_ttl_seconds` (default 600), but not longer than the approval. After `max_attempts` failed tries (default 3) over all its links, the request is rejected.

## A per-profile entry

A profile can carry its own entry for a tool, for any tool type.

```yaml
profiles:
  reader:
    tools: ["gh__*"]
    policy:
      gh:
        cli:
          allow_subcommands: [pr, issue]
```

## A profile entry replaces the default whole

Resolution is, from most specific to least:

1. The stored override for the tool and the profile (admin API or WebUI).
2. The stored override for the tool and all profiles.
3. `profiles.<profile>.policy.<tool>` of the stored profile.
4. `policy_defaults.<tool>` from the file.

The first one that exists wins and **nothing is merged**. A profile entry that only sets `args`
drops the `cli` rules of the default, and the profile then runs the tool with no CLI rules at all.
The same holds for `require_strong`. Repeat every part the profile should keep:

```yaml
policy_defaults:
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
          deny_args_regex: ["token"]
        require_strong: true
```

## Admin API

`GET`, `PUT` and `DELETE /api/v1/policies/:name` (with `?profile=<name>`) manage the stored
overrides. `PUT` takes a policy entry, `{cli?, args?, require_strong?}`. The key is the config tool
name. Every reply is `{"data": {...}}` with the file policy, the overrides and, in `effective`, the
policy that applies.

Example:

```
PUT /api/v1/policies/kubectl?profile=reader
{ "policy": { "cli": { "allow_subcommands": ["get"] } } }
```

`POST /api/v1/policies/:name/dry-run` accepts `{argv, policy?}`, where `policy` is a full entry or a
bare `cli` policy. It works on `cli_passthrough` tools and answers `allow`, `approval` or `deny` in
`decision`, from the `cli` and `args` rules, the credential-print denies and the built-in refusals of
the CLI. It runs nothing and requests no approval. It does not check `server.cli_whitelist` or the
circuit breaker. The reply to `DELETE` also has `cleared`. An unknown profile returns 404.

## Stored overrides

An override saved through the admin API or the WebUI is stored as `{cli, args, require_strong}`. The
tool page in the WebUI has fields for the `cli` part of `cli_passthrough` tools. It keeps `args` and
`require_strong` as they are; import a JSON file to change those. A
stored row that holds a flat CLI policy is read as `{cli: <row>}`. In such a row `value_flags`,
`boolean_flags` and `on_violation` are dropped with a warning in the log. Set flag arity on the
tool instead.

## Existing profiles and `profiles.<profile>.policy`

A profile from the config file is copied to the database at the first start, and the stored copy is
the one in use from then on. A new or changed `profiles.<profile>.policy` block in the file does not
reach a stored profile, and neither does a changed `enable_code_mode`. At every start the gateway
adds the tools and skill globs that the file lists and the stored profile lacks. It never removes
any, so to take a tool away from a profile, remove it both in the file and in the stored manifest.

`policy_defaults` is different: it is read from the file on every start and on SIGHUP, so it takes
effect on existing deployments straight away. A `policy` entry in the stored profile still replaces
the default for its tool.

Profiles stored by an earlier deployment may carry a `credentials` block, which a profile does not have.
At start-up the gateway removes that key from every stored manifest, once, before the catalog
loads. The rewrite drops comments from a migrated manifest, and the profile revision goes up by
one. A manifest that is still invalid for another reason is left as it is and logged as not
migrated.

To give an existing profile its own `policy`, either use `policy_defaults` (and a DB override per
profile through the admin API when one profile must differ), or `PUT` the profile manifest with
the new `policy` block.

## Runtime tools

A tool carries no policy. A runtime tool (admin API or WebUI) with a `policy` key, or an `http` tool
with `args_policy`, is refused, and skipped if it is already stored. Other policy keys are ignored
without a message. Create the tool without those keys and set the rules through
`/api/v1/policies/:name`.
