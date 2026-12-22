#!/usr/bin/env bash
#
# Build the privileged helper into services/priv-helper/dist/djamp-priv-helper so
# the desktop bundle can ship it and "Install Helper" works without a Rust
# toolchain on the user's machine.
#
# `npm --prefix apps/desktop run tauri:build` runs this first; the bundler then
# copies the result into the app (bundle.macOS.files in tauri.conf.json).

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
helper_dir="$repo_root/services/priv-helper"
target_dir="$helper_dir/target"
dist_dir="$helper_dir/dist"

# Start clean so a file left over from an earlier build can never ship.
rm -rf -- "$dist_dir"

# Name the target directory: CARGO_TARGET_DIR or a cargo config could move it,
# and the copy below would then pick up an old build.
cargo build --release --manifest-path "$helper_dir/Cargo.toml" --target-dir "$target_dir"

# Record exactly what went into this build. The result runs as root.
echo "Helper built with $(rustc --version) from:"
cargo tree --manifest-path "$helper_dir/Cargo.toml" --prefix none --no-dedupe \
  | sort -u | sed 's/^/  /'

mkdir -p "$dist_dir"
install -m 755 "$target_dir/release/djamp-priv-helper" "$dist_dir/djamp-priv-helper"

echo "Helper: $dist_dir/djamp-priv-helper"
echo "  sha256 $(shasum -a 256 "$dist_dir/djamp-priv-helper" | cut -d' ' -f1)"
