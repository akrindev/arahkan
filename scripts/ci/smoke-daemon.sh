#!/usr/bin/env bash
set -euo pipefail

BIN="${1:-target/arahkan-daemon}"
PORT="${2:-8787}"

if [[ ! "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( PORT > 65535 )); then
  echo "ERROR: smoke test port must be between 1 and 65535" >&2
  exit 1
fi

mkdir -p "$(dirname "$BIN")"
blood build --opt z arahkan.daemon.main -o "$BIN"

SMOKE_DIR=$(mktemp -d "${RUNNER_TEMP:-/tmp}/arahkan-smoke.XXXXXX")
CONFIG="${SMOKE_DIR}/arahkan.toml"
HEALTH_OUT="${SMOKE_DIR}/health.json"
export ARAHKAN_RUNTIME_PATH="${SMOKE_DIR}/runtime.json"
pid=""

stop_daemon() {
  local status=0
  kill -TERM "$pid" 2>/dev/null || true
  for _ in {1..25}; do
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.2
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL "$pid" 2>/dev/null || true
  fi
  wait "$pid" || status=$?
  pid=""
  return "$status"
}

cleanup() {
  if [ -n "$pid" ]; then stop_daemon || true; fi
  rm -f "$CONFIG" "$HEALTH_OUT" "$ARAHKAN_RUNTIME_PATH" "${SMOKE_DIR}/.runtime.json.lock"
  rmdir "$SMOKE_DIR"
}
trap cleanup EXIT

printf '[gateway]\nhost = "127.0.0.1"\nport = %s\n' "$PORT" > "$CONFIG"
ARAHKAN_WEB_ROOT="${ARAHKAN_WEB_ROOT:-$(pwd)/apps/web/web}" "$BIN" --config "$CONFIG" &
pid=$!

ready=0
for _ in $(seq 1 25); do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "ERROR: arahkan-daemon exited prematurely before serving /health" >&2
    exit 1
  fi
  if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/health" >"$HEALTH_OUT" 2>/dev/null; then
    ready=1
    break
  fi
  sleep 0.2
done

if [ "$ready" -ne 1 ]; then
  echo "ERROR: arahkan-daemon failed to answer /health on 127.0.0.1:${PORT}" >&2
  exit 1
fi

cat "$HEALTH_OUT"
echo ""
grep -q '"status":"ok"' "$HEALTH_OUT"
if [[ -n "${ARAHKAN_PREVIEW_VERSION:-}" ]]; then
  grep -Fq "\"version\":\"${ARAHKAN_PREVIEW_VERSION}\"" "$HEALTH_OUT"
  [[ "$("$BIN" --version)" == "arahkan-daemon ${ARAHKAN_PREVIEW_VERSION}" ]]
fi

head_code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -I "http://127.0.0.1:${PORT}/health")
if [ "$head_code" != "200" ]; then
  echo "ERROR: expected HTTP 200 on HEAD /health, got ${head_code}" >&2
  exit 1
fi

# Same-origin Dashboard on the Control Plane port (issue #32): the bundle
# index and ui.wgsl (explicit text/plain) serve without auth, while the
# inference listener keeps refusing the root.
CONTROL_PORT=$(python3 -c 'import json,os;print(json.load(open(os.environ["ARAHKAN_RUNTIME_PATH"]))["port"])')
INDEX_HEAD=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -I "http://127.0.0.1:${CONTROL_PORT}/")
if [ "$INDEX_HEAD" != "200" ]; then
  echo "ERROR: expected HTTP 200 on Control Plane HEAD /, got ${INDEX_HEAD}" >&2
  exit 1
fi
curl -fsS --max-time 5 "http://127.0.0.1:${CONTROL_PORT}/" | grep -q "Arahkan Dashboard"
curl -fsS --max-time 5 "http://127.0.0.1:${CONTROL_PORT}/dashboard-session.js" | grep -q "SessionCustody"
curl -fsS --max-time 5 "http://127.0.0.1:${CONTROL_PORT}/favicon.png" | cmp - apps/web/web/favicon.png
WGSL_TYPE=$(curl -sS --max-time 5 -o /dev/null -w '%{content_type}' "http://127.0.0.1:${CONTROL_PORT}/ui.wgsl")
if [[ "$WGSL_TYPE" != text/plain* ]]; then
  echo "ERROR: expected text/plain for /ui.wgsl, got ${WGSL_TYPE}" >&2
  exit 1
fi
if [ -f apps/web/web/surface.wasm ]; then
  WASM_TYPE=$(curl -sS --max-time 5 -o /dev/null -w '%{content_type}' "http://127.0.0.1:${CONTROL_PORT}/surface.wasm")
  if [[ "$WASM_TYPE" != application/wasm* ]]; then
    echo "ERROR: expected application/wasm for /surface.wasm, got ${WASM_TYPE}" >&2
    exit 1
  fi
fi
ROOT_CODE=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/")
if [ "$ROOT_CODE" != "404" ]; then
  echo "ERROR: expected HTTP 404 on inference GET /, got ${ROOT_CODE}" >&2
  exit 1
fi

stop_daemon
[[ ! -e "$ARAHKAN_RUNTIME_PATH" ]]
