#!/usr/bin/env bash
# Stop gateway + dashboard started by scripts/start.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for name in gateway dashboard; do
  pidfile="$ROOT/data/logs/$name.pid"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      sleep 0.5
      kill -9 "$pid" 2>/dev/null || true
      echo "stopped $name (pid $pid)"
    else
      echo "$name not running (stale pidfile)"
    fi
    rm -f "$pidfile"
  fi
done
# fallback: catch anything the pidfiles missed (bracket trick avoids self-kill)
pkill -f "[r]un_gateway.py" 2>/dev/null && echo "killed stray gateway" || true
pkill -f "[d]ashboard/server.py" 2>/dev/null && echo "killed stray dashboard" || true
echo "done"
