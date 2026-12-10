# ADR 0012: Skills over MCP (io.modelcontextprotocol/skills)

**Date:** 2026-12-09
**Status:** Proposed. Docs only; no code yet (beads task-bk9).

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
     the `SkillSource` port. No `fs` import.
   - `adapters/fs`: filesystem `SkillSource` (walk, read, hash, symlink checks).
   - `main.ts`: composition root; builds the source, registers handlers and the
     fallback tools. dependency-cruiser keeps the core free of `fs`.

## Out of scope (v1)

- Proxying skills from upstream MCP servers behind splicedock.
- Dynamic skills (generated per request or per caller). Skills are files on disk,
  read at startup and on a refresh signal.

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
  the skills root; there is no upload path in v1.

## Consequences

- One copy of procedural knowledge, served to any MCP client, gated per profile.
- We carry local schemas for extension methods until the SDK supports them; spec
  drift (the extension is beta) may need handler updates.
- Tool fallback duplicates the surface slightly but keeps tool-only clients working.
- Digests let clients cache and detect changes; `ttlMs` bounds staleness.
- Follow-up (not in this ADR): upstream proxying, dynamic skills, `skills/list`
  pagination if skill count grows.
