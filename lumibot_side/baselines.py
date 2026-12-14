"""Baseline strategies (Phase 5): random, MA-crossover, buy-and-hold.

All baselines are plain Lumibot strategies with no LLM.  They receive the
same snapshot (`last_state`), same starting cash, same interval, and the
same risk-free execution path (AbidesBroker → real ABIDES book) as LLM bots.
"""

from __future__ import annotations

import random
from typing import Any, Dict, Optional

from lumibot.strategies import Strategy


class _Baseline(Strategy):
    """Shared plumbing: symbol, snapshot access, per-day init."""

    def initialize(self, symbol: str = "ABM", seed: int = 42,
                   interval_s: float = 60, **_ignored) -> None:
        self.symbol = symbol
        self.interval_s = float(interval_s)
        self.rng = random.Random(seed)
        self.iteration = 0
        self.last_state: Optional[Dict[str, Any]] = None
        self._started = False

    # -- helpers ----------------------------------------------------------
    def _price(self) -> Optional[float]:
        snap = getattr(self, "last_state", None) or {}
        m = snap.get("market") or {}
        c = m.get("last_trade_cents")
        return (c / 100.0) if c else None

    def _bars(self) -> list:
        snap = getattr(self, "last_state", None) or {}
        return snap.get("bars") or []

    def _pos_qty(self) -> int:
        p = self.get_position(self.symbol)
        return int(p.quantity) if p else 0

    def _submit(self, qty: int, side: str) -> str:
        if qty <= 0:
            return "hold"
        try:
            self.submit_order(self.create_order(self.symbol, qty, side))
            return f"{side} {qty}"
        except Exception as e:  # noqa: BLE001 - never crash the run
            self.log_message(f"baseline order failed: {e}")
            return "error"


class RandomStrategy(_Baseline):
    """Seeded random decisions (uniform over buy/sell/hold, fixed size)."""

    def initialize(self, symbol: str = "ABM", seed: int = 42,
                   interval_s: float = 60, order_quantity: int = 5,
                   trade_probability: float = 0.5, **kw) -> None:
        super().initialize(symbol=symbol, seed=seed, interval_s=interval_s, **kw)
        self.order_quantity = int(order_quantity)
        self.trade_probability = float(trade_probability)

    def on_trading_iteration(self) -> None:
        self.iteration += 1
        if self.rng.random() > self.trade_probability:
            return
        action = self.rng.choice(["buy", "sell"])
        if action == "buy":
            self._submit(self.order_quantity, "buy")
        else:
            self._submit(min(self.order_quantity, self._pos_qty()), "sell")


class BuyHoldStrategy(_Baseline):
    """Buy once at the first opportunity, then hold until the end."""

    def initialize(self, symbol: str = "ABM", seed: int = 42,
                   interval_s: float = 60, order_quantity: int = 50, **kw) -> None:
        super().initialize(symbol=symbol, seed=seed, interval_s=interval_s, **kw)
        self.order_quantity = int(order_quantity)
        self.bought = False

    def on_trading_iteration(self) -> None:
        self.iteration += 1
        if self.bought:
            return
        # spend at most ~90% of cash at the current price
        price = self._price() or 0.0
        if price <= 0:
            return
        qty = min(self.order_quantity, int((float(self.cash) * 0.9) // price))
        if qty <= 0:
            self.bought = True
            return
        res = self._submit(qty, "buy")
        if res.startswith("buy"):
            self.bought = True


class MACrossoverStrategy(_Baseline):
    """Classic fast/slow simple-moving-average crossover on gateway bars."""

    def initialize(self, symbol: str = "ABM", seed: int = 42,
                   interval_s: float = 60, fast: int = 5, slow: int = 20,
                   order_quantity: int = 5, **kw) -> None:
        super().initialize(symbol=symbol, seed=seed, interval_s=interval_s, **kw)
        self.fast = int(fast)
        self.slow = int(slow)
        self.order_quantity = int(order_quantity)
        self._prev_diff: Optional[float] = None

    @staticmethod
    def _sma(closes: list, n: int) -> Optional[float]:
        if len(closes) < n:
            return None
        return sum(closes[-n:]) / n

    def on_trading_iteration(self) -> None:
        self.iteration += 1
        closes = [b.get("close") for b in self._bars()
                  if isinstance(b.get("close"), (int, float))]
        f = self._sma(closes, self.fast)
        s = self._sma(closes, self.slow)
        if f is None or s is None:
            return
        diff = f - s
        if self._prev_diff is not None:
            pos = self._pos_qty()
            # golden cross: fast crosses above slow -> buy
            if self._prev_diff <= 0 < diff:
                self._submit(self.order_quantity, "buy")
            # death cross: fast crosses below slow -> sell
            elif self._prev_diff >= 0 > diff and pos > 0:
                self._submit(min(self.order_quantity, pos), "sell")
        self._prev_diff = diff
