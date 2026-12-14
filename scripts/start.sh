#!/usr/bin/env bash
# Start ABIDES gateway + dashboard (native run; docker compose is provided
# for environments that have Docker).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ABIDES_PY="${ABIDES_PY:-/home/user/.venvs/abides/bin/python}"
LUMI_PY="${LUMI_PY:-/home/user/.venvs/lumibot/bin/python}"
PORT="${GATEWAY_PORT:-8711}"
DASH_PORT="${DASH_PORT:-8788}"
mkdir -p "$ROOT/data/logs"

if curl -sf --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  echo "gateway already up on :$PORT"
else
  nohup "$ABIDES_PY" -u "$ROOT/abides_side/run_gateway.py" --port "$PORT" \
    >"$ROOT/data/logs/gateway.out" 2>&1 &
  echo $! > "$ROOT/data/logs/gateway.pid"
  echo "gateway starting (pid $(cat "$ROOT/data/logs/gateway.pid")) → :$PORT"
fi

if curl -sf --max-time 2 "http://127.0.0.1:$DASH_PORT/api/health" >/dev/null 2>&1; then
  echo "dashboard already up on :$DASH_PORT"
else
  nohup "$LUMI_PY" -u "$ROOT/dashboard/server.py" \
    >"$ROOT/data/logs/dashboard.out" 2>&1 &
  echo $! > "$ROOT/data/logs/dashboard.pid"
  echo "dashboard starting (pid $(cat "$ROOT/data/logs/dashboard.pid")) → :$DASH_PORT"
fi

for i in $(seq 1 40); do
  if curl -sf --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "gateway healthy: http://127.0.0.1:$PORT/health"
    break
  fi
  sleep 0.5
done
echo "dashboard: http://127.0.0.1:$DASH_PORT/"
