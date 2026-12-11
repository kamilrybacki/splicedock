# ADR 0014: Uploading skills from the admin UI

**Date:** 2026-12-11
**Status:** Accepted. Implemented in v6.1.0. Amends the "no upload path" stance in ADR 0012.

## Context

ADR 0012 served skills from directories the operator owns and said there was no
upload path in v1. In practice that meant every new skill needed shell or NFS
access to the volume, even though the admin UI already shows the catalog, pending
reviews and rescan (v6.1.0). Operators asked to add a skill from the same page.

A skill is prompt content served to every agent whose profile matches it (ADR 0012,
ADR 0013). Letting the gateway write to the skills directory therefore widens the
trust boundary: the process that serves skills can now also change them.

## Decision

Add an opt-in upload to the admin UI (`skills.upload.enabled`, default `false`,
`POST /admin/skills/upload`). While it is off the route answers 404 and the form
is hidden.

- **Upload never approves.** The bundle is validated and scanned in memory before
  anything is written. `dangerous` is refused. `suspicious` is written and held as
  `pending_review` (or blocked when `skills.scan.onSuspicious` is `reject`) through the normal ADR 0013 approval flow, keyed by the
  aggregate digest, so a changed byte always needs a fresh review.
- **Scanning is required.** Config validation rejects `upload.enabled` without
  `skills.scan.enabled`, without `skills.dirs`, or with an `upload.dir` that is not
  one of `skills.dirs`. If the scanner is somehow inactive at runtime the uploader
  refuses anything that is not `clean` (`422 scan_required`).
- **Validate before writing.** Skill name per the Agent Skills rule (1-64 lowercase letters/digits, single hyphens, no dots),
  relative traversal-free unique paths (also after Unicode NFC and case folding),
  a top-level `SKILL.md`, the existing file and byte caps, strict base64. File modes
  come from the server (`0644` files, `0755` directories), never from the client.
- **Atomic install.** Stage in `<dir>/.staging/<random>`, install with `rename(2)`,
  which doubles as the collision guard (`409` unless *Replace existing*). A replace
  moves the old skill to `<dir>/.trash` first and restores it if the install fails.
  The trashed copy is removed best-effort after a successful replace. A name already known (served, held or rejected) from another root is refused (`409 exists-elsewhere`).
- **Writable mount is explicit.** A read-only directory fails closed with `503`.
  Deployments choose a writable mount knowingly (for example by mounting the skills volume read-write).
- **Admin-only and audited.** Admin session, CSRF header, a rate limit of 10 per
  minute, and a structured log entry (`Skills upload requested`) with the actor, name, digest and `replace` flag.
  After a write the catalog is rescanned and other replicas are notified.

## Consequences

- The read-only mount was a real control. With upload on, a compromise of the
  gateway process can change what agents are served. The scanner and digest-bound
  approvals limit the damage but do not remove it. Operators who do not need upload
  keep the default (off, read-only mount).
- Rollback is two settings together: a read-only mount and `upload.enabled: false`.
- Commits are serialized per skill name inside one process only. With several
  replicas on a shared mount there is no cross-replica lock; the final `rename(2)`
  is the guard. A replace is briefly non-atomic (the skill is absent between the two
  renames), so an agent can see a skill disappear for a moment.
- Crashes, a failed cleanup or a failed rollback can leave directories in `.staging` or `.trash`. Discovery
  skips dot-named directories, so they are never served, but they are not cleaned
  up automatically.
- Operational details live in [Operations](../operations.md#uploading-skills-from-the-admin-ui).
