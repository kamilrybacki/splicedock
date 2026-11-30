# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [4.0.3] - 2026-11-30

Documentation only. No code changes since 4.0.2.

### Documentation

- Added a self-hosting guide (`docs/self-hosting.md`) and a matching Self-hosting page on the docs site:
  HTTPS and a reverse proxy (Caddy and nginx), a minimal single-replica Kubernetes manifest, backup and
  restore for SQLite and Postgres, and the SQLite to Postgres migration run from the container image.
- README now says that the admin UI needs HTTPS when opened from another machine and links the guide.
- `docs/operations.md` gained a backup and restore section and a pointer to the container migration.
- Fixed the argument-policy example in `docs/access-policy.md`: the tool now declares the `amount`
  parameter that the rule tests.
- Fixed the Alloy example in `docs/observability.md`: it now sets the `app` label that the Loki queries use.

## [4.0.2] - 2026-11-30

Version number continues the npm history of the package (4.0.1 was the last
release before the move to the `splicedock` repository), so that the newest
version on npm is not a deprecated one. No code changes since 1.0.1.

## [1.0.1] - 2026-11-30

Release from the `splicedock` repository to publish the npm package through its
new trusted publisher. No code changes since 1.0.0.

## [1.0.0] - 2026-11-30

First release from the `splicedock` repository. It continues the code of the
former `splice-dock` repository (last release there: 4.0.1), restarted at 1.0.0
under the simpler name. The earlier release history stays in that repository.

### Upgrade notes

- The container image moves to `ghcr.io/kamilrybacki/splicedock` and the docs to
  <https://kamilrybacki.github.io/splicedock/>.
- Backend credentials live on the tool definition (`auth` for `mcp_proxy` and
  `http`, `env` for `cli_passthrough`). A stale top-level `credential_defaults`
  is silently ignored (the top-level schema is not strict). A stale
  `profiles.<profile>.credentials` is an ordinary unknown-key validation error.
- Profiles already stored in the database with a `credentials` block are
  migrated once at start-up: the key is removed from the stored manifest before
  the catalog loads. Without it such a profile would fail validation and be
  skipped. A manifest that stays invalid for another reason is left unchanged
  and logged as not migrated. Comments in a migrated manifest are lost and the
  profile revision goes up by one.

[Unreleased]: https://github.com/kamilrybacki/splicedock/compare/v4.0.3...HEAD
[4.0.3]: https://github.com/kamilrybacki/splicedock/compare/v4.0.2...v4.0.3
[4.0.2]: https://github.com/kamilrybacki/splicedock/compare/v1.0.1...v4.0.2
[1.0.1]: https://github.com/kamilrybacki/splicedock/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/kamilrybacki/splicedock/releases/tag/v1.0.0
