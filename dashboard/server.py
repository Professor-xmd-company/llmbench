#!/usr/bin/env python3
"""Benchmark dashboard server (Phase 6) — stdlib only, zero dependencies.

Serves:
  /                    dashboard.html (auto-refreshing UI)
  /api/summary         leaderboard (per-bot stats from results + live fills)
  /api/equity          equity curves (data/results/*_equity.csv)
  /api/market          live gateway state (or last recorded prices)
  /api/health          gateway + DB + process health
  /api/decisions       recent LLM decision log (data/db/decisions.db)
  /api/export/<name>   CSV downloads: equity | decisions | prices | fills

Auto-refresh: the page polls these endpoints every 5 s (client-side).
"""

from __future__ import annotations

import csv
import io
import json
import os
import sqlite3
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESULTS = os.path.join(ROOT, "data", "results")
DB_PATH = os.path.join(ROOT, "data", "db", "decisions.db")
GATEWAY_URL = os.environ.get("LLMBENCH_GATEWAY", "http://127.0.0.1:8711")
PORT = int(os.environ.get("LLMBENCH_DASH_PORT", "8788"))
NY = ZoneInfo("America/New_York")


def _http_json(url: str, timeout: float = 3.0) -> Optional[Dict[str, Any]]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except Exception:
        return None


def _gateway() -> Dict[str, Any]:
    state = _http_json(f"{GATEWAY_URL}/state?tape_limit=50")
    health = _http_json(f"{GATEWAY_URL}/health")
    if not state:
        return {"connected": False, "health": health}
    ns = state.get("time_ns")
    label = ""
    if ns:
        naive = datetime.fromtimestamp(int(ns) / 1e9,
                                       tz=timezone.utc).replace(tzinfo=None)
        label = naive.replace(tzinfo=NY).isoformat()
    return {
        "connected": True,
        "health": health,
        "time_ns": ns,
        "time_label": label,
        "day_index": state.get("day_index"),
        "market": state.get("market"),
        "session": state.get("session"),
        "accounts": state.get("accounts"),
        "fills_total": state.get("fills_total"),
        "bars": (state.get("bars") or [])[-80:],
    }


def _csv_file(name: str) -> Optional[List[Dict[str, Any]]]:
    p = os.path.join(RESULTS, f"{name}.csv")
    if not os.path.exists(p):
        return None
    with open(p, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _results_json(mode: str) -> Optional[Dict[str, Any]]:
    p = os.path.join(RESULTS, f"{mode}_results.json")
    if not os.path.exists(p):
        return None
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _leaderboard() -> Dict[str, Any]:
    rows: Dict[str, Any] = {}
    for mode in ("shared", "isolated"):
        res = _results_json(mode)
        if not res:
            continue
        for bot, info in (res.get("per_bot") or {}).items():
            final = info.get("final") or {}
            entry = {
                "mode": mode,
                "type": info.get("type"),
                "fills": info.get("fills"),
                "buy_fills": info.get("buy_fills"),
                "sell_fills": info.get("sell_fills"),
                "cash": final.get("cash"),
                "position_qty": final.get("position_qty"),
                "equity": final.get("equity"),
                "start_equity": res.get("config", {}).get(
                    "starting_cash_usd"),
            }
            # merge: keep earlier (shared) metadata, prefer newer values
            prev = rows.get(bot) or {}
            merged = dict(prev)
            for k, v in entry.items():
                if v is not None:
                    merged[k] = v
                elif k not in merged:
                    merged[k] = v
            rows[bot] = merged
    # live overlay if gateway is up
    gw = _gateway()
    if gw.get("connected") and gw.get("accounts"):
        for name, acc in gw["accounts"].items():
            r = rows.setdefault(name, {"mode": "live"})
            r["live_cash"] = acc.get("cash_usd")
            r["live_positions"] = acc.get("positions")
    # rank by equity (live_cash+pos if available else equity)
    def key(item):
        r = item[1]
        eq = r.get("equity")
        if eq is None and r.get("live_cash") is not None:
            eq = r["live_cash"]
        return -(eq if eq is not None else 0)
    ranked = sorted(rows.items(), key=key)
    return {"updated_at": datetime.now(timezone.utc).isoformat(),
            "leaderboard": [{"bot": k, **v} for k, v in ranked]}


def _decisions(limit: int = 50) -> Dict[str, Any]:
    if not os.path.exists(DB_PATH):
        return {"rows": [], "summary": {"total": 0}}
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        cur = conn.execute(
            "SELECT id, wall_ts, bot, iteration, attempt, provider, model, "
            "status, action, quantity, confidence, reasoning, error, "
            "latency_ms, risk_note FROM decisions ORDER BY id DESC LIMIT ?",
            (limit,))
        rows = [dict(r) for r in cur.fetchall()]
        cur = conn.execute(
            "SELECT status, COUNT(*) c FROM decisions GROUP BY status")
        by_status = {r["status"]: r["c"] for r in cur.fetchall()}
        cur = conn.execute("SELECT COUNT(*) c FROM decisions")
        total = cur.fetchone()["c"]
    finally:
        conn.close()
    for r in rows:
        r["wall"] = datetime.fromtimestamp(r["wall_ts"], tz=timezone.utc)\
            .astimezone(NY).isoformat() if r.get("wall_ts") else ""
    return {"rows": rows, "summary": {"total": total, "by_status": by_status}}


def _fills(limit: int = 100) -> List[Dict[str, Any]]:
    gw = _http_json(f"{GATEWAY_URL}/fills?since=0")
    if not gw:
        return []
    return list(reversed(gw.get("fills", [])[-limit:]))


def _health() -> Dict[str, Any]:
    gw = _http_json(f"{GATEWAY_URL}/health")
    procs = []
    try:
        out = subprocess.run(["ps", "ax", "-o", "pid=,command="],
                             capture_output=True, text=True, timeout=5)
        for line in out.stdout.splitlines():
            if "run_gateway" in line or "dashboard/server.py" in line:
                procs.append(line.strip()[:160])
    except Exception:
        pass
    db_ok = os.path.exists(DB_PATH)
    db_rows = 0
    if db_ok:
        try:
            c = sqlite3.connect(DB_PATH)
            db_rows = c.execute("SELECT COUNT(*) FROM decisions").fetchone()[0]
            c.close()
        except Exception:
            pass
    return {
        "gateway": {"url": GATEWAY_URL, "ok": bool(gw and gw.get("ok")),
                    "detail": gw},
        "dashboard": {"ok": True, "port": PORT},
        "decision_db": {"ok": db_ok, "rows": db_rows,
                        "path": DB_PATH},
        "processes": procs,
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }


def _to_csv(rows: List[Dict[str, Any]]) -> str:
    if not rows:
        return ""
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:  # quiet
        pass

    def _send(self, code: int, body: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj: Any) -> None:
        self._send(200, json.dumps(obj, default=str).encode(), "application/json")

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            if path in ("/", "/index.html"):
                p = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                 "dashboard.html")
                with open(p, "rb") as f:
                    return self._send(200, f.read(), "text/html; charset=utf-8")
            if path == "/api/summary":
                return self._json(_leaderboard())
            if path == "/api/equity":
                return self._json({"equity": _csv_file("shared_equity") or [],
                                   "prices": _csv_file("shared_prices") or [],
                                   "iso_equity": _csv_file("isolated_equity") or []})
            if path == "/api/market":
                gw = _gateway()
                if not gw.get("connected"):
                    gw["prices"] = _csv_file("shared_prices") or []
                return self._json(gw)
            if path == "/api/health":
                return self._json(_health())
            if path == "/api/decisions":
                return self._json(_decisions())
            if path == "/api/fills":
                return self._json({"fills": _fills(50)})
            if path.startswith("/api/export/"):
                name = path.rsplit("/", 1)[-1]
                table = {"equity": _csv_file("shared_equity"),
                         "prices": _csv_file("shared_prices"),
                         "decisions": (_decisions(100000).get("rows")),
                         "fills": _fills(10000)}.get(name)
                if table is None:
                    return self._send(404, b'{"error":"no data"}',
                                      "application/json")
                return self._send(200, _to_csv(table).encode(),
                                  "text/csv; charset=utf-8")
            self._send(404, b'{"error":"not found"}', "application/json")
        except Exception as e:  # noqa: BLE001
            self._send(500, json.dumps({"error": str(e)}).encode(),
                       "application/json")


def main() -> int:
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"dashboard listening on 0.0.0.0:{PORT} "
          f"(gateway={GATEWAY_URL})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
