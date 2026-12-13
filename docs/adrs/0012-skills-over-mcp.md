# ADR 0012: Skills over MCP (io.modelcontextprotocol/skills)

**Date:** 2026-12-09
**Status:** Accepted. Implemented, including opt-in upstream proxying. The "no upload path" stance was relaxed by [ADR 0014](0014-skills-upload-from-admin-ui.md).

## Context

Splicedock exposes tools to agents. Agents also need procedural knowledge (runbooks,
gotchas, how to use a tool family). Today that knowledge reaches clients through
per-client files (`~/.claude/skills`, CLAUDE.md), so each agent host carries its own
copy and they drift.

The MCP Skills extension (SEP-2640, `github.com/modelcontextprotocol/ext-skills`,
`specification/beta/skills.mdx`, extension id `io.modelcontextprotocol/skills`) defines
how a server serves skills to any MCP client. A skill is a directory with a `SKILL.md`
(YAML frontmatter plus body) and optional bundled files. The extension is resources-based:

- Every skill is served as resources under `skill://<path>/SKILL.md`, readable with the
  standard `resources/list` and `resources/read`. The server must declare the
  `resources` capability as well as the extension.
- Extension methods: `skills/list` and `skills/get`. Unknown uri on `skills/get` returns
  JSON-RPC `-32602`.
- Optional `resources/directory/read`, gated by a `directoryRead` capability.
- Each list/get entry carries the frontmatter verbatim and a complete `resources`
  manifest, one `{uri, digest, size}` per file, digest formatted `sha256:<hex>`.
- Limits: at most 512 files and 16 MiB per skill.
- Results carry `resultType: "complete"`, `ttlMs` and `cacheScope`.

Caveat: the spec targets base protocol version 2026-07-28. Splicedock depends on
`@modelcontextprotocol/sdk` `^1.12`, which has no typed support for the extension
negotiation, the extension methods or `resultType`/`ttlMs`/`cacheScope`. Many clients
also consume tools only and never call `resources/*`.

## Decision

1. **Adopt the extension.** Splicedock serves skills as `skill://<path>/SKILL.md`
   resources and implements `skills/list`, `skills/get` and, optionally,
   `resources/directory/read` (advertising `directoryRead`).
2. **Work around the SDK.** Register custom request handlers on the low-level
   `Server` (schemas defined locally with zod) for `skills/list`, `skills/get` and
   `resources/directory/read`. Advertise the extension in `capabilities.experimental`
   under `io.modelcontextprotocol/skills`, plus the standard `resources` capability.
   When the SDK gains first-class extension support, move the declaration there; the
   wire shape does not change.
3. **Tool fallback.** Add builtin tools `skills__list` and `skills__get` that return the
   same payload as the extension methods, so tool-only clients can discover and read
   skills. Same gating and limits as the resource path; one code path behind both.
   A profile with a non-empty `skills:` list sees them automatically (`BuiltinTool.availableFor`),
   so skills are configured in one place. A profile without skills still sees them if its
   `tools:` list allows `skills__*` explicitly; otherwise they are hidden and refused.
   `skills__read` and `skills__bundle` (file contents) were added later; see ADR 0016.
   (Amended: the first release required `skills__*` in `tools:` as well.)
4. **Per-profile gating.** Each profile gets a `skills` list of globs matched against the
   skill path. A profile sees (list, get, read, directory read, fallback tools) only
   skills matching its globs. No `skills` key means no skills. Gating is applied in the
   core service so every surface shares it.
5. **Manifest integrity.** Entries return frontmatter verbatim (unparsed, unrewritten)
   and a complete manifest with `sha256:<hex>` digest and byte size per file. A skill
   exceeding 512 files or 16 MiB is not served and is logged with the skill path.
6. **Result envelope.** Results carry `resultType: "complete"`, `ttlMs` (config
   default, short) and `cacheScope` (`private` when profile-gated, never wider than the
   profile).
7. **Layering.**
   - `services/skills/base.ts`: core. Types, glob gating, manifest and limit logic,
     the `SkillSource` port, the composite source and upstream selection. No `fs`
     import.
   - `adapters/fs`: filesystem `SkillSource` (walk, read, hash, symlink checks).
   - `adapters/upstream`: `SkillSource` that reads skills from an upstream MCP
     server through the SDK-free `UpstreamSkillClient` port.
   - `services/upstreams/adapters/mcp/skills.ts`: the `UpstreamSkillClient`
     implementation over the same driver that serves tools.
   - `main.ts`: composition root; builds the upstream drivers and clients, the
     source and the registry, registers handlers and the fallback tools.
     dependency-cruiser keeps the core free of `fs` and of adapter imports.
8. **Opt-in upstream proxying.** `skills.upstreams` defaults to `false` (local
   filesystem only). Set it to `true` to proxy every configured `mcp_proxy`
   upstream, or to a list of upstream tool names to proxy only those. Each
   chosen upstream becomes one child of a composite `SkillSource`, composed with
   the filesystem source. Upstream paths are namespaced by the upstream tool
   name, so a skill served by upstream `acme` as `skill://billing/refunds/SKILL.md`
   is listed and read here as `skill://acme/billing/refunds/SKILL.md`. Profile
   `skills` globs are matched against the prefixed path, the frontmatter name and
   the URI, so `acme/**` selects an upstream's skills and `billing/refunds` still
   matches by name.
9. **Upstream trust model.** Upstream content is untrusted. The consumer fetches
   every file itself and computes `sha256` and size locally; any digest or size
   the upstream advertises is ignored. The Agent Skills naming rules and the same
   per-skill file and byte caps apply. Paths are validated before a URI is
   requested: `..`, absolute paths, backslashes and NUL are refused, both in the
   advertised manifest and on every read. An upstream that is unreachable or
   throws at scan time is logged with `logger.warn` and skipped; it never aborts
   startup or the rest of the catalog, and a later refresh tolerates an upstream
   that has vanished. Refused upstream skills surface in the admin skills status
   alongside local rejections.
10. **Announcing skills in `initialize`.** Access stays pull-based, but a model
   that never looks never pulls. When a profile has a non-empty `skills` list and
   at least one skill is visible, the `initialize` result carries `instructions`
   naming those skills and pointing at `skills__list` / `skills__get`. Names
   only: no descriptions, no bodies, no URIs, because this text is paid for on
   every session. At most 40 names are shown, then `(+N more)`. Names come from
   frontmatter, which can originate upstream, so they are reduced to printable
   ASCII before they reach a prompt. The text is computed once per connection
   (a `Server` is built per connection), so a skill added later shows up on the
   next connection. No field is sent when skills are disabled, the profile has
   no matching skill, or the registry is not ready yet.

## Out of scope (v1)

- Dynamic skills (generated per request or per caller). Skills are files on disk
  or read from an opt-in upstream, read at startup and on a refresh signal.

## Security

- Skill content is data. Splicedock never executes bundled scripts, and never runs
  anything because a skill says so.
- Reject any path containing `..` segments, absolute paths, or NUL, in uris and in
  directory reads.
- Resolve every file with `realpath`; a symlink whose target escapes the skills root
  is rejected (skill skipped, logged), not followed.
- Enforce the 512-file and 16 MiB caps while walking, before reading file bodies, so a
  hostile tree cannot exhaust memory.
- Unknown or ungated uri: `-32602` with no hint whether the skill exists for other
  profiles.
- Skills are served to agents, so a skill is prompt-injection surface. Operators own
  the skills root and choose which upstreams to proxy; there is no upload path in v1
  (ADR 0014 later added an opt-in admin upload).
- Upstream skills are proxied content, not trusted input. Splicedock still never
  executes bundled scripts, recomputes every digest and size locally, enforces the
  same caps and path checks, and contains a failing upstream to its own child so it
  cannot take down the catalog.

## Consequences

- One copy of procedural knowledge, served to any MCP client, gated per profile.
- We carry local schemas for extension methods until the SDK supports them; spec
  drift (the extension is beta) may need handler updates.
- Tool fallback duplicates the surface slightly but keeps tool-only clients working.
- Digests let clients cache and detect changes; `ttlMs` bounds staleness.
- Upstream proxying is opt-in and namespaced, so one gateway can aggregate skills
  from several MCP servers without path collisions, and an unreachable upstream
  degrades to an empty namespace rather than a failed startup.
- Follow-up (not in this ADR): dynamic skills, `skills/list` pagination if skill
  count grows.
