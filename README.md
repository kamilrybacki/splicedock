<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/web/assets/splicedock-logo-dark.svg">
    <img src="docs/web/assets/splicedock-logo.svg" alt="Splicedock" width="320">
  </picture>
</h1>

<p align="center"><strong>One toolbox for every agent.</strong><br>
A single MCP gateway for tools, profiles, policies, and Code Mode.</p>

<p align="center">
  <a href="https://github.com/kamilrybacki/splicedock/releases/tag/v7.5.0"><img src="https://img.shields.io/badge/release-v7.5.0-111111?style=flat-square&amp;labelColor=EDEDED" alt="Release v7.5.0"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square&amp;labelColor=EDEDED" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-111111?style=flat-square&amp;labelColor=EDEDED" alt="Node.js 22 or later">
  <img src="https://img.shields.io/badge/MCP-streamable_HTTP-111111?style=flat-square&amp;labelColor=EDEDED" alt="MCP over streamable HTTP">
</p>

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/start.html"><strong>Quickstart</strong></a> ·
  <a href="https://kamilrybacki.github.io/splicedock/demos.html"><strong>Live demos</strong></a> ·
  <a href="https://kamilrybacki.github.io/splicedock/tools.html#drivers">Integration examples</a> ·
  <a href="https://kamilrybacki.github.io/splicedock/guard.html">Guard &amp; threat sources</a> ·
  <a href="https://kamilrybacki.github.io/splicedock/">User guide</a>
</p>

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-overview-tool"><img src="docs/web/assets/demos/demo-01-overview-and-add-tool.jpg" width="720" alt="The Splicedock admin UI: Overview page and adding a tool"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-overview-tool">Watch: Overview and adding a tool in the web UI</a></sub></p>

<p align="center">
  <img src="docs/assets/cable-divider.svg" width="216" height="18" alt="">
</p>

| <img src="docs/assets/section-plug.svg" width="30" height="24" alt=""> **Centralize** | <img src="docs/assets/section-shield.svg" width="30" height="24" alt=""> **Guard** | <img src="docs/assets/section-controls.svg" width="30" height="24" alt=""> **Audit** |
| --- | --- | --- |
| MCP servers, HTTP APIs, CLI tools and skills behind one `/mcp` endpoint, scoped per profile token. | Policies, phone approvals and Dockwatch threat sources check every call before it runs. | Every call, verdict and approval lands in the audit log, with Prometheus metrics and OTLP traces. |

<details>
<summary>Contents</summary>

- [How it works](#how-it-works)
- [Quickstart](#quickstart)
- [Install](#install)
- [Connect your tools](#connect-your-tools)
- [Guard every call](#guard-every-call)
- [Run a Code Mode workflow](#run-a-code-mode-workflow)
- [Skills over MCP](#skills-over-mcp)
- [Operate the gateway](#operate-the-gateway)
- [Develop locally](#develop-locally)

</details>

<p align="center"><sub>Like it? <a href="https://ko-fi.com/kamilrybacki">Support the project on Ko-fi</a>.</sub></p>

## <img src="docs/assets/section-flow.svg" width="30" height="24" alt="">How it works

Each Model Context Protocol (MCP) client connects to `/mcp` with a bearer
token. The token selects a profile that determines which tools the client can
discover and call. You manage profiles, credentials, and approvals at the gateway.

![Request flow from an MCP client through Splicedock to MCP servers, HTTP APIs, and CLI tools](docs/assets/request-flow.svg)

### Watch an agent hit the policy guard

Claude Code calls tools through Splicedock. The profile's policy allows one
call and denies the next, live, before anything reaches the backend.

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-policy-guard"><img src="docs/web/assets/demos/demo-10-claude-policy-guard-live.jpg" width="720" alt="Claude Code calls tools through Splicedock; the policy guard allows one call and denies another"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-policy-guard">Watch: Live policy guard, allow vs deny</a></sub></p>

### Add your own OSINT source from the UI

No manifest needed: the Dockwatch wizard takes a URL, previews the parsed
rows, runs your TypeScript `process()` in the sandbox, and saves the source
in Audit mode until you activate it.

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-custom-source"><img src="docs/web/assets/demos/demo-11-custom-osint-source.jpg" width="720" alt="The Dockwatch source wizard: TypeScript editor with a type hover on dw.host"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-custom-source">Watch: Add a custom OSINT source from scratch</a></sub></p>

[Connect your own MCP client](https://kamilrybacki.github.io/splicedock/connect.html)

## <img src="docs/assets/section-terminal.svg" width="30" height="24" alt="">Quickstart

Install Git, Node.js 22, and npm. Use a local machine with ports `8788` and
`8789` available. The demo exposes `demo__version`, a read-only tool that
prints the gateway’s Node.js version.

```bash
git clone https://github.com/kamilrybacki/splicedock.git
cd splicedock
npm ci
npm run build
```

Run the next block from the checkout. It uses a temporary database and stops
the gateway when the example finishes. The demo configuration disables strong
consent for this local run.

```bash
(
  demo_dir="$(mktemp -d)" || exit 1
  export SPLICEDOCK_CONFIG="$PWD/docs/web/examples/quickstart.yaml"
  export SPLICEDOCK_DB_PATH="$demo_dir/splicedock.db"
  export SPLICEDOCK_ADMIN_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"

  node dist/main.js > "$demo_dir/gateway.log" 2>&1 &
  gateway_pid=$!
  trap 'kill "$gateway_pid" 2>/dev/null; wait "$gateway_pid" 2>/dev/null; rm -f "$demo_dir"/splicedock.db* "$demo_dir/gateway.log"; rmdir "$demo_dir"' EXIT

  node docs/web/examples/first-call.mjs || { cat "$demo_dir/gateway.log" >&2; exit 1; }
)
```

The example creates a short-lived profile token, lists tools, calls
`demo__version`, and revokes the token. The result should match `node --version`.

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-quickstart"><img src="docs/web/assets/demos/demo-09-easy-setup-and-quickstart.jpg" width="720" alt="From an empty machine to a live MCP gateway with the Quickstart"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-quickstart">Watch: Zero to live MCP gateway in 30 seconds</a></sub></p>

### Let your agent install it

Paste this prompt into a coding agent such as Claude Code or Codex. It runs
the steps above, checks the result with a real tool call, and adds Splicedock to
its own MCP configuration without showing either token in the chat.

```text
Install Splicedock, a local MCP gateway, on this machine and connect yourself to it.

Rules: never print, echo or log the admin token or a profile token. Keep them in
files with mode 600 or in your client's secret store. Do not install system
packages without asking me first.

1. Check that Git, Node.js 22 or later and npm are installed, and that ports
   8788 and 8789 are free. If something is missing, stop and tell me what.
2. Clone https://github.com/kamilrybacki/splicedock.git into ./splicedock.
   In that directory run: npm ci && npm run build
3. Copy docs/web/examples/quickstart.yaml to splicedock.local.yaml and create
   the .data directory.
4. Generate a random 32-byte hex admin token and save it to
   .data/admin-token with mode 600.
5. Start the gateway in the background with node dist/main.js and these
   variables: SPLICEDOCK_CONFIG=$PWD/splicedock.local.yaml,
   SPLICEDOCK_DB_PATH=$PWD/.data/splicedock.db, and SPLICEDOCK_ADMIN_TOKEN read
   from .data/admin-token. Send its output to .data/gateway.log. Wait until
   GET http://127.0.0.1:8789/api/v1/health returns 200.
6. With the same SPLICEDOCK_ADMIN_TOKEN, run node docs/web/examples/first-call.mjs.
   It must print demo__version with the same version as node --version.
7. Create a profile token for yourself: POST
   http://127.0.0.1:8789/api/v1/profile-tokens with the admin token as a Bearer
   header and the body {"profile":"demo","agent":"<your name>","expires_in_seconds":86400}.
   HTTP 201 returns data.token and data.id.
8. Add an MCP server named splicedock to your own client configuration:
   transport Streamable HTTP, URL http://127.0.0.1:8788/mcp, header
   Authorization: Bearer <data.token>. If your client must restart to load it,
   tell me.
9. Report the gateway PID, the log path, the command that stops the gateway,
   the admin UI address (http://127.0.0.1:8789) and the token id (data.id).
   Tell me the admin token is in .data/admin-token; do not show it.
```

To leave the demo running and connect your own client, follow the
[Quickstart guide](https://kamilrybacki.github.io/splicedock/start.html) and
[issue a profile token](https://kamilrybacki.github.io/splicedock/connect.html#create-token).

## <img src="docs/assets/section-build.svg" width="30" height="24" alt="">Install

Splicedock ships as an npm package for bare-metal hosts and as a container
image. Both read the same configuration file and environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SPLICEDOCK_CONFIG` | `/etc/splicedock/splicedock.yaml` | Gateway configuration file |
| `SPLICEDOCK_DB_PATH` | `/var/splicedock/data/splicedock.db` | SQLite database |
| `SPLICEDOCK_BIN` | `/var/splicedock/bin` | Directory for CLI tool binaries |
| `SPLICEDOCK_ADMIN_TOKEN` | none (required) | Bearer token for the admin API and UI login |

Start from the [annotated configuration](splicedock.example.yaml). The MCP
endpoint listens on port `8788` and the admin UI on port `8789`.

### npm (bare metal)

Requires Node.js 22 or later.

```bash
export NPM_CONFIG_PREFIX="$HOME/.local"
export PATH="$NPM_CONFIG_PREFIX/bin:$PATH"
npm install -g splicedock
mkdir -p "$HOME/splicedock"
cp "$(npm root -g)/splicedock/splicedock.example.yaml" "$HOME/splicedock/splicedock.yaml"
# Edit splicedock.yaml for your tools, then:
export SPLICEDOCK_CONFIG="$HOME/splicedock/splicedock.yaml"
export SPLICEDOCK_DB_PATH="$HOME/splicedock/splicedock.db"
export SPLICEDOCK_BIN="$HOME/splicedock/bin"
export SPLICEDOCK_ADMIN_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))')"
splicedock
```

If the install fails with `node-gyp rebuild` and "Could not find any Python
installation", add `--ignore-scripts`. `better-sqlite3` ships prebuilt binaries
and does not need the build, but npm still starts it
([npm/cli#9837](https://github.com/npm/cli/issues/9837)).

With the same configuration and environment, `npx splicedock` also works without
a global install. The package includes the Quickstart configuration at
`$(npm root -g)/splicedock/docs/web/examples/quickstart.yaml`
and the annotated example at `$(npm root -g)/splicedock/splicedock.example.yaml`.
To move an existing SQLite database to PostgreSQL, run
`splicedock db migrate-sqlite-to-pg --sqlite <path>` with `SPLICEDOCK_DB_DSN` set.

### Container

```bash
export SPLICEDOCK_ADMIN_TOKEN="$(openssl rand -hex 32)"
docker run --rm \
  -p 8788:8788 -p 8789:8789 \
  -e SPLICEDOCK_ADMIN_TOKEN \
  -v "$PWD/splicedock.yaml:/etc/splicedock/splicedock.yaml:ro" \
  -v splicedock-data:/var/splicedock/data \
  ghcr.io/kamilrybacki/splicedock:v7.5.0
```

Each tagged release publishes a multi-architecture image with an SBOM and
build provenance. Pass secrets with `-e` or `--env-file`, never in the
configuration file.

The image runs the gateway as the `node` user (UID 1000). On
start the entrypoint gives `/var/splicedock/data` and `/var/splicedock/bin` to
that user, including volumes that hold root-owned files. Files you mount, such
as SSH keys or a kubeconfig, must be readable by UID 1000. With `--user` or a
Kubernetes `runAsUser`, the image runs as that user and leaves ownership to
you.

The admin UI on port 8789 needs HTTPS as soon as you open it from another
machine: the session cookie is always `Secure`, so a browser does not send it
back over plain `http://`, and WebAuthn needs an HTTPS origin. Put a reverse
proxy in front (Caddy and nginx examples are in the
[self-hosting guide](docs/self-hosting.md#https-and-a-reverse-proxy)). The same
guide has a minimal [Kubernetes manifest](docs/self-hosting.md#kubernetes),
[backup and restore](docs/self-hosting.md#back-up-and-restore), and the
[SQLite to Postgres move from the container](docs/self-hosting.md#move-sqlite-to-postgres-from-the-container).

## <img src="docs/assets/section-plug.svg" width="30" height="24" alt="">Connect your tools

Start with the [annotated configuration](splicedock.example.yaml). Add the tool
to the gateway configuration, then add its exposed MCP name to the client’s
[profile manifest](https://kamilrybacki.github.io/splicedock/profiles.html#manifest).

| Driver | Use it to | Example |
| --- | --- | --- |
| `mcp_proxy` | Forward calls to an existing MCP server | [Look up a product with `catalog__lookup_product`](https://kamilrybacki.github.io/splicedock/tools.html#mcp) |
| `http` | Wrap one HTTP API operation as a tool | [Map an argument into a URL with `catalog__product`](https://kamilrybacki.github.io/splicedock/tools.html#http) |
| `cli` | Run a fixed executable with a declared argument template | [Read the Node.js version with `demo__version`](https://kamilrybacki.github.io/splicedock/tools.html#fixed-cli) |
| `cli_passthrough` | Run an allowlisted executable with a caller-supplied argument array | [Allow `git version` and deny `git status` with `git__run`](https://kamilrybacki.github.io/splicedock/tools.html#cli) |

CLI passthrough checks its policy before running the command. The policy lives in
`policy_defaults.<tool>.cli` or `profiles.<profile>.policy.<tool>.cli`, not on the tool.
A rule can allow the call, deny it, or require an
[approval](https://kamilrybacki.github.io/splicedock/policies.html#approval).

![CLI policy decisions after checking the argument array: allow, require approval, or deny](docs/assets/cli-policy.svg)

For backends that need credentials, set the
[backend credential](https://kamilrybacki.github.io/splicedock/credentials.html)
on the tool definition, separately from the client’s profile token. The full
[backend authentication guide](docs/authentication.md) covers every tool type.

## <img src="docs/assets/section-shield.svg" width="30" height="24" alt="">Guard every call

Guard sits between the agent and the backend. Profile policies decide whether a
call runs, is denied, or waits for a human on the
[approvals queue](https://kamilrybacki.github.io/splicedock/policies.html#approval).
Dockwatch adds threat sources, prompt-injection patterns, a payload simulator
and an optional LLM judge for tool manifests. It can run in
audit-only mode first and be switched per provider from **Config → Features**.
See [Guard &amp; threat sources](https://kamilrybacki.github.io/splicedock/guard.html).

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-guard-sources"><img src="docs/web/assets/demos/demo-03-guard-sources-policies-settings.jpg" width="720" alt="Guard settings: threat sources, injection patterns and the payload simulator"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-guard-sources">Watch: Threat sources, payload simulator and LLM judge</a></sub></p>

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-approvals-audit"><img src="docs/web/assets/demos/demo-04-approvals-and-audit.jpg" width="720" alt="The approvals queue and audit activity in the admin UI"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-approvals-audit">Watch: Mobile approvals queue and audit activity</a></sub></p>

## <img src="docs/assets/section-code.svg" width="30" height="24" alt="">Run a Code Mode workflow

The Quickstart profile enables Code Mode. In an MCP client connected to that
profile, send this JavaScript function body as the `code` argument to
`code_mode__execute`.

```js
const response = await tools.call("demo__version", {});
return { ok: !response.isError, output: response.content };
```

<details>
<summary>View the full MCP request</summary>

Send this request through an initialized MCP client using the Quickstart profile token.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "code_mode__execute",
    "arguments": {
      "code": "const response = await tools.call(\"demo__version\", {});\nreturn { ok: !response.isError, output: response.content };"
    }
  }
}
```

</details>

The workflow returns the tool result and a call summary. Each call uses the
same profile and policies as a direct MCP call. The JavaScript runs in QuickJS
with tool calls mediated by the gateway. See the
[Code Mode guide](https://kamilrybacki.github.io/splicedock/code-mode.html)
for parallel calls, resource limits, and optional preflight review.

Agents can chain several tools in one `code_mode__execute` call instead of
making a round trip per tool. For example, one script can query ArgoCD and
Grafana at the same time with `Promise.all`, filter both results, and return
only a small summary. Up to four calls run concurrently (50 per script), and
each still goes through the profile's policies and approvals.

```js
const [apps, sources] = await Promise.all([
  tools.call("argocd__list_applications", {}),
  tools.call("grafana__list_datasources", {}),
]);
return { appsBytes: JSON.stringify(apps).length, sourcesBytes: JSON.stringify(sources).length };
```

#### Optional: LLM judge for scripts

An opt-in gate can read each script before it runs and either let it through
or escalate it to a human approver. It is **off by default** and never denies
on its own. Any error, timeout or malformed answer escalates. Point it at any
OpenAI-compatible endpoint, including a small local model, and start in
`observe` mode, which records verdicts but always runs the script:

```sh
SPLICEDOCK_CODE_MODE_JUDGE=observe            # off (default) | observe | enforce
SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL=http://127.0.0.1:11434/v1
SPLICEDOCK_CODE_MODE_JUDGE_MODEL=qwen2.5:1.5b
```

A deterministic static check runs first: the model can only tighten it, so a
script that is not provably read-only always needs a human in `enforce` mode.
Unset the variable (or set `off`) to disable it. See
[Code Mode judge](docs/operations.md#code-mode-llm-judge) for all settings.

![One script runs two independent tool calls in parallel and returns a result with a call summary](docs/assets/code-mode-flow.svg)

### See an agent choose Code Mode

Claude Code chains several reads into one `code_mode__execute` script and gets
back a single summary instead of one round trip per tool.

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-code-mode"><img src="docs/web/assets/demos/demo-06-claude-code-mode.jpg" width="720" alt="Claude Code runs a Code Mode script through Splicedock"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-code-mode">Watch: Code Mode live in Claude Code</a></sub></p>

## <img src="docs/assets/section-code.svg" width="30" height="24" alt="">Skills over MCP

Splicedock can serve skills (directories with a `SKILL.md`) to any MCP client, so
runbooks and gotchas live in one place instead of per-client files. It implements
the MCP Skills extension (`io.modelcontextprotocol/skills`); see
[ADR 0012](docs/adrs/0012-skills-over-mcp.md). It is off by default.

<p align="center">
  <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-skills-mcp"><img src="docs/web/assets/demos/demo-07-claude-mcp-skills.jpg" width="720" alt="Claude Code pulls verified skills from Splicedock over MCP"></a>
</p>

<p align="center"><sub>▶ <a href="https://kamilrybacki.github.io/splicedock/demos.html#demo-skills-mcp">Watch: Pulling verified skills over MCP</a></sub></p>

```yaml
skills:
  enabled: true
  dirs:                      # roots to scan; each child directory with a SKILL.md is a skill
    - /srv/splicedock/skills
  upstreams: false           # false = local only; true = every mcp_proxy upstream; or a list of names
  maxFiles: 512              # per-skill file cap
  maxTotalBytes: 16777216    # per-skill byte cap (16 MiB)
  ttlMs: 300000              # freshness hint returned to clients
  maxResponseBytes: 1048576  # cap on one skills__read / skills__bundle response (1 MiB, on the wire)
  scan:
    enabled: true            # scan every served skill file (ADR 0013)
    onSuspicious: review     # review = ask a human; reject = block outright
    semantic: false          # optional model check; escalates only (needs SPLICEDOCK_SKILLS_JUDGE_*)

profiles:
  default:
    skills: ["hello-skill", "acme/**"]   # globs on the skill path; omitted means no skills
```

A profile sees only skills that match its globs. [`examples/skills/hello-skill`](examples/skills/hello-skill/SKILL.md)
is a template; the frontmatter `name` must equal the directory name.

**Upstream skills.** Set `skills.upstreams` to proxy skills published by configured
`mcp_proxy` upstreams through this gateway. `true` selects every upstream; a list such as
`["docs-server", "acme"]` selects those by tool name. Each upstream is namespaced by its
name, so a skill the upstream calls `skill://billing/refunds/SKILL.md` is listed here as
`skill://acme/billing/refunds/SKILL.md`; profile globs match that prefixed path. The
feature is off by default. Upstream content is treated as untrusted: Splicedock fetches
every file itself, recomputes `sha256` and size, refuses traversal and absolute paths, and
enforces the same per-skill caps. An upstream that is unreachable or errors is logged and
skipped, never failing startup or hiding the other sources; its refused skills also appear
in the admin skills summary.

**Client usage.**

- Skills are resources at `skill://<path>/SKILL.md`; bundled files sit under the same prefix.
  Read them with `resources/list` and `resources/read`.
- `skills/list` returns the catalog. `skills/get` takes a `uri` and returns the frontmatter
  and a manifest of `{uri, digest, size}` per file, with `sha256:<hex>` digests.
  An unknown or ungated uri returns `-32602`.
- `resources/directory/read` lists a skill directory (capability `directoryRead`).
- Tool-only clients call the builtin tools `skills__list` and `skills__get`, which return the same data.
  A profile with a non-empty `skills:` list gets them automatically; no `skills__*` entry in
  `tools:` is needed. A profile without skills does not see them, unless its `tools:` list names
  `skills__*` explicitly. The `skills:` globs still decide which skills are visible.
- `skills__get` also returns `bundleDigest`: a SHA-256 of the whole manifest, equal to the review
  digest. Two more read-only tools fetch files without resources support: `skills__read` (one file by
  its manifest uri) and `skills__bundle` (every file of one skill). Both return exact bytes as base64
  with `size`, `digest` and `bundleDigest`. The response is capped at 1 MiB on the wire (base64 and
  JSON escaping included; `skills.maxResponseBytes`); above it, `skills__bundle` fails before reading and points at `skills__read`. A refresh
  during a read gives a retryable error, never a mixed bundle. Algorithm, vector and shapes:
  [ADR 0016](docs/adrs/0016-skill-bundle-tools.md).

**SDK caveat.** The `@modelcontextprotocol/sdk` `^1.12` dependency predates base protocol
2026-07-28 and has no typed support for the extension. Splicedock registers custom handlers
and advertises `io.modelcontextprotocol/skills` under `capabilities.experimental`, next to
the standard `resources` capability. The wire shape follows the spec; the declaration moves
when the SDK catches up.

**Security.**

- Paths with `..`, absolute paths and NUL are rejected.
- Symlinks are resolved with `realpath`; one that escapes the skills root is not followed
  and its skill is skipped.
- A skill over 512 files or 16 MiB is not served. The caps are enforced while walking,
  before file bodies are read.
- Skill content is data. Bundled scripts are never executed.

**Scanning and review.** Skills are prompt content, so each one is scanned before
it is served ([ADR 0013](docs/adrs/0013-skill-scanning-and-review.md)). The verdict
is `clean`, `suspicious` or `dangerous`: dangerous content (for example a
`curl … | sh` line or a destructive disk command) is always blocked. A suspicious
skill is held until an operator decides, unless `skills.scan.onSuspicious` is
`reject`, which blocks it without asking. Reviews are keyed by a digest over all
of a skill's files, so unchanged content reuses the decision and changed bytes
need a fresh review; the decision is stored durably and the approval is only the
request/decision channel. A read re-checks the digest against the manifest, and
the gateway fails closed when it cannot scan, read or reach the review store.
`skills.scan.enabled: false` turns scanning off.

An optional semantic check (`skills.scan.semantic: true`) asks a model whether a
skill tries to exfiltrate data, hide behaviour, escalate privileges or manipulate
the agent. The model can only escalate a skill to human review. It never clears a
rule finding and never blocks outright. Point it at an endpoint you trust with
skill content:

```
SPLICEDOCK_SKILLS_JUDGE_BASE_URL=http://127.0.0.1:11434/v1
SPLICEDOCK_SKILLS_JUDGE_MODEL=qwen2.5:1.5b
# optional: _API_KEY, _TIMEOUT_MS (15000), _MAX_CHARS (16000)
```

Startup fails if the flag is on and the endpoint is not valid.

**Uploading from the admin UI.** With `skills.upload.enabled: true` (off by default) the
admin Skills page can take a skill folder, validate and scan it in memory, and install it
into `skills.upload.dir` (atomic for a new skill; a replace is briefly non-atomic). An upload never approves anything: a suspicious skill
is held for review (or blocked when `skills.scan.onSuspicious` is `reject`) like any other, and a dangerous one is refused. It needs a writable
skills mount and `skills.scan.enabled`. A writable mount lets the gateway change content
served to every agent, so leave it off unless you need it. See
[ADR 0014](docs/adrs/0014-skills-upload-from-admin-ui.md) and
[Operations](docs/operations.md#uploading-skills-from-the-admin-ui).

## <img src="docs/assets/section-controls.svg" width="30" height="24" alt="">Operate the gateway

- **Access.** Profile tokens are required by default (`server.require_profile_token: true`).
  To keep the unauthenticated `?profile=` selection, set it to `false` explicitly.
  [Create, rotate, or revoke a token](https://kamilrybacki.github.io/splicedock/connect.html).
- **Admin UI.** Manage profile YAML, including each profile's `skills` globs (the legacy
  JSON profile API also accepts and preserves `skills`), review approvals, and inspect the
  audit log. The Config page lists a profile's skill globs and shows a read-only skills
  summary (whether skills are enabled, how many loaded, and which were rejected). The
  Skills page lists served, pending and blocked skills with a **Rescan** button, and can
  upload a skill folder when `skills.upload.enabled` is on (see "Uploading from the admin UI" above).
  The admin listener defaults to port `8789` and exposes Prometheus metrics
  at `/metrics`. Outside a container, set `server.admin_host: 127.0.0.1` unless a
  reverse proxy on another host must reach it. [Admin UI and observability](https://kamilrybacki.github.io/splicedock/webui.html).
- **Observability.** Prometheus metrics, configurable JSON logs and optional OTLP traces,
  with Grafana, Loki and Alloy examples. [Observability guide](docs/observability.md).
- **Storage.** Run a single replica with SQLite or use shared PostgreSQL for
  multiple replicas. [Storage configuration and migration](docs/operations.md#storage-backend).
- **Approvals.** Review [learned grants and phone approvals](docs/operations.md) (the algorithm is on the Learned grants docs page)
  before enabling them. See the [hardening runbooks](docs/hardening/) for deployment details.
- **Argument policy.** Add an `args` policy to any tool, under `policy_defaults.<tool>` or
  `profiles.<profile>.policy.<tool>`, to deny a call or hold it for phone approval based on its
  arguments, for example a spend limit or a recipient allowlist.
  [Argument policy](https://kamilrybacki.github.io/splicedock/args-policy.html).
- **Access policy.** CLI rules, argument rules and strong approval live on the profile side, in
  `policy_defaults` and `profiles.<profile>.policy`. See [Access policy](docs/access-policy.md).

## <img src="docs/assets/section-build.svg" width="30" height="24" alt="">Develop locally

| Task | Command |
| --- | --- |
| Run with file watching | `npm run dev` |
| Compile TypeScript | `npm run build` |
| Start the compiled gateway | `npm start` |
| Lint | `npm run lint` |
| Run tests | `npm test` |
| Run one test suite | `npm run test:unit`, `npm run test:functional`, or `npm run test:e2e` |
| Smoke-test the image and npm package | `IMG=<image> scripts/smoke/run-image.sh`, `scripts/smoke/run-npm.sh` |
| Build and check the docs | `npm run docs:build && npm run docs:check` |

Gateway code lives in [`src/`](src/), tests in [`tests/`](tests/), and the
public user guide in [`docs/web/`](docs/web/). The
[architecture decisions](docs/adrs/), [backend authentication](docs/authentication.md), [token and metrics authentication](docs/profile-token-and-metrics-auth.md),
and [admin identity and CSRF](docs/admin-identity-and-csrf.md) notes document the design.
Check the [CI runs](https://github.com/kamilrybacki/splicedock/actions/workflows/ci.yml) for build and test results.
See [CONTRIBUTING.md](CONTRIBUTING.md) for how pull requests and releases work.

## License

[MIT](LICENSE). Report security problems privately, as described in [SECURITY.md](SECURITY.md).
