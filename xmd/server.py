#!/usr/bin/env python3
"""XMD LIVE WORKSPACE — event collection & delivery server (stdlib only).

Pipeline (see docs/XMD-LIVE-WORKSPACE.md):

    agent runtime ──POST /api/events──┐
    fs watcher    ──(internal)────────┤   validate + normalize + redact
    process poll  ──(internal)────────┼─► persistent SQLite store
    gateway poll  ──(read-only)───────┘        │
                                               ▼
                                    real-time SSE stream (/api/stream)
                                               │
                                    reconnect via Last-Event-ID / ?since=
                                               ▼
                                         XMD UI (canvas environment)

Read-only towards the trading benchmark: gateway access is GET health/fills
only.  The benchmark stays paused; this server never submits orders.

Usage:  python xmd/server.py --port 8790
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import re
import secrets
import sqlite3
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
XMD_DIR = os.path.join(ROOT, "xmd")
DATA_DIR = os.path.join(ROOT, "data", "xmd")
DB_PATH = os.path.join(DATA_DIR, "events.db")

# ---------------------------------------------------------------- redaction
SECRET_PATTERNS = [
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}"), "sk-***REDACTED***"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._\-]{8,}"), "Bearer ***REDACTED***"),
    (re.compile(r"(?i)\b(api[_-]?key|token|secret|password|passwd)\b"
                r"(\s*[=:]\s*)(\S+)"), r"\1\2***REDACTED***"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "***REDACTED***"),
    (re.compile(r"(?i)(x-api-key[\"']?\s*[=:]\s*[\"']?)[^\"'\s,}]+"),
     r"\1***REDACTED***"),
]


def redact(value: Any) -> Any:
    """Recursively redact secret-looking content from strings."""
    if isinstance(value, str):
        out = value
        for pat, repl in SECRET_PATTERNS:
            out = pat.sub(repl, out)
        return out
    if isinstance(value, dict):
        return {k: redact(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    return value


# ---------------------------------------------------------------- store
class EventStore:
    def __init__(self, path: str = DB_PATH):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.path = path
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS events (
                event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                ts REAL NOT NULL,
                event_type TEXT NOT NULL,
                component_id TEXT,
                operation TEXT,
                file_path TEXT,
                process_id TEXT,
                status TEXT,
                duration_ms REAL,
                payload TEXT,
                created_at TEXT
            )""")
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_ev_session ON events(session_id)")
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_ev_ts ON events(ts)")
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_ev_type ON events(event_type)")
        self.conn.commit()

    def insert(self, ev: Dict[str, Any]) -> int:
        payload = redact({k: v for k, v in ev.items()
                          if k not in ("payload",)})
        if isinstance(ev.get("payload"), dict):
            payload["payload"] = redact(ev["payload"])
        with self.lock:
            cur = self.conn.execute(
                "INSERT INTO events (session_id, ts, event_type, component_id,"
                " operation, file_path, process_id, status, duration_ms,"
                " payload, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    ev.get("session_id", "unknown"),
                    float(ev.get("timestamp") or time.time()),
                    str(ev.get("event_type")),
                    ev.get("component_id"),
                    ev.get("operation"),
                    ev.get("file_path"),
                    str(ev.get("process_id")) if ev.get("process_id") else None,
                    ev.get("status"),
                    ev.get("duration_ms"),
                    json.dumps(payload, default=str)[:200_000],
                    datetime.now(timezone.utc).isoformat(),
                ))
            self.conn.commit()
            return int(cur.lastrowid)

    def _row_to_event(self, row: sqlite3.Row) -> Dict[str, Any]:
        ev = {
            "event_id": row["event_id"],
            "session_id": row["session_id"],
            "timestamp": row["ts"],
            "event_type": row["event_type"],
            "component_id": row["component_id"],
            "operation": row["operation"],
            "file_path": row["file_path"],
            "process_id": row["process_id"],
            "status": row["status"],
            "duration_ms": row["duration_ms"],
            "created_at": row["created_at"],
        }
        try:
            stored = json.loads(row["payload"] or "{}")
        except Exception:
            stored = {}
        # the payload column stores the full event envelope plus the inner
        # payload under "payload" (and "source", which has no column);
        # unwrap so history reads match the live SSE shape exactly
        if isinstance(stored, dict):
            ev["source"] = stored.pop("source", None)
            inner = stored.pop("payload", None)
            ev["payload"] = inner if isinstance(inner, dict) else {}
        else:
            ev["payload"] = {}
        return ev

    def since(self, event_id: int = 0, limit: int = 500,
              session: Optional[str] = None,
              event_type: Optional[str] = None) -> List[Dict[str, Any]]:
        q = ("SELECT * FROM events WHERE event_id > ?")
        args: List[Any] = [event_id]
        if session:
            q += " AND session_id = ?"
            args.append(session)
        if event_type:
            q += " AND event_type = ?"
            args.append(event_type)
        q += " ORDER BY event_id ASC LIMIT ?"
        args.append(limit)
        with self.lock:
            cur = self.conn.execute(q, args)
            return [self._row_to_event(r) for r in cur.fetchall()]

    def recent(self, limit: int = 200, session: Optional[str] = None
               ) -> List[Dict[str, Any]]:
        q = "SELECT * FROM events"
        args: List[Any] = []
        if session:
            q += " WHERE session_id = ?"
            args.append(session)
        q += " ORDER BY event_id DESC LIMIT ?"
        args.append(limit)
        with self.lock:
            cur = self.conn.execute(q, args)
            return [self._row_to_event(r) for r in cur.fetchall()][::-1]

    def sessions(self) -> List[Dict[str, Any]]:
        with self.lock:
            cur = self.conn.execute(
                "SELECT session_id, COUNT(*) n, MIN(ts) t0, MAX(ts) t1 "
                "FROM events GROUP BY session_id ORDER BY t1 DESC LIMIT 30")
            return [{"session_id": r[0], "count": r[1],
                     "start": r[2], "end": r[3]} for r in cur.fetchall()]

    def stats(self) -> Dict[str, Any]:
        with self.lock:
            total = self.conn.execute(
                "SELECT COUNT(*) FROM events").fetchone()[0]
            by_type = dict(self.conn.execute(
                "SELECT event_type, COUNT(*) FROM events "
                "GROUP BY event_type").fetchall())
        return {"total": total, "by_type": by_type}


# ---------------------------------------------------------------- hub
class EventHub:
    """Fan-out of normalized events to SSE subscribers."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.subs: List[queue.Queue] = []

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=2000)
        with self.lock:
            self.subs.append(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self.lock:
            if q in self.subs:
                self.subs.remove(q)

    def publish(self, ev: Dict[str, Any]) -> None:
        with self.lock:
            subs = list(self.subs)
        for q in subs:
            try:
                q.put_nowait(ev)
            except queue.Full:
                pass  # slow consumer: it can backfill via ?since=


# ---------------------------------------------------------------- watchers
class FsWatcher(threading.Thread):
    """Polls the project tree for real file events (corroborating source)."""

    SKIP_DIRS = {".git", "__pycache__", ".venv", "node_modules", ".mypy_cache",
                 ".pytest_cache", ".ruff_cache", ".cache", ".npm", ".local"}
    SKIP_PREFIX = (os.path.join(ROOT, "data"),)

    def __init__(self, store: EventStore, hub: EventHub, session: str,
                 root: str = ROOT, interval: float = 1.5):
        super().__init__(daemon=True)
        self.store, self.hub, self.session = store, hub, session
        self.root, self.interval = root, interval
        self.snapshot: Dict[str, tuple] = {}
        self._stop = threading.Event()

    def stop(self) -> None:
        self._stop.set()

    def _scan(self) -> Dict[str, tuple]:
        out: Dict[str, tuple] = {}
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = [d for d in dirnames if d not in self.SKIP_DIRS
                           and not d.startswith(".")]
            if any(dirpath.startswith(p) for p in self.SKIP_PREFIX):
                dirnames[:] = []
                continue
            for fn in filenames:
                if fn.endswith((".pyc", ".db-wal", ".db-shm")):
                    continue
                p = os.path.join(dirpath, fn)
                try:
                    st = os.stat(p)
                    out[p] = (st.st_mtime, st.st_size)
                except OSError:
                    pass
        return out

    def run(self) -> None:
        self.snapshot = self._scan()
        while not self._stop.wait(self.interval):
            try:
                current = self._scan()
                for p, meta in current.items():
                    if p not in self.snapshot:
                        self._emit("file.created", p, {"size": meta[1]})
                    elif meta != self.snapshot[p]:
                        self._emit("file.modified", p,
                                   {"size": meta[1],
                                    "prev_mtime": self.snapshot[p][0]})
                for p in self.snapshot:
                    if p not in current:
                        self._emit("file.deleted", p, {})
                self.snapshot = current
            except Exception:
                pass  # watcher must never crash the server

    def _emit(self, etype: str, path: str, extra: Dict[str, Any]) -> None:
        rel = os.path.relpath(path, ROOT)
        ev = {
            "session_id": self.session,
            "timestamp": time.time(),
            "event_type": etype,
            "component_id": "filesystem",
            "operation": etype.split(".")[1],
            "file_path": rel,
            "status": "ok",
            "source": "fs-watcher",
            "payload": extra,
        }
        ev["event_id"] = self.store.insert(ev)
        self.hub.publish(ev)


class ProcessPoller(threading.Thread):
    """Polls real OS processes; emits events on appearance/disappearance."""

    WATCH = ("run_gateway", "dashboard/server.py", "xmd/server.py",
             "run_benchmark", "run_llm_test", "run_trivial_test",
             "run_multiday")

    def __init__(self, store: EventStore, hub: EventHub, session: str,
                 interval: float = 5.0):
        super().__init__(daemon=True)
        self.store, self.hub, self.session = store, hub, session
        self.interval = interval
        self.known: Dict[str, Dict[str, Any]] = {}
        self._stop = threading.Event()

    def stop(self) -> None:
        self._stop.set()

    @staticmethod
    def _ps() -> Dict[str, Dict[str, Any]]:
        try:
            out = subprocess.run(["ps", "ax", "-o", "pid=,command="],
                                 capture_output=True, text=True, timeout=5)
        except Exception:
            return {}
        procs: Dict[str, Dict[str, Any]] = {}
        for line in out.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            pid, _, cmd = line.partition(" ")
            if any(w in cmd for w in ProcessPoller.WATCH) \
                    and "grep" not in cmd:
                procs[pid] = {"pid": pid, "command": cmd.strip()[:300]}
        return procs

    def snapshot(self) -> List[Dict[str, Any]]:
        return list(self._ps().values())

    def run(self) -> None:
        while not self._stop.wait(self.interval):
            try:
                current = self._ps()
                for pid, info in current.items():
                    if pid not in self.known:
                        ev = {
                            "session_id": self.session,
                            "timestamp": time.time(),
                            "event_type": "process.started",
                            "component_id": "runtime",
                            "operation": "spawn",
                            "process_id": pid,
                            "status": "running",
                            "source": "process-poller",
                            "payload": info,
                        }
                        ev["event_id"] = self.store.insert(ev)
                        self.hub.publish(ev)
                for pid, info in self.known.items():
                    if pid not in current:
                        ev = {
                            "session_id": self.session,
                            "timestamp": time.time(),
                            "event_type": "process.exited",
                            "component_id": "runtime",
                            "operation": "exit",
                            "process_id": pid,
                            "status": "exited",
                            "source": "process-poller",
                            "payload": info,
                        }
                        ev["event_id"] = self.store.insert(ev)
                        self.hub.publish(ev)
                self.known = current
            except Exception:
                pass


class GatewayPoller(threading.Thread):
    """Read-only ABIDES gateway telemetry (GET only — benchmark paused)."""

    def __init__(self, store: EventStore, hub: EventHub, session: str,
                 url: str = "http://127.0.0.1:8711", interval: float = 10.0):
        super().__init__(daemon=True)
        self.store, self.hub, self.session = store, hub, session
        self.url, self.interval = url, interval
        self.last_ok: Optional[bool] = None
        self._stop = threading.Event()

    def stop(self) -> None:
        self._stop.set()

    def run(self) -> None:
        import urllib.request
        while not self._stop.wait(self.interval):
            try:
                with urllib.request.urlopen(f"{self.url}/health",
                                            timeout=3) as r:
                    ok = json.loads(r.read()).get("ok", False)
            except Exception:
                ok = False
            if ok != self.last_ok:
                ev = {
                    "session_id": self.session,
                    "timestamp": time.time(),
                    "event_type": "service.status",
                    "component_id": "abides-gateway",
                    "operation": "health",
                    "status": "ok" if ok else "error",
                    "source": "gateway-poller",
                    "payload": {"url": self.url, "ok": ok},
                }
                ev["event_id"] = self.store.insert(ev)
                self.hub.publish(ev)
                self.last_ok = ok


# ---------------------------------------------------------------- graph
GRAPH_CACHE: Dict[str, Any] = {"t": 0.0, "data": None}

COMPONENTS = [
    {"id": "agent-runtime", "label": "Agent Runtime", "kind": "component",
     "desc": "Execution boundary: tool calls, commands, file operations",
     "paths": ["xmd/server.py"], "status": "active"},
    {"id": "abides-gateway", "label": "ABIDES Gateway", "kind": "service",
     "desc": "Paused stepped-kernel market server :8711 (read-only here)",
     "paths": ["abides_side/gateway"], "status": "monitored"},
    {"id": "abides", "label": "ABIDES Market", "kind": "component",
     "desc": "Agent-based limit-order market (JPMorgan), 1,117 agents",
     "paths": ["abides_side"], "status": "configured"},
    {"id": "lumibot", "label": "Lumibot Bots", "kind": "component",
     "desc": "Strategy/broker/datasource runtime (venv py3.13)",
     "paths": ["lumibot_side"], "status": "configured"},
    {"id": "adapter", "label": "ABIDES Adapter", "kind": "component",
     "desc": "AbidesBroker + AbidesDataSource + gateway client",
     "paths": ["lumibot_side/abides_broker.py",
               "lumibot_side/abides_datasource.py",
               "lumibot_side/gateway_client.py"], "status": "configured"},
    {"id": "strategies", "label": "Trading Strategies", "kind": "component",
     "desc": "LLM strategy, risk engine, baselines (trading PAUSED)",
     "paths": ["llm_side", "lumibot_side/baselines.py"],
     "status": "paused"},
    {"id": "test-engine", "label": "Test Engine", "kind": "component",
     "desc": "Phase suites: adapter, LLM mock/broken, benchmark, fairness",
     "paths": ["scripts/run_tests.sh", "lumibot_side/run_llm_test.py"],
     "status": "configured"},
    {"id": "dashboard", "label": "Benchmark Dashboard", "kind": "service",
     "desc": "Leaderboard/equity/market UI :8788", "paths": ["dashboard"],
     "status": "monitored"},
    {"id": "database", "label": "Decision DB", "kind": "db",
     "desc": "SQLite: every LLM attempt (data/db/decisions.db)",
     "paths": ["llm_side/decisions_db.py"], "status": "monitored"},
    {"id": "logging", "label": "Logging System", "kind": "component",
     "desc": "ABIDES agent logs per day + gateway log",
     "paths": ["abides_side/scan_logs.py"], "status": "configured"},
    {"id": "registry", "label": "Model Registry", "kind": "component",
     "desc": "models.yaml — ZERO active models until START",
     "paths": ["config/models.yaml", "llm_side/registry.py",
               "scripts/add_model.py"], "status": "empty"},
    {"id": "xmd", "label": "XMD LIVE WORKSPACE", "kind": "component",
     "desc": "This visual environment (event collector + canvas UI)",
     "paths": ["xmd"], "status": "active"},
]


def build_graph() -> Dict[str, Any]:
    now = time.time()
    if GRAPH_CACHE["data"] and now - GRAPH_CACHE["t"] < 60:
        return GRAPH_CACHE["data"]

    nodes: List[Dict[str, Any]] = []
    edges: List[Dict[str, Any]] = []
    seen_dirs: set = set()

    def add_dir(rel: str) -> None:
        if rel in seen_dirs:
            return
        seen_dirs.add(rel)
        nodes.append({"id": f"dir:{rel}", "label": os.path.basename(rel) or rel,
                      "kind": "dir", "path": rel})

    add_dir("")
    for n in nodes:
        if n["kind"] == "dir" and n["path"] == "":
            n["label"] = os.path.basename(ROOT) + "/"
    for dirpath, dirnames, filenames in os.walk(ROOT):
        rel_dir = os.path.relpath(dirpath, ROOT)
        if rel_dir == ".":
            rel_dir = ""
        base = os.path.basename(dirpath)
        if base in FsWatcher.SKIP_DIRS or base.startswith("."):
            dirnames[:] = []
            continue
        if any(os.path.join(ROOT, d) in dirpath
               for d in ("data",)) and rel_dir.split(os.sep)[0] == "data":
            # keep only the data/ root itself for orientation
            dirnames[:] = []
            continue
        depth = 0 if not rel_dir else rel_dir.count(os.sep) + 1
        if depth > 3:
            dirnames[:] = []
        for d in sorted(dirnames):
            child = os.path.join(rel_dir, d) if rel_dir else d
            if d in FsWatcher.SKIP_DIRS or d.startswith("."):
                continue
            add_dir(child)
            edges.append({"source": f"dir:{rel_dir}", "target": f"dir:{child}",
                          "kind": "contains"})
        for fn in sorted(filenames):
            if fn.endswith((".pyc",)) or fn.startswith("."):
                continue
            rel = os.path.join(rel_dir, fn) if rel_dir else fn
            if rel.startswith("data/"):
                continue
            nodes.append({"id": f"file:{rel}", "label": fn, "kind": "file",
                          "path": rel})
            edges.append({"source": f"dir:{rel_dir}",
                          "target": f"file:{rel}", "kind": "contains"})

    for c in COMPONENTS:
        nodes.append({"id": f"comp:{c['id']}", "label": c["label"],
                      "kind": c["kind"], "component": c})
        for p in c["paths"]:
            target = None
            if os.path.isdir(os.path.join(ROOT, p)):
                target = f"dir:{p}"
            elif os.path.exists(os.path.join(ROOT, p)):
                target = f"file:{p}"
            if target:
                edges.append({"source": f"comp:{c['id']}", "target": target,
                              "kind": "relates"})

    # live processes as nodes
    try:
        procs = ProcessPoller._ps()
        for pid, info in list(procs.items())[:8]:
            nodes.append({"id": f"proc:{pid}", "label": f"pid {pid}",
                          "kind": "process", "process": info})
    except Exception:
        pass

    # component relationships (real, configured)
    rels = [("agent-runtime", "abides-gateway", "commands"),
            ("agent-runtime", "xmd", "instrument"),
            ("adapter", "abides-gateway", "HTTP"),
            ("adapter", "lumibot", "wraps"),
            ("lumibot", "strategies", "hosts"),
            ("strategies", "database", "writes"),
            ("strategies", "registry", "reads"),
            ("test-engine", "strategies", "exercises"),
            ("test-engine", "adapter", "exercises"),
            ("abides", "abides-gateway", "kernel"),
            ("dashboard", "abides-gateway", "polls"),
            ("logging", "abides", "archives"),
            ("xmd", "database", "reads"),
            ("xmd", "dashboard", "coexists")]
    for a, b, kind in rels:
        edges.append({"source": f"comp:{a}", "target": f"comp:{b}",
                      "kind": kind})

    data = {"nodes": nodes, "edges": edges, "generated_at": now,
            "root": os.path.basename(ROOT)}
    GRAPH_CACHE.update(t=now, data=data)
    return data


# ---------------------------------------------------------------- demo
def seed_demo_events(store: EventStore, hub: EventHub) -> str:
    """Clearly-labelled DEMO session (never mixed with live events)."""
    session = f"demo-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}"
    base = time.time() - 60
    demo = [
        ("task.started", "agent-runtime", "start", None, None, "running",
         {"task": "DEMO: build visual workspace", "demo": True}, 0),
        ("file.read", "filesystem", "read", "llm_side/llm_strategy.py", None,
         "ok", {"lines": 480, "demo": True}, 12),
        ("data.transfer", "adapter", "GET /state", None, None, "ok",
         {"bytes": 4096, "demo": True}, 30),
        ("command.executed", "agent-runtime", "run", None, None, "ok",
         {"argv": ["python", "-c", "import llm_side"],
          "exit_code": 0, "output": "DEMO output line", "demo": True}, 240),
        ("file.modified", "filesystem", "write", "docs/XMD-LIVE-WORKSPACE.md",
         None, "ok", {"added": 120, "removed": 4, "demo": True}, 8),
        ("test.started", "test-engine", "pytest", None, None, "running",
         {"suite": "DEMO", "demo": True}, 0),
        ("test.passed", "test-engine", "pytest", None, None, "ok",
         {"passed": 12, "failed": 0, "demo": True}, 1800),
        ("task.completed", "agent-runtime", "done", None, None, "ok",
         {"result": "DEMO task complete", "demo": True}, 0),
    ]
    for i, (etype, comp, op, fpath, pid, status, payload, dur) in enumerate(demo):
        ev = {"session_id": session, "timestamp": base + i * 7,
              "event_type": etype, "component_id": comp, "operation": op,
              "file_path": fpath, "process_id": pid, "status": status,
              "duration_ms": dur, "source": "demo", "payload": payload}
        ev["event_id"] = store.insert(ev)
        hub.publish(ev)
    return session


# ---------------------------------------------------------------- HTTP
class XmdHandler(BaseHTTPRequestHandler):
    store: EventStore = None          # type: ignore[assignment]
    hub: EventHub = None              # type: ignore[assignment]
    fs_watcher: FsWatcher = None      # type: ignore[assignment]
    proc_poller: ProcessPoller = None  # type: ignore[assignment]
    session: str = "live"
    started_at: float = 0.0

    def log_message(self, fmt: str, *args: Any) -> None:
        pass

    # ------- helpers
    def _send(self, code: int, body: bytes, ctype: str,
              extra: Optional[Dict[str, str]] = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj: Any, code: int = 200) -> None:
        self._send(code, json.dumps(obj, default=str).encode(),
                   "application/json")

    def _body(self) -> Dict[str, Any]:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode() or "{}")
        except Exception:
            return {}

    # ------- routes
    def do_GET(self) -> None:  # noqa: N802
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        try:
            if url.path in ("/", "/index.html"):
                with open(os.path.join(XMD_DIR, "index.html"), "rb") as f:
                    return self._send(200, f.read(),
                                      "text/html; charset=utf-8")
            if url.path == "/style.css":
                with open(os.path.join(XMD_DIR, "style.css"), "rb") as f:
                    return self._send(200, f.read(), "text/css")
            if url.path == "/app.js":
                with open(os.path.join(XMD_DIR, "app.js"), "rb") as f:
                    return self._send(200, f.read(),
                                      "application/javascript")
            if url.path == "/api/status":
                return self._json({
                    "app": "XMD LIVE WORKSPACE",
                    "session_id": self.session,
                    "mode": "LIVE",
                    "uptime_s": round(time.time() - self.started_at, 1),
                    "events": self.store.stats(),
                    "stream_clients": len(self.hub.subs),
                    "fs_watch": True,
                    "benchmark": "paused",
                })
            if url.path == "/api/events":
                if q.get("session") == "__sessions__":
                    return self._json({"sessions": self.store.sessions()})
                since = int(q.get("since_id", 0))
                limit = min(int(q.get("limit", 200)), 1000)
                if since:
                    evs = self.store.since(since, limit,
                                           session=q.get("session"),
                                           event_type=q.get("type"))
                else:
                    evs = self.store.recent(limit, session=q.get("session"))
                return self._json({"events": evs})
            if url.path == "/api/graph":
                return self._json(build_graph())
            if url.path == "/api/file":
                rel = q.get("path", "")
                full = os.path.realpath(os.path.join(ROOT, rel))
                if not full.startswith(os.path.realpath(ROOT)):
                    return self._json({"error": "outside project"}, 403)
                if not os.path.isfile(full):
                    return self._json({"error": "not found"}, 404)
                st = os.stat(full)
                if st.st_size > 400_000:
                    return self._json({"error": "file too large"}, 413)
                with open(full, "r", encoding="utf-8", errors="replace") as f:
                    content = f.read()
                return self._json({
                    "path": rel, "content": content, "size": st.st_size,
                    "mtime": st.st_mtime,
                    "lines": content.count("\n") + 1,
                })
            if url.path == "/api/processes":
                return self._json({"processes": self.proc_poller.snapshot()})
            if url.path == "/api/stream":
                return self._sse(q)
            return self._json({"error": "not found"}, 404)
        except BrokenPipeError:
            pass
        except Exception as e:  # noqa: BLE001
            try:
                self._json({"error": str(e)}, 500)
            except Exception:
                pass

    def do_POST(self) -> None:  # noqa: N802
        url = urlparse(self.path)
        try:
            if url.path == "/api/events":
                body = self._body()
                etype = body.get("event_type")
                if not etype:
                    return self._json({"error": "event_type required"}, 400)
                ev = {
                    "session_id": body.get("session_id") or self.session,
                    "timestamp": body.get("timestamp") or time.time(),
                    "event_type": str(etype),
                    "component_id": body.get("component_id"),
                    "operation": body.get("operation"),
                    "file_path": body.get("file_path"),
                    "process_id": body.get("process_id"),
                    "status": body.get("status"),
                    "duration_ms": body.get("duration_ms"),
                    "source": body.get("source", "agent"),
                    "payload": redact(body.get("payload") or {}),
                }
                ev["event_id"] = self.store.insert(ev)
                self.hub.publish(ev)
                return self._json({"ok": True, "event_id": ev["event_id"]},
                                  201)
            if url.path == "/api/demo/seed":
                session = seed_demo_events(self.store, self.hub)
                return self._json({"ok": True, "session": session})
            if url.path == "/api/probe/gateway":
                # performs a REAL read-only GET against the ABIDES gateway
                # and emits the resulting data.transfer event
                import urllib.request
                t0 = time.time()
                ok, body, status = False, "", 0
                try:
                    with urllib.request.urlopen(
                            "http://127.0.0.1:8711/health", timeout=4) as r:
                        body = r.read().decode()
                        status = r.status
                        ok = status == 200
                except Exception as e:  # noqa: BLE001
                    body = str(e)
                ev = {
                    "session_id": self.session, "timestamp": time.time(),
                    "event_type": "data.transfer",
                    "component_id": "adapter",
                    "operation": "GET /health",
                    "status": "ok" if ok else "error",
                    "duration_ms": round((time.time() - t0) * 1000, 1),
                    "source": "gateway-probe",
                    "payload": {"from": "adapter", "to": "abides-gateway",
                                "bytes": len(body), "http_status": status,
                                "response": body[:200]},
                }
                ev["event_id"] = self.store.insert(ev)
                self.hub.publish(ev)
                return self._json({"ok": ok, "event_id": ev["event_id"],
                                   "bytes": len(body)})
            return self._json({"error": "not found"}, 404)
        except Exception as e:  # noqa: BLE001
            self._json({"error": str(e)}, 500)

    def _sse(self, q: Dict[str, str]) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        # backfill missed events (reconnect support)
        last_id = int(self.headers.get("Last-Event-ID")
                      or q.get("since_id") or 0)
        for ev in self.store.since(last_id, 500):
            self._sse_write(ev)

        sub = self.hub.subscribe()
        try:
            while True:
                try:
                    ev = sub.get(timeout=15)
                    self._sse_write(ev)
                except queue.QueueEmpty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.hub.unsubscribe(sub)

    def _sse_write(self, ev: Dict[str, Any]) -> None:
        data = json.dumps(ev, default=str)
        msg = (f"id: {ev.get('event_id', 0)}\n"
               f"event: {ev.get('event_type', 'message')}\n"
               f"data: {data}\n\n")
        self.wfile.write(msg.encode())
        self.wfile.flush()


def main() -> int:
    ap = argparse.ArgumentParser()
    # PORT env is injected by PaaS hosts (Render); falls back to 8790 locally
    ap.add_argument("--port", type=int,
                    default=int(os.environ.get("PORT") or 8790))
    ap.add_argument("--host", default="0.0.0.0")
    args = ap.parse_args()

    os.makedirs(DATA_DIR, exist_ok=True)
    store = EventStore()
    hub = EventHub()
    session = f"live-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}"
    # a fresh (ephemeral) host with XMD_SEED_DEMO=1 boots a clearly-labelled
    # DEMO session so the UI is never empty on first visit — never shown as LIVE
    fresh_store = store.conn.execute(
        "SELECT COUNT(*) FROM events").fetchone()[0] == 0

    fs_w = FsWatcher(store, hub, session)
    pr = ProcessPoller(store, hub, session)
    gw = GatewayPoller(store, hub, session)
    fs_w.start()
    pr.start()
    gw.start()

    XmdHandler.store = store
    XmdHandler.hub = hub
    XmdHandler.fs_watcher = fs_w
    XmdHandler.proc_poller = pr
    XmdHandler.session = session
    XmdHandler.started_at = time.time()

    # session-open marker (real event)
    ev = {"session_id": session, "timestamp": time.time(),
          "event_type": "session.started", "component_id": "xmd",
          "operation": "start", "status": "ok", "source": "server",
          "payload": {"port": args.port}}
    ev["event_id"] = store.insert(ev)
    hub.publish(ev)

    if fresh_store and os.environ.get("XMD_SEED_DEMO") == "1":
        # seed AFTER the pollers' first sweep so the demo session is the
        # newest activity — the UI derives LIVE/DEMO from the latest session
        def _seed_late() -> None:
            # after the pollers' first sweeps (process t+5s, gateway t+10s)
            time.sleep(12.0)
            try:
                s = seed_demo_events(store, hub)
                print(f"seeded demo session {s} (XMD_SEED_DEMO=1)", flush=True)
            except Exception as e:  # noqa: BLE001
                print(f"demo seed failed: {e}", flush=True)
        threading.Thread(target=_seed_late, daemon=True).start()

    server = ThreadingHTTPServer((args.host, args.port), XmdHandler)
    print(f"XMD LIVE WORKSPACE listening on {args.host}:{args.port} "
          f"(session={session})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        fs_w.stop()
        pr.stop()
        gw.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
