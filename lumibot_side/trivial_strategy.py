"""Trivial Lumibot strategy used to prove the ABIDES adapter (Phase 2).

Buys 10 shares on iteration 2, sells them all on iteration 6, prints cash /
position / price every iteration, then signals the runner to stop.
"""

from __future__ import annotations

from lumibot.strategies import Strategy


class TrivialBuySell(Strategy):
    def initialize(self, parameters: dict = None):
        self.phase = "wait_buy"
        self.iter = 0
        self.log = []

    def on_trading_iteration(self):
        self.iter += 1
        px = self.get_last_price("ABM")
        cash = self.cash
        pos = self.get_position("ABM")
        qty = int(pos.quantity) if pos else 0
        line = (
            f"iter={self.iter} time={self.get_datetime()} price={px} "
            f"cash={cash:.2f} position={qty} phase={self.phase}"
        )
        print(line, flush=True)
        self.log.append(line)

        if self.phase == "wait_buy" and self.iter >= 2 and px:
            order = self.create_order(asset="ABM", quantity=10, side="buy")
            self.submit_order(order)
            self.phase = "wait_sell"

        elif self.phase == "wait_sell" and self.iter >= 6:
            pos = self.get_position("ABM")
            if pos and int(pos.quantity) > 0:
                order = self.create_order(
                    asset="ABM", quantity=int(pos.quantity), side="sell"
                )
                self.submit_order(order)
            self.phase = "done"

    def should_stop(self) -> bool:
        return self.phase == "done"
