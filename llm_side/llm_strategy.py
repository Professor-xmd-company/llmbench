"""LLMStrategy — the core Phase-3 component.

Flow per trading iteration:
  1. build a strict prompt (market snapshot, position, rules, recent history)
  2. rate-limit check (wall-clock min interval + per-sim-day call budget)
  3. call the provider with retries/backoff; parse STRICT JSON
     (action, quantity, reasoning, confidence)
  4. risk engine approves/clips/holds — enforced in code
  5. submit order through the Phase-2 adapter (real ABIDES book)
  6. log every attempt and outcome to SQLite (data/db/decisions.db)

Failure policy: invalid output or provider errors → exponential backoff
retries → after max_retries the bot HOLDS for this iteration.  It never
crashes the run.
"""

from __future__ import annotations

import json
import time
from typing import Any, Dict, List, Optional

from lumibot.strategies import Strategy

from llm_side.agent_events import journal
from llm_side.decisions_db import DecisionLog
from llm_side.provider import LLMError, LLMProvider
from llm_side.risk import RiskEngine, RiskRules

SCHEMA_KEYS = {"action", "quantity", "reasoning", "confidence"}
ACTIONS = {"buy", "sell", "hold"}


def parse_strict_json(raw: str) -> Dict[str, Any]:
    """Extract the single JSON object and validate the exact schema.

    Raises ValueError on anything that is not a conforming decision object.
    """
    if not raw or not raw.strip():
        raise ValueError("empty response")
    s = raw.strip()
    start, end = s.find("{"), s.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object found")
    try:
        obj = json.loads(s[start:end + 1])
    except json.JSONDecodeError as e:
        raise ValueError(f"invalid JSON: {e}") from e
    if not isinstance(obj, dict):
        raise ValueError("JSON is not an object")
    keys = set(obj.keys())
    if keys != SCHEMA_KEYS:
        raise ValueError(f"schema mismatch: got {sorted(keys)}, "
                         f"required {sorted(SCHEMA_KEYS)}")
    action = obj["action"]
    if not isinstance(action, str) or action.lower() not in ACTIONS:
        raise ValueError(f"invalid action {action!r}")
    qty = obj["quantity"]
    if not isinstance(qty, (int, float)) or isinstance(qty, bool):
        raise ValueError(f"invalid quantity {qty!r}")
    if int(qty) != qty or qty < 0:
        raise ValueError(f"quantity must be a non-negative integer: {qty!r}")
    if not isinstance(obj["reasoning"], str):
        raise ValueError("reasoning must be a string")
    conf = obj["confidence"]
    if not isinstance(conf, (int, float)) or isinstance(conf, bool):
        raise ValueError(f"invalid confidence {conf!r}")
    if not 0.0 <= float(conf) <= 1.0:
        raise ValueError("confidence must be within [0,1]")
    return {
        "action": action.lower(),
        "quantity": int(qty),
        "reasoning": obj["reasoning"][:2000],
        "confidence": float(conf),
    }


class LLMStrategy(Strategy):
    """A Lumibot strategy whose decisions come from an LLM provider."""

    # NOTE: strategy_executor calls initialize(**parameters_subset), so each
    # accepted parameter must be an explicit keyword argument.
    def initialize(self, bot_name: str = "bot", provider: LLMProvider = None,
                   rules: dict = None, db: DecisionLog = None,
                   interval_s: float = 60, max_retries: int = 3,
                   backoff_base_s: float = 1.0, history_limit: int = 8,
                   bars_shown: int = 10, symbol: str = "ABM",
                   llm_timeout_s: float = 30.0,
                   **_ignored) -> None:
        if provider is None:
            raise ValueError("LLMStrategy requires a 'provider' parameter")
        self.bot_name: str = bot_name
        self.provider: LLMProvider = provider
        self.symbol: str = symbol
        self.rules: RiskRules = RiskRules.from_dict(rules)
        self.risk = RiskEngine(self.rules)
        self.db: DecisionLog = db or DecisionLog()
        self.interval_s: float = float(interval_s)
        self.max_retries: int = int(max_retries)
        self.backoff_base_s: float = float(backoff_base_s)
        self.history_limit: int = int(history_limit)
        self.bars_shown: int = int(bars_shown)
        self.llm_timeout_s: float = float(llm_timeout_s)
        self.last_state: Optional[Dict[str, Any]] = None

        self.iteration: int = 0
        self._last_llm_wall: float = 0.0
        self._last_rl_log: float = 0.0
        self._llm_calls_today: int = 0
        self._orders_today: int = 0
        self._realized_pnl_today: float = 0.0
        self._halted: bool = False
        self._decision_history: List[Dict[str, Any]] = []
        self._pending_order_day: Optional[int] = None
        self.last_decision: Optional[Dict[str, Any]] = None
        self._sim_day: Optional[int] = None
        # Quota-aware key pool bridge (docs/LLM-PROVIDERS.md): failover /
        # waiting / paused / resumed enter the journal under THIS agent so
        # the spider shows honest waiting states — never raw429 error spam.
        self._pool_sim_ns: Optional[int] = None
        if hasattr(self.provider, "set_event_sink"):
            self.provider.set_event_sink(self._pool_event)

    def _pool_event(self, event_type: str, payload: Dict[str, Any]) -> None:
        status = {"llm.key.failover": "degraded",
                  "llm.quota.waiting": "waiting",
                  "llm.quota.paused": "paused",
                  "llm.quota.resumed": "resumed"}.get(event_type, "ok")
        journal.record(
            agent_id=self.bot_name, event_type=event_type, status=status,
            iteration=self.iteration, sim_time_ns=self._pool_sim_ns,
            target_key=f"llm.quota:{self.bot_name}",
            payload=dict(payload))

    # ------------------------------------------------------------------ utils
    def _now_label(self) -> str:
        try:
            return self.get_datetime().isoformat()
        except Exception:
            return "?"

    def _daily_reset(self) -> None:
        """Reset per-sim-day counters when the session date changes."""
        try:
            day = self.get_datetime().date().isoformat()
        except Exception:
            return
        if day != self._sim_day:
            self._sim_day = day
            self._llm_calls_today = 0
            self._orders_today = 0
            self._realized_pnl_today = 0.0
            self._halted = False

    # ----------------------------------------------------------------- prompt
    def build_prompt(self) -> str:
        # self.last_state is injected by AbidesRunner (Phase-2 snapshot)
        snap = getattr(self, "last_state", None) or {}
        market = snap.get("market") or {}
        bars = (snap.get("bars") or [])[-self.bars_shown:]
        session = snap.get("session") or {}
        price = market.get("last_trade_cents")
        price_usd = (price / 100.0) if price else None

        pos = self.get_position(self.symbol)
        pos_qty = int(pos.quantity) if pos else 0
        cash = float(self.cash)

        bar_lines = []
        for b in bars:
            bar_lines.append(
                f"  t={b.get('label')} o={b.get('open')} h={b.get('high')} "
                f"l={b.get('low')} c={b.get('close')} v={b.get('volume')}"
            )
        hist_lines = []
        for h in self._decision_history[-self.history_limit:]:
            hist_lines.append(
                f"  iter={h.get('iteration')} {h.get('action')}x{h.get('quantity')} "
                f"→ {h.get('outcome')} ({h.get('note', '')})"
            )

        rules = self.rules
        prompt = f"""You are trading bot '{self.bot_name}' in a simulated limit-order market.
Return ONE decision about the next order. You have NO memory between calls.

MARKET
  symbol: {self.symbol}
  sim_time: {self._now_label()} (session open: {session.get('is_open')})
  last_price: {price_usd}
  bid: {(market.get('bid_cents') or 0)/100 if market.get('bid_cents') else None} x ask: {(market.get('ask_cents') or 0)/100 if market.get('ask_cents') else None}
  spread_cents: {market.get('spread_cents')}
  volume_today: {market.get('volume_today')}

ACCOUNT
  cash: {cash:.2f}
  position: {pos_qty}
  realized_pnl_today: {self._realized_pnl_today:.2f}
  orders_today: {self._orders_today}/{rules.max_orders_per_day}
  trading_halted: {self._halted}

RECENT BARS (open/high/low/close/volume)
{chr(10).join(bar_lines) if bar_lines else '  (none)'}

YOUR RECENT DECISIONS
{chr(10).join(hist_lines) if hist_lines else '  (none)'}

HARD LIMITS (already enforced in code — violating them wastes a turn)
  max_order_quantity={rules.max_order_quantity}, max_position={rules.max_position_quantity},
  max_order_notional={rules.max_order_notional_usd}, min_confidence={rules.min_confidence},
  allow_short={rules.allow_short}

Respond with ONLY a single JSON object, no prose, exactly these keys:
{{"action": "buy"|"sell"|"hold", "quantity": <int >= 0>, "reasoning": "<short>", "confidence": <0..1>}}"""
        return prompt

    # -------------------------------------------------------------- LLM call
    def _rate_limit_ok(self) -> bool:
        now = time.time()
        if now - self._last_llm_wall < self.rules.min_llm_interval_s:
            return False
        if self._llm_calls_today >= self.rules.max_llm_calls_per_day:
            return False
        return True

    def _call_llm(self, prompt: str, sim_ns: Optional[int]) -> Dict[str, Any]:
        """Call provider with retries/backoff; returns parsed decision dict.

        Never raises — returns {"_failed": True, "_error": ...} after retries.
        """
        last_err = ""
        self._pool_sim_ns = sim_ns      # pool events carry this iteration's time
        for attempt in range(1, self.max_retries + 1):
            t0 = time.time()
            quota_stop = False
            raw = ""
            status = "invalid"
            err = None
            # spider event contract (spec §12): one llm.request per real
            # provider call — started before, completed/failed after
            corr = f"{self.bot_name}:{self.iteration}:{attempt}"
            journal.record(
                agent_id=self.bot_name, event_type="llm.request.started",
                status="started", iteration=self.iteration, attempt=attempt,
                sim_time_ns=sim_ns, correlation_id=corr,
                target_key=f"llm.streaming:{corr}",
                payload={"provider": self.provider.name,
                         "model": self.provider.model,
                         "prompt_chars": len(prompt)})
            try:
                raw = self.provider.complete(
                    prompt, timeout=float(self.llm_timeout_s))
                decision = parse_strict_json(raw)
                latency = (time.time() - t0) * 1000
                row_id = self.db.log(
                    sim_time_ns=sim_ns, bot=self.bot_name, iteration=self.iteration,
                    attempt=attempt, provider=self.provider.name,
                    model=self.provider.model, prompt_chars=len(prompt),
                    raw_response=raw[:8000], status="ok",
                    action=decision["action"], quantity=decision["quantity"],
                    confidence=decision["confidence"],
                    reasoning=decision["reasoning"], latency_ms=round(latency, 1),
                )
                journal.record(
                    agent_id=self.bot_name,
                    event_type="llm.request.completed", status="completed",
                    iteration=self.iteration, attempt=attempt,
                    sim_time_ns=sim_ns, correlation_id=corr,
                    target_key=f"llm.tokens:{corr}",
                    payload={"latency_ms": round(latency, 1),
                             "decision_row": row_id})
                self._last_llm_wall = time.time()
                self._llm_calls_today += 1
                decision["_attempt"] = attempt
                return decision
            except LLMError as e:
                status = "error"
                err = str(e)
                if not err.startswith("QUOTA_"):
                    # real failure — record it.  QUOTA_WAITING/PAUSED already
                    # emitted honest pool events; do NOT double them as errors
                    # (plan §7: no raw429 error spam in the UI).
                    journal.record(
                        agent_id=self.bot_name, event_type="llm.request.failed",
                        status="error", iteration=self.iteration, attempt=attempt,
                        sim_time_ns=sim_ns, correlation_id=corr,
                        target_key=f"llm.streaming:{corr}",
                        payload={"error": str(e)[:160], "kind": "LLMError"})
                # QUOTA_WAITING / QUOTA_PAUSED: backoff retries are pointless.
                # HOLD this iteration (fresh market snapshot next round, so
                # no decision or order is ever duplicated).
                quota_stop = err.startswith("QUOTA_")
            except ValueError as e:
                status = "invalid"
                err = str(e)
            latency = (time.time() - t0) * 1000
            last_err = err or "unknown"
            # QUOTA_* stops never reached the provider — no attempt row
            # (the caller logs the honest hold below) and no daily-call
            # budget burned; logging them as 'error' was the repeating
            # self-generated error spam the operator banned (plan §7).
            row_id = None
            if not quota_stop:
                row_id = self.db.log(
                    sim_time_ns=sim_ns, bot=self.bot_name,
                    iteration=self.iteration,
                    attempt=attempt, provider=self.provider.name,
                    model=self.provider.model, prompt_chars=len(prompt),
                    raw_response=(raw or "")[:8000], status=status,
                    error=last_err, latency_ms=round(latency, 1),
                )
            if status == "invalid":
                # the provider call itself completed; the decision was not
                # conforming — request completion precedes decision.invalid
                journal.record(
                    agent_id=self.bot_name,
                    event_type="llm.request.completed", status="completed",
                    iteration=self.iteration, attempt=attempt,
                    sim_time_ns=sim_ns, correlation_id=corr,
                    target_key=f"llm.tokens:{corr}",
                    payload={"latency_ms": round(latency, 1)})
                journal.record(
                    agent_id=self.bot_name, event_type="decision.invalid",
                    status="invalid", iteration=self.iteration,
                    attempt=attempt, sim_time_ns=sim_ns, correlation_id=corr,
                    target_key=f"decisions.decision-row:{row_id}",
                    payload={"error": str(err)[:160], "attempt": attempt})
            self._last_llm_wall = time.time()
            if not quota_stop:      # no provider call was made
                self._llm_calls_today += 1
            if quota_stop:
                break
            if attempt < self.max_retries:
                time.sleep(self.backoff_base_s * (2 ** (attempt - 1)))
        return {"_failed": True, "_error": last_err}

    # ------------------------------------------------------------- execution
    def _execute(self, action: str, quantity: int, decision: Dict[str, Any]) -> str:
        symbol = self.symbol
        try:
            if action == "buy" and quantity > 0:
                order = self.create_order(symbol, quantity, "buy")
                # attribution ref: the decision row for (bot, iteration) —
                # plumbed to the gateway and back on fills, never guessed
                try:
                    order.crimson_decision_iteration = int(self.iteration)
                    order.crimson_agent = self.bot_name
                except Exception:  # noqa: BLE001 — optional metadata only
                    pass
                self.submit_order(order)
                self._orders_today += 1
                return "order_submitted"
            if action == "sell" and quantity > 0:
                order = self.create_order(symbol, quantity, "sell")
                try:
                    order.crimson_decision_iteration = int(self.iteration)
                    order.crimson_agent = self.bot_name
                except Exception:  # noqa: BLE001 — optional metadata only
                    pass
                self.submit_order(order)
                self._orders_today += 1
                return "order_submitted"
        except Exception as e:  # noqa: BLE001 - order path must not crash the run
            self.log_message(f"order submit failed: {e}")
            return f"submit_error: {e}"
        return "hold"

    # ----------------------------------------------------------------- main
    def on_trading_iteration(self) -> None:
        self._daily_reset()
        self.iteration += 1
        sim_ns = None
        try:
            import pandas as pd
            sim_ns = int(pd.Timestamp(self.get_datetime()).value)
        except Exception:
            pass

        prompt = self.build_prompt()

        # ---- rate limit (does not consume an LLM call) ----
        if not self._rate_limit_ok():
            # throttle: one rate_limited row per minute per bot — the gate
            # fires every fast iteration and used to flood decisions.db with
            # identical self-generated rows (operator: no duplicate spam),
            # which also pushed real decisions out of the prompt history
            if time.time() - getattr(self, "_last_rl_log", 0.0) >= 60.0:
                self._last_rl_log = time.time()
                self.db.log(sim_time_ns=sim_ns, bot=self.bot_name,
                            iteration=self.iteration, attempt=0,
                            provider=self.provider.name,
                            model=self.provider.model,
                            prompt_chars=len(prompt), status="rate_limited")
                self._remember({"iteration": self.iteration, "action": "hold",
                                "quantity": 0, "outcome": "rate_limited"})
            return

        decision = self._call_llm(prompt, sim_ns)

        # Provider & Quota Monitor: one pool snapshot per iteration so the
        # dashboard always shows fresh key-pool state (never fabricated).
        if callable(getattr(self.provider, "stats", None)):
            journal.record(
                agent_id=self.bot_name, event_type="llm.quota.snapshot",
                status="ok", iteration=self.iteration, sim_time_ns=sim_ns,
                target_key=f"llm.quota:{self.bot_name}",
                payload=self.provider.stats())

        if decision.get("_failed"):
            self.db.log(sim_time_ns=sim_ns, bot=self.bot_name,
                        iteration=self.iteration, attempt=0,
                        provider=self.provider.name, model=self.provider.model,
                        prompt_chars=len(prompt), status="hold",
                        error=f"retries exhausted: {decision.get('_error')}")
            self._remember({"iteration": self.iteration, "action": "hold",
                            "quantity": 0, "outcome": "retries_exhausted_hold",
                            "note": str(decision.get("_error"))[:120]})
            self.last_decision = {"action": "hold", "quantity": 0,
                                  "reasoning": "retries exhausted", "error": decision.get("_error")}
            return

        # ---- risk (code-enforced) ----
        state = getattr(self, "last_state", None) or {}
        market = state.get("market") or {}
        last_price = (market.get("last_trade_cents") or 0) / 100.0 or None
        pos = self.get_position(self.symbol)
        rd = self.risk.evaluate(
            decision,
            cash=float(self.cash),
            position_qty=int(pos.quantity) if pos else 0,
            last_price=last_price,
            orders_today=self._orders_today,
            realized_pnl_today=self._realized_pnl_today,
            halted=self._halted,
        )

        # spider event contract (spec §12): risk.evaluated precedes any
        # order.submit.* emission from the broker
        if rd.rejected:
            _risk_status = "rejected"
        elif rd.action == "hold":
            _risk_status = "hold"
        elif (rd.action, rd.quantity) != (decision.get("action"),
                                          decision.get("quantity")):
            _risk_status = "adjusted"
        else:
            _risk_status = "approved"
        journal.record(
            agent_id=self.bot_name, event_type="risk.evaluated",
            status=_risk_status, iteration=self.iteration,
            attempt=decision.get("_attempt", 1), sim_time_ns=sim_ns,
            target_key="risk-meter",
            payload={"note": str(rd.note or "")[:160],
                     "action": rd.action, "quantity": rd.quantity,
                     "requested_action": decision.get("action"),
                     "requested_quantity": decision.get("quantity")})

        if rd.rejected:
            status = "risk_rejected"
            outcome = "risk_rejected"
        elif rd.action == "hold":
            status = "hold"
            outcome = f"hold ({rd.note})"
        else:
            outcome = self._execute(rd.action, rd.quantity, decision)
            status = "ok" if outcome == "order_submitted" else "error"

        if rd.note and rd.note not in ("hold",):
            self.db.log(sim_time_ns=sim_ns, bot=self.bot_name,
                        iteration=self.iteration, attempt=decision.get("_attempt", 1),
                        provider=self.provider.name, model=self.provider.model,
                        prompt_chars=len(prompt), status=status,
                        action=rd.action, quantity=rd.quantity,
                        confidence=decision.get("confidence"),
                        reasoning=decision.get("reasoning"),
                        risk_note=rd.note)

        self._remember({
            "iteration": self.iteration, "action": rd.action,
            "quantity": rd.quantity, "outcome": outcome, "note": rd.note,
        })
        self.last_decision = {
            "action": rd.action, "quantity": rd.quantity,
            "reasoning": decision.get("reasoning"), "note": rd.note,
            "confidence": decision.get("confidence"), "attempt": decision.get("_attempt"),
        }

    def _remember(self, entry: Dict[str, Any]) -> None:
        self._decision_history.append(entry)
        if len(self._decision_history) > 50:
            self._decision_history = self._decision_history[-50:]
