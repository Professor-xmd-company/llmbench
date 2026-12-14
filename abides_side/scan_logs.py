#!/home/user/.venvs/abides/bin/python
"""Scan ABIDES agent logs for evidence of gateway (bot) orders.

Must run inside the ABIDES venv: the logs are pandas-1.2 pickles that embed
abides_markets objects.

    scan_logs.py <log_dir> [min_order_id]
"""

from __future__ import annotations

import os
import sys

import pandas as pd


def main() -> int:
    log_dir = sys.argv[1]
    min_oid = int(sys.argv[2]) if len(sys.argv) > 2 else 900_000_000
    shown = 0

    ex_path = os.path.join(log_dir, "EXCHANGE_AGENT.bz2")
    if os.path.exists(ex_path):
        df = pd.read_pickle(ex_path, compression="bz2").reset_index()
        for _t, etype, ev in df[["EventTime", "EventType", "Event"]].itertuples(index=False):
            if etype in ("LimitOrderMsg", "MarketOrderMsg", "OrderExecutedMsg",
                         "OrderAcceptedMsg", "OrderCancelledMsg") and isinstance(ev, dict):
                oid = ev.get("order_id")
                if isinstance(oid, int) and oid >= min_oid:
                    ts = pd.Timestamp(_t, unit="ns").strftime("%H:%M:%S.%f")
                    print(f"EXCHANGE {ts} {etype}: order_id={oid} "
                          f"qty={ev.get('quantity')} side={ev.get('side')} "
                          f"limit={ev.get('limit_price')} fill={ev.get('fill_price')}")
                    shown += 1

    gw_path = os.path.join(log_dir, "GATEWAY_AGENT.bz2")
    if os.path.exists(gw_path):
        df = pd.read_pickle(gw_path, compression="bz2").reset_index()
        for _t, etype, ev in df[["EventTime", "EventType", "Event"]].itertuples(index=False):
            if etype in ("ORDER_SUBMITTED", "ORDER_EXECUTED", "ORDER_ACCEPTED",
                         "ORDER_CANCELLED") and isinstance(ev, dict):
                oid = ev.get("order_id")
                if isinstance(oid, int) and oid >= min_oid:
                    ts = pd.Timestamp(_t, unit="ns").strftime("%H:%M:%S.%f")
                    print(f"GATEWAY {ts} {etype}: order_id={oid} "
                          f"qty={ev.get('quantity')} side={ev.get('side')} "
                          f"fill={ev.get('fill_price')}")
                    shown += 1
            elif etype == "HOLDINGS_UPDATED":
                print(f"GATEWAY holdings: {ev}")
                shown += 1

    print(f"({shown} evidence rows)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
