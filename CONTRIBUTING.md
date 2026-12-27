# Contributing

Thanks for your interest in splicedock.

## Pull requests

Development happens here: fork the repository, branch from `main` and open a
pull request against `main`. Pull requests are reviewed and merged here.

- For anything larger than a small fix, open an issue first so we can agree on
  the approach.
- Run the same checks as CI: `npx tsc --noEmit`, `npm run typecheck:tests`,
  `npm run lint`, `npm run lint:layers`, `npm run css:check`,
  `npm run test:coverage` (80% thresholds), `npm run test:e2e`, and
  `npm run docs:build && npm run docs:check`. CI also runs the PostgreSQL tests;
  set `SPLICEDOCK_TEST_PG_DSN` to run them. If you change the Dockerfile or the
  package contents, also run `IMG=<local tag> scripts/smoke/run-image.sh` and
  `scripts/smoke/run-npm.sh`, which CI runs too (both need Docker).
- Only if you change something in `hooks/`, you need Rust: [`hooks/README.md`](hooks/README.md) has the
  checks. `hooks/hooks.wasm` has to be built again and committed.
- Keep each pull request focused on one change, and add tests for new behaviour.
- By contributing, you agree that your work is licensed under the [MIT License](LICENSE).

## Releases and images

CI builds the container image on every push to `main` and publishes
`ghcr.io/kamilrybacki/splicedock:latest` and `:<commit sha>`. To release, merge a
pull request that raises `version` in `package.json`. When the tests on `main` pass
and that version has no tag yet, CI creates the tag `vX.Y.Z`. The tag also
publishes `ghcr.io/kamilrybacki/splicedock:vX.Y.Z` with an SBOM and build
provenance. Images are built for `linux/amd64` and `linux/arm64`. Pin a tag or a digest in production rather than `:latest`.

The same tag publishes the `splicedock` npm package with provenance through npm
trusted publishing (the `npm` job in `.github/workflows/ci.yml`, GitHub
environment `npm`), then creates a GitHub release with generated notes. If the
tag does not match `version` in `package.json`, the test job fails and nothing
is published. Trusted publishing can only be set up for a package that already
exists, so the first version was published by hand; the `npm` job skips any
version that is already on the registry.

The user guide is built from `docs/web/` and deployed to GitHub Pages
(`https://docs.splicedock.dev/`) by `.github/workflows/pages.yml`
on every push to `main` that changes it.

Record user-visible changes in [CHANGELOG.md](CHANGELOG.md) in the pull request that
raises the version, because merging it starts the release.

## Security issues

Do not open public issues for vulnerabilities. Follow [SECURITY.md](SECURITY.md)
and use GitHub's private vulnerability reporting.
