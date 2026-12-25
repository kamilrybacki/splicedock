# Backend authentication

This page covers how Splicedock authenticates **to backends** (the services behind your tools). It does not cover how clients authenticate **to Splicedock**; that is [profile token and metrics authentication](profile-token-and-metrics-auth.md) and is summarised only at the end.

Every host, path and secret name below is a placeholder. Credentials are configured only in the tool definition: one authentication method per tool. Which profiles may call a tool is [access policy](access-policy.md), configured separately.

## Where credentials come from

A secret reference is one of:

| Form | Meaning |
|------|---------|
| `env:NAME` | Read variable `NAME` from the gateway process environment. |
| `vault:path#field` | Read `field` from the Vault KV v2 secret at `path` (`${VAULT_ADDR}/v1/<path>`). `field` defaults to `value`. |
| `mint: <provider>` | Ask a `credential_providers` entry for a short-lived credential for the calling profile. Cached per provider, profile, backend and agent. |

`from:` takes `env:` or `vault:`. An unset or empty variable, or a missing or empty Vault field, is `secret_missing`. A `cli_passthrough` tool reports it as `vault_unavailable`.

## Matrix

| Tool type | Auth mechanisms | Configured at | `mint` allowed |
|-----------|-----------------|---------------|----------------|
| `mcp_proxy` | `auth.type`: `none`, `bearer`, `basic`, `header` | tool `auth` | `bearer` token and `header` value |
| `http` | same as `mcp_proxy` | tool `auth` | `bearer` token and `header` value |
| `cli` | `env: [NAME, ...]` bare names read from the gateway environment. `auth` is always `none`. | tool `env` | no |
| `cli_passthrough` | `env` entries: bare `NAME`, `{name, from}`, or `{name, mint}` | tool `env` | `{name, mint}` |

`basic` takes `username.from` and `password.from` only; it cannot mint. A tool has exactly one authentication method. When profiles need different identities, use `mint` and let the provider issue a credential per profile (the provider receives `{profile}`), or declare a second tool and grant each profile the tool it should use through [access policy](access-policy.md). A `mint:` in the config file that names an unknown provider is rejected at load; in a tool added at runtime it fails at the call.

Credentials are never set on a profile.

## When secrets are read

- `env:` and `vault:` values are resolved **at call time**, on every call and on every retry attempt, and are never cached by Splicedock ([ADR 0004](adrs/0004-auth-at-call-time.md)). Rotating a Vault secret takes effect on the next call. An `env:` variable changes only when the gateway process environment changes, which needs a restart.
- Only the Vault **login token** is cached (AppRole and Kubernetes auth, refreshed shortly before expiry).
- For `mcp_proxy`, headers are built for each upstream request, including reconnects.
- An `http` tool sends its credential only to the server in its `url`. When that API redirects to another server, the request goes on without the credential. A redirect from `http` to `https` on the same host keeps it.
- Exception: object-form `{name, from}` entries in a `cli_passthrough` `env` are also resolved once at start-up and exported into the gateway process so install scripts can use them. A failure is logged as `failed to resolve cli_passthrough env var` and the variable is removed. The call-time resolution still applies. `{name, mint}` entries are never resolved at start-up (there is no caller yet), so an install script cannot use a minted variable.
- Minted credentials are cached per provider, profile, backend and agent, refreshed before expiry (`ttl_seconds` when the helper reports none, capped by `max_ttl_seconds`), and a failed mint backs off (1 s doubling to 60 s). A helper that prints JSON reports the expiry in one of two fields: `output.expires_in_field` names the one with the seconds that are left, `output.expires_at_field` the one with the time as a Unix timestamp in seconds or milliseconds. If you name both, the first counts.

### Reload (SIGHUP)

SIGHUP reloads only the circuit breaker and `policy_defaults`. `server.consent` needs a restart. Tool definitions and `credential_providers` need a restart (or, for runtime tools and profiles, the admin API). A config that fails validation is refused and nothing changes.

### Fail closed

A `from:` or `mint:` credential that cannot be resolved fails the call: Splicedock does not send the request or start the command without it. A bare name in `env` is not checked. If that variable is unset, the command starts without it.

Vault reads are bounded by `server.vault.timeout_ms` (default 3000). Reads and writes of the minted credential store have a fixed limit of 3 seconds. An `http` tool returns `secret_missing`, `secret_invalid`, `vault_unavailable` or `vault_timeout`. A `cli_passthrough` tool returns `vault_unavailable` for a value that it cannot read, whatever the reason. An `mcp_proxy` tool mostly shows a connection error; see [Troubleshooting](#troubleshooting). There is no read cache and `fail_closed_auth` cannot be turned off.

## Vault access

Splicedock needs `VAULT_ADDR` and finds a Vault token in this order:

1. `VAULT_TOKEN`
2. AppRole: `VAULT_ROLE_ID` + `VAULT_SECRET_ID`, or `~/.vault-approle.yml` (on failure it logs a warning and falls through)
3. `~/.vault-token`
4. Kubernetes auth with the pod service-account token (`SPLICEDOCK_SA_TOKEN_PATH`, default `/var/run/secrets/kubernetes.io/serviceaccount/token`; Vault role `SPLICEDOCK_VAULT_K8S_ROLE`, default `splicedock`)

Grant the Vault policy read access to only the paths the config references. If you use `mint:` with `credential_storage: vault` (the default), also grant `create`, `update` and `read` on `<prefix>/*`, and `list` and `delete` on the same path with `metadata` in place of `data`.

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

For `gcloud`, pass `CLOUDSDK_AUTH_ACCESS_TOKEN` the same way, or point `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE` at the absolute path of a service account key file on the gateway. The command must also be in `server.cli_whitelist`. These variables are ordinary env passthrough; Splicedock has no cloud-specific handling for them.

### ssh

Environment variables cannot carry an SSH private key, and Splicedock has no ssh-specific credential handling. The practical options are a key file the gateway user can read, referenced from the command's own arguments, or an agent socket passed as `SSH_AUTH_SOCK` in `env`. OpenSSH takes the home directory from the user account and not from `HOME`, so `isolate_config` does not change where `ssh` looks: it uses the `~/.ssh` of the gateway user (config, known_hosts, default keys) for every profile. To use other files, name them in the command with `-F`, `-i` and `-o UserKnownHostsFile=`. Keep the key scoped to the one account the tool is meant to use.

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

Each `gh` call uses a token minted for the calling profile. Calls share it until shortly before it expires.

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

`cli_passthrough` tools run with `isolate_config: true` by default: each call gets a private temporary `HOME`/`XDG_*` tree (and, for `gh`, `GH_CONFIG_DIR`), deleted afterwards. These variables override any same-named declared `env`. Consequences:

- Credentials stored under the real home (`gh auth login`, `~/.kube/config`, `~/.aws`, `~/.config/gcloud`) are not found, because these tools look for them under `HOME`. Supply them through `env` (`GH_TOKEN`, `KUBECONFIG`, `AWS_*`, ...). `~/.ssh` is different; see [ssh](#ssh).
- The real home is not protected. The command runs as the gateway user, so a caller can still name a file in it by its full path, for example with `kubectl --kubeconfig`. Deny such flags in the tool's policy (`deny_args: ["--kubeconfig"]`), or keep no logins in that home.
- Variables that name a config path explicitly (such as `KUBECONFIG`) are not overridden.
- Set `isolate_config: false` only when the tool must read the real home, and then treat that home as shared by every profile.

## Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| `secret_missing` | The `env:` variable is unset or empty, or the Vault path/field does not exist or is empty. A `cli_passthrough` tool returns `vault_unavailable` for this. |
| `secret_invalid` | The value of a `bearer` or `header` credential cannot go into an HTTP header, for example because it has a line break in the middle. Spaces and line breaks around the value are removed. |
| `vault_unavailable` / `vault_timeout` | Vault unreachable, auth failed, the policy denies the path, or slower than `server.vault.timeout_ms`. |
| Log line `vault unavailable` | Its `reason` says what is wrong, for example `VAULT_ADDR is not set`, `no Vault token found` (see [Vault access](#vault-access)), `Vault refused the login` with the HTTP `status`, or `Vault cannot be reached` with the network error in `code`. |
| Log line `vault approle login failed` with `status: 400` | The SecretID expired or is wrong; mint a new one. |
| Log line `vault kubernetes login failed` with a `status` | The Vault role in `SPLICEDOCK_VAULT_K8S_ROLE` does not exist or does not accept the service account of the pod. |
| Log line `vault request failed` with `status: 403` | The Vault policy denies the path. |
| Log line `vault secret not found` | The path or the mount does not exist. |
| `Tool '<name>__<tool>' not registered` (`mcp_proxy`) | The gateway could not list the backend's tools, for example because the credential was missing at start-up. The log line `refresh_upstream_failed` has the code. The gateway tries again every `refresh_interval_ms` (default 10 minutes). After the log line `refresh_slow` it still waits for the answer, and adds the tools when it comes. |
| `The API cannot be reached: <code>` (`http`) | No connection was made, so the call did not run. `<code>` is the network error, for example `ENOTFOUND`, `ECONNREFUSED` or `CERT_HAS_EXPIRED`. |
| `The 'url' of this tool must not contain a user name or a password` (`http`) | Remove both from `url` and use [basic auth](#basic-auth-http-or-mcp_proxy). |
| `The API returned no result: <reason>` (`http`) | A server may have got the request, but then the connection broke, the time ran out or a redirect led nowhere. The call may have taken effect. |
| `No proxy driver for namespace '<name>'` (`mcp_proxy`) | The gateway could not connect to the backend, for example because its credential could not be resolved or minted. The log line `lazy upstream connect failed` has the code. |
| `credential_identity_unauthenticated` | A minted credential needs a profile-token-authenticated caller. |
| `credential_identity_missing` | No profile identity on the call. |
| `unknown_credential_provider` | The `mint:` name is not in `credential_providers`. In the config file this is rejected at load. |
| `credential_unavailable` | The provider command failed, timed out, or its output did not match `output`. Check gateway logs. |
| `credential_mint_backoff` | A recent mint failed; the key retries after a short backoff. |
| `failed to resolve cli_passthrough env var` (startup log) | A tool-level `{name, from}` could not be read at start-up. |
| Config load error `no credential_providers entry named ...` | A tool's `mint:` names a provider that is not defined. |
| Minted `mcp_proxy` registers no tools | The upstream rejects an unauthenticated `tools/list`; discovery runs without the minted credential. |
| `gh`/`kubectl` unauthenticated despite local login | `isolate_config` hides the real home; use `env`. |

## Security notes

- Never inline a secret in YAML; use `env:`, `vault:` or `mint`.
- Give each profile its own least-privilege identity (a per-profile `mint`, or separate tools); prefer short-lived minted credentials for powerful backends.
- Limit the gateway's Vault policy to the referenced paths and, with `mint:`, the `credential_storage` prefix.
- Provider helpers see only `env_allowlist` and `env`; keep them minimal.
- Do not put secrets in a skill, tool description or `args`.

## Context: client to gateway authentication

Separate from everything above: clients authenticate **to** Splicedock with a profile token (`server.require_profile_token`, default true), and the admin and metrics endpoints use `admin_token_env` and `metrics_token_env`. See [profile token and metrics authentication](profile-token-and-metrics-auth.md). That token selects the profile and, for a `mint:` credential, which backend credential is used; it is never forwarded to a backend.
