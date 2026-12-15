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
DASH_DIR = os.path.dirname(os.path.abspath(__file__))
ASSETS_DIR = os.path.join(DASH_DIR, "assets")
RESULTS = os.path.join(ROOT, "data", "results")
DB_PATH = os.path.join(ROOT, "data", "db", "decisions.db")
GATEWAY_URL = os.environ.get("LLMBENCH_GATEWAY", "http://127.0.0.1:8711")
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
               action: str = "", offset: int = 0) -> Dict[str, Any]:
    if not os.path.exists(DB_PATH):
        return {"rows": [], "summary": {"total": 0}}
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        where, args = [], []
        if bot:
            where.append("bot = ?")
            args.append(bot)
        if status:
            where.append("status = ?")
            args.append(status)
        if action:
            where.append("action = ?")
            args.append(action)
        wsql = (" WHERE " + " AND ".join(where)) if where else ""
        cur = conn.execute(
            "SELECT id, wall_ts, bot, iteration, attempt, provider, model, "
            "status, action, quantity, confidence, reasoning, error, "
            "latency_ms, risk_note FROM decisions" + wsql +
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
    finally:
        conn.close()
    for r in rows:
        r["wall"] = datetime.fromtimestamp(r["wall_ts"], tz=timezone.utc).astimezone(NY).isoformat() if r.get("wall_ts") else ""
    return {"rows": rows,
            "summary": {"total": total, "by_status": by_status,
                        "bots": bots, "actions": actions}}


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

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode() or "{}")
            except Exception:
                body = {}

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
                    return self._json(_gw_post(gw_path, body))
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
