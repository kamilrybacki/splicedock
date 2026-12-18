# ADR 0018: Extensible Dockwatch sources and sandboxed TypeScript processors

- Status: Proposed
- Date: 2026-12-15
- Builds on: [ADR 0017](0017-mcp-defense-layers.md) (Dockwatch, `FeedProvider`, guard admission)

## Context

Dockwatch (ADR 0017) ships four built-in feed adapters (CERT.pl, threat.cafe, URLhaus, OSV). Adding a
source means writing an adapter, extending the config schema and rebuilding the image. Operators
want to add their own OSINT lists without a rebuild, and to let an agent do the legwork (pick a
feed, map its fields, write a classifier, test it).

Review of the current code found four things any extensible design has to respect:

1. `buildFeedProviders` builds a fixed provider list once at startup (`main.ts`), and `startFeedLoop`
   has no way to add or remove a provider while running.
2. `indicatorMatch` (`src/services/mcp-guard/defaults.ts`) marks every hit `critical: true`. One
   sloppy custom feed would therefore hold or deny every upstream. This is the central risk.
3. `runFeed` merges indicators by `kind:value` with last-write-wins, so repeated entries do not
   aggregate deterministically.
4. There is no SSRF guard anywhere in `src/`. Built-in adapters talk to fixed, trusted base URLs; a
   user-supplied URL is a new threat.

## Decision

A **custom source** is a versioned, validated definition stored in the database. At runtime a
generic adapter turns it into an ordinary `FeedProvider`. `runFeed`, leases, snapshots, the change
log and replay are unchanged.

### MVP bar (this ADR, delivered)

An operator can, in the admin UI and without a rebuild, add a custom source. It fetches, maps and
classifies, and its hits show in Dockwatch and in admission. **It starts in `audit` mode**, so it
cannot block anything until an operator promotes it.

### Definition (`apiVersion: dockwatch.splicedock/v1`)

```yaml
apiVersion: dockwatch.splicedock/v1
id: my-blocklist              # [a-z0-9][a-z0-9-]{0,39}; the Dockwatch source id is `custom:<id>`
title: My blocklist
fetch:
  url: https://example.org/feed.json     # https only
  secretRef: my-token                    # optional; value resolved at fetch time, never stored in the definition
  secretHeader: Authorization            # optional; default Authorization
  intervalMs: 3600000
  maxAgeMs: 86400000
  timeoutMs: 15000
  maxBytes: 5242880
parser: { type: json, path: "$.items" }  # json | jsonl | csv | text
mapping:
  kind: host                             # host | package
  value: "$.domain"                      # dot path into the row ("$" = whole row, for text/csv single column)
  transform: lowercase                   # none | lowercase | url-host
  externalId: "$.id"                     # optional
  attributes: { family: "$.family" }     # optional, strings only
defaultLabel: suspicious                 # used when there is no classifier
classify: { language: ts, source: "..." } # optional, see below
```

`apiVersion` is checked strictly: an unknown version is rejected, so the contract can evolve.

### Labels, not verdicts

`classify(record)` returns one of `ignore | informational | suspicious | malicious | unknown`. There
is no global "safe": absence of a hit says nothing. Labels are stored as the indicator severity.
`ignore` and `unknown` records are dropped. If a record repeats within a run the **worst label wins**
(`malicious > suspicious > informational`), so the snapshot is deterministic regardless of feed order.

### Classification is separate from enforcement

A label says what a record is. What the guard does about it is a separate, per-source setting:

| source mode | `malicious` | `suspicious` | `informational` |
|---|---|---|---|
| `audit` (default for new sources) | logged, no effect | logged, no effect | logged, no effect |
| `review` | review finding | review finding | none |
| `block` | critical finding | review finding | none |

Built-in sources have no mode and behave exactly as before. Only the operator can change a mode,
through the admin API. Neither saving a definition nor any future agent-facing tool can promote a
source. A source in `audit` still shows its hits in the Dockwatch event log at warn level.

### Optional, never required

Built-in sources are required: a missing snapshot holds admission (fail closed). Custom sources are
**optional**: their snapshot is matched when one exists, and a missing or stale one never holds
anything. Otherwise a broken or newly added feed would hold every upstream. Their snapshot revisions
still enter the evidence token, so a newer snapshot re-binds admissions like any other.

### Fetching: host-side, SSRF-guarded

The sandbox never touches the network. A host fetcher does, with these rules:

- `https:` only; `redirect` is refused; byte cap and timeout from the definition (hard ceilings apply).
- The hostname is resolved by a `lookup` hook that rejects loopback, private, link-local
  (including `169.254.169.254`), unique-local, multicast and unspecified addresses, IPv4 and IPv6
  (including IPv4-mapped IPv6). The connection uses exactly the address that was validated, so a DNS
  rebind between "check" and "connect" cannot happen.
- A `secretRef` value is looked up on every fetch, sent only to that URL, and redacted from every
  error path.

### Processors: sandboxed TypeScript

`classify.ts` is an optional function `classify(record) => label`. It runs in an isolated QuickJS
context (the same engine and limits wrapper as Code Mode): no network, no filesystem, no secrets, no
host functions, no imports. It has a memory limit, an interrupt deadline per record and a total
budget per run. The result is validated against the label enum at runtime. A throw, a timeout or an
invalid value yields `unknown` for that record, never a crash. The input record is untrusted data
and the code is untrusted code; neither is ever logged, only ids, counts and labels.

QuickJS provides only ECMAScript built-ins; there is no timer, `fetch`, `crypto` or `Buffer`. A small
host-free library (`sandbox-prelude.ts`, in three parts) is loaded into every context before the user
code. Its declarations for the editor live in `sandbox-declarations.ts`. It holds:

- a pure-JS `URL` and `URLSearchParams` (WHATWG parsing for ASCII hosts; a non-ASCII host throws
  `TypeError` instead of being punycoded);
- stand-ins for common globals: `atob`/`btoa`, UTF-8-only `TextEncoder`/`TextDecoder`, and a frozen
  `console` whose methods are no-ops (it is never bridged to the host, so nothing is logged);
- a frozen `dw` helper object: `dw.str`, `dw.list`, `dw.refang`, `dw.isIP`, `dw.host` and `dw.pkg`.
  `dw.host` and `dw.pkg` return a value the gateway's `normalizeHost`/`normalizePackage` (map.ts)
  accept unchanged, or `null`.

Every name is a plain writable global, so user code may still declare its own. The full list of what is and is not available lives
in `sandbox-catalog.ts`. A test pins that list against a real QuickJS context, so it cannot drift.
The editor uses the list for advisory lint (a missing global, `async`/`await`, and non-deterministic
calls such as `Math.random()`, `Date.now()` and `new Date()`), and the wizard shows it in a "What
runs in the sandbox" panel. The hints are advice only; the gateway still rejects only the forbidden
constructs (`import`, `require`).

**Limitation, stated plainly:** `typescript` is a dev dependency and is not in the production
image. At save time the code is only **type-stripped** with esbuild (a runtime dependency). Syntax
errors are caught, type errors are not. Full typechecking would need the compiler shipped in the
image or done in CI; it is out of scope. Runtime validation of the result is what actually protects
the guard.

### Registry and multi-replica behaviour

Definitions live in two tables (immutable versions plus a small state row holding the active
version and mode), in both SQLite and Postgres. Each replica reconciles its running providers
against the table periodically and immediately after a local save, so replicas converge without a
bus. Leases are keyed by the `custom:<id>` source, so one replica fetches per interval. A
`custom:` prefix means a custom id can never collide with `urlhaus:hosts` and friends.

Limitation: the guard gate is built at boot only when at least one source is configured. A
deployment with no built-in feeds and no custom source at boot needs a restart before its first
custom source participates in admission. Production configures built-in feeds, so this does not
bite there.

### Rollback and freshness

Versions are immutable; activating an older version is a rollback. A snapshot is only replaced by a
successful run (the existing atomic publish and threshold checks), so the last good snapshot stays
current when a fetch fails. Freshness is reported per source from `maxAgeMs`.

## Deferred (not in this change)

- The agent path: `skills/dockwatch-source/SKILL.md` and `dockwatch__source_{schema,templates,preview,validate,test,simulate,save_draft,get}` tools. The definition schema and the sandbox are built so these can be thin wrappers; they must be able to save a draft but never to activate or promote.
- Impact simulation against current MCP admissions and a shadow mode beyond `audit`.
- UI-managed secrets for `secretRef` (today: environment variable only), CodeMirror editing, and a release-pinned skill digest.
- `tool` and `result` scope for records (only `host` and `package` kinds exist).
- Wiring OSV into `buildFeedProviders`: the adapter exists but is not registered, which is drift from ADR 0017 and is tracked separately.

## Consequences

- Operators extend Dockwatch without a rebuild, and a bad source can at worst log warnings.
- New attack surface: user-chosen URLs (SSRF-guarded), user code (sandboxed, result-validated) and untrusted feed content (never logged, labels validated).
- The shared indicator check gains a mode dimension; behaviour for built-in sources is unchanged and covered by regression tests.
