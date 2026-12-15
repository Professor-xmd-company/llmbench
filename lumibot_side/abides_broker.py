"""AbidesBroker: Lumibot Broker backed by the ABIDES gateway.

Implements the abstract Broker surface against the gateway API:

* ``_submit_order``      -> POST /order  (market/limit, real book)
* ``cancel_order``       -> POST /cancel
* ``_get_balances_at_broker`` -> cash / positions value / portfolio value
* ``_pull_positions``    -> gateway account positions (marked to mid)
* order bookkeeping      -> gateway fills fed through Lumibot's
                            ``_process_*_order`` lifecycle helpers

The broker runs in live-like mode (``IS_BACKTESTING_BROKER = False``): state
is always pulled from the gateway, never simulated locally.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Union

from lumibot.brokers import Broker
from lumibot.entities import Asset, Order, Position

from gateway_client import GatewayClient

import logging

try:  # instrumentation must never break the broker (spec §17)
    from llm_side.agent_events import journal
except Exception:  # noqa: BLE001
    journal = None
    logging.getLogger("llmbench.abides_broker").warning(
        "agent_events journal unavailable; fill/order spider events disabled")

logger = logging.getLogger("llmbench.abides_broker")


class AbidesBroker(Broker):
    NAME = "AbidesBroker"
    IS_BACKTESTING_BROKER = False

    def __init__(self, client: GatewayClient, account: str, data_source=None,
                 symbol: str = "ABM", **kwargs):
        super().__init__(
            name=self.NAME,
            data_source=data_source,
            connect_stream=False,
            start_orders_thread=False,
            **kwargs,
        )
        self.client = client
        self.account = account
        self.symbol = symbol
        self._fill_cursor = 0            # index into gateway fills list
        self._cum_filled: Dict[str, float] = {}  # order identifier -> filled qty
        self._last_session_day: Optional[int] = None

    # ==================================================================
    # order submission / cancellation
    # ==================================================================
    def _submit_order(self, order: Order) -> Order:
        if order is None:
            raise ValueError("Cannot submit a null order")
        side = str(order.side).lower()
        if side not in ("buy", "sell"):
            raise ValueError(f"Unsupported side {order.side!r} (stocks only)")
        qty = float(order.quantity)
        if qty <= 0:
            raise ValueError(f"Order quantity must be positive, got {qty}")

        ot = order.order_type
        ot_val = getattr(ot, "value", ot)
        ot_val = str(ot_val).lower()
        # optional LLM-decision attribution set by llm_strategy before submit
        d_iter = getattr(order, "crimson_decision_iteration", None)
        agent = getattr(order, "crimson_agent", None)
        if "limit" in ot_val:
            if order.limit_price is None:
                raise ValueError("Limit order requires limit_price")
            if journal is not None and agent:
                journal.record(
                    agent_id=agent, event_type="order.submit.started",
                    status="started", iteration=d_iter,
                    target_key="orders.ticket",
                    payload={"side": side, "quantity": int(round(qty)),
                             "order_type": "limit",
                             "limit_price": float(order.limit_price)})
            resp = self.client.submit_order(
                account=self.account, side=side.upper(), quantity=int(round(qty)),
                order_type="limit", limit_price=float(order.limit_price),
                decision_iteration=d_iter,
            )
        elif "market" in ot_val:
            # ABIDES drops market orders that find no immediate liquidity
            # (native behaviour: no fill, no rejection).  We therefore convert
            # market orders into aggressive *marketable limits* with a collar
            # (default +/-5% around the current mid): they execute against the
            # real book whenever liquidity exists and otherwise REST (visible,
            # cancellable, expiring at session end) instead of vanishing.
            st = self.client.state(tape_limit=0, bar_length=1)
            m = st.get("market") or {}
            mid = m.get("mid_cents") or m.get("last_trade_cents")
            if mid is None:
                raise ValueError("Cannot price market order: no market snapshot")
            collar = float(getattr(self, "market_collar_pct", 0.05))
            if side == "buy":
                limit_price = (float(mid) / 100.0) * (1.0 + collar)
            else:
                limit_price = (float(mid) / 100.0) * (1.0 - collar)
            if journal is not None and agent:
                journal.record(
                    agent_id=agent, event_type="order.submit.started",
                    status="started", iteration=d_iter,
                    target_key="orders.ticket",
                    payload={"side": side, "quantity": int(round(qty)),
                             "order_type": "marketable_limit",
                             "limit_price": round(limit_price, 4)})
            resp = self.client.submit_order(
                account=self.account, side=side.upper(), quantity=int(round(qty)),
                order_type="limit", limit_price=round(limit_price, 4),
                decision_iteration=d_iter,
            )
        else:
            raise ValueError(f"Unsupported order type {order.order_type!r}")

        if not resp.get("ok"):
            if journal is not None and agent:
                journal.record(
                    agent_id=agent, event_type="order.rejected",
                    status="rejected", iteration=d_iter,
                    target_key="orders.ticket",
                    payload={"stage": "gateway",
                             "error": str(resp.get("error"))[:160],
                             "side": side, "quantity": int(round(qty))})
            order._submit_cleanly_refused = True
            raise ValueError(f"ABIDES gateway refused order: {resp.get('error')}")

        order.identifier = str(resp["order_id"])
        try:
            order.update_raw(resp)
        except Exception:
            pass
        self._process_new_order(order)
        if journal is not None and agent:
            journal.record(
                agent_id=agent, event_type="order.accepted",
                status="accepted", iteration=d_iter,
                correlation_id=f"order:{order.identifier}",
                target_key="orders.ticket",
                payload={"order_id": order.identifier, "side": side,
                         "quantity": int(round(qty))})
        return order

    def cancel_order(self, order: Order) -> None:
        if order is None or order.identifier is None:
            return
        try:
            resp = self.client.cancel_order(self.account, int(order.identifier))
        except Exception as e:
            logger.warning("cancel_order %s failed: %s", order.identifier, e)
            return
        if resp.get("ok"):
            # gateway accepted the cancel; the confirm arrives as a fill-less
            # state change.  Mark canceled locally; a late fill is still picked
            # up by sync_fills (it would re-enter through _process_* helpers).
            self._process_canceled_order(order)
        else:
            logger.debug("cancel rejected for %s: %s", order.identifier, resp.get("error"))

    def _modify_order(self, order: Order, limit_price: Union[float, None] = None,
                      stop_price: Union[float, None] = None):
        logger.warning("AbidesBroker: order modification not supported")
        return None

    # ==================================================================
    # balances / positions
    # ==================================================================
    def _get_balances_at_broker(self, quote_asset: Asset, strategy) -> tuple:
        st = self.client.state(tape_limit=0, bar_length=1)
        acct = (st.get("accounts") or {}).get(self.account)
        if acct is None:
            return None
        cash = acct["cash_usd"]
        m = st.get("market") or {}
        mid = m.get("mid_cents") or m.get("last_trade_cents") or 0
        positions_value = sum(
            int(qty) * float(mid) / 100.0
            for sym, qty in acct.get("positions", {}).items()
            if sym != "CASH"
        )
        return cash, positions_value, cash + positions_value

    def _pull_positions(self, strategy) -> List[Position]:
        st = self.client.state(tape_limit=0, bar_length=1)
        acct = (st.get("accounts") or {}).get(self.account)
        if acct is None:
            return []
        m = st.get("market") or {}
        mid = m.get("mid_cents") or m.get("last_trade_cents") or 0
        price = float(mid) / 100.0
        name = strategy if isinstance(strategy, str) else getattr(strategy, "name", self.account)
        out: List[Position] = []
        for sym, qty in acct.get("positions", {}).items():
            if sym == "CASH":
                continue
            qty = int(qty)
            if qty == 0:
                continue
            pos = Position(
                strategy=name,
                asset=Asset(symbol=sym, asset_type="stock"),
                quantity=qty,
                avg_fill_price=None,
            )
            pos.current_price = price
            pos.market_value = qty * price
            out.append(pos)
        return out

    def _pull_position(self, strategy, asset: Asset) -> Optional[Position]:
        for p in self._pull_positions(strategy):
            if p.asset.symbol == asset.symbol:
                return p
        return None

    # ==================================================================
    # order pulls / parsing
    # ==================================================================
    def _parse_broker_order(self, response: dict, strategy_name: str,
                            strategy_object=None) -> Order:
        side = response.get("side", "buy").lower()
        ot = response.get("type", "market")
        order = Order(
            strategy=strategy_name,
            asset=Asset(symbol=response.get("symbol", self.symbol), asset_type="stock"),
            quantity=float(response.get("quantity", 0)),
            side=Order.OrderSide.BUY if side == "buy" else Order.OrderSide.SELL,
            limit_price=(response.get("limit_price_cents") or 0) / 100.0
            if response.get("limit_price_cents") is not None else None,
            order_type=Order.OrderType.LIMIT if ot == "limit" else Order.OrderType.MARKET,
            identifier=str(response.get("order_id")),
        )
        return order

    def _pull_broker_order(self, identifier: str) -> Optional[dict]:
        try:
            st = self.client.state(tape_limit=0, bar_length=1)
        except Exception:
            return None
        for o in st.get("orders", []):
            if str(o.get("order_id")) == str(identifier):
                o = dict(o)
                o["symbol"] = self.symbol
                return o
        # maybe filled/canceled: search gateway fills for evidence
        return None

    def _pull_broker_all_orders(self) -> List[dict]:
        try:
            st = self.client.state(tape_limit=0, bar_length=1)
        except Exception:
            return []
        out = []
        for o in st.get("orders", []):
            o = dict(o)
            o["symbol"] = self.symbol
            out.append(o)
        return out

    def get_historical_account_value(self) -> dict:
        return {"hourly": None, "daily": None}

    # ==================================================================
    # stream stubs (we poll instead)
    # ==================================================================
    def _get_stream_object(self):
        return None

    def _register_stream_events(self):
        return None

    def _run_stream(self):
        return None

    # ==================================================================
    # fill synchronization (runner calls this after every advance)
    # ==================================================================
    def sync_fills(self) -> int:
        """Pull new fills from the gateway and replay them into Lumibot."""
        try:
            resp = self.client.fills_since(self._fill_cursor)
        except Exception as e:
            logger.warning("sync_fills failed: %s", e)
            return 0
        fills = resp.get("fills", [])
        applied = 0
        for f in fills:
            if f.get("account") != self.account:
                continue
            self._fill_cursor = int(f["fill_id"]) + 1
            identifier = str(f["order_id"])
            order = self.get_tracked_order(identifier)
            if order is None:
                logger.debug("fill for unknown order %s (expired day?)", identifier)
                continue
            price = float(f["price_usd"])
            qty = float(f["quantity"])
            cum = self._cum_filled.get(identifier, 0.0) + qty
            self._cum_filled[identifier] = cum
            total = float(order.quantity)
            try:
                full = cum + 1e-9 >= total
                if full:
                    self._process_filled_order(order, price, qty)
                    self._cum_filled.pop(identifier, None)
                else:
                    self._process_partially_filled_order(order, price, qty)
                applied += 1
                # spider event contract (spec §12): partial ≠ full fill
                agent = getattr(order, "crimson_agent", None)
                if journal is not None and agent:
                    journal.record(
                        agent_id=agent,
                        event_type=("order.filled" if full
                                    else "order.partial_fill"),
                        status="filled" if full else "partial",
                        iteration=getattr(order,
                                          "crimson_decision_iteration", None),
                        correlation_id=f"order:{identifier}",
                        target_key="orders.fills",
                        payload={"order_id": identifier,
                                 "side": str(order.side).lower(),
                                 "price_usd": price, "quantity": qty,
                                 "cumulative": cum, "total": total})
            except Exception:
                logger.exception("failed applying fill for order %s", identifier)
        return applied

    def sync_expired_orders(self) -> int:
        """Mark orders that vanished at day rollover as canceled."""
        try:
            st = self.client.state(tape_limit=0, bar_length=1)
        except Exception:
            return 0
        open_ids = {str(o["order_id"]) for o in st.get("orders", [])}
        n = 0
        for order in list(self._new_orders.get_list()) + list(
            self._partially_filled_orders.get_list()
        ):
            if order.identifier not in open_ids:
                try:
                    self._process_canceled_order(order)
                    n += 1
                except Exception:
                    pass
        return n
