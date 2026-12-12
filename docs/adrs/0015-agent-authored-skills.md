# ADR 0015: Agent-authored skills (`skill__import`, `skill__learn`)

**Date:** 2026-12-12
**Status:** Proposed. Design only; nothing is implemented. Builds on ADR 0012 (skills over MCP), ADR 0013 (scanning and review) and ADR 0014 (admin upload).

## Context

Agents can read skills (ADR 0012) and an operator can add them from the admin UI
(ADR 0014). Agents cannot add skills themselves. Two cases are worth supporting:

- **Import:** pull a skill from the internet, for example a `SKILL.md` or a path in a
  public repository.
- **Learn:** turn something the agent worked out during a session into a skill that
  later sessions, and other agents, can use.

Both put agent-written bytes into a store that is served to other agents, so they
change the trust model. ADR 0013 serves a `clean` skill without review, which is
right for operator-supplied content and wrong here: one agent that read a hostile
page could write a skill that the scanner cannot tell apart from a good one, and
every agent whose profile matches would then be served it. A single poisoned
session would turn into a standing instruction for the fleet. The scanner is a
heuristic (ADR 0013), so it cannot be the only gate.

## Decision

1. **Two tools, not one.** `skill__import` takes a URL and the server fetches it.
   `skill__learn` takes content the agent supplies. They differ in provenance, risk,
   rate and who should be allowed to call them, so they are separate tools with
   separate schemas, gates, limits and audit events.

2. **Opt-in per profile, and only per profile.** A profile enables each tool
   separately with the profile flags `skill_import` and `skill_learn` (both default
   off). The tool appears in `tools/list` only for a profile that enables it. There is
   no global on/off switch; the global config only names the roots,
   `skills.import.dir` and `skills.learn.dir` (each must be one of `skills.dirs`, the
   two must differ). Config validation refuses a set dir unless `skills.scan.enabled`
   is on, and refuses a profile flag whose matching dir is not configured. The access
   object handed to built-in tools (`skillImport`, `skillLearn`) is also false when
   the root is not configured, so a runtime or admin profile cannot grant a tool for
   a root that does not exist. Approval availability and a writable target directory
   are checked when the tools are registered (a later slice), so the missing global
   flag does not mean missing gates.
   Being allowed to write does not imply being allowed to read: what a profile
   sees is still decided by its `skills:` globs.

3. **Agent-authored skills always need a human.** A skill carries an `origin`
   (`import` or `learn`). For these origins a `clean` verdict is not enough: the
   skill is held as `pending_review` and the existing `skill_review` flow (ADR 0013)
   decides. `dangerous` is refused as before. An agent never approves anything,
   including its own skill.

   Enforcement is in the registry, not only in the tool. `origin` is derived on the
   server from the root directory a skill is found in (`imported/`, `learned/`); it
   is never a front-matter field or a tool argument. Every catalog refresh applies
   "agent origin means `pending_review` even when `clean`" to those roots, so a
   skill that was written by the tool and later found by a refresh is not served
   under the ordinary `clean` rule of ADR 0013. Automatic approval for chosen sources may be added later,
   once there is data on how many drafts people actually reject.

4. **Import is fetched by the server.** The agent passes a URL (and optionally a
   path inside a repository). The server fetches, so the provenance it records is
   real: the URL, the time and the `sha256` of what was fetched are stored with the
   review row and shown to the reviewer. The fetch is https only, blocks private,
   loopback and link-local addresses (including after DNS resolution and on every
   redirect), and has a redirect limit, a timeout and a byte cap. Hosts are
   restricted by a denylist only (private, loopback, link-local and cloud-metadata
   ranges, plus operator-configured extra hosts), not by an allowlist. Any public
   host is therefore reachable, which is why the human review of decision 3 is
   mandatory and the reviewer sees the fetched URL.
   Because a denylist is the only guard, where it runs matters. The check is made on
   the resolved IP address that the socket actually connects to (the address is
   pinned for the request), never on the hostname alone, so DNS rebinding cannot
   swap it afterwards. It is repeated for every redirect hop, which matters because
   GitHub path and tarball imports normally redirect to a different host. The
   ranges cover IPv6 as well as IPv4: `::1`, `fc00::/7`, `fe80::/10` and
   IPv4-mapped `::ffff:0:0/96`, and non-dotted IPv4 literals (decimal, octal, hex)
   are normalised before the check.
   Three source formats are supported: a URL to a single `SKILL.md`, a path inside a
   GitHub repository, and a tarball or zip of a repository. Archives are unpacked in
   memory by the server with the usual guards: no entry outside the target (zip
   slip), no symlinks or hard links, no device files, and caps on entry count,
   per-entry size and total expanded size (decompression bombs). The text-only rule
   of decision 8 is then applied to the selected skill directory. If it contains any
   other file, the import is refused with the list of offending paths. The gateway
   does not drop files silently, because a skill with some files removed is a
   different skill.
   `skill__learn` has no `source_url`; an agent cannot label its own text as coming
   from the internet. A skill that summarises a page is a `learn` skill and may cite
   the URL in its text only.

5. **Hard secrets are rejected, soft ones are flagged, nothing is rewritten.**
   Both tools scan for credentials before a draft exists.
   - Hard block, no draft: private keys, well-known token prefixes, JWTs, values
     assigned to names like `password`, `token`, `secret`, `api_key`, and credentials
     in URLs. The agent is told the rule and the line number, never the matched text.
   - Soft finding, draft created: private IP ranges, internal host names, e-mail
     addresses, home-directory paths. These are shown to the reviewer as findings.
   The gateway never redacts silently (ADR 0013: the gateway never edits a skill).
   The hard tier gets its own patterns, tuned for blocking. The masking patterns in
   `src/services/policy/args/preview.ts` are a starting point only: used as they are,
   the long-token rule would reject sha256 digests and commit hashes, and the
   key-name list would reject any skill that merely mentions a token.

6. **Separate directories.** Imported and learned skills live in their own roots,
   `imported/` and `learned/`, apart from the upload directory. Discovery skips
   dot-named directories (ADR 0014), so these are ordinary roots in `skills.dirs`,
   not hidden folders. Skill paths are relative to their root, so a profile glob selects
   on the path inside the root and cannot name the root itself; the roots are told apart
   by origin (see Slice 1 notes), not by a path prefix.
   A tool may only write to its own root, and only ever creates or proposes changes
   to skills it created.

7. **Updates are proposals beside the live version.** A skill is identified by its
   aggregate digest (ADR 0013), so overwriting an approved skill would change its
   digest, drop it to `pending_review` and take it away from every agent until a
   person decides. That would let a proposal, or a hostile agent, switch a working
   skill off. Instead:
   - A new skill with no live version follows the normal `pending_review` path.
   - A change to an existing skill is written to `<root>/.proposals/<name>/<id>`
     (a dot-directory, so it is never served). The live version keeps being served.
   - Approval installs the proposal atomically (stage, `rename(2)`, as in
     ADR 0014); rejection or expiry deletes it.
   - A proposal is reviewed under the **live** skill path plus the proposal's own
     aggregate digest, not under its `.proposals/...` path. After the `rename(2)` the
     live path therefore already has the approved row for the installed digest, and
     the skill does not drop to `pending_review`.
   - One open proposal per skill; a newer one replaces the older one.
   - Names are unique across all roots (the `409 exists-elsewhere` rule of ADR 0014).
     A learned or imported skill can never take the name of an operator skill, so it
     cannot shadow or impersonate one.
   - A tool may only propose changes to skills of its own origin. Uploaded skills and
     skills of the other tool are read-only for it.
   - The reviewer sees a diff against the live version, not the whole text.

8. **Limits.** Defaults, all configurable:
   - 50 open drafts per profile (new skills plus proposals); beyond that the tool
     answers `429 quota_exceeded`.
   - 30 calls per hour, counted per profile. A session limit would not hold, because
     a reconnect starts a new session.
   - A draft that nobody decided in 14 days is deleted. Expiry is not a decision: it
     leaves no terminal row, so the same bytes may be submitted again and are
     requested afresh (ADR 0013 decision 6 already replaces an expired request). A
     person's rejection stays terminal for that digest.
   - Archive import (decision 4) defaults: at most 20 MB downloaded, 2,000 entries,
     2 MB per entry and 50 MB expanded in total. Exceeding any cap aborts the import.
     These guard the unpacker; the skill itself is still held to the text-only limit
     below.
   - Text only: `SKILL.md` plus `.md` and `.txt` files, at most 10 files and 64 KB in
     total. No scripts, archives, binaries or `package.json`. A skill with executable
     content can still only enter through an operator (ADR 0014).
   - An operator can delete any agent-authored skill from the admin UI. Agents
     cannot delete anything.

9. **Audit.** Every call logs the profile, session, tool, skill name, digest, scan
   verdict and the quota decision (`Skills import requested`, `Skills learn
   requested`). Skill content is never logged. The session id is also stored with the
   review row and shown in the review UI, so a reviewer can find the session that
   produced a draft.

## Consequences

- No agent-written byte is served without a person approving it. The cost is a click
  per new skill or proposal, bounded by the quotas above.
- A poisoned session can still fill its profile's quota with junk drafts. That costs
  the reviewer attention, not safety, and the quota caps it.
- Proposals (decision 7) are the biggest piece of work: the review decision hook
  must install a proposal, and the admin approvals UI needs a diff view.
- The server now makes outbound fetches on an agent's behalf, which is a new SSRF
  surface. The guard in decision 4 is part of the feature, not a follow-up.
- Reviewer fatigue is the weakest point. The scanner, secret rules and diffs reduce
  what a person must read; they do not remove the need to read it.

## Open questions

None. The numbers above (50 drafts, 30 calls per hour, the archive caps) are defaults
to revisit with real usage.

## Out of scope

- Automatic approval of any agent-authored skill.
- Executable or binary skill content from an agent.
- Deleting or editing skills by agents.
- Importing from upstream MCP servers (that is the upstream proxy of ADR 0012).

## Slice 1 implementation notes

Config and the origin invariant only; no tool is registered.

- **Origin lives on the registry entry, not on `Skill`.** `Skill` is served on the
  wire, so `origin` (`operator` | `import` | `learn`) is kept on `RegisteredSkill`.
  A wire-shape test pins this.
- **Origin comes from where the skill directory really is.** The fs source tags a skill
  by realpath containment in `skills.import.dir` / `skills.learn.dir`, never from
  frontmatter, arguments or file content. A failing realpath takes the stricter tag.
  A root nested inside another root cannot be used to escape the tag.
- **Agent skills are always held.** An import or learn skill that scans `clean` is
  `pending_review` until an approved row for (path, aggregate digest) exists. A
  `rejected` row blocks it. `dangerous` stays refused. If scanning or the review store
  is not wired, an agent-origin skill is not served (fail closed). `onSuspicious`
  does not apply to agent skills.
- **Operator-origin behaviour is unchanged.**
- **Known limit, shadowing.** The fs source is first-root-wins for the same relative
  path, and the duplicate-uri check runs before review. An agent skill whose root is
  listed first in `skills.dirs` and whose path equals an operator skill wins the uri
  slot, so the operator skill is rejected as `duplicate-uri` and the agent skill stays
  pending: neither is served. This is a denial, not a bypass. List the agent roots
  after operator roots, and revisit before the tools land.
- **Known limit, seeding.** `seedProfilesFromConfig` does not merge the new flags into
  profiles that were already seeded from config. Flags written through the manifest
  save path (`saveRuntimeProfile`) are stored with the manifest. The legacy
  `upsertRuntimeProfile(name, tools)` adapter has no callers and builds a tools-only
  profile, so it writes both flags as false, as it already does for its other fields.
  The sqlite-backed suites for these paths could not run on Node 20 (see the report).

## Slice 2 implementation notes

`skill__learn` only. `skill__import`, updates of a learned skill and the diff/proposals
UI are later slices. Where the ADR left two designs open, the more restrictive one was
taken; each is listed here.

- **Layout.** Pure modules: `learn-bundle.ts` (compose and validate), `learn-secrets.ts`
  (hard/soft screening), `learn-quota.ts` (call limiter, draft ledger). Use case:
  `learn.ts`. Tool boundary: `tools/skill-learn-builtin.ts`. Wiring:
  `create-skills-learn.ts`, called from `main.ts`. `registry.ts` was not touched.
- **Availability.** The tool exists only when a learner is wired (`skills.learn.dir`
  set, skills enabled, `skills.scan.enabled`) and is offered to a profile only when its
  `skill_learn` flag is true. A `tools:` allowance or `hasSkills` never exposes it. The
  gate is re-checked at call time by the server.
- **The server composes SKILL.md.** The agent sends `name`, `description`, `body` and
  optional `files`. Frontmatter is built server-side, so a description cannot add keys.
  There is no `source_url` and the schema is strict: unknown properties are refused.
- **Text only.** `SKILL.md` plus `.md`/`.txt`, at most 10 files and 64 KB in total.
- **Secrets.** A hard secret rejects the call with no draft; the answer carries rule id,
  file and line, never the matched text. A soft finding creates the draft, pre-seeded as
  a `suspicious` pending review row (finding excerpt left empty so the matched text is
  not stored). Nothing is redacted silently.
- **Names.** A learned skill never takes the name of an operator skill. The collision
  check folds NFC + lowercase over the catalog, rejected paths, drafts on disk and
  `writer.exists`. If any of those cannot be read, the call fails closed
  (`unavailable`); an error from `writer.exists` counts as a collision. The name
  grammar is already lowercase-only, so the fold is defence in depth.
- **Existing learned name: refused (`exists`).** Updating a learned skill is slice 4.
- **Digest rules.** Same bytes as a `rejected` row: refused as terminal
  (`rejected_digest`). Same bytes as an `approved` row: refused (`already_reviewed`).
  The ADR could have served those at once; refusing means unreviewed-by-this-call bytes
  are never served immediately. Same bytes still pending: success (`already_pending`),
  no second write.
- **Quotas, in memory per process.** 50 open drafts and 30 calls per hour, per profile.
  The window resets on restart, and a restart also resets the draft ledger, which is
  rebuilt from the drafts on disk. Drafts whose owner is unknown (written before the
  restart) count against every profile. Only drafts still waiting for a decision count
  toward the 50: once a draft is approved, or rejected (even if its directory is still on
  disk), it frees its slot. This is the one ambiguity resolved the permissive way, on the
  plain meaning of "open"; the name stays burned (the writer refuses an existing
  directory) and disk growth is bounded by 30 calls/hour x 64 KB per profile until an
  operator cleans up. Every call from an authenticated caller is charged to the
  call limit, including calls the tool boundary rejects as malformed (these go through
  `learner.refuse`, which charges and audits them). An unauthenticated call is refused
  before any profile is known, so it is neither charged nor audited by the learner (a
  gap: there is no trustworthy profile to charge). A promise-chain mutex serialises the check-and-write
  section, so two concurrent calls cannot both pass the cap.
- **429.** An MCP tool result has no HTTP status. `quota_exceeded` is returned as
  `isError` with `{"error":"quota_exceeded","status":429,"quota":...}` in the text.
- **Authentication.** The tool refuses a call with no caller or an unauthenticated
  caller (the spoofable `?profile=` path), so quotas and drafts cannot be attributed to
  a profile an attacker chose.
- **Review.** After the write the learner refreshes the registry, which scans the draft,
  holds it as `pending_review` (origin `learn`) and fires the existing `onReviewNeeded`
  path. If the refresh or the row check fails the answer says `not_confirmed`/
  `refreshFailed` instead of claiming a review exists. No review is ever decided here.
- **Audit.** Every call from an authenticated caller (including boundary rejections) logs `Skills learn requested` with profile, token id, tool,
  skill name (cut to 64 chars), digest, scan verdict, quota decision and outcome. Skill
  content is never logged.

### Gaps and findings

- **No session id.** The MCP transport is stateless (`server.ts`) and `skill_reviews`
  has no session or profile column, so the "store the session id with the review row"
  item is **not done**. It needs a session concept plus a column and a migration for
  both sqlite and postgres; the schema was not widened. The audit logs the token id as
  the nearest stable identifier.
- **Review rows are keyed by (path, digest) with no origin.** If an operator skill
  `foo` was approved at digest D and is later removed, a learn submission of the same
  bytes under `foo` would find an approved row. The learner refuses that case
  (`already_reviewed`), so nothing is served on the strength of the old row. The key
  itself should carry the origin before slice 3 or 4.
- **Cross-process quotas.** With several replicas each process enforces its own limits;
  a shared counter is a follow-up if that matters.
