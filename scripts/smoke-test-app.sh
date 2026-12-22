#!/usr/bin/env bash
#
# Check that a packaged DJAMP PRO app can start its own controller and carries
# the DJAMP Helper it installs.
#
#   scripts/smoke-test-app.sh <DJAMP PRO.dmg | DJAMP PRO.app> [expected-version]
#
# The app is copied out of the disk image (or away from where it was built)
# into a temporary directory and launched there with DJAMP_HOME pointing at an
# empty temporary directory, so it runs the way a fresh install does and never
# touches real DJAMP PRO data. The test passes when:
#
#   1. http://127.0.0.1:8765/health reports the expected version,
#   2. the process listening on that port is the controller inside the app
#      under test, started by that app,
#   3. the app contains a DJAMP Helper that can run on the same Macs, and the
#      controller names that copy as the one "Install Helper" would use, and
#   4. the controller shuts down once the app is gone.
#
# The helper is only inspected. It is never run or installed.
#
# The release workflow runs this before publishing. macOS only.

set -euo pipefail

PORT=8765
HEALTH_URL="http://127.0.0.1:${PORT}/health"
OPENAPI_URL="http://127.0.0.1:${PORT}/openapi.json"
HELPER_STATUS_URL="http://127.0.0.1:${PORT}/api/helper/status"
HELPER_SOCKET="/var/run/djamp-pro/helper.sock"
START_TIMEOUT_SECONDS="${DJAMP_SMOKE_START_TIMEOUT:-90}"
STOP_TIMEOUT_SECONDS="${DJAMP_SMOKE_STOP_TIMEOUT:-30}"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

if [[ "$(uname -s)" != "Darwin" ]]; then
  fail "this smoke test only runs on macOS"
fi
if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "usage: $0 <DJAMP PRO.dmg | DJAMP PRO.app> [expected-version]" >&2
  exit 2
fi

input="$1"
expected_version="${2:-}"
[[ -e "$input" ]] || fail "no such file: $input"

listener_pids() {
  lsof -nP -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true
}

if [[ -n "$(listener_pids)" ]]; then
  fail "port $PORT is already in use; quit DJAMP PRO (or whatever holds the port) and retry"
fi
# With the privileged helper running, a controller that shuts down asks it to
# release ports 80/443. Never do that to a machine as a side effect of a test.
if [[ -e "$HELPER_SOCKET" && "${DJAMP_SMOKE_ALLOW_HELPER:-}" != "1" ]]; then
  fail "the DJAMP Helper is running ($HELPER_SOCKET); refusing to run on this machine"
fi

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/djamp-smoke.XXXXXX")"
[[ -n "$work_dir" && -d "$work_dir" ]] || fail "could not create a temporary directory"
mount_point=""
app_pid=""
controller_pid=""

cleanup() {
  status=$?
  if [[ -n "$app_pid" ]] && kill -0 "$app_pid" 2>/dev/null; then
    kill -KILL "$app_pid" 2>/dev/null || true
  fi
  if [[ -n "$controller_pid" ]] && kill -0 "$controller_pid" 2>/dev/null; then
    kill -KILL "$controller_pid" 2>/dev/null || true
  fi
  if [[ -n "$mount_point" ]]; then
    hdiutil detach "$mount_point" -quiet -force 2>/dev/null || true
  fi
  if [[ $status -ne 0 && -f "$work_dir/app.log" ]]; then
    echo "--- app output ---" >&2
    cat "$work_dir/app.log" >&2 || true
  fi
  rm -rf -- "$work_dir"
  exit "$status"
}
trap cleanup EXIT

# Put the app where an installed copy would be: outside the build tree.
install_dir="$work_dir/Applications"
mkdir -p "$install_dir"
case "$input" in
  *.dmg)
    mount_point="$work_dir/dmg"
    mkdir -p "$mount_point"
    hdiutil attach "$input" -nobrowse -readonly -noautoopen -mountpoint "$mount_point" -quiet
    source_app="$(find "$mount_point" -maxdepth 1 -name '*.app' -print -quit)"
    [[ -n "$source_app" ]] || fail "no .app found in $input"
    ditto "$source_app" "$install_dir/$(basename "$source_app")"
    hdiutil detach "$mount_point" -quiet
    mount_point=""
    ;;
  *.app | *.app/)
    ditto "${input%/}" "$install_dir/$(basename "${input%/}")"
    ;;
  *)
    fail "expected a .dmg or .app, got: $input"
    ;;
esac

# The app reports its own location with symlinks resolved (the temporary
# directory is usually behind one), so compare against the resolved path.
install_dir="$(cd "$install_dir" && pwd -P)"
app="$(find "$install_dir" -maxdepth 1 -name '*.app' -print -quit)"
[[ -n "$app" ]] || fail "no .app was installed from $input"
info_plist="$app/Contents/Info.plist"
executable_name="$(plutil -extract CFBundleExecutable raw "$info_plist")"
bundle_version="$(plutil -extract CFBundleShortVersionString raw "$info_plist")"
app_binary="$app/Contents/MacOS/$executable_name"
bundled_controller="$app/Contents/Resources/controller/djamp-controller"
bundled_helper="$app/Contents/Resources/helper/djamp-priv-helper"

[[ -x "$app_binary" ]] || fail "app executable is missing or not executable: $app_binary"
[[ -n "$expected_version" ]] || expected_version="$bundle_version"
if [[ "$bundle_version" != "$expected_version" ]]; then
  fail "the app is version $bundle_version, expected $expected_version"
fi

echo "App under test: $app (version $bundle_version)"

# Users have no Rust toolchain, so "Install Helper" depends on this file.
[[ -f "$bundled_helper" && ! -L "$bundled_helper" ]] || fail "the app does not contain the DJAMP Helper: $bundled_helper"
[[ -x "$bundled_helper" ]] || fail "the DJAMP Helper in the app is not executable: $bundled_helper"
app_format="$(file -b "$app_binary")"
helper_format="$(file -b "$bundled_helper")"
if [[ "$helper_format" != "$app_format" ]]; then
  fail "the DJAMP Helper is '$helper_format', but the app is '$app_format'"
fi
# Apple Silicon refuses to run code whose signature is missing or broken.
codesign --verify --strict "$bundled_helper" || fail "the DJAMP Helper in the app has no valid code signature"
echo "DJAMP Helper: $helper_format, sha256 $(shasum -a 256 "$bundled_helper" | cut -d' ' -f1)"

djamp_home="$work_dir/home"
mkdir -p "$djamp_home"

# DJAMP_SKIP_HOSTS / DJAMP_SKIP_PF keep the controller away from /etc/hosts and
# the packet filter. DJAMP_CADDY_BIN points at a program the controller refuses
# to run, so its shutdown cannot stop a Caddy that belongs to something else.
DJAMP_HOME="$djamp_home" \
  DJAMP_SKIP_HOSTS=1 \
  DJAMP_SKIP_PF=1 \
  DJAMP_CADDY_BIN=/usr/bin/true \
  "$app_binary" >"$work_dir/app.log" 2>&1 &
app_pid=$!
# Keep the shell from reporting the app as "Terminated" when the test stops it.
disown "$app_pid" 2>/dev/null || true

started_at=$SECONDS
health=""
while :; do
  health="$(curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null || true)"
  [[ -n "$health" ]] && break
  if ! kill -0 "$app_pid" 2>/dev/null; then
    fail "the app exited before its controller answered on port $PORT"
  fi
  if (( SECONDS - started_at >= START_TIMEOUT_SECONDS )); then
    fail "no controller answered on port $PORT within ${START_TIMEOUT_SECONDS}s"
  fi
  sleep 1
done
echo "Controller answered after $((SECONDS - started_at))s: $health"

reported_version="$(printf '%s' "$health" | sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p')"
if [[ "$reported_version" != "$expected_version" ]]; then
  fail "/health reports version '$reported_version', expected '$expected_version'"
fi
case "$health" in
  *'"status":"healthy"'*) ;;
  *) fail "/health does not report a healthy controller: $health" ;;
esac

# The controller that answered must be the one inside this app, started by it,
# not something the build machine happened to have lying around.
listener="$(listener_pids)"
[[ "$listener" =~ ^[0-9]+$ ]] || fail "expected one listener on port $PORT, found: ${listener:-none}"
controller_path="$(ps -o comm= -p "$listener")"
controller_parent="$(ps -o ppid= -p "$listener" | tr -d ' ')"
if [[ "$controller_path" != "$bundled_controller" ]]; then
  fail "port $PORT is served by '$controller_path', not by the app's own '$bundled_controller'"
fi
# cleanup() kills this process, so set it only now that it is known to be ours.
controller_pid="$listener"
if [[ "$controller_parent" != "$app_pid" ]]; then
  fail "the controller (pid $controller_pid) was started by pid $controller_parent, not by the app (pid $app_pid)"
fi
echo "Listener on port $PORT: pid $controller_pid, $controller_path"

# The desktop app only uses a controller that serves these routes.
openapi="$(curl -fsS --max-time 10 "$OPENAPI_URL")"
for route in '/api/databases/{project_id}/admin-url' '/api/databases/{project_id}/admin'; do
  case "$openapi" in
    *"\"$route\""*) ;;
    *) fail "the controller does not serve $route" ;;
  esac
done

# The controller has to find the helper from where it runs, so ask it.
helper_status="$(curl -fsS --max-time 10 "$HELPER_STATUS_URL")"
reported_helper="$(printf '%s' "$helper_status" | plutil -extract bundledHelperPath raw -o - - 2>/dev/null)" \
  || fail "the controller does not know of a helper to install: $helper_status"
if [[ "$reported_helper" != "$bundled_helper" ]]; then
  fail "the controller would install '$reported_helper', not the app's own '$bundled_helper'"
fi
echo "Install Helper would use: $reported_helper"

# Take the app away the hard way; the controller must notice and exit.
kill -TERM "$app_pid" 2>/dev/null || true
stopped_at=$SECONDS
while kill -0 "$controller_pid" 2>/dev/null || [[ -n "$(listener_pids)" ]]; do
  if (( SECONDS - stopped_at >= STOP_TIMEOUT_SECONDS )); then
    fail "the controller was still running ${STOP_TIMEOUT_SECONDS}s after the app was terminated"
  fi
  sleep 1
done
app_pid=""
controller_pid=""
echo "Controller exited $((SECONDS - stopped_at))s after the app was terminated; port $PORT is free"

echo "PASS: the packaged app starts its own controller, version $expected_version, and carries its helper"
