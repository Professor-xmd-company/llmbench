"""GatewayAgent: an ABIDES TradingAgent that hosts benchmark bot sub-accounts.

The gateway is a real participant in the simulated market:

* orders from bots go through the normal ABIDES message path
  (LimitOrderMsg / MarketOrderMsg / CancelOrderMsg -> ExchangeAgent), so
  spread, slippage, latency and price impact are the genuine artefacts of the
  simulated order book;
* fills come back as OrderExecutedMsg like for any other agent and update the
  per-account ledger (cash, positions) including configured fees;
* it exposes read-only snapshots (L2 book, trade tape, bars) to the outside
  controller.  The gateway never reads the exchange state *ahead of* the
  kernel's current time: snapshots are taken while the kernel is paused.

External calls (submit/cancel/snapshot) only happen while the kernel is
paused (the controller holds a lock and the Lumibot client is sequential),
so they are applied "at" the current simulated time.
"""

from __future__ import annotations

import copy
import warnings
from typing import Any, Dict, List, Optional

import numpy as np

from abides_markets.agents import TradingAgent
from abides_markets.messages.order import CancelOrderMsg, LimitOrderMsg, MarketOrderMsg
from abides_markets.orders import Side

# Dedicated order-id range so gateway orders never collide with ABIDES'
# global autoincrement (which starts at 0 and grows by ~10^5-10^6 per day).
GATEWAY_ORDER_ID_BASE = 900_000_000


class Account:
    """One bot's ledger inside the gateway (cash in cents)."""

    def __init__(self, name: str, cash_cents: int, short_enabled: bool = False):
        self.name = name
        self.cash_cents = int(cash_cents)
        self.positions: Dict[str, int] = {}
        self.short_enabled = bool(short_enabled)
        self.reserved_buy_cents = 0  # cash reserved by resting/estimated buys
        self.created_cents = int(cash_cents)

    def position(self, symbol: str) -> int:
        return int(self.positions.get(symbol, 0))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "cash_cents": self.cash_cents,
            "cash_usd": self.cash_cents / 100.0,
            "positions": dict(self.positions),
            "reserved_buy_cents": self.reserved_buy_cents,
            "short_enabled": self.short_enabled,
            "starting_cash_cents": self.created_cents,
        }


class GatewayAgent(TradingAgent):
    """ABIDES agent bridging external Lumibot bots to the real order book."""

    def __init__(
        self,
        id: int,
        symbol: str,
        exchange_id: int,
        fees: Optional[Dict[str, Any]] = None,
        name: str = "GATEWAY_AGENT",
        random_state: Optional[np.random.RandomState] = None,
        log_orders: bool = True,
    ) -> None:
        super().__init__(
            id=id,
            name=name,
            type="GatewayAgent",
            random_state=random_state or np.random.RandomState(seed=0),
            starting_cash=0,  # ledgers live in self.accounts, not self.holdings
            log_orders=log_orders,
        )
        self.symbol = symbol
        self.exchange_id = exchange_id
        self.fees = fees or {}
        self.accounts: Dict[str, Account] = {}
        self.order_meta: Dict[int, Dict[str, Any]] = {}  # order_id -> meta
        self.fills: List[Dict[str, Any]] = []  # global fill log (all accounts)
        self.expired_order_ids: List[int] = []  # open orders lost to day rollover
        self._next_bot_order_id = GATEWAY_ORDER_ID_BASE

        # trade-tape machinery (incremental, scan-once)
        self.tape: List[List[Any]] = []  # [time_ns, price_cents, qty]
        self._tape_history_ptr = 0
        self._tape_log_ptr = 0
        self._price_map: Dict[tuple, int] = {}  # (order_id, time, qty) -> price

    # ------------------------------------------------------------------
    # external API (kernel paused, controller lock held)
    # ------------------------------------------------------------------
    def create_account(self, name: str, cash_cents: int, short_enabled: bool = False) -> Dict[str, Any]:
        self.sync_clock()
        if name in self.accounts:
            # idempotent re-create on restart keeps the ledger if it exists
            return self.accounts[name].to_dict()
        self.accounts[name] = Account(name, cash_cents, short_enabled)
        return self.accounts[name].to_dict()

    def get_account(self, name: str) -> Account:
        if name not in self.accounts:
            raise KeyError(f"unknown account '{name}'")
        return self.accounts[name]

    def submit_order(
        self,
        account: str,
        side: str,
        quantity: int,
        order_type: str = "market",
        limit_price: Optional[float] = None,
        decision_iteration: Optional[int] = None,
    ) -> Dict[str, Any]:
        self.sync_clock()
        """Validate + place an order through the real ABIDES message path.

        Returns {ok, order_id, error?}.  Applied at the current paused time.
        """
        acc = self.get_account(account)
        side = side.upper()
        quantity = int(quantity)
        if quantity <= 0:
            return {"ok": False, "error": "quantity must be > 0"}
        if side not in ("BUY", "SELL"):
            return {"ok": False, "error": f"bad side {side!r}"}
        order_type = order_type.lower()
        if order_type not in ("market", "limit"):
            return {"ok": False, "error": f"unsupported order type {order_type!r}"}
        if order_type == "limit" and limit_price is None:
            return {"ok": False, "error": "limit order requires limit_price"}

        # --- no short selling unless enabled -------------------------------
        if side == "SELL" and not acc.short_enabled:
            held = acc.position(self.symbol)
            open_sell = sum(
                m["quantity"] - m["filled"]
                for m in self.order_meta.values()
                if m["account"] == account and m["side"] == "SELL" and m["status"] == "open"
            )
            if quantity > held - open_sell:
                return {
                    "ok": False,
                    "error": f"short selling disabled: held={held}, open_sells={open_sell}, requested={quantity}",
                }

        # --- price (both sides) + cash reservation for buys ----------------
        limit_cents: Optional[int] = None
        if order_type == "limit":
            limit_cents = int(round(float(limit_price) * 100))
        if side == "BUY":
            if order_type == "limit":
                est_cents = limit_cents * quantity
            else:
                # market: reserve against the current best ask (+2% buffer)
                l1 = self._l1()
                px = l1[1] if l1 and l1[1] else None
                if px is None:
                    last = self._last_trade_cents()
                    px = last if last else 0
                est_cents = int(px * 1.02) * quantity
            fee = self._fee_cents(quantity, est_cents // max(quantity, 1))
            if acc.cash_cents - acc.reserved_buy_cents - est_cents - fee < 0:
                return {
                    "ok": False,
                    "error": (
                        f"insufficient cash: available={acc.cash_cents - acc.reserved_buy_cents}c "
                        f"need>={est_cents + fee}c"
                    ),
                }
            acc.reserved_buy_cents += est_cents
        else:
            est_cents = None

        order_id = self._next_bot_order_id
        self._next_bot_order_id += 1
        tag = account

        if order_type == "limit":
            order = self.create_limit_order(
                self.symbol, quantity, Side.BID if side == "BUY" else Side.ASK,
                limit_cents, order_id=order_id, ignore_risk=True, tag=tag,
            )
            if order is None:
                if est_cents is not None:
                    acc.reserved_buy_cents -= est_cents
                return {"ok": False, "error": "create_limit_order rejected"}
            self.orders[order.order_id] = copy.deepcopy(order)
            self.send_message(self.exchange_id, LimitOrderMsg(order))
            if self.log_orders:
                self.logEvent("ORDER_SUBMITTED", order.to_dict(), deepcopy_event=False)
        else:
            order = MarketOrder(
                self.id, self.current_time, self.symbol, quantity,
                Side.BID if side == "BUY" else Side.ASK, order_id, tag,
            )
            self.orders[order.order_id] = copy.deepcopy(order)
            self.send_message(self.exchange_id, MarketOrderMsg(order))
            if self.log_orders:
                self.logEvent("ORDER_SUBMITTED", order.to_dict(), deepcopy_event=False)

        self.order_meta[order_id] = {
            "order_id": order_id,
            "account": account,
            "side": side,
            "type": order_type,
            "quantity": quantity,
            "filled": 0,
            "limit_price_cents": limit_cents,
            "est_reserve_cents": est_cents or 0,
            "status": "open",
            "time_ns": int(self.current_time),
            # optional attribution: which LLM decision step placed this order
            "decision_iteration": (int(decision_iteration)
                                   if decision_iteration is not None else None),
        }
        return {"ok": True, "order_id": order_id}

    def cancel_order(self, account: str, order_id: int) -> Dict[str, Any]:
        self.sync_clock()
        meta = self.order_meta.get(int(order_id))
        if meta is None or meta["account"] != account:
            return {"ok": False, "error": f"unknown order {order_id}"}
        if meta["status"] != "open":
            return {"ok": False, "error": f"order {order_id} is {meta['status']}"}
        abides_order = self.orders.get(int(order_id))
        if abides_order is None:
            # fully filled or already gone
            meta["status"] = "filled" if meta["filled"] >= meta["quantity"] else "expired"
            return {"ok": False, "error": "order no longer open"}
        super().cancel_order(abides_order)  # sends CancelOrderMsg
        return {"ok": True, "order_id": int(order_id), "status": "cancel_requested"}

    # ------------------------------------------------------------------
    # ABIDES callbacks (kernel thread, during run_until)
    # ------------------------------------------------------------------
    def order_executed(self, order) -> None:  # noqa: D102 (override)
        """Route a fill to the owning sub-account ledger + fees + fills log."""
        if self.log_orders:
            self.logEvent("ORDER_EXECUTED", order.to_dict(), deepcopy_event=False)

        acct_name = order.tag
        acc = self.accounts.get(acct_name)
        qty = int(order.quantity)
        price = int(order.fill_price or 0)
        is_bid = order.side.is_bid()
        notional = qty * price
        fee = self._fee_cents(qty, price)

        if acc is not None:
            sym = order.symbol
            signed = qty if is_bid else -qty
            acc.positions[sym] = acc.position(sym) + signed
            if acc.positions[sym] == 0:
                del acc.positions[sym]
            # cash flow (cents): buy pays, sell receives; fees always paid
            acc.cash_cents += (-notional if is_bid else notional) - fee
            # release reservation (limit/market buy estimate) by the estimate share
            meta = self.order_meta.get(order.order_id)
            if meta is not None and meta["side"] == "BUY" and meta["est_reserve_cents"]:
                total = meta["quantity"]
                release = int(meta["est_reserve_cents"] * qty / total) if total else 0
                acc.reserved_buy_cents = max(0, acc.reserved_buy_cents - release)

        _meta = self.order_meta.get(order.order_id)
        self.fills.append(
            {
                "fill_id": len(self.fills),
                "time_ns": int(self.current_time),
                "account": acct_name,
                "order_id": int(order.order_id),
                "side": "BUY" if is_bid else "SELL",
                "quantity": qty,
                "price_cents": price,
                "price_usd": price / 100.0,
                "fee_cents": fee,
                # present only when the placing order carried a decision ref
                "decision_iteration": (_meta or {}).get("decision_iteration"),
            }
        )

        # open-order bookkeeping (same rule as TradingAgent.order_executed)
        if order.order_id in self.orders:
            o = self.orders[order.order_id]
            if order.quantity >= o.quantity:
                del self.orders[order.order_id]
            else:
                o.quantity -= order.quantity
        else:
            warnings.warn(f"Execution received for order {order.order_id} not in open orders")

        meta = self.order_meta.get(order.order_id)
        if meta is not None:
            meta["filled"] += qty
            if meta["filled"] >= meta["quantity"]:
                meta["status"] = "filled"
                if meta["side"] == "BUY" and meta["est_reserve_cents"]:
                    # release any rounding residue of the reservation
                    acc2 = self.accounts.get(meta["account"])
                    if acc2 is not None:
                        acc2.reserved_buy_cents = max(
                            0, acc2.reserved_buy_cents
                            - (meta["est_reserve_cents"] - int(meta["est_reserve_cents"] * meta["filled"] / max(meta["quantity"], 1)))
                        )
            else:
                meta["status"] = "partially_filled"

    def order_accepted(self, order) -> None:  # noqa: D102
        if self.log_orders:
            self.logEvent("ORDER_ACCEPTED", order.to_dict(), deepcopy_event=False)
        meta = self.order_meta.get(order.order_id)
        if meta is not None and meta["status"] == "open":
            meta["status"] = "accepted"

    def order_cancelled(self, order) -> None:  # noqa: D102
        if self.log_orders:
            self.logEvent("ORDER_CANCELLED", order.to_dict(), deepcopy_event=False)
        self._release_reservation(order.order_id)
        meta = self.order_meta.get(order.order_id)
        if meta is not None and meta["status"] in ("open", "accepted", "cancel_requested", "partially_filled"):
            meta["status"] = "canceled"

    def order_partial_cancelled(self, new_order) -> None:  # noqa: D102
        # partial cancel reduces quantity; treat reservation top-up on the delta
        meta = self.order_meta.get(new_order.order_id)
        if meta is not None:
            old_q = meta["quantity"]
            meta["quantity"] = int(new_order.quantity)
            delta = old_q - meta["quantity"]
            if delta > 0 and meta["side"] == "BUY" and meta["est_reserve_cents"] and old_q:
                acc = self.accounts.get(meta["account"])
                if acc is not None:
                    acc.reserved_buy_cents = max(
                        0, acc.reserved_buy_cents - int(meta["est_reserve_cents"] * delta / old_q)
                    )
                meta["est_reserve_cents"] = int(meta["est_reserve_cents"] * meta["quantity"] / old_q)
        if self.log_orders:
            self.logEvent("ORDER_PARTIAL_CANCELLED", new_order.to_dict(), deepcopy_event=False)

    # ------------------------------------------------------------------
    # day rollover
    # ------------------------------------------------------------------
    def expire_open_orders(self) -> None:
        """Called at day end: resting orders die with the day's book."""
        for oid, meta in self.order_meta.items():
            if meta["status"] in ("open", "accepted", "partially_filled", "cancel_requested"):
                meta["status"] = "expired"
                self.expired_order_ids.append(oid)
                self._release_reservation_by_meta(meta)
        self.orders = {}

    def transfer_state_from(self, other: "GatewayAgent") -> None:
        """Carry accounts/fills/tape/order-id counter across a day rollover."""
        self.accounts = other.accounts
        self.fills = other.fills
        self.tape = other.tape
        self._tape_history_ptr = 0       # new exchange/book: rescan from 0
        self._tape_log_ptr = 0           # new exchange log
        self._price_map = {}
        self._next_bot_order_id = other._next_bot_order_id
        self.expired_order_ids = list(other.expired_order_ids)
        for meta in other.order_meta.values():
            if meta["status"] in ("open", "accepted", "partially_filled", "cancel_requested"):
                meta = dict(meta)
                meta["status"] = "expired"
                self.order_meta[meta["order_id"]] = meta
                self.expired_order_ids.append(meta["order_id"])
            else:
                self.order_meta[meta["order_id"]] = meta

    # ------------------------------------------------------------------
    def sync_clock(self) -> None:
        """Align the agent clock with the paused kernel clock.

        The agent's own current_time only advances when messages arrive
        (ticks/acknowledgements); while idle it is stale.  All HTTP-facing
        reads must call this first so timestamps/bars/tape reflect the
        kernel's paused time.
        """
        k = getattr(self, "kernel", None)
        if k is not None and getattr(k, "current_time", None) is not None:
            self.current_time = int(k.current_time)

    # snapshots (kernel paused at current_time)
    # ------------------------------------------------------------------
    def _l1(self) -> tuple:
        """(bid_cents, ask_cents) or (None, None)."""
        from abides_core import kernel as _k  # noqa: F401  (import guard only)
        # direct read of the exchange book; only valid while kernel is paused
        exchange = self._exchange_agent
        book = exchange.order_books[self.symbol]
        bids = book.get_l2_bid_data(depth=1)
        asks = book.get_l2_ask_data(depth=1)
        bid = bids[0][0] if bids else None
        ask = asks[0][0] if asks else None
        return bid, ask

    def _last_trade_cents(self) -> Optional[int]:
        return self._exchange_agent.order_books[self.symbol].last_trade

    def bind_exchange(self, exchange_agent) -> None:
        self._exchange_agent = exchange_agent

    def _fee_cents(self, quantity: int, price_cents: int) -> int:
        flat = int(self.fees.get("per_share_cents", 0)) * int(quantity)
        bps = float(self.fees.get("bps_of_notional", 0))
        var = int(round(abs(quantity) * abs(price_cents) * bps / 10_000.0))
        return flat + var

    def _release_reservation(self, order_id: int) -> None:
        meta = self.order_meta.get(order_id)
        if meta is not None:
            self._release_reservation_by_meta(meta)

    def _release_reservation_by_meta(self, meta: Dict[str, Any]) -> None:
        if meta["side"] == "BUY" and meta["est_reserve_cents"]:
            acc = self.accounts.get(meta["account"])
            if acc is not None:
                filled_share = int(
                    meta["est_reserve_cents"] * meta["filled"] / max(meta["quantity"], 1)
                )
                acc.reserved_buy_cents = max(
                    0, acc.reserved_buy_cents - (meta["est_reserve_cents"] - filled_share)
                )
        meta["est_reserve_cents"] = 0

    def update_tape(self) -> None:
        """Extend the trade tape from book history + exchange log (scan-once)."""
        exchange = self._exchange_agent
        log = exchange.log
        # 1) harvest fill prices from newly logged OrderExecutedMsg events
        n = len(log)
        while self._tape_log_ptr < n:
            _t, ev_type, ev = log[self._tape_log_ptr]
            self._tape_log_ptr += 1
            if ev_type == "OrderExecutedMsg" and isinstance(ev, dict):
                key = (ev.get("order_id"), int(_t), int(ev.get("quantity", 0)))
                self._price_map[key] = int(ev.get("fill_price", 0) or 0)
        # 2) one row per physical trade from the book's EXEC history
        book = exchange.order_books[self.symbol]
        history = book.history
        m = len(history)
        while self._tape_history_ptr < m:
            h = history[self._tape_history_ptr]
            self._tape_history_ptr += 1
            if h.get("type") != "EXEC":
                continue
            key = (h["order_id"], int(h["time"]), int(h["quantity"]))
            price = self._price_map.get(key)
            if price is None:
                price = self._price_map.get(
                    (h["oppos_order_id"], int(h["time"]), int(h["quantity"]))
                )
            if price:
                self.tape.append([int(h["time"]), int(price), int(h["quantity"])])

    def snapshot_market(self, depth: int = 10) -> Dict[str, Any]:
        self.sync_clock()
        """Book + tape snapshot as of the current paused kernel time."""
        self.update_tape()
        exchange = self._exchange_agent
        book = exchange.order_books[self.symbol]
        now = int(self.current_time)
        bids = book.get_l2_bid_data(depth=depth)
        asks = book.get_l2_ask_data(depth=depth)
        last_trade = book.last_trade

        # tape truncated at `now` (it only ever contains <= now anyway)
        t_last = len(self.tape)
        while t_last > 0 and self.tape[t_last - 1][0] > now:
            t_last -= 1
        tape_now = self.tape[:t_last]

        bid1 = bids[0][0] if bids else None
        ask1 = asks[0][0] if asks else None
        mid = (bid1 + ask1) / 2.0 if (bid1 is not None and ask1 is not None) else (
            float(last_trade) if last_trade is not None else None
        )

        # today's volume (since session open)
        open_ns = int(self.mkt_open or 0)
        vol = sum(q for (t, _p, q) in tape_now if t >= open_ns)

        return {
            "time_ns": now,
            "symbol": self.symbol,
            "bid_cents": bid1,
            "ask_cents": ask1,
            "mid_cents": mid,
            "spread_cents": (ask1 - bid1) if (bid1 is not None and ask1 is not None) else None,
            "last_trade_cents": last_trade,
            "bids": [[int(p), int(s)] for p, s in bids],
            "asks": [[int(p), int(s)] for p, s in asks],
            "volume_today": int(vol),
            "tape_len": len(tape_now),
        }

    def tape_since(self, start_ns: int, end_ns: Optional[int] = None) -> List[List[int]]:
        self.sync_clock()
        end = end_ns if end_ns is not None else int(self.current_time)
        return [row for row in self.tape if start_ns <= row[0] <= end]

    def bars(self, interval_s: int = 60, length: int = 300) -> List[Dict[str, Any]]:
        self.sync_clock()
        """OHLCV bars (incomplete current bar included) from the tape."""
        self.update_tape()
        now = int(self.current_time)
        end_ns = int(self.mkt_open or 0)
        if not self.tape:
            return []
        bucket_ms = interval_s * 1000
        agg: Dict[int, Dict[str, Any]] = {}
        for t, p, q in self.tape:
            if t > now:
                break
            b = (t // (bucket_ms * 1_000_000)) * (bucket_ms * 1_000_000)
            e = agg.get(b)
            if e is None:
                e = agg[b] = {"time_ns": b, "open": p, "high": p, "low": p, "close": p, "volume": 0}
            e["high"] = max(e["high"], p)
            e["low"] = min(e["low"], p)
            e["close"] = p
            e["volume"] += q
        keys = sorted(agg)[-length:]
        return [agg[k] for k in keys]

    def accounts_snapshot(self) -> Dict[str, Any]:
        return {name: acc.to_dict() for name, acc in self.accounts.items()}

    def orders_snapshot(self) -> List[Dict[str, Any]]:
        out = []
        for meta in self.order_meta.values():
            if meta["status"] in ("open", "accepted", "partially_filled", "cancel_requested"):
                out.append(dict(meta))
        return out

    def fills_since(self, index: int) -> List[Dict[str, Any]]:
        return self.fills[index:]


# late import to avoid circulars at module load
from abides_markets.orders import MarketOrder  # noqa: E402
