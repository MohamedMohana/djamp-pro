#!/usr/bin/env bash
#
# Freeze the controller into services/controller/dist/djamp-controller so the
# desktop bundle can ship it and run without Python on the user's machine.
#
# `npm --prefix apps/desktop run tauri:build` runs this first; the bundler then
# copies the result into the app (bundle.macOS.files in tauri.conf.json).
#
# The build needs Python 3.10 or newer. It picks the first suitable `python3`
# on PATH; set DJAMP_BUILD_PYTHON to choose one explicitly.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
controller_dir="$repo_root/services/controller"
build_dir="$controller_dir/build"
dist_dir="$controller_dir/dist"

is_supported_python() {
  "$1" -c 'import sys; raise SystemExit(sys.version_info < (3, 10))' >/dev/null 2>&1
}

python_bin="${DJAMP_BUILD_PYTHON:-}"
if [[ -n "$python_bin" ]]; then
  if ! is_supported_python "$python_bin"; then
    echo "error: DJAMP_BUILD_PYTHON ($python_bin) is not a working Python 3.10+ interpreter" >&2
    exit 1
  fi
else
  for candidate in python3 python3.11 python3.12 python3.13 python3.14 python3.10; do
    if command -v "$candidate" >/dev/null 2>&1 && is_supported_python "$candidate"; then
      python_bin="$candidate"
      break
    fi
  done
  if [[ -z "$python_bin" ]]; then
    echo "error: freezing the controller needs Python 3.10+; none found on PATH." >&2
    echo "       Install one, or set DJAMP_BUILD_PYTHON to its path." >&2
    exit 1
  fi
fi

echo "Freezing the controller with $("$python_bin" --version 2>&1) ($python_bin)"

# Start clean so a file left over from an earlier build can never ship.
rm -rf -- "$build_dir" "$dist_dir"

"$python_bin" -m venv "$build_dir/venv"
venv_python="$build_dir/venv/bin/python"
"$venv_python" -m pip install --quiet --disable-pip-version-check \
  -r "$controller_dir/requirements-build.txt"

# Record exactly what went into this build.
echo "Frozen with:"
"$venv_python" -m pip freeze --disable-pip-version-check | sed 's/^/  /'

"$venv_python" -m PyInstaller \
  --noconfirm \
  --clean \
  --log-level WARN \
  --distpath "$dist_dir" \
  --workpath "$build_dir/pyinstaller" \
  "$controller_dir/djamp-controller.spec"

frozen="$dist_dir/djamp-controller/djamp-controller"
if [[ ! -x "$frozen" ]]; then
  echo "error: PyInstaller did not produce $frozen" >&2
  exit 1
fi

echo "Frozen controller: $dist_dir/djamp-controller ($(du -sh "$dist_dir/djamp-controller" | cut -f1))"
