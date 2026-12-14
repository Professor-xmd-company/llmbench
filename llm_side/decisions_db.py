"""SQLite decision log — every LLM call and its outcome is persisted.

Schema (one row per attempt):

    id, wall_ts, sim_time_ns, bot, iteration, attempt, provider, model,
    prompt_chars, raw_response, status, action, quantity, confidence,
    reasoning, error, latency_ms, risk_note
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional

DB_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "db")
DEFAULT_DB = os.path.join(DB_DIR, "decisions.db")

_DDL = """
CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wall_ts REAL NOT NULL,
    sim_time_ns INTEGER,
    bot TEXT NOT NULL,
    iteration INTEGER,
    attempt INTEGER NOT NULL,
    provider TEXT,
    model TEXT,
    prompt_chars INTEGER,
    raw_response TEXT,
    status TEXT NOT NULL,          -- ok | invalid | error | rate_limited | risk_rejected | hold
    action TEXT,
    quantity INTEGER,
    confidence REAL,
    reasoning TEXT,
    error TEXT,
    latency_ms REAL,
    risk_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_decisions_bot_ts ON decisions(bot, wall_ts);
CREATE INDEX IF NOT EXISTS idx_decisions_status ON decisions(status);
"""


class DecisionLog:
    def __init__(self, db_path: Optional[str] = None):
        self.db_path = db_path or DEFAULT_DB
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(_DDL)
        self._conn.commit()

    def log(self, **cols: Any) -> int:
        allowed = {
            "wall_ts", "sim_time_ns", "bot", "iteration", "attempt", "provider",
            "model", "prompt_chars", "raw_response", "status", "action",
            "quantity", "confidence", "reasoning", "error", "latency_ms",
            "risk_note",
        }
        cols.setdefault("wall_ts", time.time())
        cols = {k: v for k, v in cols.items() if k in allowed}
        with self._lock:
            keys = list(cols.keys())
            cur = self._conn.execute(
                f"INSERT INTO decisions ({','.join(keys)}) "
                f"VALUES ({','.join('?' * len(keys))})",
                [cols[k] for k in keys],
            )
            self._conn.commit()
            return int(cur.lastrowid)

    def rows(self, limit: int = 100, bot: Optional[str] = None,
             status: Optional[str] = None) -> List[Dict[str, Any]]:
        q = "SELECT * FROM decisions"
        args: List[Any] = []
        conds = []
        if bot:
            conds.append("bot = ?")
            args.append(bot)
        if status:
            conds.append("status = ?")
            args.append(status)
        if conds:
            q += " WHERE " + " AND ".join(conds)
        q += " ORDER BY id DESC LIMIT ?"
        args.append(limit)
        with self._lock:
            cur = self._conn.execute(q, args)
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, r)) for r in cur.fetchall()]

    def count(self, status: Optional[str] = None, bot: Optional[str] = None) -> int:
        q = "SELECT COUNT(*) FROM decisions"
        args: List[Any] = []
        conds = []
        if status:
            conds.append("status = ?")
            args.append(status)
        if bot:
            conds.append("bot = ?")
            args.append(bot)
        if conds:
            q += " WHERE " + " AND ".join(conds)
        with self._lock:
            return int(self._conn.execute(q, args).fetchone()[0])

    def summary(self) -> Dict[str, Any]:
        with self._lock:
            cur = self._conn.execute(
                "SELECT status, COUNT(*) FROM decisions GROUP BY status")
            by_status = dict(cur.fetchall())
            cur = self._conn.execute(
                "SELECT COUNT(*), MIN(wall_ts), MAX(wall_ts) FROM decisions")
            total, first, last = cur.fetchone()
        return {"total": total or 0, "by_status": by_status,
                "first_ts": first, "last_ts": last, "db_path": self.db_path}

    def close(self) -> None:
        with self._lock:
            self._conn.close()
