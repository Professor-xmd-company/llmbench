"""Global agent-event journal — Spider Orchestration Architecture §9/§10.

Append-only SQLite journal at ``data/db/agent_events.db``.  Every event the
spiders visualize originates here; the frontend never invents activity.

Contract (spec §9/§10, §17):
  * append-only — INSERT only; rows are never UPDATEd or DELETEd
  * required: event_id, run_id, agent_id, agent_seq, occurred_at, event_type,
    status; sim_time_ns may be NULL (wall clock is the honest fallback)
  * UNIQUE(agent_id, agent_seq), monotonic per agent
  * journal.record() NEVER raises — instrumentation must not be able to
    alter strategy decisions or crash a run (spec §17)
  * payloads carry metadata only: no prompts, no provider secrets, no raw
    provider responses (spec §16)

Event vocabulary (spec §12) — callers emit these exact strings:
    iteration.started | market.snapshot.assigned | llm.request.started |
    llm.request.completed | llm.request.failed | decision.invalid |
    risk.evaluated | order.submit.started | order.accepted | order.rejected |
    order.partial_fill | order.filled | portfolio.synced |
    iteration.completed | agent.started | agent.stopped
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

logger = logging.getLogger("llmbench.agent_events")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB = os.path.join(ROOT, "data", "db", "agent_events.db")

# spec §12 — the complete event vocabulary
EVENT_TYPES = frozenset({
    "iteration.started", "market.snapshot.assigned",
    "llm.request.started", "llm.request.completed", "llm.request.failed",
    "llm.key.failover", "llm.quota.waiting", "llm.quota.paused",
    "llm.quota.resumed", "llm.quota.snapshot",
    "decision.invalid", "risk.evaluated",
    "order.submit.started", "order.accepted", "order.rejected",
    "order.partial_fill", "order.filled",
    "portfolio.synced", "iteration.completed",
    "agent.started", "agent.stopped",
})

_DDL = """
CREATE TABLE IF NOT EXISTS agent_events (
    event_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id         TEXT NOT NULL,
    agent_id       TEXT NOT NULL,
    agent_seq      INTEGER NOT NULL,
    iteration      INTEGER,
    attempt        INTEGER,
    event_type     TEXT NOT NULL,
    status         TEXT,
    occurred_at    TEXT NOT NULL,
    ts             REAL NOT NULL,
    sim_time_ns    INTEGER,
    correlation_id TEXT,
    target_key     TEXT,
    payload        TEXT,
    UNIQUE (agent_id, agent_seq)
);
CREATE INDEX IF NOT EXISTS idx_ae_run  ON agent_events (run_id, event_id);
CREATE INDEX IF NOT EXISTS idx_ae_agent ON agent_events (agent_id, agent_seq);
CREATE INDEX IF NOT EXISTS idx_ae_type ON agent_events (event_type);
CREATE INDEX IF NOT EXISTS idx_ae_ts   ON agent_events (ts);
"""


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


class AgentJournal:
    """Thread-safe append-only event journal (never raises to callers)."""

    def __init__(self, db_path: Optional[str] = None):
        self.db_path = db_path or DEFAULT_DB
        self._lock = threading.Lock()
        self._conn: Optional[sqlite3.Connection] = None
        self._run_id: Optional[str] = None
        self._last_warn = 0.0

    # ------------------------------------------------------------- plumbing
    def _connect(self) -> Optional[sqlite3.Connection]:
        if self._conn is not None:
            return self._conn
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        conn = sqlite3.connect(self.db_path, timeout=10.0,
                               check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=10000")
        conn.executescript(_DDL)
        conn.commit()
        self._conn = conn
        return conn

    def _warn(self, msg: str) -> None:
        now = time.time()
        if now - self._last_warn > 60.0:
            self._last_warn = now
            logger.warning("agent_events: %s (further warnings "
                           "suppressed for 60s)", msg)

    def set_run_id(self, run_id: str) -> None:
        """Pin the run identity (benchmark runner); else auto-created."""
        if run_id:
            self._run_id = str(run_id)

    @property
    def run_id(self) -> str:
        if not self._run_id:
            self._run_id = "run-%s-%s" % (
                datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"),
                uuid.uuid4().hex[:6])
        return self._run_id

    # -------------------------------------------------------------- record
    def record(self, *, agent_id: str, event_type: str,
               status: Optional[str] = None,
               iteration: Optional[int] = None,
               attempt: Optional[int] = None,
               sim_time_ns: Optional[int] = None,
               correlation_id: Optional[str] = None,
               target_key: Optional[str] = None,
               payload: Optional[Dict[str, Any]] = None,
               run_id: Optional[str] = None) -> Optional[int]:
        """Append one event.  Returns event_id, or None on failure.

        Never raises (spec §17): journal problems are logged, not propagated.
        """
        try:
            if not str(agent_id or "").strip():
                raise ValueError("agent_id is required")
            if event_type not in EVENT_TYPES:
                raise ValueError(f"unknown event_type {event_type!r}")
            now = time.time()
            with self._lock:
                conn = self._connect()
                if conn is None:
                    return None
                rid = str(run_id or self.run_id)
                # spec §10: UNIQUE(agent_id, agent_seq) — the sequence is
                # monotonic per agent ACROSS runs (no per-run restart)
                cur = conn.execute(
                    "SELECT COALESCE(MAX(agent_seq), 0) + 1 "
                    "FROM agent_events WHERE agent_id = ?",
                    (str(agent_id),))
                seq = int(cur.fetchone()[0])
                payload_json = (json.dumps(payload, default=str)
                                if payload is not None else None)
                cur = conn.execute(
                    "INSERT INTO agent_events (run_id, agent_id, agent_seq,"
                    " iteration, attempt, event_type, status, occurred_at,"
                    " ts, sim_time_ns, correlation_id, target_key, payload)"
                    " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (rid, str(agent_id), seq, iteration, attempt,
                     event_type, status, _utc_now_iso(), now,
                     sim_time_ns, correlation_id, target_key, payload_json))
                conn.commit()
                return int(cur.lastrowid)
        except Exception as e:  # noqa: BLE001 — never break the caller
            self._warn(f"record failed: {e}")
            return None

    # --------------------------------------------------------------- reads
    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
        d = dict(row)
        raw = d.get("payload")
        if raw:
            try:
                d["payload"] = json.loads(raw)
            except Exception:  # noqa: BLE001
                pass
        return d

    def tail(self, after_id: int = 0, run_id: Optional[str] = None,
             agent_id: Optional[str] = None,
             limit: int = 500) -> List[Dict[str, Any]]:
        """Newest events with event_id > after_id, ordered ascending."""
        try:
            with self._lock:
                conn = self._connect()
                if conn is None:
                    return []
                sql = ("SELECT * FROM agent_events WHERE event_id > ?")
                args: List[Any] = [int(after_id)]
                if run_id:
                    sql += " AND run_id = ?"
                    args.append(str(run_id))
                if agent_id:
                    sql += " AND agent_id = ?"
                    args.append(str(agent_id))
                sql += " ORDER BY event_id ASC LIMIT ?"
                args.append(max(1, min(int(limit), 5000)))
                conn.row_factory = sqlite3.Row
                cur = conn.execute(sql, args)
                return [self._row_to_dict(r) for r in cur.fetchall()]
        except Exception as e:  # noqa: BLE001
            self._warn(f"tail failed: {e}")
            return []

    def states(self, run_id: Optional[str] = None,
               offline_after_s: float = 90.0) -> Dict[str, Any]:
        """Per-agent latest event + pending count + engine heartbeat.

        engine_online = any event from ANY agent within offline_after_s
        seconds (honest: journal traffic = benchmark engine is running).
        """
        try:
            with self._lock:
                conn = self._connect()
                if conn is None:
                    return {"engine_online": False, "agents": {},
                            "pending": {}, "updated_at": _utc_now_iso()}
                conn.row_factory = sqlite3.Row
                rid = run_id
                if not rid:
                    # readers (dashboard server) must see the latest run in
                    # the DB — not a process-local auto-created run id
                    row = conn.execute(
                        "SELECT run_id FROM agent_events "
                        "ORDER BY event_id DESC LIMIT 1").fetchone()
                    rid = row["run_id"] if row else self.run_id
                agents: Dict[str, Any] = {}
                pending: Dict[str, int] = {}
                last_ts = 0.0
                for row in conn.execute(
                        "SELECT e.* FROM agent_events e "
                        "JOIN (SELECT agent_id, MAX(agent_seq) AS s "
                        "      FROM agent_events WHERE run_id = ? "
                        "      GROUP BY agent_id) m "
                        "ON e.agent_id = m.agent_id AND e.agent_seq = m.s "
                        "AND e.run_id = ?",
                        (rid, rid)):
                    d = self._row_to_dict(row)
                    agents[d["agent_id"]] = {
                        "event_id": d["event_id"],
                        "agent_seq": d["agent_seq"],
                        "event_type": d["event_type"],
                        "status": d["status"],
                        "iteration": d["iteration"],
                        "occurred_at": d["occurred_at"],
                        "target_key": d["target_key"],
                        "payload": d.get("payload"),
                    }
                    last_ts = max(last_ts, float(d.get("ts") or 0))
                now = time.time()
                # pending: agents whose latest event is an open marker
                for aid, st in list(agents.items()):
                    if st["event_type"] in ("iteration.started",
                                            "llm.request.started",
                                            "order.submit.started",
                                            "agent.started") or \
                            st["status"] in ("started", "streaming"):
                        pending[aid] = 1
                    # per-agent liveness: stopped agents are OFFLINE even
                    # with a fresh timestamp (spec §11/§16)
                    row = conn.execute(
                        "SELECT ts FROM agent_events WHERE agent_id = ? "
                        "AND run_id = ? ORDER BY event_id DESC LIMIT 1",
                        (aid, rid)).fetchone()
                    age = (now - float(row["ts"])) if row else None
                    st["age_s"] = round(age, 1) if age is not None else None
                    st["online"] = bool(
                        age is not None and age <= offline_after_s
                        and st["event_type"] != "agent.stopped")
                engine_online = bool(last_ts and
                                     (now - last_ts) <= offline_after_s)
                return {
                    "engine_online": engine_online,
                    "heartbeat_age_s": (round(now - last_ts, 1)
                                        if last_ts else None),
                    "run_id": rid,
                    "agents": agents,
                    "pending": pending,
                    "updated_at": _utc_now_iso(),
                }
        except Exception as e:  # noqa: BLE001
            self._warn(f"states failed: {e}")
            return {"engine_online": False, "agents": {}, "pending": {},
                    "updated_at": _utc_now_iso()}

    def quota_panel(self) -> Dict[str, Any]:
        """Provider & Quota Monitor data (docs/LLM-PROVIDERS.md §7).

        Latest llm.quota.snapshot per agent (key-pool stats) + the latest
        quota STATE event per agent (failover/waiting/paused/resumed).
        Real journal rows only — never fabricated.
        """
        out: Dict[str, Any] = {"pools": {}, "last_events": {},
                               "updated_at": _utc_now_iso()}
        try:
            with self._lock:
                conn = self._connect()
                if conn is None:
                    return out
                conn.row_factory = sqlite3.Row
                for row in conn.execute(
                        "SELECT e.* FROM agent_events e JOIN "
                        "(SELECT agent_id, MAX(event_id) AS m "
                        " FROM agent_events WHERE event_type = "
                        "'llm.quota.snapshot' GROUP BY agent_id) s "
                        "ON e.event_id = s.m"):
                    d = self._row_to_dict(row)
                    out["pools"][d["agent_id"]] = {
                        "payload": d.get("payload") or {},
                        "at": d.get("occurred_at"), "run_id": d.get("run_id")}
                for row in conn.execute(
                        "SELECT e.* FROM agent_events e JOIN "
                        "(SELECT agent_id, MAX(event_id) AS m "
                        " FROM agent_events WHERE event_type IN "
                        "('llm.key.failover','llm.quota.waiting',"
                        "'llm.quota.paused','llm.quota.resumed') "
                        "GROUP BY agent_id) s ON e.event_id = s.m"):
                    d = self._row_to_dict(row)
                    out["last_events"][d["agent_id"]] = {
                        "event_type": d.get("event_type"),
                        "status": d.get("status"),
                        "payload": d.get("payload") or {},
                        "at": d.get("occurred_at")}
        except Exception as e:  # noqa: BLE001 — monitor must never break
            self._warn(f"quota_panel failed: {e}")
        return out


# process-wide singleton (server + strategy + runner + broker share it)
journal = AgentJournal()
