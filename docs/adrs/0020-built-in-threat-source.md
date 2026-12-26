# ADR 0020: A built-in threat source, and what skills mention

**Date:** 2026-12-26
**Status:** Accepted. Builds on ADR 0013 (skill scanning), ADR 0017 (defense layers) and
ADR 0018 (custom sources).

## Context

[Miswires](https://miswires.fyi) is an open list of malicious agent skills and MCP servers. Each
entry names a package, a repository, a listing of a skill marketplace or a site, and links to a
public report. It has the same author as Splicedock.

An operator could already add it as a custom source, but that takes a `process(row)` function, and
it would match almost nothing. Guard compares the hosts of MCP servers with a source. No driver
reports a package, so `package` indicators have no effect, and most entries are about skills, which
Guard does not look at.

## Decision

### 1. A featured source with a switch

`src/services/dockwatch-sources/featured.ts` holds sources that ship with the gateway. The page
**Guard → Protections → Sources & Wizard** shows each of them on a card of its own, above the custom
sources. Miswires is the first and only one.

- **It is off until an operator switches it on.** Otherwise every gateway would contact a site of
  the author without being asked.
- **The card says who is behind the list** and what the switch does: one public file per hour is
  downloaded, and nothing about the servers or skills is sent.
- **It is optional**, like every custom source. It starts in `audit` mode. When miswires.fyi is
  gone, the last list stays in use, and without a list nothing is held back.

### 2. The definition belongs to the release

The switch stores the definition of the release as a version by `splicedock`. A gateway that starts
with a newer definition stores and activates that one, and keeps the mode. Nobody can save a
definition under the id `miswires`, in the wizard or through the `dockwatch__*` tools. An agent
could otherwise prepare an empty list that the operator then switches on. A source that somebody
added under this id before stays untouched until the switch is used.

### 3. What becomes an indicator

Repositories and listings are stored as `package` indicators, `github:owner/name` and
`clawhub:owner/name`. This needs no new kind of indicator and no change to the database.

| Entry | Indicator | Label |
|---|---|---|
| Version of a package | `npm:name@1.0.2`, `pypi:name@1.0.2` | `malicious` |
| Package made to do harm | `npm:name` | `suspicious`, because the list names versions |
| Altered release of a real project | none for the name | |
| Repository, listing | `github:owner/name`, `clawhub:owner/name` | `malicious` |
| One directory, or a repaired repository | `github:owner/name` | `suspicious` |
| Site or remote server at the root of its host | the host | `malicious` |
| Site or server below a longer path | none, because others may share the host | |

### 4. Skills are compared with it

`src/services/skills/mentions.ts` looks up what the files of a skill mention. The list is in memory,
so the text is not parsed with care: every host, every owner/name pair and every pinned version is
looked up. The name of a package alone counts only behind an installer such as `npx` or `pip`, in the
configuration of an MCP server, or where a file declares what it needs.

The mode decides as it does for MCP servers: `audit` reports, `review` asks, and `block` refuses
what is `malicious` and asks about what is `suspicious`. A match is shown on the card in every mode.

- **The result is not stored with the verdict of the scanner.** That verdict can only get worse, and
  a list can withdraw an entry. The skill is then served again.
- **An approval covers the content together with its mentions.** When another entry matches the same
  files, the operator is asked again.
- **Only featured sources take part.** Other custom sources may hold packages too, but until now they
  had no effect on skills. An update must not start to hold skills back because of them.
- An exempted skill is not compared, and with `skills.scan.enabled: false` none is. The switches
  *Dockwatch enforcement* and *Dockwatch blocking* apply.

Each replica looks once a minute, and right after a change made on it, whether the list, the mode or
a switch differs from what its last scan used. Only then it scans the skills again.

## Consequences

- A mention is no proof. A skill that warns about a package mentions it as well. In `block` mode such
  a skill needs an exemption.
- A skill does not say where it came from. A copy of a listed skill is found only if its files name
  the repository, the listing or something else that is on the list.
- A name can be hidden from a comparison like this one. The scanner and the review stay the actual
  protection.
- The list is not signed. Whoever took over miswires.fyi could hold back skills and servers of a
  gateway in `review` or `block` mode. In `audit` mode, where every gateway starts, it could only
  cause false reports.
- The list is one file of 1.4 MB for 1,119 entries. A source may have 16 MiB, and Miswires promises
  the single file only for as long as it fits in one. A release has to move to smaller files before
  that.
