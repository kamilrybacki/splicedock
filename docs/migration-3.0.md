# Migrating to 3.0

Version 3.0 moves access policy from the tool to the profile side. A tool under `tools:` now
holds only its usage and its authentication. Rules that allow, deny or hold a call for approval
live in `policy_defaults` and in `profiles.<profile>.policy`.

The gateway refuses to start when it finds an old key, and the error names the new place. Nothing
is silently ignored.

## What changed

| Before 3.0 | From 3.0 |
|---|---|
| `tools[].policy` (CLI rules) | `policy_defaults.<tool>.cli` or `profiles.<profile>.policy.<tool>.cli` |
| `tools[].args_policy` | `policy_defaults.<tool>.args` or `profiles.<profile>.policy.<tool>.args` |
| `server.consent.strong_default_tools` | `require_strong: true` on the policy entry |
| Overrides were CLI only | Any tool type, with the shape `{cli, args, require_strong}` |

Each entry is `{cli?, args?, require_strong?}`:

- `cli` holds the former CLI passthrough rules. It applies to `cli_passthrough` tools only.
- `args` holds the former `args_policy`. It applies to every tool type. A `tool` glob in an args
  rule is for `mcp_proxy` tools only.
- `require_strong: true` makes every approval for the tool a strong one, for both `cli` and `args`.

The key is the `name` from the tool config, such as `gh` or `crm`, not the exposed name with its
namespace. For an `http` tool that means `send`, not `pay__send`. An unknown key stops the gateway
at startup with `no tool named ...`.

Flag arity (`value_flags` and `boolean_flags`) stays on the `cli_passthrough` tool. It is not part
of the `cli` policy. `on_violation` is gone, and a violation is always denied.

## CLI policy

Before:

```yaml legacy
tools:
  - type: cli_passthrough
    name: kubectl
    description: kubectl for dev only
    command: kubectl
    policy:
      allow_subcommands: [get, describe, logs]
      require_args: ["--namespace=dev"]
```

After:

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

Before:

```yaml legacy
tools:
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
          action: approval
```

After:

```yaml
tools:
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
          action: approval
```

Rule ids, the denial text `Denied by policy.args_policy.<rule>` and the metric
`splicedock_policy_decisions_total{rule}` are unchanged.

## Strong approval

Before:

```yaml legacy
server:
  consent:
    strong_default_tools: [gh]
```

After:

```yaml
policy_defaults:
  gh:
    require_strong: true
```

`server.consent` still holds the WebAuthn settings such as `rp_id` and `origin`.

## A per-profile override

A profile can carry its own entry for a tool. Before 3.0 this was possible for CLI tools only, and
only through the admin API. Now it is part of the file.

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
3. `profiles.<profile>.policy.<tool>` from the file.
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
        args:
          rules:
            - name: no-secrets
              when: { path: args, regex: "token", flags: i }
              action: deny
        require_strong: true
```

## Admin API

`GET`, `PUT` and `DELETE /api/v1/policies/:name` (with `?profile=<name>`) take and return the
`ToolAccessPolicy` shape. The key is the config tool name.

Before:

```
PUT /api/v1/policies/kubectl?profile=reader
{ "policy": { "allow_subcommands": ["get"] } }
```

After:

```
PUT /api/v1/policies/kubectl?profile=reader
{ "policy": { "cli": { "allow_subcommands": ["get"] } } }
```

`POST /api/v1/policies/:name/dry-run` accepts `{argv, policy?}`, where `policy` is a full entry or a
bare `cli` policy. It works on `cli_passthrough` tools and checks the `cli` part. `DELETE` returns
`{cleared, ...}` with the policy that now applies. An unknown profile returns 404.

## Stored overrides are normalised

You do not need to rewrite overrides saved before 3.0. A stored row that holds a flat CLI policy
is read as `{cli: <row>}`. Rows written in the new shape are used as they are. Inside a legacy row,
`value_flags`, `boolean_flags` and `on_violation` are dropped with a warning in the log. Set flag
arity on the tool instead.

## Upgrade steps

1. Move each `policy:` block to `policy_defaults.<tool>.cli`.
2. Move each `args_policy:` block to `policy_defaults.<tool>.args`.
3. Replace each name in `strong_default_tools` with `require_strong: true` on its entry.
4. Start the gateway. Fix each error it names, then check the denials you rely on with the dry-run.

## Existing profiles and `profiles.<profile>.policy`

Profiles are seeded from the config file only once. A profile that already exists in the database
with a stored manifest is not re-seeded on restart, so a new `profiles.<profile>.policy` block in
the file does not reach it. `policy_defaults` is different: it is reloaded from the file on every
start and on SIGHUP, so it takes effect on existing deployments straight away.

To give an existing profile its own `policy`, either use `policy_defaults` (and a DB override per
profile through the admin API when one profile must differ), or `PUT` the profile manifest with
the new `policy` block.

## Runtime tools

3.0 stores no policy on the tool. A runtime tool (admin API or WebUI) that still carries a `policy`,
`args_policy` or `deny_subcommands` key fails validation on load and is skipped. Re-create it
without those keys and set the rules through `/api/v1/policies/:name`.
