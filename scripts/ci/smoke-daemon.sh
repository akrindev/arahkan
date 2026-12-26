#!/usr/bin/env bash
set -euo pipefail

BIN="${1:-target/arahkan-daemon}"
PORT="${2:-8787}"
OUT_DIR="${RUNNER_TEMP:-/tmp}"
HEALTH_OUT="${OUT_DIR}/arahkan-health-$$.json"

mkdir -p "$(dirname "$BIN")"
blood build arahkan.daemon.main -o "$BIN"

"$BIN" &
pid=$!
cleanup() {
  kill -TERM "$pid" 2>/dev/null || true
  rm -f "$HEALTH_OUT"
}
trap cleanup EXIT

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

head_code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -I "http://127.0.0.1:${PORT}/health")
if [ "$head_code" != "200" ]; then
  echo "ERROR: expected HTTP 200 on HEAD /health, got ${head_code}" >&2
  exit 1
fi

kill -TERM "$pid"
wait "$pid"
