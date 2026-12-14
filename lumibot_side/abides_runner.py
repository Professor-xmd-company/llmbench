"""AbidesRunner: drives one or more Lumibot Strategies against the ABIDES gateway.

One iteration = one decision interval of *simulated* time:

    read state (paused at T)  ->  every strategy.on_trading_iteration()
    ->  submit/cancel orders (applied at T)
    ->  advance(T + interval)  ->  sync fills/positions/cash  ->  repeat

All strategies observe the SAME paused snapshot each iteration (fairness:
identical information), and each receives the Phase-2 `last_state` dict for
prompt building.

The runner never sleeps on wall clock; it only stops when the benchmark's
simulated days are exhausted, an external stop is requested, or a strategy
signals completion.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Callable, List, Optional

from abides_broker import AbidesBroker
from abides_datasource import AbidesDataSource
from gateway_client import GatewayClient

logger = logging.getLogger("llmbench.runner")


class AbidesRunner:
    def __init__(
        self,
        strategy: Any = None,
        broker: AbidesBroker = None,
        datasource: AbidesDataSource = None,
        client: GatewayClient = None,
        interval_s: float = 60.0,
        stop_when: Optional[Callable[[Any], bool]] = None,
        on_iteration: Optional[Callable[[int, dict], None]] = None,
        max_iterations: Optional[int] = None,
        strategies: Optional[List[Any]] = None,
        stacks: Optional[List[dict]] = None,
    ):
        """stacks: optional list of {"strategy", "broker", "ds", "client"}
        per bot.  When given, it overrides strategy/broker/datasource.
        Bots in one runner share the paused snapshot (shared-market mode).
        """
        if stacks:
            self.stacks = stacks
        else:
            # legacy single-bot construction (+ optional extra strategies
            # sharing the same broker/datasource/client)
            extra = [s for s in (strategies or [])
                     if strategy is None or s is not strategy]
            self.stacks = [{"strategy": strategy, "broker": broker,
                            "ds": datasource, "client": client}]
            for s in extra:
                self.stacks.append({"strategy": s, "broker": broker,
                                    "ds": datasource, "client": client})
        self.strategies: List[Any] = [st["strategy"] for st in self.stacks
                                      if st.get("strategy") is not None]
        self.strategy = self.strategies[0] if self.strategies else None
        self.broker = (self.stacks[0]["broker"] if self.stacks else None)
        self.ds = (self.stacks[0]["ds"] if self.stacks else None)
        self.client = client or (self.stacks[0]["client"] if self.stacks else None)
        self.interval_s = float(interval_s)
        self.stop_when = stop_when
        self.on_iteration = on_iteration
        self.max_iterations = max_iterations
        self.iterations = 0
        self.stop_requested = False
        self.last_state: Optional[dict] = None

    # ------------------------------------------------------------------
    def _sync(self) -> dict:
        state = self.client.state(tape_limit=200, bar_interval=int(self.interval_s),
                                  bar_length=400)
        day = state.get("day_index")
        for st in self.stacks:
            ds, broker, strat = st.get("ds"), st.get("broker"), st.get("strategy")
            if ds is not None:
                ds.sync_time(state)
            if broker is None:
                continue
            if day != getattr(broker, "_last_session_day", None):
                broker.sync_expired_orders()
                broker._last_session_day = day
            broker.sync_fills()
            if strat is not None:
                try:
                    broker.refresh_positions(strat)
                except Exception:
                    logger.exception("refresh_positions failed")
                try:
                    strat.update_broker_balances(force_update=True)
                except Exception:
                    logger.exception("update_broker_balances failed")
        self.last_state = state
        return state

    def _inject_state(self) -> None:
        for s in self.strategies:
            try:
                s.last_state = self.last_state
            except Exception:
                pass

    def _initialize_strategies(self) -> None:
        for s in self.strategies:
            params = getattr(s, "parameters", None) or {}
            try:
                if params:
                    s.initialize(**params)
                else:
                    s.initialize()
            except TypeError:
                try:
                    s.initialize(parameters=params)
                except Exception:
                    logger.exception("strategy.initialize failed (continuing)")
            except Exception:
                logger.exception("strategy.initialize failed (continuing)")

    def record_equity(self) -> dict:
        """Per-bot equity = cash + position * mid (for fairness/leaderboard)."""
        snap = self.last_state or {}
        m = snap.get("market") or {}
        mid = m.get("mid_cents") or m.get("last_trade_cents") or 0
        out = {}
        for st in self.stacks:
            s = st.get("strategy")
            if s is None:
                continue
            try:
                pos = s.get_position(getattr(s, "symbol", "ABM"))
                qty = int(pos.quantity) if pos else 0
                cash = float(s.cash)
                out[getattr(s, "_name", "bot")] = {
                    "cash": round(cash, 2),
                    "position_qty": qty,
                    "equity": round(cash + qty * (mid / 100.0), 2),
                }
            except Exception:
                logger.exception("equity record failed")
        return out

    # ------------------------------------------------------------------
    def run(self) -> dict:
        st = self._sync()
        self._initialize_strategies()

        summary = {"iterations": 0, "stopped_reason": None}

        while not self.stop_requested:
            st = self.last_state or self._sync()
            self._inject_state()
            sess = st.get("session") or {}

            # ---- outside a session: jump to the next open (or finish) -----
            if not sess.get("is_open"):
                nxt = sess.get("next_open_ns")
                if nxt is None:
                    summary["stopped_reason"] = "days_exhausted"
                    break
                res = self.client.advance(to_ns=int(nxt))
                if res.get("days_exhausted"):
                    self._sync()
                    summary["stopped_reason"] = "days_exhausted"
                    break
                self._sync()
                continue

            # ---- decision point: kernel paused at exactly `now` -----------
            for s in self.strategies:
                try:
                    s.on_trading_iteration()
                except Exception:
                    logger.exception("on_trading_iteration raised; continuing")
            self.iterations += 1
            summary["iterations"] = self.iterations

            if self.on_iteration:
                try:
                    self.on_iteration(self.iterations, self.last_state or {})
                except Exception:
                    logger.exception("on_iteration callback failed")

            if self.stop_when is not None:
                try:
                    if self.stop_when(self.strategy):
                        summary["stopped_reason"] = "strategy_stop"
                        break
                except Exception:
                    logger.exception("stop_when failed")

            if self.max_iterations and self.iterations >= self.max_iterations:
                summary["stopped_reason"] = "max_iterations"
                break

            # ---- advance simulated time by one decision interval ---------
            res = self.client.advance(seconds=self.interval_s)
            self._sync()
            if res.get("days_exhausted"):
                summary["stopped_reason"] = "days_exhausted"
                break

        # settle: give orders submitted in the last iteration one interval of
        # simulated time to reach the book and fill, then sync the result
        if summary["stopped_reason"] not in ("days_exhausted", None):
            try:
                sess = (self.last_state or {}).get("session") or {}
                if sess.get("is_open"):
                    self.client.advance(seconds=self.interval_s)
                    self._sync()
            except Exception:
                logger.exception("settle advance failed")

        # final snapshot for reporting
        try:
            self.last_state = self._sync()
            self._inject_state()
        except Exception:
            logger.exception("final sync failed")
        summary["final_state"] = self.last_state
        return summary
