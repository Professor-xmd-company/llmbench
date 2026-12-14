"""AbidesDataSource: Lumibot DataSource backed by the ABIDES gateway.

* ``get_datetime`` returns the *paused* simulated time (cached by the runner),
  so strategies can never observe wall-clock or future sim time.
* bars come from the gateway's trade tape (OHLCV, aggregated at the requested
  timestep), truncated at the current simulated moment.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Union

import pandas as pd

from lumibot.data_sources import DataSource
from lumibot.entities import Asset, Bars

from gateway_client import GatewayClient

NY = "America/New_York"


def _ns_to_dt(ns: int) -> datetime:
    # ABIDES timestamps are naive nanoseconds since epoch.  We label them as
    # America/New_York wall-clock (no shift) so "09:30" in the simulation shows
    # as 09:30 to strategies, matching the exchange session times.
    from zoneinfo import ZoneInfo

    naive = datetime.fromtimestamp(ns / 1e9, tz=timezone.utc).replace(tzinfo=None)
    return naive.replace(tzinfo=ZoneInfo(NY))


class AbidesDataSource(DataSource):
    IS_BACKTESTING_DATA_SOURCE = True  # local gateway: no rate limiting needed

    def __init__(self, client: GatewayClient, symbol: str = "ABM", tz: str = NY, **kwargs):
        super().__init__(tzinfo=None, **kwargs)
        self.client = client
        self.symbol = symbol
        self.tz = tz
        self._time_ns: Optional[int] = None
        self._state: Optional[Dict[str, Any]] = None
        self._synced_once = False

    # ------------------------------------------------------------------
    # time (no lookahead: only what the runner has synchronized)
    # ------------------------------------------------------------------
    def sync_time(self, state: Dict[str, Any]) -> None:
        """Called by the runner after each gateway read / advance."""
        self._state = state
        self._time_ns = int(state["time_ns"])
        self._synced_once = True

    def get_datetime(self, adjust_for_delay: bool = False) -> datetime:
        if self._time_ns is None:
            # first touch: read once from the gateway (still only "now")
            st = self.client.state(tape_limit=0, bar_length=1)
            self.sync_time(st)
        return _ns_to_dt(self._time_ns)

    # ------------------------------------------------------------------
    # prices
    # ------------------------------------------------------------------
    def get_last_price(self, asset, quote=None, exchange=None) -> Union[float, None]:
        st = self._state or self.client.state(tape_limit=0, bar_length=1)
        if self._state is None:
            self.sync_time(st)
        m = st.get("market") or {}
        mid = m.get("mid_cents")
        if mid is None:
            mid = m.get("last_trade_cents")
        if mid is None:
            return None
        return float(mid) / 100.0

    def get_last_prices(self, assets, quote=None, exchange=None) -> Dict[Any, float]:
        px = self.get_last_price(None)
        return {a: px for a in assets}

    # ------------------------------------------------------------------
    # historical bars
    # ------------------------------------------------------------------
    def get_historical_prices(
        self,
        asset,
        length: int,
        timestep: str = "",
        timeshift=None,
        quote=None,
        exchange=None,
        include_after_hours: bool = True,
        **kwargs,
    ) -> Bars:
        # normalize timestep -> bucket seconds
        ts = (timestep or "minute").strip().lower()
        if "day" in ts:
            bucket = 86_400
        elif "hour" in ts:
            bucket = 3_600
        else:
            # "minute", "1 minute", "1M", etc.
            bucket = 60
            if "min" not in ts and ts not in ("1m", "m", "minute", ""):
                # e.g. "5 minutes"
                digits = "".join(ch for ch in ts if ch.isdigit())
                if digits and "min" in ts:
                    bucket = 60 * int(digits)

        if self._state is None:
            self.sync_time(self.client.state(tape_limit=0, bar_length=1))

        # ask gateway for a generous window, then cut to `length`
        want = int(length) + 5
        raw = self.client.bars(interval_s=bucket, length=want + 200)
        bars = raw.get("bars", [])

        now_ns = self._time_ns or 0
        if timeshift is not None and isinstance(timeshift, timedelta):
            now_ns -= int(timeshift.total_seconds() * 1e9)

        rows = []
        for b in bars:
            if int(b["time_ns"]) > now_ns:  # never include future bars
                continue
            rows.append(
                {
                    "datetime": _ns_to_dt(int(b["time_ns"])),
                    "open": b["open"] / 100.0,
                    "high": b["high"] / 100.0,
                    "low": b["low"] / 100.0,
                    "close": b["close"] / 100.0,
                    "volume": b["volume"],
                }
            )
        df = pd.DataFrame(rows)
        if df.empty:
            df = pd.DataFrame(columns=["datetime", "open", "high", "low", "close", "volume"])
        df = df.set_index("datetime").sort_index()
        df = df.tail(int(length))
        return Bars(df, source="ABIDES", asset=asset, quote=quote, tzinfo=None)

    # ------------------------------------------------------------------
    def get_chains(self, asset: Asset, quote: Asset = None) -> dict:
        return {}  # equities only

    def get_spread(self, asset, quote=None, exchange=None) -> Union[float, None]:
        st = self._state or {}
        m = st.get("market") or {}
        s = m.get("spread_cents")
        return None if s is None else float(s) / 100.0

    def get_midpoint(self, asset, quote=None, exchange=None) -> Union[float, None]:
        return self.get_last_price(asset, quote, exchange)
