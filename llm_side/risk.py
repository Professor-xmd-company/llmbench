"""Risk rules — enforced in CODE, never trusted to the prompt.

Every rule is deterministic and testable; the LLM can only propose actions,
this module decides what is allowed.
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Any, Dict, Optional


@dataclass
class RiskRules:
    # per-order limits
    max_order_quantity: int = 50            # shares per order
    max_order_notional_usd: float = 20_000  # notional cap per order
    min_confidence: float = 0.5             # decisions below this are dropped
    # position limits
    max_position_quantity: int = 200        # absolute shares held
    max_position_notional_usd: float = 150_000
    # daily limits
    max_orders_per_day: int = 40
    max_daily_loss_usd: float = 5_000.0     # halt trading for the day beyond this
    # behaviour
    allow_short: bool = False
    flatten_before_close: bool = True       # force sell before session end
    # rate limiting (LLM calls)
    min_llm_interval_s: float = 2.0         # wall seconds between LLM calls/bot
    max_llm_calls_per_day: int = 500

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: Optional[Dict[str, Any]]) -> "RiskRules":
        if not d:
            return cls()
        known = {f for f in cls.__dataclass_fields__}
        return cls(**{k: v for k, v in d.items() if k in known})


@dataclass
class RiskDecision:
    approved: bool
    action: str                 # final action after risk (buy/sell/hold)
    quantity: int
    note: str = ""              # human-readable rule application
    rejected: bool = False      # True when the proposal was blocked entirely


class RiskEngine:
    def __init__(self, rules: RiskRules):
        self.rules = rules

    def evaluate(
        self,
        proposal: Dict[str, Any],
        *,
        cash: float,
        position_qty: int,
        last_price: Optional[float],
        orders_today: int,
        realized_pnl_today: float,
        halted: bool,
    ) -> RiskDecision:
        r = self.rules
        action = str(proposal.get("action", "hold")).lower()
        qty = int(proposal.get("quantity", 0) or 0)
        confidence = float(proposal.get("confidence", 0.0) or 0.0)

        # 1. global daily halt (loss limit)
        if halted or (realized_pnl_today is not None and
                      realized_pnl_today <= -abs(r.max_daily_loss_usd)):
            return RiskDecision(True, "hold", 0,
                                "daily loss limit reached — trading halted", False)

        # 2. invalid proposals
        if action not in ("buy", "sell", "hold"):
            return RiskDecision(False, "hold", 0, f"invalid action {action!r}", True)
        if action == "hold" or qty <= 0:
            return RiskDecision(True, "hold", 0, "hold", False)

        # 3. confidence gate
        if confidence < r.min_confidence:
            return RiskDecision(True, "hold", 0,
                                f"confidence {confidence} < {r.min_confidence}", False)

        # 4. orders-per-day cap
        if orders_today >= r.max_orders_per_day:
            return RiskDecision(True, "hold", 0, "max orders/day reached", False)

        # 5. quantity / notional caps (clip, do not reject)
        qty = min(qty, r.max_order_quantity)
        price = last_price or 0.0
        if price > 0 and qty * price > r.max_order_notional_usd:
            qty = int(r.max_order_notional_usd // price)
        if qty <= 0:
            return RiskDecision(True, "hold", 0, "quantity clipped to 0", False)

        # 6. position limits
        if action == "buy":
            if not r.allow_short and position_qty < 0:
                return RiskDecision(False, "hold", 0, "short blocked", True)
            held = max(position_qty, 0)
            if held + qty > r.max_position_quantity:
                qty = r.max_position_quantity - held
            if price > 0 and (held + qty) * price > r.max_position_notional_usd:
                qty = int((r.max_position_notional_usd / price) - held)
            if qty <= 0:
                return RiskDecision(True, "hold", 0, "position cap reached", False)
            if price > 0 and qty * price > cash:
                qty = int(cash // price)  # never spend money we do not have
                if qty <= 0:
                    return RiskDecision(True, "hold", 0, "insufficient cash", False)
        elif action == "sell":
            if not r.allow_short:
                qty = min(qty, max(position_qty, 0))
                if qty <= 0:
                    return RiskDecision(True, "hold", 0, "nothing to sell", False)

        note = f"approved {action} {qty}"
        if qty != int(proposal.get("quantity", 0) or 0):
            note = (f"clipped {action} {proposal.get('quantity')}→{qty} "
                    f"(risk rules)")
        return RiskDecision(True, action, qty, note, False)
