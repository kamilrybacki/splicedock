<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/web/assets/splicedock-logo-dark.svg">
    <img src="docs/web/assets/splicedock-logo.svg" alt="Splicedock" width="320">
  </picture>
</h1>

<p align="center"><strong>One toolbox for every agent.</strong><br>
A single MCP gateway for tools, profiles, policies, and Code Mode.</p>

<p align="center">
  <a href="https://github.com/kamilrybacki/splicedock/releases/tag/v8.2.1"><img src="https://img.shields.io/badge/release-v8.2.1-111111?style=flat-square&amp;labelColor=EDEDED" alt="Release v8.2.1"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square&amp;labelColor=EDEDED" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-111111?style=flat-square&amp;labelColor=EDEDED" alt="Node.js 22 or later">
  <img src="https://img.shields.io/badge/MCP-streamable_HTTP-111111?style=flat-square&amp;labelColor=EDEDED" alt="MCP over streamable HTTP">
</p>

<p align="center">
  <a href="https://docs.splicedock.dev/start.html"><strong>Quickstart</strong></a> ·
  <a href="https://docs.splicedock.dev/demos.html"><strong>Demos</strong></a> ·
  <a href="https://docs.splicedock.dev/tools.html#drivers">Integration examples</a> ·
  <a href="https://docs.splicedock.dev/guard.html">Guard &amp; threat sources</a> ·
  <a href="https://docs.splicedock.dev/">User guide</a>
</p>

<p align="center">
  <img src="docs/web/assets/demos/demo-15-approve-from-phone.gif" width="830" alt="An agent asks to delete 48,211 rows through Splicedock. The call waits until Approve is pressed on a phone, then it runs.">
</p>

<p align="center">Your agent wants to delete 48,211 rows. <strong>It waits until you say yes, also from your phone.</strong></p>

Try it on your computer. No configuration, no account, made-up data:

```bash
npx splicedock demo
```

<p align="center">
  <img src="docs/assets/cable-divider.svg" width="216" height="18" alt="">
</p>

| <img src="docs/assets/section-plug.svg" width="30" height="24" alt=""> **Centralize** | <img src="docs/assets/section-shield.svg" width="30" height="24" alt=""> **Guard** | <img src="docs/assets/section-controls.svg" width="30" height="24" alt=""> **Audit** |
| --- | --- | --- |
| MCP servers, HTTP APIs, CLI tools and skills behind one `/mcp` endpoint, scoped per profile token. | Policies deny a call or hold it for your approval, also from a phone. MCP Guard, off by default, checks MCP servers against threat sources. | An audit log of the latest 2,000 tool calls and policy decisions, a history of approvals, Prometheus metrics and optional OTLP traces. |

<details>
<summary>Contents</summary>

- [How it works](#how-it-works)
- [Quickstart](#quickstart)
- [Install](#install)
- [Connect your tools](#connect-your-tools)
- [Policies, approvals and MCP Guard](#policies-approvals-and-mcp-guard)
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

### Watch a policy deny a call

Claude Code calls `gh` through Splicedock. The policy allows the first call and
denies the second one before `gh` starts.

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-policy-guard"><img src="docs/web/assets/demos/demo-10-claude-policy-guard-live.jpg" width="720" alt="Claude Code calls gh through Splicedock; the policy allows one call and denies another"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-policy-guard">Watch: one call allowed, one denied</a></sub></p>

### Compare skills and MCP servers with Miswires

[Miswires](https://miswires.fyi) is an open list of malicious agent skills and
MCP servers, by the author of Splicedock. It is built in and off by default:
switch it on under **Guard → Protections → Sources & Wizard**. Guard then looks
up the hosts of your MCP servers in it, and the packages, repositories and
sites that your skills mention. It only reports them until you change its mode.

### Add your own OSINT source from the UI

No manifest needed: the Dockwatch wizard takes a URL, shows how a pasted
sample is parsed, runs your TypeScript `process()` in the sandbox, and saves
the source as inactive. After you activate it, it only logs matches until you
change its mode. Sources are fetched only with `mcp_guard.enabled: true`.

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-custom-source"><img src="docs/web/assets/demos/demo-11-custom-osint-source.jpg" width="720" alt="The Dockwatch source wizard: TypeScript editor with a type hover on dw.host"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-custom-source">Watch: Add a custom OSINT source from scratch</a></sub></p>

[Connect your own MCP client](https://docs.splicedock.dev/connect.html)

## <img src="docs/assets/section-terminal.svg" width="30" height="24" alt="">Quickstart

One command starts the gateway, the Admin UI and a pretend agent with a
made-up database. It needs Node.js 22 or later:

```bash
npx splicedock demo
```

Or use the container image:

```bash
docker run --rm -it --pull always -p 127.0.0.1:8788:8788 -p 127.0.0.1:8789:8789 \
  ghcr.io/kamilrybacki/splicedock demo
```

The agent makes three calls. Listing the tables runs, dropping one is denied by
the policy, and deleting rows waits for you. Open the Admin UI at the printed
address, sign in with the printed token and press **Approve** or **Reject**. The
terminal shows what happens to the call.

The demo then prints a command that connects Claude Code to the same gateway.
Ctrl-C stops everything and deletes its files. To approve from a phone, the
Admin UI needs an [HTTPS address](https://docs.splicedock.dev/webui.html#phone).

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-overview-tool"><img src="docs/web/assets/demos/demo-01-overview-and-add-tool.jpg" width="720" alt="The Splicedock admin UI: Overview page and adding a tool"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-overview-tool">Watch: Overview and adding a tool in the web UI</a></sub></p>

<details>
<summary>Run a first call from a checkout, with your own configuration file</summary>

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
  <a href="https://docs.splicedock.dev/demos.html#demo-quickstart"><img src="docs/web/assets/demos/demo-09-easy-setup-and-quickstart.jpg" width="720" alt="A terminal with the quickstart configuration, the gateway start and the first tool call"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-quickstart">Watch: the quickstart, from a built checkout to the first tool call</a></sub></p>

</details>

### Let your agent install it

The [`install-splicedock` skill](skills/install-splicedock/SKILL.md) turns a
coding agent such as Claude Code or Codex into a guided installer. It asks how
you want to run Splicedock (npm, container or source; SQLite or PostgreSQL;
local or on your network; which tools), shows the plan, installs it, checks it
with a real tool call and adds it to the MCP configuration of the agents you
pick. It tells the agent to keep tokens in files and never to print them in the
chat. Paste this prompt into your agent:

```text
Fetch https://raw.githubusercontent.com/kamilrybacki/splicedock/main/skills/install-splicedock/SKILL.md
and follow it as a skill: interview me about how I want to run Splicedock,
then install it and connect my agents.
```

To keep it as a skill, save the file once and start it later with
`/install-splicedock`:

```bash
# Claude Code: save it as a skill, then ask "install Splicedock" or run /install-splicedock
mkdir -p ~/.claude/skills/install-splicedock
curl -fsSL https://raw.githubusercontent.com/kamilrybacki/splicedock/main/skills/install-splicedock/SKILL.md -o ~/.claude/skills/install-splicedock/SKILL.md

# Codex: same file, Codex skills folder
mkdir -p ~/.codex/skills/install-splicedock
curl -fsSL https://raw.githubusercontent.com/kamilrybacki/splicedock/main/skills/install-splicedock/SKILL.md -o ~/.codex/skills/install-splicedock/SKILL.md
```

To leave the demo running and connect your own client, follow the
[Quickstart guide](https://docs.splicedock.dev/start.html) and
[issue a profile token](https://docs.splicedock.dev/connect.html#create-token).

## <img src="docs/assets/section-build.svg" width="30" height="24" alt="">Install

Splicedock ships as an npm package for bare-metal hosts and as a container
image. Both read the same configuration file and environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SPLICEDOCK_CONFIG` | `/etc/splicedock/splicedock.yaml` | Gateway configuration file |
| `SPLICEDOCK_DB_PATH` | `/var/splicedock/data/splicedock.db` | SQLite database |
| `SPLICEDOCK_BIN` | `/var/splicedock/bin` | Directory for CLI tool binaries |
| `SPLICEDOCK_ADMIN_TOKEN` | none (required) | Bearer token for the admin API and UI login |

[All environment variables](https://docs.splicedock.dev/self-hosting.html#environment)

Start from the [annotated configuration](splicedock.example.yaml). The MCP
endpoint is `http://127.0.0.1:8788/mcp`. The admin UI is
`http://127.0.0.1:8789/admin/`: sign in with the value of
`SPLICEDOCK_ADMIN_TOKEN`.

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
  ghcr.io/kamilrybacki/splicedock:v8.2.1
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
[profile manifest](https://docs.splicedock.dev/profiles.html#manifest).

| Driver | Use it to | Example |
| --- | --- | --- |
| `mcp_proxy` | Forward calls to an existing MCP server | [Look up a product with `catalog__lookup_product`](https://docs.splicedock.dev/tools.html#mcp) |
| `http` | Wrap one HTTP API operation as a tool | [Map an argument into a URL with `catalog__product`](https://docs.splicedock.dev/tools.html#http) |
| `cli` | Run a fixed executable with a declared argument template | [Read the Node.js version with `demo__version`](https://docs.splicedock.dev/tools.html#fixed-cli) |
| `cli_passthrough` | Run an allowlisted executable with a caller-supplied argument array | [Allow `git version` and deny `git status` with `git__run`](https://docs.splicedock.dev/tools.html#cli) |

CLI passthrough checks its policy before running the command. The policy lives in
`policy_defaults.<tool>.cli` or `profiles.<profile>.policy.<tool>.cli`, not on the tool.
A rule can allow the call, deny it, or require an
[approval](https://docs.splicedock.dev/policies.html#approval).

![CLI policy decisions after checking the argument array: allow, require approval, or deny](docs/assets/cli-policy.svg)

For backends that need credentials, set the
[backend credential](https://docs.splicedock.dev/credentials.html)
on the tool definition, separately from the client’s profile token. The full
[backend authentication guide](docs/authentication.md) covers every tool type.

## <img src="docs/assets/section-shield.svg" width="30" height="24" alt="">Policies, approvals and MCP Guard

A call runs unless a rule says otherwise. The policies you write for a tool can
deny a call or hold it for a person on the
[approvals queue](https://docs.splicedock.dev/policies.html#approval).

MCP Guard is a separate check for upstream MCP servers. It is off until you set
`mcp_guard.enabled: true`, and it does not look at HTTP or CLI tools. It compares
the host of each server with the threat sources in Dockwatch, scans tool manifests
for prompt-injection patterns, checks call arguments for credentials, and masks
secrets in results: the agent sees `[secret-1a2b]` and the rest of the answer.
For a server that is there to hand out secrets, set `allow_secrets: true`.
A payload simulator and an optional LLM judge for tool manifests come with it. You
can start in audit-only mode: a finding then no longer hides a server, but a call
that contains a credential is still blocked. The switches for this and
for single built-in feeds are in **Guard → Guard settings**. You can also name tools of
your own that read private data: an agent that has called one can reach no MCP server
for an hour. And when an agent has read text that others have written, such as a mail
or an issue, Guard counts its calls that change something, or holds each of them for a
person if you turn that on.
See [Guard &amp; threat sources](https://docs.splicedock.dev/guard.html).

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-guard-sources"><img src="docs/web/assets/demos/demo-03-guard-sources-policies-settings.jpg" width="720" alt="The Guard pages in the admin UI: threat sources, injection patterns and the payload simulator"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-guard-sources">Watch: threat sources, payload simulator and LLM judge settings</a></sub></p>

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-approvals-audit"><img src="docs/web/assets/demos/demo-04-approvals-and-audit.jpg" width="720" alt="The approvals page at phone width and the audit log in the admin UI"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-approvals-audit">Watch: the approvals page on a phone and the audit log</a></sub></p>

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

A call that a policy refuses, or that the tool answers with an error, does not
throw: `tools.call` resolves to `{ isError: true, content: [...] }`, so check
`isError` before you treat a result as success. A call does throw when its backend
cannot be reached or when the script has used up its calls.

The workflow returns the tool result and a call summary. Each call uses the
same profile and policies as a direct MCP call. The JavaScript runs in QuickJS
with tool calls mediated by the gateway. See the
[Code Mode guide](https://docs.splicedock.dev/code-mode.html)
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
`observe` mode, which counts verdicts in a metric but always runs the script:

```sh
SPLICEDOCK_CODE_MODE_JUDGE=observe            # off (default) | observe | enforce
SPLICEDOCK_CODE_MODE_JUDGE_BASE_URL=http://127.0.0.1:11434/v1
SPLICEDOCK_CODE_MODE_JUDGE_MODEL=qwen2.5:1.5b
```

A deterministic static check runs first: the model can only tighten it, so a
script that is not provably read-only always needs a human in `enforce` mode.
Unset the variable (or set `off`) to disable it, unless a mode is set in the
admin UI: that mode wins. See
[Code Mode judge](docs/operations.md#code-mode-llm-judge) for all settings.

![One script runs two independent tool calls in parallel and returns a result with a call summary](docs/assets/code-mode-flow.svg)

### Watch Code Mode in Claude Code

Claude Code is asked to use `code_mode__execute`. One script goes through the 246
tools of its profile inside the sandbox and returns a four-line summary.

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-code-mode"><img src="docs/web/assets/demos/demo-06-claude-code-mode.jpg" width="720" alt="Claude Code runs a Code Mode script through Splicedock"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-code-mode">Watch: Code Mode in Claude Code</a></sub></p>

## <img src="docs/assets/section-code.svg" width="30" height="24" alt="">Skills over MCP

Splicedock can serve skills (directories with a `SKILL.md`) to any MCP client, so
runbooks and gotchas live in one place instead of per-client files. It implements
the MCP Skills extension (`io.modelcontextprotocol/skills`); see
[ADR 0012](docs/adrs/0012-skills-over-mcp.md). It is off by default.

<p align="center">
  <a href="https://docs.splicedock.dev/demos.html#demo-skills-mcp"><img src="docs/web/assets/demos/demo-07-claude-mcp-skills.jpg" width="720" alt="Claude Code reads a skill from Splicedock over MCP"></a>
</p>

<p align="center"><sub>▶ <a href="https://docs.splicedock.dev/demos.html#demo-skills-mcp">Watch: reading a skill over MCP</a></sub></p>

```yaml
skills:
  enabled: true
  dirs:                      # roots to scan; each directory below them with a SKILL.md is a skill
    - /srv/splicedock/skills
  upstreams: false           # false = local only; true = every mcp_proxy tool in this file; or a list of names
  maxFiles: 512              # per-skill file cap
  maxTotalBytes: 16777216    # per-skill byte cap (16 MiB)
  ttlMs: 300000              # freshness hint returned to clients
  maxResponseBytes: 1048576  # cap on one skills__read / skills__bundle response (1 MiB, on the wire)
  scan:
    enabled: true            # scan the files of every skill that is not exempted (ADR 0013)
    onSuspicious: review     # review = ask a human; reject = block outright
    semantic: false          # optional model check (needs SPLICEDOCK_SKILLS_JUDGE_* or the admin UI)

profiles:
  default:
    tools: ["demo__*"]
    skills: ["hello-skill", "acme/**"]   # globs on the skill's path, name or URI; omitted means no skills
```

A profile sees only skills that match its globs. [`examples/skills/hello-skill`](examples/skills/hello-skill/SKILL.md)
is a template; the frontmatter `name` must equal the directory name.

**Upstream skills.** Set `skills.upstreams` to proxy skills published by the `mcp_proxy`
upstreams in the YAML file through this gateway. `true` selects all of them; a list such as
`["docs-server", "acme"]` selects those by tool name. Each upstream is namespaced by its
name, so a skill the upstream calls `skill://billing/refunds/SKILL.md` is listed here as
`skill://acme/billing/refunds/SKILL.md`. Profile globs match that prefixed path and its URI. The
name inside the skill counts only for your own skills, so an upstream cannot enter a profile by
picking a name: `refunds` alone never lets in `acme/billing/refunds`. The feature is off by
default. Upstream content is treated as untrusted: Splicedock fetches
every file itself, recomputes `sha256` and size, refuses traversal and absolute paths, and
enforces the same per-skill caps. An upstream that is unreachable or errors is logged and
skipped, never failing startup or hiding the other sources. The gateway asks it again after
ten seconds, and then less often, down to every ten minutes. A scan waits at most ten seconds
for a slow one: its skills stay as they were until its answer is complete, and after a start
they follow later. Refused skills of an upstream also appear on the admin Skills page.

**Client usage.**

- Skills are resources at `skill://<path>/SKILL.md`; bundled files sit under the same prefix.
  Read them with `resources/list` and `resources/read`.
- `skills/list` returns the catalog. `skills/get` takes a `uri` and returns the frontmatter
  and a manifest of `{uri, digest, size}` per file, with `sha256:<hex>` digests.
  An unknown or ungated uri returns `-32602`.
- `resources/directory/read` lists a skill directory (capability `directoryRead`).
- Tool-only clients call the builtin tools `skills__list` and `skills__get`, which list the skills
  (name, description, uri) and return one skill with its text and manifest.
  A profile with a non-empty `skills:` list gets them automatically; no `skills__*` entry in
  `tools:` is needed. A profile without skills does not see them, unless an entry in its `tools:`
  list matches them (`*` does); the list of skills is then empty.
- `skills__get` also returns `bundleDigest`: a SHA-256 of the whole manifest, equal to the review
  digest. Two more read-only tools fetch files without resources support: `skills__read` (one file by
  its manifest uri) and `skills__bundle` (every file of one skill). Both return exact bytes as base64
  with `size`, `digest` and `bundleDigest`. The response is capped at 1 MiB on the wire (base64 and
  JSON escaping included; `skills.maxResponseBytes`); above it, `skills__bundle` fails before reading and points at `skills__read`. A refresh
  during a read gives a retryable error, never a mixed bundle. Algorithm, vector and shapes:
  [ADR 0016](docs/adrs/0016-skill-bundle-tools.md).

**How it is declared.** Splicedock advertises `io.modelcontextprotocol/skills` under
`capabilities.extensions`, where the specification puts it, and also under
`capabilities.experimental` for clients built against the earlier draft. The standard
`resources` capability is declared next to it.

**Security.**

- Paths with `..`, absolute paths and NUL are rejected.
- Symlinks inside a skills root are not followed, wherever they point. A linked file is left
  out of its skill; a linked directory or `SKILL.md` is ignored.
- A skill over 512 files or 16 MiB is not served. The caps are enforced while walking,
  before file bodies are read.
- Skill content is data. Bundled scripts are never executed.

**Scanning and review.** Skills are prompt content, so each one is scanned before
it is served, unless an operator exempts it
([ADR 0013](docs/adrs/0013-skill-scanning-and-review.md)). The verdict is `clean`,
`suspicious` or `dangerous`. Dangerous content (for example a `curl … | sh` line or
a destructive disk command) is blocked, unless an operator turns that rule off. A
suspicious skill is held until an operator decides, unless `skills.scan.onSuspicious`
is `reject`, which blocks it without asking.

The approval request expires after 10 minutes by default
(`server.consent.approval_ttl_seconds`). The skill then stays held, and the gateway
asks again at the next catalog scan: press **Rescan** on the Skills page. A request and
its decision count for exactly the files they were made for, by a digest over all of
them. Unchanged content keeps its decision. When the files change, the skill is scanned
again: if it is clean it is served at once, and if it is suspicious a new request replaces
the older one. Skills from `skills.import.dir` and `skills.learn.dir` always wait
for a review, even when the scan finds nothing. A read re-checks the digest against the
manifest. A skill is not served when the gateway cannot scan it or reach the review store.
`skills.scan.enabled: false` turns scanning off.

An optional semantic check (`skills.scan.semantic: true`) asks a model whether a
skill tries to exfiltrate data, hide behaviour, escalate privileges or manipulate
the agent. The model can only make a skill `suspicious`: it is held for review, or
blocked when `onSuspicious` is `reject`. It never clears a rule finding. Judge
criteria that you enable in the admin UI replace this question, and they run even
when `semantic` is `false`. Point it at an endpoint you trust with skill content:

```
SPLICEDOCK_SKILLS_JUDGE_BASE_URL=http://127.0.0.1:11434/v1
SPLICEDOCK_SKILLS_JUDGE_MODEL=qwen2.5:1.5b
# optional: _API_KEY, _TIMEOUT_MS (15000), _MAX_CHARS (16000)
```

If the endpoint is missing or not valid, the gateway still starts, but new skills stay
held (`semantic-unavailable`), without an approval request, until it works.

**Skills that agents save.** With `skills.learn.dir` and `skill_learn: true` in the profile, an
agent can save a skill it wrote. It waits for your review, whatever the scan says. See
[Let an agent save a skill](https://docs.splicedock.dev/skills.html#learn).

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
  [Create, rotate, or revoke a token](https://docs.splicedock.dev/connect.html).
- **Admin UI.** Edit profile YAML under **Settings**, including each profile's `skills` globs
  (the legacy JSON profile API also accepts and preserves `skills`), review approvals, and
  inspect the audit log. The Skills page lists served, pending and blocked skills with a **Rescan** button, and can
  upload a skill folder when `skills.upload.enabled` is on (see "Uploading from the admin UI" above).
  The admin listener defaults to port `8789` and exposes Prometheus metrics
  at `/metrics`. Outside a container, set `server.admin_host: 127.0.0.1` unless a
  reverse proxy on another host must reach it. [Admin UI and observability](https://docs.splicedock.dev/webui.html).
- **Observability.** Prometheus metrics, configurable JSON logs and optional OTLP traces,
  with Grafana, Loki and Alloy examples. [Observability guide](docs/observability.md).
- **Storage.** Run a single replica with SQLite or use shared PostgreSQL for
  multiple replicas. [Storage configuration and migration](docs/operations.md#storage-backend).
- **Approvals.** Read [learned grants and phone approvals](docs/operations.md) before enabling them.
  Learned grants cover only repeated `kubectl delete pod` and `kubectl delete job` calls. For approvals with a security key, see [Security keys for strong approvals](docs/hardening/webauthn-runbook.md).
- **Argument policy.** Add an `args` policy to any tool, under `policy_defaults.<tool>` or
  `profiles.<profile>.policy.<tool>`, to deny a call or hold it for phone approval based on its
  arguments, for example a spend limit or a recipient allowlist.
  [Argument policy](https://docs.splicedock.dev/args-policy.html).
- **Access policy.** CLI rules, argument rules and strong approval live on the profile side, in
  `policy_defaults` and `profiles.<profile>.policy`. See [Access policy](docs/access-policy.md).
- **Scripts.** The [admin API](https://docs.splicedock.dev/admin-api.html) creates tokens, changes
  profiles, tools and policies, and answers approvals.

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
