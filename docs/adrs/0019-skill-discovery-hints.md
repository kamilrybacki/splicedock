# ADR 0019: Skill discovery hints (ranked descriptions and tool pointers)

**Date:** 2026-12-17
**Status:** Proposed. Builds on ADR 0012 (skills over MCP), ADR 0013 (scanning and
review), ADR 0015 (skill origins) and ADR 0016 (bundle tools).

## Context

Skills are pull-based (ADR 0012). A connected model learns about them from one
line in the `initialize` `instructions`. That line lists up to 40 skill names and
no descriptions. A model cannot tell from a name alone whether a skill applies to
the task, so in practice it rarely calls `skills__get`. Native skill systems work
because the model sees a name and a description, and because the description is
shown where the decision happens.

Operators see the result in `splicedock_skill_reads_total`: skills are served,
but rarely read. The goal is for clients to pick up the right skill on their own,
without the user naming it.

There are two places where a hint reaches the model at no extra round trip:

1. The `initialize` `instructions`. These are read once per session and are paid
   for in every session, so they need a budget.
2. Tool descriptions in `tools/list`. The model reads the description at the
   moment it chooses a tool, which is when a related skill matters most.

Constraints:

- The MCP transport is stateless Streamable HTTP. There is one server per
  request and no session state (ADR 0012). Hints cannot depend on what this
  session has already read. Any state is per profile or global.
- SKILL.md frontmatter and bodies are untrusted for `import` and `learn` origins
  (ADR 0015). Text from them must not reach other tools' descriptions or the
  instructions of every session.
- `tools/list` runs on every request. Hints must be precomputed, not derived
  per request.

## Decision

Two additions, both behind one runtime feature toggle,
`skills.discoveryHints`. The toggle uses the Config → Features mechanism from the
Dockwatch toggles and is **off by default**. With the toggle off, the output is
identical to today's.

### 1. A skill → tool mapping, computed at scan time

The registry computes a mapping from each eligible skill to the tools it relates
to whenever its served set changes (scan, review approval, withdrawal). It keeps
the result in memory next to the catalog. `tools/list` and `initialize` only
read it.

The build is lazy: with the toggle off no SKILL.md is read. The first request
after the toggle is switched on starts the build. A newer catalog cancels a
build that is still running, between batches of reads. Parsed references are
cached by SKILL.md digest, so a refresh re-reads only skills that changed. The
resolved mapping is cached against the tool registry's revision, so a tool
registered later gets its pointer without a catalog change.

A skill is **eligible** only when all of the following hold:

- its origin is `operator`;
- it does not come from a third-party source. The upstream adapter marks its
  entries `thirdParty`, and those are never eligible, even under an operator
  namespace;
- it is currently served, which means it passed scan and review (ADR 0013) and
  has not been withdrawn or blocked.

`import` and `learn` skills never produce a mapping or a description, whatever
they contain.

The mapping comes from three sources, applied in this order:

1. **Operator overrides in config.** These are the source of truth: an
   `attach` list and a `detach` list of tool names or globs, matched by skill
   path glob. `detach` removes references before the cap is checked, so
   detaching noise can bring a skill back under the cap.
2. **Deterministic references.** These are tool names that appear in the
   frontmatter or in `SKILL.md`, matched exactly against the tool registry. The
   frontmatter keys are `tools` and `allowed-tools`. In the body, only tokens
   that have the `<namespace>__<tool>` shape count. A namespace glob such as
   `vault__*` in the frontmatter expands to the registry's tools.
3. **Semantic proposals (phase 2, not in this ADR's implementation).** The
   skill-judge transport (`requestJudgeOutcome`) proposes extra links from the
   skill description and tool descriptions. A proposal becomes a link only after
   an operator confirms it in the admin UI. It is never applied automatically.

Caps:

- at most `maxToolsPerSkill` tools per skill (default 12; a skill over the cap
  links to none and is logged, because it is probably a generic reference). A
  body too large to scan in full (over 512 distinct tokens or 262,144 characters) counts as
  over the cap. Override links (`attach`) always stay, even past the cap;
  references only fill the slots the overrides leave;
- at most `maxSkillsPerTool` skills per tool (default 3). The choice is made per
  profile, at request time: skills that cover more of the profile's visible
  tools come first, then recent reads, then name.

### 2. Pointers in tool descriptions

For a tool that the profile can see and that has linked skills the profile can
also see, `tools/list` appends one fixed-template line to a **copy** of the tool
definition:

```
Related skills: <name>, <name>. Read one with skills__get before using this tool for that work.
```

- Only skill names appear, reduced to printable ASCII and capped at 64
  characters. The skill
  description never goes into a tool description.
- The template text belongs to Splicedock, not to a skill author.
- The pointer is added only when the profile also has the `skills__*` fallback
  tools or native skills support. A pointer to something the profile cannot
  read is not added.
- Code Mode's inner tool calls are unaffected: only descriptions change, never
  results.

### 3. Ranked descriptions in `instructions`

The instructions line becomes a short ranked block within a fixed budget
(default 1,500 characters):

- **Ranking.** Each visible skill gets a score from three inputs:
  - operator pin, which always comes first;
  - coverage, meaning the number of its linked tools that this profile can see;
  - recent usage, meaning reads in the last 24 hours from
    `SkillUsageRecorder.stats()`.

  Ties are broken by name, so output is deterministic.
- **Pins.** Config `skills.discoveryHints.pin` is a list of skill path globs.
  A pinned eligible skill is always listed first with its description, whether
  or not it links to any tool. This is the way to announce general-purpose
  skills (writing style, review checklists, workflows) that no tool relates to.
  Pins count against the budget. If the pinned skills alone go over the budget,
  the extra pins drop to name-only, and a warning is logged at load time.
- **Top skills** get `name: description`. The description is taken from
  eligible (operator-origin) skills only. Line breaks become spaces and every
  invisible character (Unicode category C: controls, bidi overrides,
  zero-width and tag characters) is dropped; letters of any script stay, so a
  Polish or Japanese description is kept. It is cut at 120 characters on a word
  boundary, never inside a surrogate pair.
- **Other skills** are listed by name only, as today, until the budget runs
  out. The remainder is counted (`+N more`). The budget is strict: room for the
  `+N more` tail is reserved, so the block never exceeds it.
- Non-eligible skills that the profile can read still appear by name, exactly
  as today. They never get a description.

Usage feeds ranking, so the ordering changes slowly as reads accumulate. Because
the usage counts are shared across replicas, every replica ranks the same way.

### Observability

- New counter `splicedock_skill_hints_total{surface="instructions"|"tool",skill}`.
  It counts hints emitted. Comparing it with `splicedock_skill_reads_total`
  gives a hint-to-read conversion rate.
- The admin skills page shows each skill's linked tools and where each link
  came from (`override` or `reference`; `confirmed proposal` arrives with phase
  2). The section is hidden while the toggle is off.

## Consequences

- Clients learn what a skill is for, and they see it again at the point of tool
  choice. Neither needs a client change or a per-session state.
- `instructions` grows by up to the budget. Tool descriptions grow by one line
  for linked tools only.
- A skill body that mentions many tools is capped rather than attached
  everywhere.
- Untrusted skills cannot steer other tools or every session, because only
  operator-origin, reviewed skills feed hints.
- Hints can be wrong. An operator fixes a wrong link with `detach`, or turns the
  feature off with the toggle.

## Alternatives considered

- **Hints in tool results.** These would be seen after the choice of tool rather
  than before it, would be stateless (so they repeat on every call), and would
  interact with result size limits and the guard. Rejected for now.
- **Skills as MCP prompts.** Prompts are user-initiated in most clients, so the
  model would not pick them up on its own.
- **Syncing skills into the client's native skill directory**
  (`splicedock skills sync`, using `skills__bundle` and `bundleDigest`). This is
  complementary and the best option for clients that support it. It needs a
  client-side step, so it does not cover the generic case. It is tracked
  separately.
- **Semantic mapping applied automatically.** Rejected: model output would
  become tool-description text without a human in the loop.
