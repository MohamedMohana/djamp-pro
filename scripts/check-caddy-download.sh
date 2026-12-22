#!/usr/bin/env bash
#
# Check that DJAMP PRO can get Caddy, its web proxy, on a Mac that does not have it.
#
#   scripts/check-caddy-download.sh [controller]
#
# Starts the frozen controller (by default the one scripts/build-controller.sh made) as on
# a new Mac: with an empty data directory, and without the certificates of the Python it was
# built with. Then it adds a project and starts the proxy. The check passes when the
# controller has downloaded Caddy (about 17 MB), Caddy answers at the project's address, and
# only the controller can change Caddy's settings.
#
# The release workflow runs this before publishing. macOS only.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
controller="${1:-services/controller/dist/djamp-controller/djamp-controller}"
api="http://127.0.0.1:8765"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[[ "$(uname -s)" == "Darwin" ]] || fail "this check only runs on macOS"
[[ -x "$controller" ]] || fail "no controller at $controller; run scripts/build-controller.sh first"
# The controller, Caddy's own control port, and the two ports of the proxy. A controller
# that quits also stops the Caddy that it finds, which could be somebody else's.
for port in 8765 2019 8080 8443; do
  if lsof -nP -tiTCP:"$port" -sTCP:LISTEN >/dev/null; then
    fail "port $port is in use; quit DJAMP PRO (or whatever holds the port) and retry"
  fi
done
[[ ! -e /var/run/djamp-pro/helper.sock ]] || fail "the DJAMP Helper is running; refusing to run on this machine"

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/djamp-caddy-XXXXXX")"
[[ -n "$work_dir" && -d "$work_dir" ]] || fail "could not create a temporary directory"
controller_pid=""

cleanup() {
  status=$?
  if [[ -n "$controller_pid" ]]; then
    # On its way out the controller stops Caddy.
    kill -TERM "$controller_pid" 2>/dev/null || true
    for _ in {1..20}; do
      kill -0 "$controller_pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$controller_pid" 2>/dev/null || true
  fi
  if [[ $status -ne 0 && -f "$work_dir/controller.log" ]]; then
    echo "--- controller output ---" >&2
    cat "$work_dir/controller.log" >&2
  fi
  rm -rf -- "$work_dir"
  exit "$status"
}
trap cleanup EXIT

# The home directory is a new one as well, because projects have to be inside it.
mkdir "$work_dir/site"
env -i \
  HOME="$work_dir" \
  TMPDIR="$work_dir" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  DJAMP_HOME="$work_dir/data" \
  DJAMP_SKIP_HOSTS=1 \
  DJAMP_SKIP_PF=1 \
  SSL_CERT_FILE="$work_dir/missing" \
  SSL_CERT_DIR="$work_dir/missing" \
  "$controller" >"$work_dir/controller.log" 2>&1 &
controller_pid=$!
# Keep the shell from reporting the controller as "Terminated" at the end.
disown "$controller_pid"

started_at=$SECONDS
until curl -fsS --max-time 2 "$api/health" >/dev/null 2>&1; do
  kill -0 "$controller_pid" 2>/dev/null || fail "the controller exited before it answered"
  (( SECONDS - started_at < 90 )) || fail "the controller did not answer within 90s"
  sleep 1
done

curl -fsS --max-time 30 -H 'Content-Type: application/json' -o /dev/null \
  -d "{\"project\": {\"name\": \"check\", \"path\": \"$work_dir/site\", \"domain\": \"check.test\"}}" \
  "$api/api/projects"

started_at=$SECONDS
answer="$(curl -fsS --max-time 300 -X POST "$api/api/proxy/reload")"
caddy="$work_dir/data/bin/caddy"
[[ -x "$caddy" ]] || fail "the controller did not download Caddy: $answer"
case "$answer" in
  *'"success":true'*) ;;
  *) fail "Caddy was downloaded, but did not start: $answer" ;;
esac
echo "Downloaded and started Caddy $("$caddy" version | cut -d' ' -f1) in $((SECONDS - started_at))s"

# Nothing runs on the project's port, so Caddy says "502 Bad Gateway" in its place.
code="$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' \
  --cacert "$work_dir/data/certs/ca/djamp-pro-root-ca.crt" \
  --resolve check.test:8443:127.0.0.1 https://check.test:8443/)"
[[ "$code" == "502" ]] || fail "https://check.test:8443 answered with $code instead of 502"

# The running Caddy takes new settings from the controller, and from nobody else.
answer="$(curl -fsS --max-time 60 -X POST "$api/api/proxy/reload")"
case "$answer" in
  *'Caddy reloaded'*) ;;
  *) fail "the controller could not change the settings of the running Caddy: $answer" ;;
esac
code="$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' http://127.0.0.1:2019/config/)"
[[ "$code" == "403" ]] || fail "Caddy's control port answered with $code instead of 403"

echo "PASS: the controller downloads Caddy, and Caddy serves a project"
