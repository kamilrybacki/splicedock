# ADR 0016: Skill bundle tools (`skills__read`, `skills__bundle`, `bundleDigest`)

**Date:** 2026-12-12
**Status:** Accepted. Builds on ADR 0012 (skills over MCP) and ADR 0013 (scanning and review).

## Context

ADR 0012 gives tool-only clients `skills__list` and `skills__get`. `skills__get`
returns `SKILL.md` and a manifest of `{uri, digest, size}`, but not the other files.
A client that only speaks tool calls cannot fetch `references/` or `scripts/`, and
it has no single value that names the exact content it fetched. A client that
copies a skill locally needs both: every file, and a way to tell later whether the
copy still matches what the server serves.

The API must not depend on a specific client. It is plain tool calls with JSON
results, so any Agent Skills client can use it.

## Decision

Three additions, all read-only and additive. `skill__learn`, permissions,
deployments and configuration are untouched.

### `bundleDigest`

`skills__get` keeps every existing field and adds `bundleDigest`. It is the same
value the registry already uses as the review key and the catalog `digest`
(`aggregateDigest`, ADR 0013), so a reviewer's approval and a client's copy name
the same bytes. Algorithm:

1. Take the manifest of the skill: every file under the skill directory, with its
   path **relative to the skill directory, percent-decoded, using `/`**, and the
   file's `sha256:<lowercase hex>` digest of its raw bytes.
2. Sort the `[path, digest]` pairs by path, then by digest, comparing JavaScript
   strings with `<` / `>`. That is **UTF-16 code-unit order**, not code-point
   order: U+1F600 (surrogates `D83D DE00`) sorts before U+FF61.
3. Serialize with compact `JSON.stringify` (no spaces; non-ASCII is written as is,
   not `\u`-escaped) and encode as UTF-8.
4. `bundleDigest` is `sha256:` plus the lowercase hex SHA-256 of those bytes.

Test vector (also in `tests/unit/skills/bundle-reader.test.ts`, computed outside
this code base). Files `SKILL.md` = `---\nname: demo\ndescription: Demo\n---\n# demo\n`
(`sha256:737e28bb442050211bafb2df4ce20a47e82ce71123b103a5f7e7157c680ed60b`) and
`references/a.md` = `reference\n`
(`sha256:4151674fad2310eaff3e54db63b6ee84a6c96a68dd46c0f8df5df620d57f899a`):

```
[["SKILL.md","sha256:737e…ed60b"],["references/a.md","sha256:4151…f899a"]]  (full digests in the real input)
bundleDigest = sha256:419dcd0cd7df35ed2abb0d7836969208a0783958d042d2d6b1e892fe46870e87
```

A second vector with non-ASCII paths pins the sort order and the encoding:
`bundleDigest = sha256:54fa049ea18dbf8e2dc6461a3821fbd5323a8bb1aa24b43758c3ae84f0acf8e0`.

### `skills__read`

Input `{uri}`: a resource URI from the manifest (`skills__get` → `resources[].uri`).
Percent-encoded and decoded forms name the same file. Output:

```json
{ "uri": "skill://demo/references/a.md", "skill": { "uri": "skill://demo/SKILL.md", "name": "demo" },
  "path": "references/a.md", "mimeType": "text/markdown", "size": 10, "digest": "sha256:…",
  "encoding": "base64", "bundleDigest": "sha256:…", "content": "<base64>" }
```

`content` is the exact bytes, base64 (RFC 4648, padded). The server verified the
size and digest against the manifest before returning.

### `skills__bundle`

Input `{uri}`: the skill's `SKILL.md` URI. Output: `{uri, name, bundleDigest,
fileCount, totalBytes, files: [{path, uri, mimeType, size, digest, encoding,
content}]}`, files sorted by path. `bundleDigest` is computed from the same
`path`/`digest` pairs that are returned, so a client can recompute it from the
response.

### Size limit

The limit applies to the **size on the wire**: the UTF-8 length of the
`{"content":[{"type":"text","text":…}]}` result, where the JSON document above is
a string and is escaped a second time, plus a fixed 512-byte allowance for the
JSON-RPC envelope (`jsonrpc`, `id`, `result`; the `id` is client-chosen, so the
allowance is generous rather than measured). Base64 overhead (4 bytes per 3) and
metadata count too. It is set by `skills.maxResponseBytes`, default 1 MiB. Both tools compute the
exact encoded size from the manifest **before reading any file**; over the limit
they fail with `response too large: <n> bytes encoded, limit <m>` and an explicit
fallback:

1. `skills__bundle` too large → `skills__get` for the manifest, then `skills__read` per file.
2. `skills__read` too large → `resources/read` on the `skill://` URI, for clients that support resources.

There is no partial bundle and no truncation.

### Consistency under refresh

The catalog is swapped atomically (ADR 0012), but a read takes several steps. A
bundle is read against one immutable snapshot, each file is verified against that
snapshot's digest, and at the end the live catalog is checked again: the skill
must still exist, still be visible to the caller, have no scanner-held file, and
have the **same `bundleDigest`**. Otherwise the call fails with `skill changed
while it was being read; retry the call` and returns no files. A client therefore
never receives a mix of two versions.

### Visibility, review and integrity

Both tools go through the registry like `skills__get`:

- Profile `skills:` globs decide visibility. A skill outside them gives the same
  `unknown skill or resource` as a skill that does not exist.
- A skill that is held (`dangerous`, pending or rejected review, ADR 0013) is not served.
  A skill directory can contain nested skills; if any file in the manifest belongs
  to a held-back nested skill, `skills__bundle` fails with `bundle unavailable`
  instead of returning a bundle that lacks files, and `skills__read` of that file
  is `unknown skill or resource`.
- A file whose bytes no longer match the manifest is an integrity error; its bytes are not returned.

The tools are available to the same profiles as `skills__get`. Neither executes
anything: files are returned as data.

## Consequences

- Any client can mirror a skill with one call and check it later with `bundleDigest`.
- Base64 costs 33% on the wire; a large skill needs the per-file path.
- The limit is on the wire size, so a client with a smaller transport limit should lower `skills.maxResponseBytes`.
- `skills__get` grows by one field; clients that ignore unknown fields are unaffected.
