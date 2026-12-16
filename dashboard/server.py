#!/usr/bin/env python3
"""Benchmark dashboard server (Phase 6) — stdlib only, zero dependencies.

Serves the Crimson Trading Terminal frontend (index.html + /assets/*) and:

  /api/summary         leaderboard (per-bot stats from results + live fills)
  /api/equity          equity curves (data/results/*_equity.csv)
  /api/market          live gateway state (or last recorded prices)
  /api/health          gateway + DB + process health
  /api/decisions       decision log (filters: limit/bot/status/action/offset)
  /api/fills           live gateway fills (newest first)
  /api/export/<name>   CSV: equity | prices | decisions | fills | leaderboard
  /api/models          masked LLM registry listing      (GET)
  /api/models          enable/disable a registry entry  (POST, real yaml edit)
  /api/sim             simulator status                 (GET)
  /api/sim             start/pause the auto-advance runner (POST, real /advance)
  /api/agent-events    spider event journal (filters: after/limit/run/agent)
  /api/agent-events/stream  SSE push of journal events (spec §13 transport)
  /api/agents/state    per-agent latest event + engine heartbeat
  /api/kill-switch     halt/resume engine trading (+optional cancel_all) (POST)
  /api/settings        masked configuration (never secret values) (GET)
  /api/alerts          alerts computed from real data   (GET)

Auto-refresh: the page polls these endpoints (client-side).
"""

from __future__ import annotations

import csv
import io
import json
import mimetypes
import os
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from llm_side.agent_events import journal as _agent_journal  # noqa: E402
DASH_DIR = os.path.dirname(os.path.abspath(__file__))
ASSETS_DIR = os.path.join(DASH_DIR, "assets")
RESULTS = os.path.join(ROOT, "data", "results")
DB_PATH = os.path.join(ROOT, "data", "db", "decisions.db")
GATEWAY_URL = os.environ.get("LLMBENCH_GATEWAY", "http://127.0.0.1:8711")
# VIEW-ONLY: the dashboard is a showcase.  Humans may navigate/view/export, but
# every mutating endpoint (orders, cancels, accounts, kill switch, sim clock,
# model toggles) is refused so nothing can disturb the running agents.
# Set LLMBENCH_READONLY=0 only for maintenance.
READ_ONLY = os.environ.get("LLMBENCH_READONLY", "1").strip().lower() not in ("0", "false", "no", "off")
MUTATING = ("/api/models", "/api/market-advance", "/api/sim", "/api/order",
            "/api/cancel", "/api/account", "/api/kill-switch")
PORT = int(os.environ.get("PORT") or os.environ.get("LLMBENCH_DASH_PORT", "8788"))
NY = ZoneInfo("America/New_York")

_SAFE_EXT = {".html", ".js", ".css", ".svg", ".png", ".jpg", ".webp",
             ".json", ".ico", ".map", ".woff2"}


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
        mkt = gw.get("market") or {}
        mid = float(mkt.get("mid_cents") or 0)
        sym = mkt.get("symbol")
        for name, acc in gw["accounts"].items():
            r = rows.setdefault(name, {"mode": "live"})
            cash = acc.get("cash_usd")
            if cash is None:
                cash = (acc.get("cash_cents") or 0) / 100.0
            pos = acc.get("positions") or {}
            pos_val = sum((pos.get(s) or 0) * (mid if s == sym else 0) / 100.0
                          for s in pos)
            r.setdefault("type", "live account")
            r.setdefault("fills", 0)
            r["cash"] = cash
            if r.get("equity") is None:
                r["equity"] = cash + pos_val
            if r.get("start_equity") is None:
                r["start_equity"] = (acc.get("starting_cash_cents") or 0) / 100.0
            r["live_cash"] = cash
            r["live_positions"] = pos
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


def _decisions(limit: int = 50, bot: str = "", status: str = "",
               action: str = "", provider: str = "", offset: int = 0,
               iteration: str = "", row_id: str = "") -> Dict[str, Any]:
    """Decision log with additive filters.

    bot/status/action/provider accept a single value or a comma-separated
    list (IN).  ``iteration`` and ``row_id`` narrow to one decision so the
    UI can deep-link a specific record.
    """
    if not os.path.exists(DB_PATH):
        return {"rows": [], "summary": {"total": 0}}
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        where, args = [], []

        def _in(col: str, raw: str) -> None:
            vals = [v for v in (raw or "").split(",") if v]
            if not vals:
                return
            if len(vals) == 1:
                where.append(f"{col} = ?")
                args.append(vals[0])
            else:
                where.append(f"{col} IN ({','.join('?' * len(vals))})")
                args.extend(vals)

        _in("bot", bot)
        _in("status", status)
        _in("action", action)
        _in("provider", provider)
        if iteration:
            try:
                where.append("iteration = ?")
                args.append(int(iteration))
            except ValueError:
                pass
        if row_id:
            try:
                where.append("id = ?")
                args.append(int(row_id))
            except ValueError:
                pass
        wsql = (" WHERE " + " AND ".join(where)) if where else ""
        cur = conn.execute(
            "SELECT id, wall_ts, sim_time_ns, bot, iteration, attempt, "
            "provider, model, status, action, quantity, confidence, "
            "reasoning, error, latency_ms, risk_note FROM decisions" + wsql +
            " ORDER BY id DESC LIMIT ? OFFSET ?",
            (*args, int(limit), int(offset)))
        rows = [dict(r) for r in cur.fetchall()]
        cur = conn.execute(
            "SELECT status, COUNT(*) c FROM decisions" + wsql +
            " GROUP BY status", args)
        by_status = {r["status"]: r["c"] for r in cur.fetchall()}
        cur = conn.execute("SELECT COUNT(*) c FROM decisions" + wsql, args)
        total = cur.fetchone()["c"]
        cur = conn.execute(
            "SELECT DISTINCT bot FROM decisions ORDER BY bot")
        bots = [r["bot"] for r in cur.fetchall()]
        cur = conn.execute(
            "SELECT DISTINCT action FROM decisions WHERE action IS NOT NULL"
            " ORDER BY action")
        actions = [r["action"] for r in cur.fetchall()]
        cur = conn.execute(
            "SELECT DISTINCT provider FROM decisions"
            " WHERE provider IS NOT NULL ORDER BY provider")
        providers = [r["provider"] for r in cur.fetchall()]
    finally:
        conn.close()
    for r in rows:
        r["wall"] = datetime.fromtimestamp(r["wall_ts"], tz=timezone.utc).astimezone(NY).isoformat() if r.get("wall_ts") else ""
    return {"rows": rows,
            "summary": {"total": total, "by_status": by_status,
                        "bots": bots, "actions": actions,
                        "providers": providers}}


def _attach_decisions(items: List[Dict[str, Any]]) -> None:
    """Attach decision references to fills/orders (additive, best-effort).

    The gateway records ``decision_iteration`` on orders placed by the LLM
    strategy; the decision row lives in decisions.db keyed by (bot, iteration)
    where bot == account name for benchmark runs.  Nothing is inferred when
    the join misses — the field is simply left absent.
    """
    refs: Dict[tuple, Optional[Dict[str, Any]]] = {}
    for it in items:
        di = it.get("decision_iteration")
        if di is None or not it.get("account"):
            continue
        try:
            refs.setdefault((str(it["account"]), int(di)), None)
        except (TypeError, ValueError):
            continue
    if not refs or not os.path.exists(DB_PATH):
        return
    try:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        keys = list(refs)
        ors = " OR ".join("(bot = ? AND iteration = ?)" for _ in keys)
        flat: List[Any] = []
        for k in keys:
            flat.extend(k)
        for r in conn.execute(
                f"SELECT id, bot, iteration, sim_time_ns, wall_ts "
                f"FROM decisions WHERE {ors}", flat):
            refs[(r["bot"], r["iteration"])] = dict(r)
        conn.close()
    except Exception:  # noqa: BLE001 — attribution is optional
        return
    for it in items:
        di = it.get("decision_iteration")
        if di is None or not it.get("account"):
            continue
        try:
            rec = refs.get((str(it["account"]), int(di)))
        except (TypeError, ValueError):
            continue
        if not rec:
            continue
        it["decision_id"] = rec["id"]
        it["decision_bot"] = rec["bot"]
        if rec.get("sim_time_ns") and it.get("time_ns"):
            it["decision_delta_s"] = round(
                (int(it["time_ns"]) - int(rec["sim_time_ns"])) / 1e9, 3)


def _fills(limit: int = 100) -> List[Dict[str, Any]]:
    gw = _http_json(f"{GATEWAY_URL}/fills?since=0")
    if not gw:
        return []
    fills = list(reversed(gw.get("fills", [])[-limit:]))
    _attach_decisions(fills)
    return fills


# --------------------------------------------------- account snapshots
def _snap_db_path() -> str:
    """Per-gateway snapshot store: a test instance (fake gateway on another
    port) must never mix its synthetic rows into the live engine's history."""
    try:
        gport = urlparse(GATEWAY_URL).port or 8711
    except Exception:  # noqa: BLE001
        gport = 8711
    return os.path.join(ROOT, "data", "db", f"ui_snapshots_{gport}.db")


SNAP_DB = _snap_db_path()
_SNAP_DDL = """
CREATE TABLE IF NOT EXISTS account_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    account TEXT NOT NULL,
    cash_cents INTEGER,
    qty INTEGER,
    mid_cents INTEGER,
    equity_cents INTEGER
);
CREATE INDEX IF NOT EXISTS idx_snap_acct_ts ON account_snapshots(account, ts);
"""


def snapshot_accounts() -> int:
    """Record one equity point per live account (real gateway state only)."""
    gw = _gateway()
    if not gw.get("connected") or not gw.get("accounts"):
        return 0
    mkt = gw.get("market") or {}
    mid = int(mkt.get("mid_cents") or mkt.get("last_trade_cents") or 0)
    sym = mkt.get("symbol")
    try:
        os.makedirs(os.path.dirname(SNAP_DB), exist_ok=True)
        conn = sqlite3.connect(SNAP_DB)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(_SNAP_DDL)
        now = time.time()
        n = 0
        for name, acc in gw["accounts"].items():
            cash = acc.get("cash_usd")
            if cash is None:
                cash = (acc.get("cash_cents") or 0) / 100.0
            pos = acc.get("positions") or {}
            qty = int(pos.get(sym) or 0) if sym else 0
            conn.execute(
                "INSERT INTO account_snapshots "
                "(ts, account, cash_cents, qty, mid_cents, equity_cents) "
                "VALUES (?,?,?,?,?,?)",
                (now, name, int(round(cash * 100)), qty, mid,
                 int(round((cash + qty * mid / 100.0) * 100))))
            n += 1
        conn.commit()
        conn.close()
        return n
    except Exception:  # noqa: BLE001 — snapshots must never break the API
        return 0


def _snapshots(limit: int = 500, account: str = "") -> Dict[str, Any]:
    if not os.path.exists(SNAP_DB):
        return {"snapshots": [], "note": "no snapshots recorded yet"}
    try:
        conn = sqlite3.connect(SNAP_DB)
        conn.row_factory = sqlite3.Row
        if account:
            rows = conn.execute(
                "SELECT ts, account, cash_cents, qty, mid_cents, equity_cents "
                "FROM account_snapshots WHERE account = ? "
                "ORDER BY ts DESC LIMIT ?", (account, int(limit))).fetchall()
        else:
            rows = conn.execute(
                "SELECT ts, account, cash_cents, qty, mid_cents, equity_cents "
                "FROM account_snapshots ORDER BY ts DESC LIMIT ?",
                (int(limit),)).fetchall()
        first = conn.execute(
            "SELECT MIN(ts) FROM account_snapshots").fetchone()[0]
        conn.close()
        return {"snapshots": [dict(r) for r in reversed(rows)],
                "first_ts": first,
                "note": "sampled from live gateway state (this dashboard host)"}
    except Exception as e:  # noqa: BLE001
        return {"snapshots": [], "error": str(e)}


# ------------------------------------------------------- runs archive
RUNS_DIR = os.path.join(RESULTS, "runs")
_RUN_KEEP = 20


def _archive_runs_once(baseline: Dict[str, float]) -> None:
    """Copy the current result bundle into runs/<ts>/ when it changes.

    Additive history only — the live files stay exactly where the benchmark
    writes them, and nothing is archived until a NEW run lands.
    """
    try:
        # the JSON results files are written last by the benchmark — use them
        # as the trigger so one run produces exactly one bundle
        changed = False
        for trig in ("shared_results.json", "isolated_results.json"):
            p = os.path.join(RESULTS, trig)
            if not os.path.exists(p):
                continue
            m = os.path.getmtime(p)
            if trig not in baseline:
                continue  # first sighting: baseline only, nothing new yet
            if baseline[trig] != m:
                changed = True
        if not changed:
            return
        os.makedirs(RUNS_DIR, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        dest = os.path.join(RUNS_DIR, stamp)
        os.makedirs(dest, exist_ok=True)
        for f in ("shared_results.json", "shared_equity.csv",
                  "shared_prices.csv", "isolated_results.json"):
            src = os.path.join(RESULTS, f)
            if os.path.exists(src):
                with open(src, "rb") as a, open(os.path.join(dest, f), "wb") as b:
                    b.write(a.read())
        meta = {"archived_at": datetime.now(timezone.utc).isoformat(),
                "files": sorted(os.listdir(dest))}
        with open(os.path.join(dest, "manifest.json"), "w",
                  encoding="utf-8") as fh:
            json.dump(meta, fh, indent=1)
        # prune: keep the newest _RUN_KEEP bundles
        dirs = sorted(d for d in os.listdir(RUNS_DIR)
                      if os.path.isdir(os.path.join(RUNS_DIR, d)))
        for d in dirs[:-_RUN_KEEP]:
            for f in os.listdir(os.path.join(RUNS_DIR, d)):
                os.remove(os.path.join(RUNS_DIR, d, f))
            os.rmdir(os.path.join(RUNS_DIR, d))
    except Exception:  # noqa: BLE001 — archiving must never crash the server
        return


def _runs_list() -> Dict[str, Any]:
    if not os.path.isdir(RUNS_DIR):
        return {"runs": []}
    out = []
    for d in sorted(os.listdir(RUNS_DIR), reverse=True):
        dp = os.path.join(RUNS_DIR, d)
        if not os.path.isdir(dp):
            continue
        entry: Dict[str, Any] = {"id": d}
        mp = os.path.join(dp, "manifest.json")
        if os.path.exists(mp):
            try:
                with open(mp, encoding="utf-8") as fh:
                    entry.update(json.load(fh))
            except Exception:  # noqa: BLE001
                pass
        rp = os.path.join(dp, "shared_results.json")
        if os.path.exists(rp):
            try:
                with open(rp, encoding="utf-8") as fh:
                    res = json.load(fh)
                entry["bots"] = len(res.get("per_bot") or {})
                entry["mode"] = (res.get("config") or {}).get("mode")
                entry["config"] = res.get("config")
            except Exception:  # noqa: BLE001
                pass
        entry["has_equity"] = os.path.exists(
            os.path.join(dp, "shared_equity.csv"))
        out.append(entry)
    return {"runs": out}


def _run_bundle(run_id: str) -> Dict[str, Any]:
    safe = os.path.basename(run_id)
    dp = os.path.join(RUNS_DIR, safe)
    if not os.path.isdir(dp):
        return {"error": "unknown run"}
    out: Dict[str, Any] = {"id": safe}
    for key, fname in (("shared", "shared_results.json"),
                       ("isolated", "isolated_results.json")):
        p = os.path.join(dp, fname)
        if os.path.exists(p):
            try:
                with open(p, encoding="utf-8") as fh:
                    out[key] = json.load(fh)
            except Exception:  # noqa: BLE001
                out[key] = None
    eq = os.path.join(dp, "shared_equity.csv")
    if os.path.exists(eq):
        with open(eq, newline="", encoding="utf-8") as fh:
            out["equity"] = list(csv.DictReader(fh))
    mp = os.path.join(dp, "manifest.json")
    if os.path.exists(mp):
        try:
            with open(mp, encoding="utf-8") as fh:
                out["manifest"] = json.load(fh)
        except Exception:  # noqa: BLE001
            pass
    return out


def _snapshot_loop() -> None:
    """Sample live account equity every 30 s while the gateway is reachable."""
    while True:
        try:
            snapshot_accounts()
        except Exception:  # noqa: BLE001
            pass
        time.sleep(30)


def _runs_loop() -> None:
    """Watch result files; archive a bundle whenever a new run lands."""
    baseline: Dict[str, float] = {}
    for f in ("shared_results.json", "shared_equity.csv",
              "isolated_results.json"):
        p = os.path.join(RESULTS, f)
        if os.path.exists(p):
            baseline[f] = os.path.getmtime(p)
    while True:
        time.sleep(10)
        try:
            _archive_runs_once(baseline)
            for f in ("shared_results.json", "shared_equity.csv",
                      "isolated_results.json"):
                p = os.path.join(RESULTS, f)
                if os.path.exists(p):
                    baseline[f] = os.path.getmtime(p)
        except Exception:  # noqa: BLE001
            pass


def _health() -> Dict[str, Any]:
    gw = _http_json(f"{GATEWAY_URL}/health")
    procs = []
    try:
        out = subprocess.run(["ps", "ax", "-o", "pid=,command="],
                             capture_output=True, text=True, timeout=5)
        for line in out.stdout.splitlines():
            if any(k in line for k in ("run_gateway", "dashboard/server.py",
                                       "xmd/server.py")) and "grep" not in line:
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
        "results": {f: os.path.exists(os.path.join(RESULTS, f))
                    for f in ("shared_results.json", "shared_equity.csv",
                              "shared_prices.csv")},
        "sim": _sim.status(),
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }


def _to_csv(rows: List[Dict[str, Any]]) -> str:
    if not rows:
        return ""
    fields: List[str] = []
    for r in rows:
        for k in r:
            if k not in fields:
                fields.append(k)
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=fields, extrasaction="ignore")
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue()



# ------------------------------------------------------- new UI endpoints
def _gw_post(path: str, body: Optional[Dict[str, Any]] = None,
             timeout: float = 8.0) -> Dict[str, Any]:
    req = urllib.request.Request(
        f"{GATEWAY_URL}{path}",
        data=json.dumps(body or {}).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        # engine answered with a real error — surface its body verbatim
        try:
            detail = json.loads(e.read().decode())
        except Exception:  # noqa: BLE001
            detail = {"error": f"HTTP {e.code}"}
        if isinstance(detail, dict):
            detail.setdefault("ok", False)
            detail.setdefault("http_status", e.code)
            return detail
        return {"ok": False, "error": str(detail), "http_status": e.code}


def _gw_get(path: str, timeout: float = 4.0) -> Optional[Dict[str, Any]]:
    return _http_json(f"{GATEWAY_URL}{path}", timeout=timeout)


class _SimRunner:
    """Drives the pull-based Stage 1 engine with real POST /advance calls."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running = False
        self.step_seconds = 60
        self.every_ms = 1000
        self.last: Optional[Dict[str, Any]] = None
        self.started_at: Optional[float] = None
        self.stopped_reason: Optional[str] = None

    def status(self) -> Dict[str, Any]:
        with self.lock:
            return {
                "running": self.running,
                "step_seconds": self.step_seconds,
                "every_ms": self.every_ms,
                "last": self.last,
                "started_at": self.started_at,
                "stopped_reason": self.stopped_reason,
                "gateway": _gateway(),
            }

    def start(self, step_seconds: int, every_ms: int) -> Dict[str, Any]:
        with self.lock:
            self.step_seconds = max(1, int(step_seconds))
            self.every_ms = max(200, int(every_ms))
            if self.running:
                return {"ok": True, "already_running": True}
            self.running = True
            self.stopped_reason = None
            self.started_at = time.time()
            threading.Thread(target=self._loop, daemon=True,
                             name="sim-runner").start()
            return {"ok": True, "running": True}

    def pause(self) -> Dict[str, Any]:
        with self.lock:
            self.running = False
            self.stopped_reason = "paused"
            return {"ok": True, "running": False}

    def _loop(self) -> None:
        while True:
            with self.lock:
                if not self.running:
                    return
                step, every = self.step_seconds, self.every_ms
            t0 = time.time()
            try:
                res = _gw_post("/advance", {"seconds": step})
                trimmed = {
                    "time_ns": res.get("time_ns"),
                    "days_exhausted": bool(res.get("days_exhausted")),
                    "session": {
                        k: (res.get("session") or {}).get(k)
                        for k in ("day_index", "day_date", "is_open",
                                  "days_total")
                    },
                }
                with self.lock:
                    self.last = {"at": time.time(), "result": trimmed,
                                 "error": None}
                try:
                    snapshot_accounts()  # equity point per advanced step
                except Exception:  # noqa: BLE001
                    pass
                if trimmed["days_exhausted"]:
                    with self.lock:
                        self.running = False
                        self.stopped_reason = "days_exhausted"
                    return
            except Exception as e:  # noqa: BLE001
                with self.lock:
                    self.last = {"at": time.time(), "result": None,
                                 "error": str(e)}
                    self.running = False
                    self.stopped_reason = f"gateway_error: {e}"
                return
            time.sleep(max(0.05, every / 1000.0 - (time.time() - t0)))


_sim = _SimRunner()


def _models_api() -> Dict[str, Any]:
    try:
        from llm_side.registry import describe_models
        models = describe_models()
    except Exception as e:  # noqa: BLE001 — e.g. pyyaml missing on a host
        return {"models": [], "active": [],
                "registry_path": os.path.join(ROOT, "config", "models.yaml"),
                "error": f"registry unavailable: {e}",
                "hint": "pip install pyyaml"}
    return {"models": models,
            "active": [m["name"] for m in models if m["enabled"]],
            "registry_path": os.path.join(ROOT, "config", "models.yaml")}


def _settings() -> Dict[str, Any]:
    """Masked configuration. Secret VALUES are never included."""
    out: Dict[str, Any] = {
        "gateway_url": GATEWAY_URL,
        "dashboard_port": PORT,
        "root": ROOT,
    }
    try:
        from llm_side.registry import describe_models, load_env_file
        load_env_file()
        out["models"] = describe_models()
    except Exception as e:  # noqa: BLE001
        out["models_error"] = str(e)
    try:
        import yaml
        for key, rel in (("benchmark", "config/benchmark.yaml"),
                         ("market", "config/market.yaml")):
            fp = os.path.join(ROOT, rel)
            if os.path.exists(fp):
                with open(fp, encoding="utf-8") as f:
                    out[key] = yaml.safe_load(f)
    except Exception as e:  # noqa: BLE001
        out["config_error"] = str(e)
    try:
        import dataclasses
        from llm_side.risk import RiskRules
        out["risk_rules"] = dataclasses.asdict(RiskRules())
    except Exception as e:  # noqa: BLE001
        out["risk_error"] = str(e)
    # presence booleans only — never the values
    try:
        from llm_side.registry import load_env_file
        load_env_file()
    except Exception:  # noqa: BLE001
        pass
    out["secret_env_present"] = {
        name: bool(os.environ.get(name))
        for name in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY",
                     "GROQ_API_KEY", "TOGETHER_API_KEY")
    }
    out["benchmark_paused"] = True  # LLM trading requires explicit START
    return out


def _alerts() -> Dict[str, Any]:
    """Alerts derived from real data only — stable ids for read/unread."""
    out: List[Dict[str, Any]] = []

    gw = _http_json(f"{GATEWAY_URL}/health")
    if not gw or not gw.get("ok"):
        out.append({
            "id": "engine:offline", "level": "critical",
            "title": "Trading engine offline",
            "detail": f"GET {GATEWAY_URL}/health failed — terminal order "
                      "controls are disabled until the gateway is back.",
            "source": "gateway"})
    elif gw.get("halted"):
        out.append({
            "id": "engine:halted", "level": "critical",
            "title": "Kill switch engaged",
            "detail": "The gateway is rejecting every new order. Resume "
                      "from Risk Management when ready.",
            "source": "gateway"})

    try:
        from llm_side.registry import describe_models
        models = describe_models()
        enabled = [m for m in models if m["enabled"]]
        if not enabled:
            out.append({
                "id": "agents:none", "level": "info",
                "title": "No LLM agents enabled",
                "detail": "The registry has zero enabled models — the "
                          "benchmark stays paused until you press START.",
                "source": "registry"})
        missing = [m["name"] for m in enabled
                   if m.get("type") in ("openai_compat", "anthropic")
                   and not m.get("key_env_present")]
        if missing:
            out.append({
                "id": "agents:missing-keys", "level": "warning",
                "title": "Enabled agents missing API keys",
                "detail": "No key found in .env for: " + ", ".join(missing),
                "source": "registry"})
    except Exception as e:  # noqa: BLE001
        out.append({"id": "registry:error", "level": "warning",
                    "title": "Registry unreadable", "detail": str(e),
                    "source": "registry"})

    dec = _decisions(200)
    summ = dec.get("summary") or {}
    total = summ.get("total") or 0
    by = summ.get("by_status") or {}
    if total >= 20:
        bad = (by.get("error", 0) + by.get("invalid", 0)) / total
        if bad >= 0.4:
            out.append({
                "id": "decisions:fail-rate", "level": "warning",
                "title": "High LLM decision failure rate",
                "detail": f"{bad:.0%} of the last {total} decisions were "
                          "error/invalid — check provider health.",
                "source": "decisions"})

    eq = _csv_file("shared_equity") or []
    if eq:
        try:
            start = None
            worst = 0.0
            for r in eq:
                e = float(r.get("equity") or 0)
                if start is None:
                    # first row per bot is its starting point
                    start = e
                peak = max(start or e, e)
            # portfolio-level: min equity vs configured starting cash
            vals = [float(r.get("equity") or 0) for r in eq]
            cfg = _results_json("shared") or {}
            sc = float((cfg.get("config") or {}).get(
                "starting_cash_usd") or 0)
            if sc and vals:
                dd = (sc - min(vals)) / sc
                if dd >= 0.10:
                    out.append({
                        "id": "risk:drawdown", "level": "warning",
                        "title": "Drawdown beyond 10%",
                        "detail": f"Worst equity {min(vals):,.0f} USD vs "
                                  f"start {sc:,.0f} USD "
                                  f"({dd:.1%} drawdown).",
                        "source": "results"})
        except Exception:  # noqa: BLE001
            pass

    if not (_csv_file("shared_equity") or _results_json("shared")):
        out.append({
            "id": "data:no-results", "level": "info",
            "title": "No recorded benchmark results",
            "detail": "data/results is empty on this host — run the "
                      "benchmark to populate performance pages.",
            "source": "results"})

    return {"alerts": out,
            "checked_at": datetime.now(timezone.utc).isoformat()}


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

    def _static(self, rel: str) -> None:
        fp = os.path.normpath(os.path.join(ASSETS_DIR, rel))
        if (not fp.startswith(ASSETS_DIR) or not os.path.isfile(fp)
                or os.path.splitext(fp)[1] not in _SAFE_EXT):
            return self._send(404, b'{"error":"not found"}',
                              "application/json")
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        with open(fp, "rb") as f:
            data = f.read()
        self._send(200, data, ctype)

    def _sse_agent_events(self) -> None:
        """Server-Sent Events push of the agent journal (spec §13).

        Replays events after ?after=<event_id> (also honoured as the SSE
        Last-Event-ID header on reconnect), then pushes new rows as they
        are appended.  A comment heartbeat every 15s keeps the socket
        alive; no data is ever fabricated — only journal rows are sent.
        """
        q = parse_qs(urlparse(self.path).query)

        def _qi(key, default, lo, hi):
            try:
                return max(lo, min(hi, int((q.get(key) or [default])[0])))
            except Exception:  # noqa: BLE001
                return default

        after = _qi("after", 0, 0, 10 ** 12)
        last_event_header = self.headers.get("Last-Event-ID")
        if last_event_header:
            try:
                after = max(after, int(last_event_header))
            except Exception:  # noqa: BLE001
                pass
        poll_s = _qi("poll", 1000, 250, 5000) / 1000.0
        run_id = (q.get("run") or [""])[0] or None
        agent_id = (q.get("agent") or [""])[0] or None

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        last_hb = time.time()
        try:
            while True:
                events = _agent_journal.tail(after_id=after, run_id=run_id,
                                             agent_id=agent_id, limit=500)
                for e in events:
                    after = max(after, int(e["event_id"]))
                    payload = json.dumps(e, default=str)
                    self.wfile.write(
                        ("id: %d\nevent: agent-event\ndata: %s\n\n"
                         % (int(e["event_id"]), payload)).encode())
                now = time.time()
                if now - last_hb >= 15.0:
                    self.wfile.write(b": hb\n\n")
                    last_hb = now
                self.wfile.flush()
                time.sleep(poll_s)
        except (BrokenPipeError, ConnectionResetError, OSError):
            return  # client disconnected

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode() or "{}")
            except Exception:
                body = {}

            if READ_ONLY and path in MUTATING:
                return self._json(
                    {"ok": False, "read_only": True,
                     "error": "View-only mode: trading and control actions are "
                              "performed by the agents, not from this dashboard."},
                    code=403)

            if path == "/api/models":
                from llm_side.registry import set_enabled
                name = str(body.get("name") or "")
                if not name or "enabled" not in body:
                    return self._json(
                        {"ok": False, "error": "name and enabled required"},
                        code=400)
                ok = set_enabled(name, bool(body["enabled"]))
                if not ok:
                    return self._json(
                        {"ok": False, "error": f"model {name!r} not found"},
                        code=404)
                return self._json({"ok": True, **_models_api()})

            if path == "/api/market-advance":
                try:
                    return self._json(_gw_post("/advance", body))
                except Exception as e:  # noqa: BLE001
                    return self._json(
                        {"ok": False, "error": f"gateway unreachable: {e}"},
                        code=502)

            if path == "/api/sim":
                action = str(body.get("action") or "")
                if action == "start":
                    r = _sim.start(
                        int(body.get("step_seconds") or 60),
                        int(body.get("every_ms") or 1000))
                    return self._json({**r, **_sim.status()})
                if action == "pause":
                    r = _sim.pause()
                    return self._json({**r, **_sim.status()})
                return self._json(
                    {"ok": False, "error": "action must be start|pause"},
                    code=400)

            if path in ("/api/order", "/api/cancel", "/api/account"):
                # same-origin proxies to the gateway (the browser must never
                # talk to :8711 cross-origin; no secrets involved)
                gw_path = {"/api/order": "/order",
                           "/api/cancel": "/cancel",
                           "/api/account": "/account"}[path]
                try:
                    out = _gw_post(gw_path, body)
                    # record an equity point after every real mutation
                    if isinstance(out, dict) and out.get("ok") is not False:
                        threading.Thread(target=snapshot_accounts, daemon=True,
                                         name="snap-after-mut").start()
                    return self._json(out)
                except Exception as e:  # noqa: BLE001
                    return self._json(
                        {"ok": False,
                         "error": f"gateway unreachable: {e}",
                         "gateway_url": GATEWAY_URL}, code=502)

            if path == "/api/kill-switch":
                action = str(body.get("action") or "")
                if action not in ("halt", "resume"):
                    return self._json(
                        {"ok": False, "error": "action must be halt|resume"},
                        code=400)
                out: Dict[str, Any] = {"action": action}
                try:
                    out["gateway"] = _gw_post(f"/{action}")
                    if action == "halt" and body.get("cancel_orders"):
                        out["cancel_all"] = _gw_post("/cancel_all")
                except Exception as e:  # noqa: BLE001
                    return self._json(
                        {"ok": False,
                         "error": f"gateway unreachable: {e}",
                         "gateway_url": GATEWAY_URL}, code=502)
                out["ok"] = True
                return self._json(out)

            return self._json({"error": "not found"}, code=404)
        except Exception as e:  # noqa: BLE001
            return self._json({"error": str(e)}, code=500)

    def _json(self, obj: Any, code: int = 200) -> None:
        self._send(code, json.dumps(obj, default=str).encode(),
                   "application/json")

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            if path in ("/", "/index.html"):
                p = os.path.join(DASH_DIR, "index.html")
                with open(p, "rb") as f:
                    return self._send(200, f.read(), "text/html; charset=utf-8")
            if path.startswith("/assets/"):
                return self._static(path[len("/assets/"):])
            if path == "/api/mode":
                return self._json({"read_only": READ_ONLY})

            if path == "/api/summary":
                lb = _leaderboard()
                res = _results_json("shared") or {}
                lb["data_source"] = "recorded" if res else "none"
                try:
                    fp = os.path.join(RESULTS, "shared_results.json")
                    lb["recorded_at"] = datetime.fromtimestamp(
                        os.path.getmtime(fp), tz=timezone.utc).isoformat()
                    lb["config"] = res.get("config")
                except Exception:  # noqa: BLE001
                    pass
                return self._json(lb)
            if path == "/api/equity":
                return self._json({"equity": _csv_file("shared_equity") or [],
                                   "prices": _csv_file("shared_prices") or [],
                                   "iso_equity": _csv_file("isolated_equity") or []})
            if path == "/api/market":
                gw = _gateway()
                if not gw.get("connected"):
                    gw["prices"] = _csv_file("shared_prices") or []
                return self._json(gw)
            if path == "/api/state":
                # additive passthrough: tape, bars, open orders, accounts
                q = parse_qs(urlparse(self.path).query)
                def _qi(k, d, lo, hi):
                    try:
                        return max(lo, min(hi, int((q.get(k) or [d])[0])))
                    except Exception:  # noqa: BLE001
                        return d
                gs = _http_json(
                    f"{GATEWAY_URL}/state?tape_limit={_qi('tape_limit', 120, 1, 1000)}"
                    f"&bar_interval={_qi('bar_interval', 60, 1, 3600)}"
                    f"&bar_length={_qi('bar_length', 300, 1, 1000)}")
                if not gs or not gs.get("ready", True):
                    return self._json({"ready": False, "connected": False})
                gs["connected"] = True
                _attach_decisions(gs.get("orders") or [])
                return self._json(gs)
            if path == "/api/health":
                return self._json(_health())
            if path == "/api/decisions":
                q = parse_qs(urlparse(self.path).query)
                return self._json(_decisions(
                    limit=int((q.get("limit") or ["50"])[0]),
                    bot=(q.get("bot") or [""])[0],
                    status=(q.get("status") or [""])[0],
                    action=(q.get("action") or [""])[0],
                    provider=(q.get("provider") or [""])[0],
                    iteration=(q.get("iteration") or [""])[0],
                    row_id=(q.get("id") or [""])[0],
                    offset=int((q.get("offset") or ["0"])[0])))
            if path == "/api/models":
                return self._json(_models_api())
            if path == "/api/sim":
                return self._json(_sim.status())
            if path == "/api/settings":
                return self._json(_settings())
            if path == "/api/alerts":
                return self._json(_alerts())
            if path == "/api/fills":
                return self._json({"fills": _fills(50)})
            if path == "/api/snapshots":
                q = parse_qs(urlparse(self.path).query)
                return self._json(_snapshots(
                    limit=int((q.get("limit") or ["500"])[0]),
                    account=(q.get("account") or [""])[0]))
            if path == "/api/runs":
                return self._json(_runs_list())
            if path == "/api/run":
                q = parse_qs(urlparse(self.path).query)
                return self._json(_run_bundle((q.get("id") or [""])[0]))
            if path == "/api/agent-events":
                q = parse_qs(urlparse(self.path).query)
                def _qi(k, d, lo, hi):
                    try:
                        return max(lo, min(hi, int((q.get(k) or [d])[0])))
                    except Exception:  # noqa: BLE001
                        return d
                return self._json({
                    "events": _agent_journal.tail(
                        after_id=_qi("after", 0, 0, 10 ** 12),
                        run_id=(q.get("run") or [""])[0] or None,
                        agent_id=(q.get("agent") or [""])[0] or None,
                        limit=_qi("limit", 500, 1, 5000)),
                    "now": datetime.now(timezone.utc).isoformat()})
            if path == "/api/agents/state":
                q = parse_qs(urlparse(self.path).query)
                out = _agent_journal.states(
                    run_id=(q.get("run") or [""])[0] or None)
                # engine = the ABIDES gateway process (spec §16: OFFLINE
                # when the engine is not running); journal heartbeat is
                # reported separately as events flowing
                try:
                    out["gateway_online"] = bool(_gateway().get("connected"))
                except Exception:  # noqa: BLE001
                    out["gateway_online"] = False
                return self._json(out)
            if path == "/api/llm/quota":
                # Provider & Quota Monitor (docs/LLM-PROVIDERS.md §7)
                return self._json(_agent_journal.quota_panel())
            if path == "/api/autostart":
                return self._json(_autostart_status())
            if path == "/api/agent-events/stream":
                return self._sse_agent_events()
            if path.startswith("/api/export/"):
                name = path.rsplit("/", 1)[-1]
                table = {"equity": _csv_file("shared_equity"),
                         "prices": _csv_file("shared_prices"),
                         "decisions": (_decisions(100000).get("rows")),
                         "fills": _fills(10000),
                         "leaderboard": _leaderboard().get(
                             "leaderboard")}.get(name)
                if table is None:
                    return self._send(404, b'{"error":"no data"}',
                                      "application/json")
                return self._send(200, _to_csv(table).encode(),
                                  "text/csv; charset=utf-8")
            self._send(404, b'{"error":"not found"}', "application/json")
        except Exception as e:  # noqa: BLE001
            self._send(500, json.dumps({"error": str(e)}).encode(),
                       "application/json")


AS_LOG = os.path.join(ROOT, "data", "autostart.log")


def _as_log(msg: str) -> None:
    """Progress journal for the Render engine autostart (see /api/autostart)."""
    print("[autostart]", msg, flush=True)
    try:
        os.makedirs(os.path.dirname(AS_LOG), exist_ok=True)
        with open(AS_LOG, "a") as f:
            f.write(f"{time.strftime('%H:%M:%S')} {msg}\n")
    except Exception:                       # noqa: BLE001 — logging optional
        pass


def _ensure_engine_env():
    """Create the two engine venvs if missing (Render build command is
    fixed, so the server self-bootstraps with uv on first boot).

    Returns (bots_python, abides_python).  Cached in the instance FS —
    rebuilt after deploys/sleep-wakes (~2-4 min, site serves meanwhile).
    """
    bots_py = os.path.join(ROOT, ".venv-bots", "bin", "python")
    abides_py = os.path.join(ROOT, ".venv-abides", "bin", "python")
    if os.path.exists(bots_py) and os.path.exists(abides_py):
        _as_log("venv cache hit (both venvs exist)")
        return bots_py, abides_py
    import shutil as _shutil

    # Render ships uv with Python downloads disabled (system interpreter
    # only) — but we need BOTH py3.9 (ABIDES) and py3.13 (lumibot), so
    # allow uv's managed downloads for these venv creations.
    # Render pins uv to system-only interpreters (UV_NO_MANAGED_PYTHON=1,
    # downloads never, preference only-system); we need py3.9 (ABIDES) +
    # py3.13 (lumibot) — drop the pin for these venv creations.  The
    # no-managed flag must be REMOVED (presence conflicts with preference).
    env = dict(os.environ)
    env.pop("UV_NO_MANAGED_PYTHON", None)
    env.pop("UV_PYTHON_DOWNLOADS", None)
    env.pop("UV_PYTHON_PREFERENCE", None)
    env.update(UV_NO_CACHE="1", UV_PYTHON_DOWNLOADS="true",
               UV_PYTHON_PREFERENCE="managed")

    def run(cmd):
        _as_log("$ " + " ".join(str(c) for c in cmd))
        try:
            r = subprocess.run(cmd, cwd=ROOT, capture_output=True,
                               text=True, env=env, timeout=1500)
        except Exception as e:              # noqa: BLE001
            _as_log(f"  !! spawn failed: {e}")
            return None
        if r.stdout:
            _as_log("  " + r.stdout.strip()[-1500:].replace("\n", "\n  "))
        if r.stderr:
            _as_log("  stderr: " + r.stderr.strip()[-1500:]
                    .replace("\n", "\n  "))
        _as_log(f"  exit={r.returncode}")
        return r

    run([sys.executable, "-m", "pip", "install", "--quiet",
         "--disable-pip-version-check", "uv"])
    uv = _shutil.which("uv") or os.path.join(
        os.path.dirname(sys.executable), "uv")
    if not os.path.exists(abides_py):
        run([uv, "venv", "--python", "3.9", ".venv-abides"])
        run([uv, "pip", "install", "--python", abides_py,
             "-r", "docker/requirements-abides.txt"])
        src = os.path.join(ROOT, "data", ".abides-src")
        if not os.path.exists(src):
            run(["git", "clone", "--depth", "1",
                 "https://github.com/jpmorganchase/abides-jpmc-public.git",
                 src])
        run([uv, "pip", "install", "--python", abides_py, "--no-deps",
             "-e", os.path.join(src, "abides-core"),
             "-e", os.path.join(src, "abides-markets")])
    if not os.path.exists(bots_py):
        run([uv, "venv", "--python", "3.13", ".venv-bots"])
        run([uv, "pip", "install", "--python", bots_py,
             "lumibot==4.6.125", "requests", "pyyaml", "tzdata"])
    return bots_py, abides_py


def _autostart_status() -> dict:
    """GET /api/autostart — does the engine bootstrap live? (Render debug)."""
    marker = os.path.join(ROOT, "data", "engine_render.pid")
    pid, alive = None, False
    try:
        if os.path.exists(marker):
            pid = int(open(marker).read().strip())
            os.kill(pid, 0)
            alive = True
    except Exception:                       # noqa: BLE001
        pass
    tail = []
    if os.path.exists(AS_LOG):
        try:
            with open(AS_LOG) as f:
                tail = f.readlines()[-40:]
        except Exception:                   # noqa: BLE001
            pass
    eng_tail = []
    eng_log = os.path.join(ROOT, "data", "engine_render.log")
    if os.path.exists(eng_log):
        try:
            with open(eng_log, errors="replace") as f:
                eng_tail = f.readlines()[-40:]
        except Exception:                   # noqa: BLE001
            pass
    gw_tail = []
    try:
        import glob as _glob
        gws = sorted(_glob.glob(os.path.join(ROOT, "data", "gateway_*.log")),
                     key=os.path.getmtime)
        if gws:
            with open(gws[-1], errors="replace") as f:
                gw_tail = f.readlines()[-40:]
    except Exception:                       # noqa: BLE001
        pass
    return {
        "render": bool(os.environ.get("RENDER")),
        "engine_pid": pid,
        "engine_alive": alive,
        "bots_venv": os.path.exists(
            os.path.join(ROOT, ".venv-bots", "bin", "python")),
        "abides_venv": os.path.exists(
            os.path.join(ROOT, ".venv-abides", "bin", "python")),
        "log_tail": [ln.rstrip() for ln in tail],
        "engine_log_tail": [ln.rstrip() for ln in eng_tail],
        "gateway_log_tail": [ln.rstrip() for ln in gw_tail],
    }


def _spawn_engine() -> None:
    """Run the trading engine alongside the dashboard (Render build).

    On Render (RENDER env set by the platform) the start command is just
    `python dashboard/server.py` — so the server spawns the engine loop
    itself: gateway + qwen + gpt trading continuously.  Opt out with
    LLMBENCH_NO_ENGINE=1.  Local dev never autostarts (RENDER unset).
    """
    if os.environ.get("LLMBENCH_NO_ENGINE") == "1":
        _as_log("disabled via LLMBENCH_NO_ENGINE")
        return
    marker = os.path.join(ROOT, "data", "engine_render.pid")
    try:                                    # already running?
        if os.path.exists(marker):
            os.kill(int(open(marker).read().strip()), 0)
            _as_log("trading engine already running")
            return
    except Exception:                       # noqa: BLE001 — stale marker
        pass
    _as_log(f"RENDER={os.environ.get('RENDER')!r} starting bootstrap")
    try:
        _spawn_engine_locked(marker)
    except Exception:                       # noqa: BLE001
        import traceback as _tb
        _as_log("FATAL: " + _tb.format_exc()[-2000:])


def _spawn_engine_locked(marker: str) -> None:
    bots_py, abides_py = _ensure_engine_env()
    if not os.path.exists(bots_py):
        _as_log("engine venv missing after bootstrap — giving up")
        return
    _as_log(f"bootstrap done — bots={bots_py} abides={abides_py}")
    iters = str(int(os.environ.get("LLMBENCH_ENGINE_ITERS", "10000")))
    cmd = ("while true; do '" + bots_py + "' -u lumibot_side/run_benchmark.py "
           "--mode shared --iterations " + iters +
           " >> data/engine_render.log 2>&1; "
           "echo '[engine] run exited — restarting in 5s' "
           ">> data/engine_render.log; sleep 5; done")
    child_env = dict(os.environ, LLMBENCH_GATEWAY_PY=abides_py)
    p = subprocess.Popen(["bash", "-c", cmd], cwd=ROOT, env=child_env,
                         start_new_session=True,
                         stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    try:
        os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
        with open(marker, "w") as f:
            f.write(str(p.pid))
    except Exception:                       # noqa: BLE001 — marker optional
        pass
    _as_log(f"engine loop spawned (pid {p.pid}, python={bots_py})")


def main() -> int:
    threading.Thread(target=_snapshot_loop, daemon=True,
                     name="snap-sampler").start()
    threading.Thread(target=_runs_loop, daemon=True,
                     name="runs-archiver").start()
    if os.environ.get("RENDER") or os.environ.get("LLMBENCH_AUTOSTART") == "1":
        # background: the site must serve while venvs bootstrap (~2-4 min
        # on a fresh instance)
        threading.Thread(target=_spawn_engine, daemon=True,
                         name="engine-autostart").start()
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
