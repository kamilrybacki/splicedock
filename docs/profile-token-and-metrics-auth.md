# Profile-token enforcement and /metrics auth

## Require a profile token

`server.require_profile_token` defaults to `true`. Create a token for the
intended profile and send it as `Authorization: Bearer <profile-token>` on
requests to `POST /mcp`. The token selects its bound profile, and the
`?profile=` query parameter is ignored. The gateway returns HTTP 401 when the
token is missing or invalid.

### Opting out

Set `server.require_profile_token: false` to allow the unauthenticated
`?profile=<name>` selection again. Any caller that can reach the MCP port can
then pick any profile, so use it only on a trusted network. The gateway logs a
warning at startup when the option is `false`. Each request that uses `?profile=`
gets a `Deprecation` response header, and the gateway logs a warning for that
profile at most once every 10 minutes. A request with neither a token nor
`?profile=` uses the profile `default`, with no header and no log line.

### Migrating from earlier versions

Earlier versions defaulted to `false`. After upgrading, a client that connected
with `?profile=<name>` and no bearer token receives HTTP 401
(`profile_token_required`). Either create a profile token for each client
(`POST /api/v1/profile-tokens`) and send it as a bearer, or add
`require_profile_token: false` to `server:` to keep the old behaviour.

## Bind addresses

| Key | Default | Listens on |
|-----|---------|------------|
| `server.host` | unset | MCP endpoint (`server.port`); unset binds every interface, as before |
| `server.admin_host` | `0.0.0.0` | Admin API and `/metrics` (`server.admin_port`) |

The defaults keep the previous behaviour (all interfaces). Outside a container,
set `server.admin_host: 127.0.0.1` unless a reverse proxy on another host must
reach the admin API. Inside a container leave it as is, or the published port
is unreachable.

See [MCP clients and tokens](https://kamilrybacki.github.io/splicedock/connect.html#create-token)
for a token-creation example.

## `server.metrics_token_env` (default `SPLICEDOCK_METRICS_TOKEN`)

Names the env var holding the scrape token. If it is set and non-empty,
`GET /metrics` on the admin port requires `Authorization: Bearer <token>`
(constant-time compare) and answers 401 otherwise. If unset, `/metrics` is
unauthenticated. The admin token is not accepted there. Update the
Prometheus scrape config with `authorization.credentials` before setting it.

## Agent label

`POST /api/v1/profile-tokens` accepts an optional `agent` (`^[a-zA-Z0-9_-]{1,64}$`, else 422). It is stored with the token, kept on rotation, returned by create/list, and logged as `agent` on every `tool call` line (falls back to the profile name when unset). The client is logged separately as the informational `client`: the `clientInfo` name if the request carries it (MCP protocol 2026-07-28), otherwise the `User-Agent` header. `client_version` is logged only with `clientInfo`.

To label an existing token without changing its secret (running agents keep working), `PATCH /api/v1/profile-tokens/:id` with `{"agent": "<label>"}` or `{"agent": null}` to clear it. Returns 200 with `{"data": {id, profile, agent}}`, 400 when `agent` is missing, 422 for an invalid label, 404 for an unknown, revoked or expired token. Logged as a `token lifecycle` event `relabelled`.

## Backend credentials

A backend credential is declared once, on the tool: `tools[].auth` for
`mcp_proxy` and `http`, `tools[].env` for `cli_passthrough`. There is no
per-profile credential block; which profiles may call a tool is
[access policy](access-policy.md). To give each profile its own identity,
use a `mint:` credential (below): the provider receives the calling profile and
issues a credential for it.

- `mcp_proxy`: a static credential is shared by every profile through one
  upstream connection. A minted credential gives each profile and agent its own
  connection, keyed by backend, profile and agent. A driver carries exactly one credential,
  so a profile never reuses a connection opened for another.
- `cli_passthrough`: refs are resolved on every call, so a rotated Vault value
  needs no restart. A changed environment variable does.
- Tool discovery at startup (`ToolRefreshService.probeOnce`) runs without a
  caller. It uses the tool's static credential, and without any credential
  when `auth` is minted, so the upstream must answer `tools/list` unauthenticated.

## Minted credentials

A `from:` ref points at a value that already exists. A `mint:` ref asks a
provider for a fresh credential for the calling identity, so a new profile needs
no pre-created secret. Both forms are written in the tool's own `auth` / `env`:

```yaml
credential_providers:
  gh:                                  # an instance name, referenced by mint:
    type: command
    command: /usr/local/bin/mint-gh
    args: ["--profile", "{profile}", "--agent", "{agent}"]
    timeout_ms: 10000
    ttl_seconds: 3000
    max_ttl_seconds: 86400             # hard cap on how long any minted credential is kept
    output: { format: json, secret_field: token, expires_in_field: expires_in }

credential_storage:
  type: vault                          # default
  prefix: secret/data/splicedock/minted

tools:
  - type: cli_passthrough
    name: gh
    description: GitHub CLI
    command: gh
    env:
      - name: GH_TOKEN
        mint: gh                       # minted for the calling profile, then cached
  - type: mcp_proxy
    name: vault
    service_dns: vault-mcp.example.internal
    auth:
      type: bearer
      token: { mint: gh }              # same provider, different backend
```

### How a mint resolves

1. **L1 memory** cache keyed by `(profile, agent, backend, provider)`.
2. **L2 store** — Vault KV v2 at `<prefix>/<profile>/<backend>/<agent>/<provider>`.
   A restart or another replica reuses the entry instead of minting again.
3. **Mint** via the provider, then write L2 and L1.

- Resolution is **single-flight** within one gateway process: concurrent callers
  for one key share one mint.
- Refresh happens at 10% of the credential's actual lifetime before expiry
  (capped at 60s), using the provider's reported expiry when it gives one and
  `ttl_seconds` otherwise.
- **Lifetime cap.** A credential is never kept past `max_ttl_seconds` (default
  86400, at most 2592000) after it was minted, whatever the provider reports. A
  later expiry is replaced by the cap, and the broker logs
  `credential lifetime capped` with the reported and effective expiry (never the
  value). `ttl_seconds` must not exceed `max_ttl_seconds`; a config where it
  does fails to load. A stored (L2) entry is reused only if it records a
  lifetime (`ttl_ms`) within `max_ttl_seconds` and ends no later than that from
  now (plus a one-minute allowance for clock skew between replicas). Anything
  else was not written under the cap, so the broker logs
  `credential store entry exceeds max_ttl; reminting` and mints again, which
  overwrites the entry.
- A failed mint is **not retried immediately**. The key (same as the L1 key)
  backs off for 1s, doubling on each consecutive failure up to 60s, with up to
  25% jitter taken off each window. Calls inside the window fail at once with
  `credential_mint_backoff` and do not run the provider; the first call after it
  tries again. A successful mint resets the backoff, and so does deleting the
  profile; so does a quiet period, because a key that has gone more than 60s
  past its window without a new failure starts again from 1s. The window is not configurable. Identity refusals are never part of
  it.
- Every failure is **fail-closed**: `unknown_credential_provider`,
  `credential_unavailable`, `credential_mint_backoff`,
  `credential_identity_missing` or `credential_identity_unauthenticated`, never a
  fallback to another credential. An `mcp_proxy` tool without an open session
  shows `No proxy driver for namespace '<name>'` instead of the first three; the
  code is in the log line `lazy upstream connect failed`.
- If the store is unreachable the credential still works from L1; the write and
  read failures are logged and the value is simply not reused across restarts.
- Deleting a profile removes its credentials from memory and purges
  `<prefix>/<profile>` from the store. It does not revoke them at the issuer: an
  issued credential stays valid there until it expires.

### The generic provider

`type: command` is deliberately service-agnostic: any CLI that prints a
credential as one value can mint for any service that takes one value, so adding
a backend needs no code. Credentials of several values that belong together, such
as AWS STS keys, do not fit. Argv
templates `{profile}`, `{agent}`, `{backend}` and `{provider}` are substituted
inside a single argv element (`shell: false`), so values can never split into
extra arguments or reach a shell.

The command is trusted operator config and runs with splicedock's privileges.
Treat a `credential_providers` entry like a `cli_passthrough` install script:
whoever can write the config can run code and mint identities the provider is
allowed to mint.

It does **not** run with splicedock's environment. The command starts with a
minimal one: `PATH`, `HOME`, `LANG`, `LANGUAGE`, every `LC_*`, `TZ` and
`TMPDIR`, and nothing else. Anything more is declared on the provider:

```yaml
credential_providers:
  gh:
    type: command
    command: /usr/local/bin/mint-gh
    env_allowlist: [GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, HTTPS_PROXY]
    env:
      - name: GITHUB_APP_PRIVATE_KEY
        from: vault:secret/data/example/github-app#private_key
```

- `env_allowlist` lists names copied from splicedock's own environment. A name
  that is not set there is skipped, not defined empty.
- `env` lists `{ name, from }` entries resolved at every mint with the same
  `env:` / `vault:` references as `cli_passthrough` env. Use it for a secret
  that only the minter needs, so it does not have to live in splicedock's
  process environment. A reference that cannot be resolved fails the mint
  (`mint_env_unresolved: <NAME>`, naming the entry); the command is not started without it.
- Names are letters, digits and `_`, not starting with a digit. One name may
  appear once across `env_allowlist` and `env`. An `env` entry may override a
  base variable (for example `PATH`).
- There is no "inherit everything" option. Variables such as `VAULT_TOKEN`,
  `VAULT_ROLE_ID` and the tokens of other backends reach a minting command only
  when you list them.

A command that needs a proxy or a private CA bundle must list those names too
(`HTTPS_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, ...).

A `mint:` credential needs a caller identity, so it is not available where
there is none: the start-up install of `cli_passthrough` env and start-up tool
discovery skip it. Calls carry it.

### Backends behind `mcp-bridge`

An `mcp_proxy` backend reached through `mcp-bridge` >= 0.7.0 accepts a
per-session credential: on the `initialize` request the bridge honours
`X-Mcp-Env-<VAR>: <value>` for any `<VAR>` listed in that bridge's
`MCP_ALLOWED_ENV`, and starts the session's child process with it (one child per
session, so values never cross callers). `SHARED_UPSTREAM` bridges refuse the
header outright.

That makes a backend credential a normal `mint:` credential on the tool:

```yaml
credential_providers:
  vault_token:
    type: command
    command: node
    args: ["/app/scripts/mint/vault-token.mjs", "{profile}", "{agent}", "{backend}"]
    # The script reads these; none of them reach it unless listed.
    env_allowlist:
      - VAULT_ADDR
      - VAULT_TOKEN
      - SPLICEDOCK_VAULT_POLICY_PREFIX
      - SPLICEDOCK_VAULT_FALLBACK_POLICY
      - SPLICEDOCK_VAULT_TOKEN_TTL
      - SPLICEDOCK_VAULT_K8S_ROLE
    output: { format: json, secret_field: token, expires_in_field: expires_in }

tools:
  - type: mcp_proxy
    name: vault
    service_dns: vault-mcp.example.internal
    auth:
      type: header
      name: X-Mcp-Env-VAULT_TOKEN
      value: { mint: vault_token }
```

The `/app/scripts/mint/` paths are for the container image. With the npm
package, the scripts are in `$(npm root -g)/splicedock/scripts/mint/`.

A harness that rotates a backend credential must re-open the session: splicedock
does this automatically when the resolved headers differ from the ones the
session was opened with (`McpProxyDriver` compares a hash, never the value).

### GitHub installation tokens

`GH_TOKEN` can only be minted through a **GitHub App**: fine-grained PATs have
no issuing API, and an Actions Runner Controller App cannot be reused — its
permissions are `actions:read`, `administration:write`, `metadata:read`, so it
cannot touch repos, issues or pull requests.

Create a dedicated App (Settings → Developer settings → GitHub Apps → New):

- Webhook: off. Homepage URL: anything (the admin host is fine).
- Repository permissions: **Contents** RW, **Issues** RW, **Pull requests** RW,
  **Actions** RW, **Commit statuses** R, **Checks** R, **Metadata** R
  (mandatory). Add **Workflows** RW only if agents may edit workflow files, and
  **Projects** RW only for Projects v2.
- Account permissions: none. Install scope: only this account.
- Create, generate a private key, then install the App on the account.

Store the material where splicedock can read it, e.g.
`vault kv put secret/github/splicedock-app app_id=… private_key=@key.pem installation_id=…`
and pass it to the gateway as the environment variables `GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_INSTALLATION_ID`. In Kubernetes, add them
to the Secret that the pod loads with `envFrom` (see
[Self-hosting](self-hosting.md#kubernetes)). Then bind it:

```yaml
credential_providers:
  github_app:
    type: command
    command: node
    args: ["/app/scripts/mint/github-app-token.mjs", "{profile}", "{agent}", "{backend}"]
    env_allowlist:
      - GITHUB_APP_ID
      - GITHUB_APP_PRIVATE_KEY
      - GITHUB_APP_INSTALLATION_ID
      - GITHUB_APP_REPOSITORIES
      - GITHUB_API_BASE
    ttl_seconds: 3600
    max_ttl_seconds: 86400
    output: { format: json, secret_field: token, expires_in_field: expires_in }

tools:
  - type: cli_passthrough
    name: gh
    description: GitHub CLI
    command: gh
    env:
      - name: GH_TOKEN
        mint: github_app
```

Install scripts run at start-up, before any caller exists, so they cannot use
the minted variable. If they need a token (for rate-limited downloads), keep a
static `GH_TOKEN` in the pod environment; every tool invocation still gets the
minted, 1-hour installation token. Installation tokens carry the App's identity, not the
profile's — per-agent GitHub identities would need one App per agent.
