# Backend authentication

This page covers how Splicedock authenticates **to backends** (the services behind your tools). It does not cover how clients authenticate **to Splicedock**; that is [profile token and metrics authentication](profile-token-and-metrics-auth.md) and is summarised only at the end.

Every host, path and secret name below is a placeholder. Credentials are configured only in the tool definition: one authentication method per tool. Which profiles may call a tool is [access policy](access-policy.md), configured separately.

## Where credentials come from

A secret reference is one of:

| Form | Meaning |
|------|---------|
| `env:NAME` | Read variable `NAME` from the gateway process environment. |
| `vault:path#field` | Read `field` from the Vault KV v2 secret at `path` (`${VAULT_ADDR}/v1/<path>`). `field` defaults to `value`. |
| `mint: <provider>` | Ask a `credential_providers` entry for a short-lived credential for the calling profile. Resolved on every call, per caller. |

`from:` takes `env:` or `vault:`. An unset or empty variable, or a missing or empty Vault field, is `secret_missing`.

## Matrix

| Tool type | Auth mechanisms | Configured at | `mint` allowed |
|-----------|-----------------|---------------|----------------|
| `mcp_proxy` | `auth.type`: `none`, `bearer`, `basic`, `header` | tool `auth` | `bearer` token and `header` value |
| `http` | same as `mcp_proxy` | tool `auth` | `bearer` token and `header` value |
| `cli` | `env: [NAME, ...]` bare names read from the gateway environment. `auth` is always `none`. | tool `env` | no |
| `cli_passthrough` | `env` entries: bare `NAME`, `{name, from}`, or `{name, mint}` | tool `env` | `{name, mint}` |

`basic` takes `username.from` and `password.from` only; it cannot mint. A tool has exactly one authentication method. When profiles need different identities, use `mint` and let the provider issue a credential per profile (the provider receives `{profile}`), or declare a second tool and grant each profile the tool it should use through [access policy](access-policy.md). A `mint:` naming an unknown provider is rejected at load.

Credentials are never set on a profile; a profile only carries `tools`, `enable_code_mode` and `policy`.

## When secrets are read

- `env:` and `vault:` values are resolved **at call time**, on every call and on every retry attempt, and are never cached by Splicedock ([ADR 0004](adrs/0004-auth-at-call-time.md)). Rotating a Vault secret takes effect on the next call. An `env:` variable changes only when the gateway process environment changes, which needs a restart.
- Only the Vault **login token** is cached (AppRole and Kubernetes auth, refreshed shortly before expiry).
- For `mcp_proxy`, headers are built for each upstream request, including reconnects.
- Exception: object-form `{name, from}` entries in a `cli_passthrough` `env` are also resolved once at start-up and exported into the gateway process so install scripts can use them. A failure is logged as `failed to resolve cli_passthrough env var` and the variable is removed. The call-time resolution still applies. `{name, mint}` entries are never resolved at start-up (there is no caller yet), so an install script cannot use a minted variable.
- Minted credentials are cached per provider, profile, backend and agent, refreshed before expiry (`ttl_seconds` when the helper reports none, capped by `max_ttl_seconds`), and a failed mint backs off (1 s doubling to 60 s).

### Reload (SIGHUP)

SIGHUP reloads only the circuit breaker, shadow mode and `policy_defaults`. `server.consent` needs a restart. Tool definitions and `credential_providers` need a restart (or, for runtime tools and profiles, the admin API). A config that fails validation is refused and nothing changes.

### Fail closed

A secret that cannot be resolved fails the call; Splicedock never sends the request without the credential. Vault reads are bounded by `server.vault.timeout_ms` (default 3000). Result codes: `vault_unavailable`, `vault_timeout`, `secret_missing`. There is no read cache and `fail_closed_auth` cannot be turned off.

## Vault access

Splicedock needs `VAULT_ADDR` and finds a Vault token in this order:

1. `VAULT_TOKEN`
2. AppRole: `VAULT_ROLE_ID` + `VAULT_SECRET_ID`, or `~/.vault-approle.yml` (on failure it logs a warning and falls through)
3. `~/.vault-token`
4. Kubernetes auth with the pod service-account token (`SPLICEDOCK_SA_TOKEN_PATH`, default `/var/run/secrets/kubernetes.io/serviceaccount/token`; Vault role `SPLICEDOCK_VAULT_K8S_ROLE`, default `splicedock`)

Grant the Vault policy read access to only the paths the config references.

## Examples

### mcp_proxy: bearer token from the environment

```yaml
tools:
  - type: mcp_proxy
    name: docs
    service_dns: docs-mcp.example.internal
    port: 8080
    auth:
      type: bearer
      token: { from: "env:DOCS_MCP_TOKEN" }
```

### mcp_proxy: bearer token from Vault

```yaml
    auth:
      type: bearer
      token: { from: "vault:secret/data/splicedock/docs#token" }
```

### Basic auth (http or mcp_proxy)

```yaml
    auth:
      type: basic
      username: { from: "env:REPORTS_USER" }
      password: { from: "vault:secret/data/splicedock/reports#password" }
```

### Custom header (API key)

```yaml
tools:
  - type: http
    name: reports_list
    namespace: reports
    description: List reports
    method: GET
    url: https://reports.example.internal/api/reports
    auth:
      type: header
      name: X-Api-Key
      value: { from: "vault:secret/data/splicedock/reports#api_key" }
```

`http` tools can also send caller-supplied values with a `params` entry `in: header`. The configured `auth` header is applied last and always wins over a caller-supplied header of the same name.

### Minted tokens

`mint` asks a provider for a short-lived credential for the calling profile. It is set in the tool's own `auth` or `env`, next to every other credential. The caller must be authenticated with a profile token (otherwise `credential_identity_unauthenticated`).

```yaml
credential_providers:
  reports-token:
    type: command
    command: /usr/local/bin/issue-reports-token
    args: ["--profile", "{profile}"]   # also {agent}, {backend}, {provider}
    env_allowlist: [REPORTS_ADMIN_URL]
    env:
      - { name: REPORTS_ADMIN_KEY, from: "vault:secret/data/splicedock/reports-admin#key" }
    ttl_seconds: 900
    max_ttl_seconds: 3600
    timeout_ms: 10000
    output: { format: json, secret_field: token, expires_in_field: expires_in }

credential_storage:
  type: vault            # or memory
  prefix: secret/data/splicedock/minted

tools:
  - type: http
    name: reports_list
    namespace: reports
    description: List reports
    method: GET
    url: https://reports.example.internal/api/reports
    auth:
      type: bearer
      token: { mint: reports-token }
```

Because the provider receives `{profile}`, one tool definition yields a different credential for each profile. The helper runs with a minimal environment (PATH, HOME, locale, TZ, TMPDIR) plus `env_allowlist` and the `env` refs, resolved at each mint.

For `mcp_proxy`, a minted `auth` gives each profile and agent its own upstream connection; a rotated credential forces a fresh session. The gateway discovers the upstream's tools at start-up without the minted credential, so the upstream must answer `tools/list` unauthenticated; calls always carry the minted value.

### cli: environment variables

```yaml
tools:
  - type: cli
    name: report_cli
    namespace: reports
    description: Reports CLI
    command: report-cli
    env: [REPORTS_URL]        # read from the gateway environment
```

### cli_passthrough: gh

```yaml
tools:
  - type: cli_passthrough
    name: gh
    description: GitHub CLI
    command: gh
    env:
      - { name: GH_TOKEN, from: "vault:secret/data/splicedock/gh#token" }
```

### cli_passthrough: kubectl with a kubeconfig or token

```yaml
tools:
  - type: cli_passthrough
    name: kubectl
    description: Kubernetes CLI
    command: kubectl
    env:
      - { name: KUBECONFIG, from: "env:KUBECONFIG_PATH" }   # must be an absolute path
```

`KUBECONFIG` must be absolute (a relative path is refused at load and at call time). A `vault:` source for `KUBECONFIG` is checked at call time.

### cli_passthrough: cloud CLIs (aws, gcloud)

```yaml
tools:
  - type: cli_passthrough
    name: aws
    description: AWS CLI
    command: aws
    env:
      - { name: AWS_ACCESS_KEY_ID, from: "vault:secret/data/splicedock/aws#access_key_id" }
      - { name: AWS_SECRET_ACCESS_KEY, from: "vault:secret/data/splicedock/aws#secret_access_key" }
      - { name: AWS_REGION, from: "env:AWS_REGION" }
```

For `gcloud`, pass `CLOUDSDK_AUTH_ACCESS_TOKEN` the same way, or point `GOOGLE_APPLICATION_CREDENTIALS` at an absolute file path on the gateway. The command must also be in `server.cli_whitelist`. These variables are ordinary env passthrough; Splicedock has no cloud-specific handling for them.

### ssh

Environment variables cannot carry an SSH private key, and Splicedock has no ssh-specific credential handling. The practical options are a key file the gateway user can read, referenced from the command's own arguments, or an agent socket passed as `SSH_AUTH_SOCK` in `env`. If the command needs `~/.ssh` (config, known_hosts), set `isolate_config: false`, which makes that home shared by every profile. Keep the key scoped to the one account the tool is meant to use.

### cli_passthrough: a minted env variable

```yaml
credential_providers:
  github-app:
    type: command
    command: /usr/local/bin/issue-gh-token
    args: ["--profile", "{profile}"]
    ttl_seconds: 3000
    output: { format: text, secret_field: token }

tools:
  - type: cli_passthrough
    name: gh
    description: GitHub CLI
    command: gh
    env:
      - { name: GH_TOKEN, mint: github-app }
```

Every `gh` call receives a token minted for the calling profile.

### Different identities per profile

A tool carries one authentication method. Two ways to give profiles different identities:

1. One tool with a `mint` credential whose provider issues per-profile tokens (above).
2. Two tools, each with its own static credential, and access policy to decide who may call which:

```yaml
tools:
  - type: cli_passthrough
    name: gh
    description: GitHub CLI, read-only token
    command: gh
    env:
      - { name: GH_TOKEN, from: "vault:secret/data/splicedock/gh#readonly" }
  - type: cli_passthrough
    name: gh_release
    description: GitHub CLI, release token
    command: gh
    env:
      - { name: GH_TOKEN, from: "vault:secret/data/splicedock/gh#release" }

profiles:
  release-bot:
    tools: ["gh_release__*"]
  analyst:
    tools: ["gh__*"]
```

## isolate_config and CLI auth

`cli_passthrough` tools run with `isolate_config: true` by default: each call gets a private temporary `HOME`/`XDG_*` tree (and `GH_CONFIG_DIR`), deleted afterwards. These variables override any same-named declared `env`. Consequences:

- Credentials stored under the real home (`gh auth login`, `~/.kube/config`, `~/.aws`, `~/.config/gcloud`, `~/.ssh`) are **invisible**. Supply them through `env` (`GH_TOKEN`, `KUBECONFIG`, `AWS_*`, ...).
- Variables that name a config path explicitly (such as `KUBECONFIG`) are not overridden.
- Set `isolate_config: false` only when the tool must read the real home, and then treat that home as shared by every profile.

## Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| `secret_missing` | The `env:` variable is unset or empty, or the Vault path/field does not exist or is empty. |
| `vault_unavailable` / `vault_timeout` | Vault unreachable, auth failed, or slower than `server.vault.timeout_ms`. |
| `VAULT_ADDR not found in env` | Set `VAULT_ADDR`. |
| `VAULT_TOKEN not found in env, or AppRole (~/.vault-approle.yml), or ~/.vault-token` | No Vault credential found; see Vault access. |
| `AppRole login failed (HTTP n)` | The SecretID expired or is wrong; mint a new one. |
| `Vault returned HTTP n` | Policy denies the path (403) or the mount path is wrong. |
| `credential_identity_unauthenticated` | A minted credential needs a profile-token-authenticated caller. |
| `credential_identity_missing` | No profile identity on the call. |
| `unknown_credential_provider` | The `mint:` name is not in `credential_providers`. Also rejected at load. |
| `credential_unavailable` | The provider command failed, timed out, or its output did not match `output`. Check gateway logs. |
| `credential_mint_backoff` | A recent mint failed; the key retries after a short backoff. |
| `failed to resolve cli_passthrough env var` (startup log) | A tool-level `{name, from}` could not be read at start-up. |
| Config load error `no credential_providers entry named ...` | A tool's `mint:` names a provider that is not defined. |
| Minted `mcp_proxy` registers no tools | The upstream rejects an unauthenticated `tools/list`; discovery runs without the minted credential. |
| `gh`/`kubectl` unauthenticated despite local login | `isolate_config` hides the real home; use `env`. |

## Security notes

- Never inline a secret in YAML; use `env:`, `vault:` or `mint`.
- Give each profile its own least-privilege identity (a per-profile `mint`, or separate tools); prefer short-lived minted credentials for powerful backends.
- Limit the gateway's Vault policy to the referenced paths.
- Provider helpers see only `env_allowlist` and `env`; keep them minimal.
- Do not put secrets in a job bundle, tool description or `args`.

## Context: client to gateway authentication

Separate from everything above: clients authenticate **to** Splicedock with a profile token (`server.require_profile_token`, default true), and the admin and metrics endpoints use `admin_token_env` and `metrics_token_env`. See [profile token and metrics authentication](profile-token-and-metrics-auth.md). That token selects the profile and therefore which backend credential is used; it is never forwarded to a backend.
