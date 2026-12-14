#!/home/user/.venvs/abides/bin/python
"""Phase 1 entry point: run the ABIDES market alone for N simulated days.

Usage:
    run_market.py [--days N] [--settings PATH] [--out DIR] [--evidence]

Proves the market runs and produces prices, order book snapshots and trades.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import os
import sys
import time
from typing import Any, Dict, List

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from market_config import build_market_config, load_settings, summary  # noqa: E402
from runner import run_kernel  # noqa: E402

NS = 1_000_000_000


def _fmt_ts(ns: int) -> str:
    return pd.Timestamp(int(ns), unit="ns").strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def extract_evidence(
    config: Dict[str, Any],
    kernel: Any,
    out_dir: str,
) -> Dict[str, Any]:
    """Extract trades, prices and book snapshots from a finished session.

    Memory-lean: book snapshots are streamed straight to a gzip CSV (the
    sandbox has ~2 GB RAM shared with other services).
    """
    os.makedirs(out_dir, exist_ok=True)
    t_start = time.time()
    settings = config["custom_properties"]["market_settings"]
    symbol = settings["symbol"]
    exchange = config["agents"][0]  # ExchangeAgent has id 0
    oracle = config["custom_properties"]["oracle"]
    depth = int(settings.get("logging", {}).get("book_log_depth", 10))

    # ---- 1. Trade tape: OrderExecutedMsg events logged by the exchange ----
    exec_events: List[Dict[str, Any]] = []
    for ev_time, ev_type, ev in exchange.log:
        if ev_type == "OrderExecutedMsg" and isinstance(ev, dict):
            exec_events.append(
                {
                    "time_ns": int(ev_time),
                    "order_id": ev.get("order_id"),
                    "quantity": int(ev.get("quantity", 0)),
                    "fill_price_cents": int(ev.get("fill_price", 0) or 0),
                }
            )
    # the full exchange tape is no longer needed -> free it
    exchange.log = []
    print(f"    [evidence] exec events: {len(exec_events)} ({time.time()-t_start:.1f}s)")

    # ---- 2. One row per physical trade via the order book's EXEC history ----
    book = exchange.order_books[symbol]
    price_by_key = {
        (e["order_id"], e["time_ns"], e["quantity"]): e["fill_price_cents"]
        for e in exec_events
    }
    del exec_events
    trades_path = os.path.join(out_dir, "trades.csv")
    n_trades = 0
    volume = 0
    first_trade = None
    last_trade = None
    with open(trades_path, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(
            [
                "time_ns", "time", "price_cents", "price_dollars", "quantity",
                "side", "order_id", "oppos_order_id", "agent_id", "oppos_agent_id",
            ]
        )
        for h in book.history:
            if h.get("type") != "EXEC":
                continue
            fill = price_by_key.get((h["order_id"], h["time"], h["quantity"]))
            if fill is None:
                fill = price_by_key.get((h["oppos_order_id"], h["time"], h["quantity"]))
            dollars = (fill / 100.0) if fill else ""
            w.writerow(
                [
                    h["time"], _fmt_ts(h["time"]), fill if fill else "",
                    dollars, h["quantity"], h["side"], h["order_id"],
                    h["oppos_order_id"], h["agent_id"], h["oppos_agent_id"],
                ]
            )
            n_trades += 1
            volume += int(h["quantity"])
            if fill:
                if first_trade is None:
                    first_trade = fill / 100.0
                last_trade = fill / 100.0
    del price_by_key
    print(f"    [evidence] trades: {n_trades} ({time.time()-t_start:.1f}s)")

    # ---- 3. Fundamental price series (oracle) ----
    f_log = oracle.f_log.get(symbol, [])
    fund_df = pd.DataFrame(f_log)
    n_fund = len(fund_df)
    first_fund = last_fund = None
    if not fund_df.empty:
        fund_df = fund_df.rename(
            columns={"FundamentalTime": "time_ns", "FundamentalValue": "value_cents"}
        )
        fund_df["value_dollars"] = fund_df["value_cents"] / 100.0
        first_fund = float(fund_df["value_dollars"].iloc[0])
        last_fund = float(fund_df["value_dollars"].iloc[-1])
        fund_df["time"] = fund_df["time_ns"].apply(_fmt_ts)
        fund_df.to_csv(os.path.join(out_dir, "fundamental.csv"), index=False)
    del f_log, fund_df
    print(f"    [evidence] fundamental points: {n_fund} ({time.time()-t_start:.1f}s)")

    # ---- 4. L2 book snapshots: streamed straight to gzip CSV ----
    book_path = os.path.join(out_dir, "book_snapshots.csv.gz")
    header = ["time_ns", "time"]
    for i in range(1, depth + 1):
        header += [f"bid_px_{i}", f"bid_sz_{i}", f"ask_px_{i}", f"ask_sz_{i}"]
    n_snaps = 0
    spread_sum = 0.0
    spread_n = 0
    mid_first = mid_last = None
    with gzip.open(book_path, "wt", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        for snap in book.book_log2:
            ts = int(snap["QuoteTime"])
            bids = snap["bids"]
            asks = snap["asks"]
            row: List[Any] = [ts, _fmt_ts(ts)]
            b1 = a1 = None
            for i in range(depth):
                if i < len(bids) and len(bids[i]) >= 2:
                    bp, bs = float(bids[i][0]) / 100.0, int(bids[i][1])
                else:
                    bp, bs = "", 0
                if i < len(asks) and len(asks[i]) >= 2:
                    ap, asz = float(asks[i][0]) / 100.0, int(asks[i][1])
                else:
                    ap, asz = "", 0
                if i == 0:
                    b1, a1 = bp, ap
                row += [bp, bs, ap, asz]
            w.writerow(row)
            n_snaps += 1
            if isinstance(b1, float) and isinstance(a1, float):
                mid = (b1 + a1) / 2.0
                if mid_first is None:
                    mid_first = mid
                mid_last = mid
                spread_sum += a1 - b1
                spread_n += 1
    mean_spread = (spread_sum / spread_n) if spread_n else None
    del book.book_log2
    print(f"    [evidence] book snapshots: {n_snaps} ({time.time()-t_start:.1f}s)")

    # ---- 5. Summary ----
    summary_out: Dict[str, Any] = {
        "symbol": symbol,
        "messages_processed": int(getattr(kernel, "ttl_messages", -1)),
        "trades": int(n_trades),
        "volume_shares": int(volume),
        "book_snapshots": int(n_snaps),
        "fundamental_points": int(n_fund),
        "first_fundamental_dollars": first_fund,
        "last_fundamental_dollars": last_fund,
        "first_trade_dollars": first_trade,
        "last_trade_dollars": last_trade,
        "mid_first_dollars": mid_first,
        "mid_last_dollars": mid_last,
        "mean_spread_dollars": mean_spread,
        "evidence_dir": out_dir,
    }
    with open(os.path.join(out_dir, "market_summary.json"), "w") as fh:
        json.dump(summary_out, fh, indent=2)
    return summary_out


def main() -> int:
    ap = argparse.ArgumentParser(description="Phase 1: run the ABIDES market alone")
    ap.add_argument("--days", type=int, default=None, help="number of simulated sessions")
    ap.add_argument("--settings", default=None, help="path to market.yaml")
    ap.add_argument("--out", default="/home/user/llmbench/data", help="output root")
    ap.add_argument("--evidence", action="store_true", help="extract evidence files per day")
    args = ap.parse_args()

    settings = load_settings(args.settings)
    days = args.days or int(settings.get("continuous", {}).get("days", 1))

    print("=" * 72)
    print("PHASE 1 — ABIDES market standalone run")
    print("=" * 72)

    all_summaries = []
    t_start = time.time()
    for day_index in range(days):
        config = build_market_config(settings, day_index=day_index)
        s = summary(config)
        print(f"\n--- day {day_index}: {s['day_date']} seed={s['day_seed']} "
              f"agents={s['agents']} symbol={s['symbol']} start_price={s['start_price']} USD ---")
        log_dir = os.path.join(args.out, "abides_logs", f"day_{day_index}")
        kernel, _ = run_kernel(config, log_dir=log_dir)
        ev_dir = os.path.join(args.out, "evidence", f"day_{day_index}")
        day_sum = extract_evidence(config, kernel, ev_dir) if args.evidence else {}
        day_sum.update({"day_index": day_index, "day_date": s["day_date"], "log_dir": log_dir})
        all_summaries.append(day_sum)
        if day_sum:
            print(f"    messages={day_sum['messages_processed']} "
                  f"trades={day_sum['trades']} "
                  f"book_snapshots={day_sum['book_snapshots']} "
                  f"volume={day_sum['volume_shares']} sh")
            print(f"    first/last trade: {day_sum['first_trade_dollars']} USD -> "
                  f"{day_sum['last_trade_dollars']} USD  "
                  f"mean spread={day_sum['mean_spread_dollars']} USD")
        print(f"    logs: {log_dir}")

    total = time.time() - t_start
    out_json = os.path.join(args.out, "phase1_summary.json")
    with open(out_json, "w") as fh:
        json.dump({"days": all_summaries, "wall_clock_seconds": total}, fh, indent=2)
    print(f"\nTOTAL: {days} session(s) in {total:.1f}s wall clock -> {out_json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
