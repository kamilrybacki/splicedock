#!/bin/sh
# Compiles hooks.wasm. The same source gives the same bytes on every machine, so CI builds it again and compares:
#   hooks/build.sh          writes hooks/hooks.wasm
#   hooks/build.sh --check  only compares
# Needs Rust with its source code: rustup toolchain install 1.100.1 --component rust-src
set -eu

# Another version makes other bytes. CI reads this line.
RUST=1.100.1

cd "$(dirname "$0")"
here="$PWD"
rustc --version | grep -q "^rustc $RUST " || { echo "hooks.wasm is built with Rust $RUST. Try RUSTUP_TOOLCHAIN=$RUST" >&2; exit 1; }

# Folders end up in the file, so it is always built in the same one.
place=/tmp/splicedock-hooks
mkdir -p "$place"
rm -rf "$place/source"
mkdir "$place/source"
cp -R Cargo.toml Cargo.lock build.rs src .nemalite nemalite.lock "$place/source"
cd "$place/source"

# The standard library is compiled as well, for a small module without messages. Cargo only allows that on a stable
# compiler if it is told that we mean it.
export CARGO_HOME="$place/cargo" CARGO_TARGET_DIR="$place/target" RUSTC_BOOTSTRAP=1
# Every engine since 2021 can multiply several numbers at once.
export RUSTFLAGS="-Zlocation-detail=none -Zfmt-debug=none -Ctarget-feature=+simd128"
cargo build --quiet --locked --release --lib --target wasm32-unknown-unknown -Zbuild-std=std,panic_abort
built="$place/target/wasm32-unknown-unknown/release/hooks.wasm"

if [ "${1:-}" = --check ]; then
  cmp "$built" "$here/hooks.wasm" || { echo "hooks.wasm doesn't match its source. Run hooks/build.sh and commit the file." >&2; exit 1; }
  echo "hooks.wasm matches its source"
else
  cp "$built" "$here/hooks.wasm"
  wc -c "$here/hooks.wasm"
fi
