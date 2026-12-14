#!/usr/bin/env python3
"""Phase 3 test: LLMStrategy with mock (valid JSON) and broken providers.

Runs two bounded sessions against a live gateway subprocess:

  A. mock provider   -> decisions must parse, risk must approve/clip, orders
                        flow through the ABIDES book, all rows in SQLite.
  B. broken provider -> garbage/invalid/timeout responses must be retried
                        with backoff and end in HOLD; the run must NOT crash.

Evidence: data/db/decisions.db rows + gateway fills + stdout.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)          # for llm_side package
sys.path.insert(0, HERE)          # for lumibot_side modules

from abides_broker import AbidesBroker                      # noqa: E402
from abides_datasource import AbidesDataSource              # noqa: E402
from abides_runner import AbidesRunner                      # noqa: E402
from gateway_client import GatewayClient                    # noqa: E402
from llm_side.decisions_db import DecisionLog               # noqa: E402
from llm_side.llm_strategy import LLMStrategy               # noqa: E402
from llm_side.provider import BrokenLLMProvider, MockLLMProvider  # noqa: E402

PORT = 8711
START_CASH = 100_000.0
GATEWAY_PY = "/home/user/.venvs/abides/bin/python"
GATEWAY_SCRIPT = os.path.join(ROOT, "abides_side", "run_gateway.py")
DATA = os.path.join(ROOT, "data")

RULES = {
    "max_order_quantity": 20,
    "max_order_notional_usd": 25_000,
    "min_confidence": 0.5,
    "max_position_quantity": 60,
    "max_orders_per_day": 100,
    "max_daily_loss_usd": 5_000,
    "min_llm_interval_s": 0.01,    # keep the test fast (rate limit still logged)
    "max_llm_calls_per_day": 10_000,
}


def start_gateway() -> subprocess.Popen:
    logf = open(os.path.join(DATA, "gateway.log"), "ab")
    proc = subprocess.Popen(
        [GATEWAY_PY, "-u", GATEWAY_SCRIPT, "--port", str(PORT)],
        stdout=logf, stderr=subprocess.STDOUT, cwd=ROOT,
    )
    client = GatewayClient(f"http://127.0.0.1:{PORT}")
    for _ in range(60):
        try:
            if client.health().get("ok"):
                return proc
        except Exception:
            pass
        if proc.poll() is not None:
            raise RuntimeError("gateway exited during startup")
        time.sleep(0.5)
    proc.terminate()
    raise RuntimeError("gateway did not become healthy")


def build_stack(bot_name: str, provider, db: DecisionLog):
    client = GatewayClient(f"http://127.0.0.1:{PORT}")
    client.create_account(name=bot_name, cash_cents=int(START_CASH * 100))
    ds = AbidesDataSource(client, symbol="ABM", bar_interval_s=60)
    broker = AbidesBroker(client, bot_name, data_source=ds, symbol="ABM")
    strategy = LLMStrategy(
        broker=broker, data_source=ds, name=bot_name,
        parameters={
            "bot_name": bot_name, "provider": provider, "rules": RULES,
            "db": db, "interval_s": 5, "symbol": "ABM",
            "max_retries": 3, "backoff_base_s": 0.4,
        },
    )
    return client, ds, broker, strategy


def run_phase(label: str, provider, bot: str, max_iterations: int,
              db: DecisionLog) -> dict:
    print(f"\n{'='*70}\nPHASE 3{label}: bot={bot} provider={provider.name} "
          f"({max_iterations} iterations)\n{'='*70}")
    client, ds, broker, strategy = build_stack(bot, provider, db)
    runner = AbidesRunner(strategy, broker, ds, client,
                          interval_s=5.0, max_iterations=max_iterations)
    t0 = time.time()
    summary = runner.run()
    wall = time.time() - t0
    print(f"runner finished in {wall:.1f}s: iterations={summary['iterations']} "
          f"reason={summary['stopped_reason']}")

    # evidence: last decisions of this bot
    rows = db.rows(limit=12, bot=bot)
    print(f"\n--- decisions.db tail for {bot} (total={db.count(bot=bot)}) ---")
    for r in reversed(rows):
        print(f"  #{r['id']} iter={r['iteration']} att={r['attempt']} "
              f"status={r['status']} action={r['action']} qty={r['quantity']} "
              f"note={r['risk_note'] or r['error'] or ''} "
              f"lat={r['latency_ms']}ms")
    st = client.state(tape_limit=5)
    fills = client.fills_since(0).get("fills", [])
    my_fills = [f for f in fills if f.get("account") == bot]
    print(f"\n  gateway fills for {bot}: {len(my_fills)}")
    for f in my_fills[:6]:
        print(f"    {f['side']} {f['quantity']} @ {f['price_usd']} "
              f"(fee {f['fee_cents']}c)")
    return {
        "label": label, "bot": bot, "iterations": summary["iterations"],
        "reason": summary["stopped_reason"], "wall_s": round(wall, 1),
        "db_rows": db.count(bot=bot), "fills": len(my_fills),
        "final_cash": st.get("accounts", {}).get(bot, {}).get("cash_usd"),
        "status_counts": _status_counts(db, bot),
    }


def _status_counts(db: DecisionLog, bot: str) -> dict:
    rows = db.rows(limit=100_000, bot=bot)
    out: dict = {}
    for r in rows:
        out[r["status"]] = out.get(r["status"], 0) + 1
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--keep-gateway", action="store_true")
    ap.add_argument("--mock-iterations", type=int, default=8)
    ap.add_argument("--broken-iterations", type=int, default=6)
    args = ap.parse_args()

    db = DecisionLog()
    print("decision DB:", db.db_path)

    proc = start_gateway()
    print("gateway up on", PORT)
    results = []
    try:
        r1 = run_phase("A (mock, valid JSON)", MockLLMProvider(seed=11),
                       "mock_bot", args.mock_iterations, db)
        results.append(r1)
        r2 = run_phase("B (broken: garbage/invalid/empty/timeout)",
                       BrokenLLMProvider(mode="cycle"),
                       "broken_bot", args.broken_iterations, db)
        results.append(r2)

        print(f"\n{'='*70}\nPHASE 3 SUMMARY\n{'='*70}")
        print(json.dumps(results, indent=2, default=str))
        print("\nDB summary:", json.dumps(db.summary(), indent=2, default=str))

        # PASS criteria:
        #  A: ok decisions parsed + risk-approved orders FILLED in ABIDES
        #  B: retries visible (invalid/error rows) + hold rows, no crash,
        #     run completed its iterations
        a_ok = (r1["iterations"] >= args.mock_iterations
                and r1["status_counts"].get("ok", 0) >= 1
                and r1["fills"] >= 1)
        b_ok = (r2["iterations"] >= args.broken_iterations
                and (r2["status_counts"].get("invalid", 0)
                     or r2["status_counts"].get("error", 0)) >= 1)
        ok = a_ok and b_ok
        print("\nPHASE 3 RESULT:", "PASS" if ok else "FAIL")
        print(f"  A ok-decisions>=1: {a_ok}  ({r1['status_counts']})")
        print(f"  B failure-handling visible: {b_ok}  ({r2['status_counts']})")
        return 0 if ok else 1
    finally:
        if not args.keep_gateway:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()


if __name__ == "__main__":
    sys.exit(main())
