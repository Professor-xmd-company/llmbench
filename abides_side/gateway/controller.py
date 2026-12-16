"""MarketController: owns the ABIDES kernel(s), the gateway and time.

Responsibilities:
* build one kernel per simulated session (day) from ``market.yaml`` settings;
* park / advance simulated time on request (``advance_to``);
* carry bot account ledgers, fills and the trade tape across day rollovers;
* serve snapshots (market, accounts, session info) taken only at the current
  paused simulated time (no lookahead).
"""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
from typing import Any, Dict, List, Optional

import numpy as np
from abides_core.utils import str_to_ns

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from market_config import build_market_config, load_settings  # noqa: E402

from .gateway_agent import GatewayAgent  # noqa: E402
from .stepped_kernel import SteppedKernel  # noqa: E402

logger = logging.getLogger("llmbench.controller")

NS_PER_DAY = 86_400 * 1_000_000_000


class MarketController:
    def __init__(self, settings_path: Optional[str] = None,
                 log_root: Optional[str] = None):
        self.settings = load_settings(settings_path)
        if log_root is None:
            # repo root/data — portable (Render mounts the repo elsewhere)
            log_root = os.path.join(
                os.path.dirname(os.path.dirname(
                    os.path.dirname(os.path.abspath(__file__)))),
                "data")
        self.log_root = log_root
        os.makedirs(self.log_root, exist_ok=True)
        self.lock = threading.RLock()
        self.total_days = int(self.settings.get("continuous", {}).get("days", 1))

        self.day_index: int = -1
        self.kernel: Optional[SteppedKernel] = None
        self.gateway: Optional[GatewayAgent] = None
        self.config: Optional[Dict[str, Any]] = None
        self.days_completed: int = 0
        self.last_state: Optional[Dict[str, Any]] = None
        self.started_at: float = time.time()
        # kill switch: when True the gateway rejects every new order
        # (POST /halt / /resume).  Pending orders are cancelled separately
        # via POST /cancel_all.  Reset on gateway restart.
        self.halted: bool = False

    # ------------------------------------------------------------------
    # day lifecycle
    # ------------------------------------------------------------------
    def start(self) -> None:
        with self.lock:
            self._start_next_day()

    def _start_next_day(self) -> bool:
        """Finish the previous kernel (writes logs) and build the next session.

        Returns False when no sessions remain (the previous kernel has still
        been terminated so its logs are on disk).
        """
        prev_gateway = self.gateway
        # finish previous kernel (writes logs) if any
        if self.kernel is not None and not getattr(self.kernel, "_terminated", False):
            try:
                if prev_gateway is not None:
                    prev_gateway.expire_open_orders()
                self.kernel.terminate()
                self.kernel._terminated = True
            except Exception:
                logger.exception("error terminating day %s", self.day_index)
        if self.day_index + 1 >= self.total_days:
            return False
        self.day_index += 1
        self._build_day(self.day_index, prev_gateway)
        self.days_completed = max(self.days_completed, self.day_index)
        return True

    def _build_day(self, day_index: int, prev_gateway: Optional[GatewayAgent]) -> None:
        from abides_core.utils import subdict

        config = build_market_config(self.settings, day_index=day_index)

        # --- gateway agent (one per day; state carried over) ---------------
        exchange_id = 0  # rmsc04 creates the ExchangeAgent with id 0
        fees = config["custom_properties"].get("fees", {})
        symbol = config["custom_properties"]["market_settings"]["symbol"]
        gw = GatewayAgent(
            id=len(config["agents"]),
            symbol=symbol,
            exchange_id=exchange_id,
            fees=fees,
            random_state=np.random.RandomState(seed=int(config["custom_properties"]["day_seed"])),
        )
        config["agents"].append(gw)

        # --- latency model must cover the new agent (deterministic recipe) --
        from abides_markets.utils import generate_latency_model

        lat = self.settings.get("latency", {})
        seed = int(config["custom_properties"]["day_seed"])
        np.random.seed(seed ^ 0x5EED)
        latency_model = generate_latency_model(
            len(config["agents"]), latency_type=lat.get("type", "deterministic")
        )
        scale = float(lat.get("scale", 1.0))
        if scale != 1.0:
            latency_model.min_latency = np.maximum(
                1, np.round(np.asarray(latency_model.min_latency, dtype=float) * scale)
            ).astype(int)
        config["agent_latency_model"] = latency_model

        random_state = config.get("random_state_kernel") or np.random.RandomState(seed=0)
        kernel = SteppedKernel(
            random_state=random_state,
            log_dir=os.path.join(self.log_root, "abides_logs", f"day_{day_index}"),
            skip_log=False,
            **subdict(
                config,
                [
                    "start_time",
                    "stop_time",
                    "agents",
                    "agent_latency_model",
                    "default_computation_delay",
                    "custom_properties",
                ],
            ),
        )
        kernel.initialize()

        # bind exchange + session hours to the gateway
        exchange = config["agents"][exchange_id]
        gw.bind_exchange(exchange)
        gw.mkt_open = exchange.mkt_open
        gw.mkt_close = exchange.mkt_close

        if prev_gateway is not None:
            gw.transfer_state_from(prev_gateway)

        self.kernel = kernel
        self.gateway = gw
        self.config = config
        logger.info(
            "day %s built: date=%s seed=%s agents=%d",
            day_index,
            config["custom_properties"]["day_date"],
            config["custom_properties"]["day_seed"],
            len(config["agents"]),
        )

    # ------------------------------------------------------------------
    # time control
    # ------------------------------------------------------------------
    @property
    def time_ns(self) -> int:
        return int(self.kernel.current_time) if self.kernel else 0

    def session_info(self) -> Dict[str, Any]:
        if self.kernel is None or self.config is None:
            return {}
        exchange = self.config["agents"][0]
        open_ns = int(exchange.mkt_open)
        close_ns = int(exchange.mkt_close)
        now = self.time_ns
        # next open: today's if pre-open, else next day's (if any)
        if now < open_ns:
            next_open = open_ns
        elif now <= close_ns:
            next_open = open_ns if self.day_index + 1 < self.total_days else None
            if self.day_index + 1 < self.total_days:
                # next calendar day, same 09:30 anchor
                from datetime import datetime, timedelta

                d = datetime.strptime(
                    str(self.settings["start_date"]), "%Y%m%d"
                ) + timedelta(days=self.day_index + 1)
                next_open = int(
                    np.datetime64(d.strftime("%Y-%m-%d") + "T09:30:00", "ns").astype(np.int64)
                )
            else:
                next_open = None
        else:
            if self.day_index + 1 < self.total_days:
                from datetime import datetime, timedelta

                d = datetime.strptime(
                    str(self.settings["start_date"]), "%Y%m%d"
                ) + timedelta(days=self.day_index + 1)
                next_open = int(
                    np.datetime64(d.strftime("%Y-%m-%d") + "T09:30:00", "ns").astype(np.int64)
                )
            else:
                next_open = None
        return {
            "open_ns": open_ns,
            "close_ns": close_ns,
            "stop_ns": int(self.kernel.stop_time),
            "next_open_ns": next_open,
            "is_open": open_ns <= now <= close_ns,
            "day_index": self.day_index,
            "day_date": self.config["custom_properties"]["day_date"],
            "days_total": self.total_days,
        }

    def advance_to(self, target_ns: int) -> Dict[str, Any]:
        """Advance simulated time to ``target_ns`` (handling day rollovers)."""
        with self.lock:
            target_ns = int(target_ns)
            guard = 0
            rolled = False
            while True:
                guard += 1
                if guard > 1000:
                    raise RuntimeError("advance_to: iteration guard tripped")
                if self.kernel is None:
                    if not self._start_next_day():
                        return {"days_exhausted": True, "time_ns": self.time_ns}
                    rolled = True
                now = self.time_ns
                if self.kernel.day_done:
                    # finish the session (writes logs, expires resting orders)
                    # before honoring any time request
                    if not self._start_next_day():
                        return {"days_exhausted": True, "time_ns": now}
                    rolled = True
                    # new kernel starts at its own start_time (may already exceed target)
                    continue
                if target_ns <= now:
                    return {"days_exhausted": False, "time_ns": now, "rolled": rolled}
                self.kernel.run_until(target_ns)
                # keep the gateway's notion of "now" aligned for time_placed etc.
                self.gateway.current_time = self.kernel.current_time

    # ------------------------------------------------------------------
    # snapshots
    # ------------------------------------------------------------------
    def state(self, tape_limit: int = 500, bar_interval_s: int = 60, bar_length: int = 400) -> Dict[str, Any]:
        with self.lock:
            if self.kernel is None or self.gateway is None:
                return {"ready": False}
            gw = self.gateway
            market = gw.snapshot_market(depth=10)
            session = self.session_info()
            tape_end = int(gw.current_time)
            tape_start = max(0, tape_end - 3_600 * 1_000_000_000)  # last sim-hour
            tape = gw.tape_since(tape_start, tape_end)[-tape_limit:]
            return {
                "ready": True,
                "time_ns": int(gw.current_time),
                "day_index": self.day_index,
                "days_completed": self.days_completed,
                "session": session,
                "market": market,
                "bars": gw.bars(interval_s=bar_interval_s, length=bar_length),
                "tape": tape,
                "accounts": gw.accounts_snapshot(),
                "orders": gw.orders_snapshot(),
                "fills_total": len(gw.fills),
                "wall_clock_uptime_s": round(time.time() - self.started_at, 1),
            }

    def create_account(self, name: str, cash_cents: int, short_enabled: bool = False) -> Dict[str, Any]:
        with self.lock:
            return self.gateway.create_account(name, cash_cents, short_enabled)

    def submit_order(self, **kwargs: Any) -> Dict[str, Any]:
        with self.lock:
            if self.halted:
                return {"ok": False,
                        "error": "kill switch engaged — trading halted "
                                 "(POST /resume to resume)"}
            return self.gateway.submit_order(**kwargs)

    def cancel_all_orders(self, account: Optional[str] = None) -> Dict[str, Any]:
        """Cancel every pending simulated order (kill-switch companion)."""
        with self.lock:
            cancelled, errors = 0, []
            for meta in list(self.gateway.order_meta.values()):
                if meta.get("status") not in (
                        "open", "accepted", "partially_filled",
                        "cancel_requested"):
                    continue
                if account and meta.get("account") != account:
                    continue
                try:
                    r = self.gateway.cancel_order(
                        account=meta["account"],
                        order_id=int(meta["order_id"]))
                    if r.get("ok"):
                        cancelled += 1
                    else:
                        errors.append({"order_id": meta.get("order_id"),
                                       "error": r.get("error")})
                except Exception as e:  # noqa: BLE001
                    errors.append({"order_id": meta.get("order_id"),
                                   "error": str(e)})
            return {"ok": True, "cancelled": cancelled, "errors": errors}

    def cancel_order(self, account: str, order_id: int) -> Dict[str, Any]:
        with self.lock:
            return self.gateway.cancel_order(account, order_id)

    def fills_since(self, index: int) -> List[Dict[str, Any]]:
        with self.lock:
            return self.gateway.fills_since(int(index))

    def bars(self, interval_s: int, length: int) -> List[Dict[str, Any]]:
        with self.lock:
            return self.gateway.bars(interval_s=interval_s, length=length)

    def all_fills(self) -> List[Dict[str, Any]]:
        with self.lock:
            return list(self.gateway.fills)
