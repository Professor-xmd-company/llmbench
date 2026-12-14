#!/usr/bin/env bash
# Health/status one-liner
set -uo pipefail
GATEWAY_PORT="${GATEWAY_PORT:-8711}"
DASH_PORT="${DASH_PORT:-8788}"
echo "== gateway =="
curl -sf --max-time 3 "http://127.0.0.1:$GATEWAY_PORT/health" && echo || echo "DOWN"
echo "== dashboard =="
curl -sf --max-time 3 "http://127.0.0.1:$DASH_PORT/api/health" | head -c 400 && echo || echo "DOWN"
echo "== decision db =="
DBPY="/home/user/.venvs/lumibot/bin/python"
command -v python3 >/dev/null 2>&1 && DBPY="$(command -v python3)"
"$DBPY" - <<'PY'
import sqlite3, os
p = "/home/user/llmbench/data/db/decisions.db"
if not os.path.exists(p):
    print("no db yet")
else:
    c = sqlite3.connect(p)
    print("rows:", c.execute("select count(*) from decisions").fetchone()[0],
          "| by status:", dict(c.execute(
              "select status, count(*) from decisions group by status").fetchall()))
PY
