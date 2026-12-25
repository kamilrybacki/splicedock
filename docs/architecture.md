# Architecture

Splicedock groups gateway functionality into services. Each service owns its
rules, use cases, and integrations. An operator can still add a configured
tool in YAML without changing the gateway code.

```text
docs/
  adrs/                      architecture decisions
  web/                       sources for GitHub Pages
src/
  services/
    <service>/
      base.ts                service entry point or backend-neutral interface (most services)
      adapters/<provider>/   framework or backend implementations, where needed
  config/                    configuration loading, schemas, and types
  contracts/
    internal/                gateway data exposed to callers
    outbound/                ports and data exchanged with backend providers
    inbound/                 payloads received from external callers
  common/                    shared utilities
  main.ts                    composition root: wires adapters into services
  *.ts                       root helpers that touch the process (env, files, stdout)
tests/
  fixtures/
  unit/
  functional/
  e2e/
```

For example, the database service exposes a SQL interface through
`services/database/base.ts` and implements it under `adapters/sqlite/` and
`adapters/postgres/`. Services that own a use case, such as profiles or
approvals, keep its implementation in `base.ts` and depend on repository
contracts for persistence. Fastify and Express are entry adapters for the
admin and MCP services.

| Location | Allowed local dependencies |
|---|---|
| `common` | `common` |
| `contracts` | `common`, `config`, `contracts` |
| `config` | `common`, `config`, `contracts`, service rules |
| service core | `common`, `config`, `contracts`, service cores |
| service adapters and composition root | any layer |

`npm run lint:layers` runs [dependency-cruiser](https://github.com/sverweij/dependency-cruiser)
with `.dependency-cruiser.cjs` and enforces these dependency directions in CI.
A file under `src/` that imports anything and is neither a root file nor in one
of these layers (for example `src/services/stray.ts`) fails the `unknown-layer`
rule.
Wire concrete adapters in `main.ts` and keep provider imports out of the
service core. Type-only imports count, as do dynamic `import()` calls.

Outside adapters and the composition root, the same rules limit package
imports to pure, backend-free libraries (Node builtins match with or without
the `node:` prefix):

| Location | Allowed packages |
|---|---|
| `common` | `node:async_hooks`, `node:crypto`, `node:vm` |
| `contracts` | none |
| `config` | `zod` |
| service core | `node:crypto`, `node:path`, `node:timers/promises`, `zod`, `minimatch`, `acorn` |

Code that is not an import is checked by ESLint (`npm run lint`), in a block of
`eslint.config.js` scoped to everything below `src/` except adapters and the
root files `src/*.ts`. It works on the AST, so comments
never count:

- `process`, `globalThis` and `global` may not be referenced at all, so
  aliases and casts cannot reach the process object either: the
  environment is mapped onto configuration only in the composition root
  (`src/*.ts`, e.g. `env-config.ts`, `config-file.ts`) and in adapters.
- No SQL-backend-specific code: string or template literals containing
  `FOR UPDATE`, `SKIP LOCKED`, `pg_advisory` or `hashtextextended`, the
  identifier `isPostgres`, and `.dialect` access.
- `import()` needs a string literal, so the import rules can see it.

There is no baseline: the rules have no known violations, and a new one fails
CI. `tests/unit/architecture-rules.test.ts` holds fixtures for each rule.

## Extension points

### YAML tools

Each tool in the configuration names a driver (MCP upstream, HTTP, CLI). For
`http` and `cli` tools the argument schema (`params`) sits next to it in YAML; an
`mcp_proxy` tool takes it from the upstream, and `cli_passthrough` has a fixed
one. The access policy and approval rules
live on the profile side, in `policy_defaults.<tool>` or
`profiles.<profile>.policy.<tool>`, keyed by the tool's config name. Service cores
never test a tool's name. Tool-specific knowledge is data keyed by the YAML tool
name and injected through two registries:

- `ShapeRegistry` (`policy/shape/registry.ts`) maps a tool name to its
  standing-grant shape functions. The approval service and standing grants ask
  the registry; an unknown tool has no shape, so no grant applies.
- `ReadonlyProbes` (`policy/breaker/readonly.ts`) maps a tool name to a
  read-only argv probe, used by the circuit breaker's `read_allowlist`.

The standing-grant algorithm itself (promotion, matching, classifier, limits) is
described for users in the Learned grants docs page (`docs/web/grants-page.mjs`).

Both default to empty. The built-in entries are defined in the composition
root (`src/builtin-backends.ts`, with the kubectl implementation in
`policy/shape/kubectl.ts`) and passed in from there. Other keyed data, such as
operator grant exceptions, stays data in the same way.

### CLI profiles (`src/services/policy/cli/profiles/`)

What the runtime knows about a particular executable lives in a `CliProfile`, for
example:
- its flag table
- its known subcommands
- option aliases
- pinned environment variables
- whether namespace confinement applies

Profiles are selected by the executable's basename through a
`CliProfileRegistry` (`profiles/index.ts`). The core never imports a profile:
the composition root builds `builtinCliProfiles` in `src/builtin-backends.ts`
and injects it (`ToolHooks.cliProfiles` for the passthrough, the admin
policy routes, `validateConfig`). Without a registry no CLI has a profile, and
every tool gets generic, conservative handling. To support a new CLI, add one
profile module and list it in `src/builtin-backends.ts`.

The `backends-only-from-root` rule in `.dependency-cruiser.cjs` keeps it that
way: the gh and kubectl modules (`cli/profiles/gh.ts`, `cli/profiles/kubectl.ts`,
`cli/kubectl/`, `shape/kubectl.ts`) may be imported only by root files and by
each other, not by the core or by adapters.

### Built-in MCP tools (`src/services/mcp/adapters/express/tools/builtin.ts`)

Splicedock serves these tools itself rather than through a YAML driver:
- `approvals__wait` waits on an operator decision; every profile has it
- `skills__*`, when skills are enabled: for a profile with a `skills:` list or a
  matching `tools:` entry
- `skill__learn`, when `skills.learn.dir` is set: for a profile with
  `skill_learn: true`
- `dockwatch__*`: for a profile with a matching `tools:` entry
- `tool_authoring__*`: only for an explicit `tools:` entry; `*` is not enough

`code_mode__execute` is separate: a profile gets it with `enable_code_mode: true`.

Each built-in is a `BuiltinTool`, with:
- a definition
- a list position (`head` or `tail`)
- whether a profile must allow it
- a `call` function

The MCP server lists and dispatches built-ins through the registry. To add one,
register a `BuiltinTool`; the server needs no other change.

### Skills over MCP (`src/services/skills/`)

Skills (ADR 0012) are directories with a `SKILL.md`, served to MCP clients as
`skill://<path>/SKILL.md` resources. The pieces:

- **Service core** (`src/services/skills/`): types, path and URI helpers, glob
  gating, manifest building with the file and byte caps, and the
  `SkillRegistry`. It imports no `fs`; the registry reads through a
  `SkillSource` port, and `base.ts` exports the core.
- **Filesystem adapter** (`src/services/skills/adapters/fs`): the `SkillSource`
  that walks the configured `skills.dirs`, hashes files and skips symlinks.
- **Upstream adapter** (`src/services/skills/adapters/upstream`): the
  `SkillSource` that reads skills from one upstream MCP server through the
  SDK-free `UpstreamSkillClient` port. The MCP implementation lives in
  `src/services/upstreams/adapters/mcp/skills.ts` and reuses the tool driver. A
  composite source (`composite.ts`) merges the filesystem, bundled and upstream
  sources, namespacing each upstream by its tool name; `upstream-selection.ts` resolves
  `skills.upstreams` (`false`, `true`, or a name list).
- **MCP handlers** (`src/services/mcp/adapters/express/skills.ts`): the standard
  `resources/list` and `resources/read` plus the extension methods `skills/list`,
  `skills/get` and `resources/directory/read`. They are custom handlers with local
  zod schemas. The extension id `io.modelcontextprotocol/skills` is advertised under
  `capabilities.extensions` and, for clients built against the earlier draft, under
  `capabilities.experimental`.
- **Builtin fallback** (`.../express/tools/skills-builtin.ts`): `skills__list` and
  `skills__get` are `BuiltinTool`s for clients that only consume tools: they list
  the skills (name, description, uri) and return one skill with its text and
  manifest; `skills__read` and `skills__bundle` add whole-file reads
  (base64, size-limited, snapshot-consistent; ADR 0016). They exist only when a registry is wired in. Each is
  available to a profile through `BuiltinTool.availableFor`: when the profile
  has a non-empty `skills:` list, or when its `tools:` allowlist matches the
  tool name. The profile `skills:` globs still filter which skills are visible.
- **Composition root** (`src/create-mcp.ts`): builds the filesystem source, the
  composite with the bundled skills and any opted-in upstream sources, and the
  registry from the `skills` config, then passes the registry to the handlers and the tools.
  `src/main.ts` creates one upstream skill client (over an `McpProxyDriver`) per
  selected upstream and closes those drivers at shutdown.
- **Scanner** (`src/services/skills/scan`): pure byte scanning over the files of
  a skill, producing a `clean`/`suspicious`/`dangerous` verdict, findings, and
  the aggregate digest over sorted `(path, digest)` pairs. It has no `fs` or
  database dependency. The registry consults it on refresh, caches the outcome,
  and re-checks each file's digest on read (ADR 0013).
- **Semantic review** (`src/services/skills/semantic.ts`): an async port the
  composition root fills in. `src/create-skill-judge.ts` wraps the Code Mode
  judge transport with a skills prompt, so `services/skills` never imports
  `services/code-mode`. The model can add low, medium or high findings, never a
  critical one; see ADR 0013.
- **Review store** (`src/services/skills/review.ts`,
  `adapters/repository/store.ts`): the durable `skill_reviews` table, keyed by
  `(skill_path, aggregate_digest)`. It outlives `pending_approvals`, whose rows
  expire, so a decision survives approval expiry. Changed bytes are scanned
  again. Both SQLite and Postgres adapters implement `SkillReviewRepository`.
- **Review coordinator** (`src/services/skills/review-approvals.ts`): bridges the
  scanner and `ApprovalService`. It opens a `skill_review` request on the system
  identity for one digest, dedupes it, replaces it when it has expired or the files
  changed, writes the decision back to `skill_reviews`, and refreshes the catalog. `skills.scan.onSuspicious` chooses
  `review` or `reject`; findings never enter push payloads.

Every surface passes the caller's profile `skills` globs to the same registry, so
gating and integrity checks have one implementation. A profile without `skills`
sees no skills.

### Strong-consent YAML tools

Destructive operations, such as deleting a repository, are ordinary YAML tools,
not built-ins. A `cli_passthrough` tool routes the operation to approval with
`approval_subcommand_paths` in the `cli` part of its policy entry. Approval paths must not overlap the deny
lists: deny always wins, and `compilePolicy` rejects the overlap.

Some paths are marked in the CLI profile itself (`strongApprovalPaths`; for `gh`
that is `repo delete`). The wrapper refuses such a path in every tool whose
policy entry does not route it to approval, counts the refusal toward the circuit
breaker, and asks for WebAuthn whenever it does go to approval. Setting
`require_strong: true` on the tool's policy entry makes every approval of that
tool strong, for both `cli` and `args` approvals.
The approval is bound to the caller, profile, cwd and exact argv, and no standing
grant covers it.

```yaml
tools:
  - type: cli_passthrough
    name: gh_repo_delete
    description: "Delete a GitHub repository (WebAuthn approval per call)"
    command: gh
    env: [GH_TOKEN]

policy_defaults:
  gh_repo_delete:
    cli:
      allow_subcommand_paths: [["repo", "delete"]]
      approval_subcommand_paths: [["repo", "delete"]]
    require_strong: true
```

### Credentials in CLI output

Two guards keep a `cli_passthrough` child from handing back the credential it
was given:

- **Credential-print denies.** A CLI profile lists invocations that exist to
  print a credential in `credentialDenies` (for `gh`: `auth token`,
  `auth status --show-token`/`-t`, `--jq`/`-q` expressions that read `env`, and for
  `gh api` also `--template`/`-t`). The generic matcher is `src/services/policy/cli/credential-deny.ts`.
  A match is refused before spawn and before approval, counts toward the circuit
  breaker, and returns `credential_print_denied:<rule id>`. Another CLI adds its
  own rules to its profile; the matcher does not change.
- **Output redaction.** The wrapper (`src/services/tools/adapters/cli/redact.ts`)
  replaces literal occurrences of a credential in stdout, stderr and error text
  with `[REDACTED]`, on the assembled output so chunk-split values are caught. A
  credential is an `env` entry with `from:` or `mint:`, or a plain entry whose name
  contains a word such as `TOKEN`, `SECRET`, `PASSWORD` or `API_KEY`. A plain entry
  with another name, such as `DATABASE_URL`, is not redacted; write it as
  `{name: DATABASE_URL, from: "env:DATABASE_URL"}`. Values under 8 characters are
  skipped. It is a backstop, not a
  guarantee: a value the CLI re-encodes is not detected.

### Built-in grant exceptions (`src/services/policy/grants/config.ts`)

Operations that must never be covered by a standing grant are declared once in
`BUILT_IN_GRANT_EXCEPTIONS`. Both the standing-grant service and the admin API read
that constant. It is empty today: strong (WebAuthn) tools are always excluded on
their own. Operators add further exceptions at runtime; those live in the
database.

## Tests

| Tier                      | Location            | Scope                                                     |
|---------------------------|---------------------|-----------------------------------------------------------|
| `npm run test:unit`       | `tests/unit/`       | one module, collaborators faked; a few start a local server or process |
| `npm run test:functional` | `tests/functional/` | several modules wired together against stub upstreams     |
| `npm run test:e2e`        | `tests/e2e/`        | the MCP and admin servers, started from `src/` in the test process |

Shared fixtures live in `tests/fixtures/`, and helpers in `tests/helpers/`. The
`tests/unit/` tree is grouped by topic.
