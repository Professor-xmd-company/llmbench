#!/home/user/.venvs/lumibot/bin/python
"""Phase 2 proof: a normal Lumibot strategy trading through the real ABIDES book.

Starts the ABIDES gateway (subprocess), runs TrivialBuySell for a few
iterations, then prints:
  * per-iteration cash/position/price (Lumibot view)
  * gateway fills (ABIDES view)
  * end-of-day ABIDES log excerpts showing the bot's orders/fills

Usage:  run_trivial_test.py [--interval 5] [--keep-gateway]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from gateway_client import GatewayClient  # noqa: E402
from abides_broker import AbidesBroker  # noqa: E402
from abides_datasource import AbidesDataSource  # noqa: E402
from abides_runner import AbidesRunner  # noqa: E402
from trivial_strategy import TrivialBuySell  # noqa: E402

GATEWAY_PY = "/home/user/.venvs/abides/bin/python"
PORT = 8711
DATA = "/home/user/llmbench/data"


def start_gateway() -> subprocess.Popen:
    log = open(os.path.join(DATA, "gateway.log"), "a")
    proc = subprocess.Popen(
        [GATEWAY_PY, "-u", os.path.join(HERE, "..", "abides_side", "run_gateway.py"),
         "--port", str(PORT)],
        stdout=log, stderr=subprocess.STDOUT,
    )
    client = GatewayClient(base_url=f"http://127.0.0.1:{PORT}")
    for _ in range(60):
        try:
            client.health()
            return proc, client
        except Exception:
            time.sleep(0.5)
    raise RuntimeError("gateway did not come up; see data/gateway.log")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--interval", type=float, default=5.0,
                    help="decision interval in simulated seconds (default 5)")
    ap.add_argument("--cash", type=int, default=10_000_000, help="starting cash, cents")
    ap.add_argument("--keep-gateway", action="store_true")
    args = ap.parse_args()

    print("=" * 72)
    print("PHASE 2 — trivial Lumibot strategy through the ABIDES order book")
    print("=" * 72)

    proc, client = start_gateway()
    try:
        # --- account ----------------------------------------------------
        acct = client.create_account("trivial", args.cash)
        print(f"account created: {acct}")

        # --- lumibot wiring ---------------------------------------------
        ds = AbidesDataSource(client=client, symbol="ABM")
        broker = AbidesBroker(client=client, account="trivial", data_source=ds, symbol="ABM")
        ds_delay_fix = broker.data_source  # broker keeps reference
        strategy = TrivialBuySell(
            broker=broker,
            data_source=ds,
            name="trivial",
            should_backup_variables_to_database=False,
            should_send_summary_to_discord=False,
            benchmark_asset=None,
            analyze_backtest=False,
        )

        runner = AbidesRunner(
            strategy=strategy,
            broker=broker,
            datasource=ds,
            client=client,
            interval_s=args.interval,
            stop_when=lambda s: getattr(s, "should_stop", lambda: False)(),
            max_iterations=12,
        )
        t0 = time.time()
        summary = runner.run()
        print(f"\nrunner finished in {time.time()-t0:.1f}s: "
              f"iterations={summary['iterations']} reason={summary['stopped_reason']}")

        # --- evidence: Lumibot side -------------------------------------
        print("\n--- Lumibot strategy log ---")
        for line in strategy.log:
            print(" ", line)
        final = summary.get("final_state") or {}
        print("\n--- Lumibot final position/cash ---")
        pos = strategy.get_position("ABM")
        print(f"  position(ABM) = {pos.quantity if pos else 0}")
        print(f"  cash          = {strategy.cash:.2f}")
        print(f"  portfolio     = {strategy.portfolio_value:.2f}")

        # --- evidence: ABIDES side --------------------------------------
        fills = client._request("GET", "/all_fills")["fills"]
        print("\n--- ABIDES gateway fills ---")
        for f in fills:
            print(f"  {f}")

        # run the market to end-of-day so agent logs hit the disk
        print("\n--- /debug before end-of-day advance ---")
        print(json.dumps(client._request("GET", "/debug"), indent=1, default=str))
        print("\nadvancing to end of session so ABIDES writes its logs...")
        sess = client.session()
        client.advance(to_ns=int(sess["stop_ns"]) + 1_000_000_000)
        time.sleep(1.0)

        log_dir = os.path.join(DATA, "abides_logs", "day_0")
        print(f"\n--- ABIDES logs in {log_dir} (order/fill evidence) ---")
        # scan inside the ABIDES venv (pickle format + abides_markets classes)
        scan = subprocess.run(
            [GATEWAY_PY, os.path.join(HERE, "..", "abides_side", "scan_logs.py"), log_dir],
            capture_output=True, text=True, timeout=120,
        )
        evidence = [ln for ln in scan.stdout.splitlines() if ln.strip()]
        if scan.returncode != 0:
            print("scan failed:", scan.stderr[-2000:])
        for e in evidence[:40]:
            print(" ", e)
        if len(evidence) > 40:
            print(f"  ... {len(evidence)-40} more")

        checks = {
            "iterations>0": summary["iterations"] > 0,
            "fills>=2": len(fills) >= 2,
            # pos is None (no position object) == flat, which is what we want
            "flat_at_end": pos is None or int(pos.quantity) == 0,
            "abides_evidence": len(evidence) > 0,
        }
        print("\nchecks:", json.dumps(checks), "n_fills=", len(fills),
              "pos=", (int(pos.quantity) if pos else "none(flat)"))
        ok = all(checks.values())
        print("\nPHASE 2 RESULT:", "PASS" if ok else "FAIL")
        return 0 if ok else 1
    finally:
        if not args.keep_gateway:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()


def scan_abides_logs(log_dir: str, order_ids: set) -> list:
    import pandas as pd

    out = []
    ex_path = os.path.join(log_dir, "EXCHANGE_AGENT.bz2")
    if os.path.exists(ex_path):
        df = pd.read_pickle(ex_path, compression="bz2").reset_index()
        for _t, etype, ev in df[["EventTime", "EventType", "Event"]].itertuples(index=False):
            if etype in ("LimitOrderMsg", "MarketOrderMsg", "OrderExecutedMsg",
                         "OrderAcceptedMsg", "OrderCancelledMsg",
                         "OrderSubmittedMsg") and isinstance(ev, dict):
                if ev.get("order_id") in order_ids:
                    out.append(f"EXCHANGE {etype}: order_id={ev.get('order_id')} "
                               f"qty={ev.get('quantity')} price={ev.get('fill_price')} "
                               f"side={ev.get('side')}")
    gw_path = os.path.join(log_dir, "GATEWAY_AGENT.bz2")
    if os.path.exists(gw_path):
        df = pd.read_pickle(gw_path, compression="bz2").reset_index()
        for _t, etype, ev in df[["EventTime", "EventType", "Event"]].itertuples(index=False):
            if etype in ("ORDER_SUBMITTED", "ORDER_EXECUTED", "ORDER_ACCEPTED",
                         "ORDER_CANCELLED", "HOLDINGS_UPDATED") and isinstance(ev, dict):
                if ev.get("order_id") in order_ids or etype == "HOLDINGS_UPDATED":
                    out.append(f"GATEWAY {etype}: {ev}")
    return out


if __name__ == "__main__":
    sys.exit(main())
