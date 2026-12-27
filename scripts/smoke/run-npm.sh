#!/usr/bin/env bash
# Smoke-test the npm package the way a bare-metal user installs it.
#
#   scripts/smoke/run-npm.sh            # packs the checkout (runs the build)
#   TARBALL=splicedock-1.0.0.tgz scripts/smoke/run-npm.sh
#
# Installs the tarball globally in a fresh node:22-slim container, starts
# `splicedock` with the Quickstart config shipped in the package, then runs
# docs/web/examples/first-call.mjs and client.mjs against it. The container needs
# registry access to install the package's dependencies.
set -euo pipefail

NODE_IMG="${NODE_IMG:-node:22-slim}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ -n "${TARBALL:-}" ]; then
  cp "$TARBALL" "$work/splicedock.tgz"
else
  (cd "$repo" && npm pack --silent --pack-destination "$work" >/dev/null)
  mv "$work"/splicedock-*.tgz "$work/splicedock.tgz"
fi
cp "$here/client.mjs" "$work/client.mjs"
chmod a+rx "$work"
chmod a+r "$work/splicedock.tgz" "$work/client.mjs"
admin_token="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"

# Docker Hub intermittently answers 5xx on the token or manifest request, which
# fails `docker run` with exit 125 before any test runs. Pull up front and retry
# with a growing delay; skip the pull when the image is already local.
pull_image() {
  local attempt delay=5 max="${PULL_ATTEMPTS:-5}"
  docker image inspect "$NODE_IMG" >/dev/null 2>&1 && return 0
  for attempt in $(seq 1 "$max"); do
    docker pull --quiet "$NODE_IMG" >/dev/null && return 0
    echo "docker pull $NODE_IMG failed (attempt $attempt/$max)" >&2
    [ "$attempt" -lt "$max" ] && sleep "$delay" && delay=$((delay * 2))
  done
  echo "could not pull $NODE_IMG after $max attempts" >&2
  return 1
}
pull_image

docker run --rm --user node -v "$work:/smoke:ro" -e SPLICEDOCK_ADMIN_TOKEN="$admin_token" "$NODE_IMG" bash -euo pipefail -c '
  export NPM_CONFIG_PREFIX="$HOME/.local"
  export PATH="$NPM_CONFIG_PREFIX/bin:$PATH"
  npm install -g --no-fund --no-audit /smoke/splicedock.tgz >/tmp/install.log 2>&1 || { cat /tmp/install.log >&2; exit 1; }
  pkg="$(npm root -g)/splicedock"
  echo "PASS installed splicedock $(node -p "require(\"$pkg/package.json\").version")"
  data="$(mktemp -d)"
  export SPLICEDOCK_CONFIG="$data/splicedock.yaml" SPLICEDOCK_DB_PATH="$data/splicedock.db" SPLICEDOCK_BIN="$data/bin"
  node - "$pkg" <<\NODE
const { readFileSync, writeFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const pkg = process.argv[2];
const { load, dump } = createRequire(pkg + "/package.json")("js-yaml");
const config = load(readFileSync(pkg + "/docs/web/examples/quickstart.yaml", "utf8"));
config.server.cli_whitelist.push("smoke-probe");
config.profiles.demo.tools.push("smoke_probe__*");
config.tools.push({
  type: "cli_passthrough",
  name: "smoke_probe",
  description: "Check a locally installed executable",
  command: "smoke-probe",
  install: {
    required: true,
    script: [
      "head -c 1048576 /dev/zero",
      "printf \"#!/bin/sh\\\\necho smoke-probe-ok\\\\n\" > \"$SPLICEDOCK_BIN/smoke-probe\"",
      "chmod +x \"$SPLICEDOCK_BIN/smoke-probe\"",
    ].join("\n"),
  },
});
writeFileSync(process.env.SPLICEDOCK_CONFIG, dump(config));
NODE
  splicedock >"$data/gateway.log" 2>&1 &
  gateway=$!
  trap "kill $gateway 2>/dev/null || true" EXIT
  cp /smoke/client.mjs "$pkg/smoke-client.mjs"
  node "$pkg/docs/web/examples/first-call.mjs" || { cat "$data/gateway.log" >&2; exit 1; }
  echo "PASS first-call.mjs"
  SD_CHECK_INSTALLER=1 node "$pkg/smoke-client.mjs" || { cat "$data/gateway.log" >&2; exit 1; }
  if grep "\"level\":\"error\"" "$data/gateway.log" >&2; then echo "gateway logged errors" >&2; exit 1; fi
  usage="$(splicedock db 2>&1 || true)"
  case "$usage" in *migrate-sqlite-to-pg*) ;; *) echo "splicedock db usage is missing migrate-sqlite-to-pg: $usage" >&2; exit 1 ;; esac
  echo "PASS splicedock db usage"
  # The gateway above still holds the usual ports, so the demo has to find others.
  splicedock demo >"$data/demo.log" 2>&1 &
  demo=$!
  for _ in $(seq 150); do grep -q "waits for you" "$data/demo.log" && break; sleep 0.2; done
  grep -q "waits for you" "$data/demo.log" || { cat "$data/demo.log" >&2; exit 1; }
  kill "$demo"
  wait "$demo" || { echo "the demo did not stop cleanly" >&2; exit 1; }
  echo "PASS splicedock demo"
'
echo "NPM SMOKE PASS"
