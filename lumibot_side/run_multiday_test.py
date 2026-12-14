#!/usr/bin/env python3
"""Mandatory multi-day test (Phase testing): mock + broken LLM bots over
SEVERAL simulated days against one shared ABIDES market.

Requires config/market.yaml → continuous.days >= 3.

Evidence produced:
  * iterations across 3 sessions (day rollover, day_0/1/2 agent logs)
  * decisions.db rows for both bots across days (daily counter resets)
  * gateway fills per bot
  * equity/positions at each day boundary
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
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

import yaml  # noqa: E402

from abides_broker import AbidesBroker                # noqa: E402
from abides_datasource import AbidesDataSource        # noqa: E402
from abides_runner import AbidesRunner                # noqa: E402
from gateway_client import GatewayClient              # noqa: E402
from llm_side.decisions_db import DecisionLog         # noqa: E402
from llm_side.llm_strategy import LLMStrategy         # noqa: E402
from llm_side.provider import BrokenLLMProvider, MockLLMProvider  # noqa: E402

GATEWAY_PY = "/home/user/.venvs/abides/bin/python"
GATEWAY_SCRIPT = os.path.join(ROOT, "abides_side", "run_gateway.py")
PORT = 8711
START_CASH = 100_000.0
INTERVAL_S = 300          # 5 simulated minutes per decision
RULES = {
    "max_order_quantity": 20,
    "max_order_notional_usd": 25_000,
    "min_confidence": 0.5,
    "max_position_quantity": 60,
    "max_orders_per_day": 40,
    "max_daily_loss_usd": 5_000,
    "min_llm_interval_s": 0.0,     # multi-day throughput; rate limiting was
    "max_llm_calls_per_day": 500,  # already proven in the Phase-3 test
}


def start_gateway() -> subprocess.Popen:
    logf = open(os.path.join(ROOT, "data", "gateway.log"), "ab")
    proc = subprocess.Popen(
        [GATEWAY_PY, "-u", GATEWAY_SCRIPT, "--port", str(PORT)],
        stdout=logf, stderr=subprocess.STDOUT, cwd=ROOT,
    )
    client = GatewayClient(f"http://127.0.0.1:{PORT}")
    for _ in range(80):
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


def build(bot: str, provider, db: DecisionLog, client: GatewayClient,
          ds: AbidesDataSource) -> dict:
    client.create_account(name=bot, cash_cents=int(START_CASH * 100))
    broker = AbidesBroker(client, bot, data_source=ds, symbol="ABM")
    strategy = LLMStrategy(
        broker=broker, data_source=ds, name=bot,
        parameters={
            "bot_name": bot, "provider": provider, "rules": dict(RULES),
            "db": db, "interval_s": INTERVAL_S, "symbol": "ABM",
            "max_retries": 3, "backoff_base_s": 0.3, "llm_timeout_s": 1.0,
        },
    )
    return {"strategy": strategy, "broker": broker, "ds": ds, "client": client}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=3)
    ap.add_argument("--keep-gateway", action="store_true")
    args = ap.parse_args()

    cfg_path = os.path.join(ROOT, "config", "market.yaml")
    cfg = yaml.safe_load(open(cfg_path))
    have_days = int(cfg.get("continuous", {}).get("days", 1))
    if have_days < args.days:
        print(f"ERROR: config/market.yaml continuous.days={have_days} < "
              f"{args.days}. Set it to {args.days} first "
              f"(multi-day test requires it).")
        return 2

    db = DecisionLog()
    proc = start_gateway()
    print(f"gateway up on {PORT} with days={have_days}", flush=True)
    day_marks: list = []
    try:
        client = GatewayClient(f"http://127.0.0.1:{PORT}")
        ds = AbidesDataSource(client, symbol="ABM", bar_interval_s=INTERVAL_S)
        stacks = [
            build("mock_bot", MockLLMProvider(seed=11, latency_s=0.01),
                  db, client, ds),
            build("broken_bot", BrokenLLMProvider(mode="cycle"), db, client, ds),
        ]

        def on_iter(it: int, state: dict) -> None:
            d = state.get("day_index")
            if not day_marks or day_marks[-1]["day"] != d:
                day_marks.append({"day": d, "iteration": it,
                                  "time_ns": state.get("time_ns")})
                print(f"  >>> day_index={d} at iteration {it} "
                      f"(sim {state.get('time_ns')})", flush=True)

        runner = AbidesRunner(stacks=stacks, client=client,
                              interval_s=float(INTERVAL_S),
                              on_iteration=on_iter)
        t0 = time.time()
        summary = runner.run()
        wall = time.time() - t0
        print(f"\nrunner finished in {wall:.1f}s: "
              f"iterations={summary['iterations']} "
              f"reason={summary['stopped_reason']}")

        # ---- evidence ----------------------------------------------------
        fills = client.fills_since(0).get("fills", [])
        print("\n--- fills per bot ---")
        per_bot_fills = {}
        for bot in ("mock_bot", "broken_bot"):
            bf = [f for f in fills if f.get("account") == bot]
            per_bot_fills[bot] = len(bf)
            print(f"  {bot}: {len(bf)} fills")
            for f in bf[:5]:
                print(f"    {f['side']} {f['quantity']} @ {f['price_usd']} "
                      f"day_time_ns={f['time_ns']}")
            if len(bf) > 5:
                print(f"    ... {len(bf)-5} more")

        print("\n--- decisions per bot (from SQLite) ---")
        stats = {}
        for bot in ("mock_bot", "broken_bot"):
            rows = db.rows(limit=100_000, bot=bot)
            by_status: dict = {}
            days_seen = set()
            for r in rows:
                by_status[r["status"]] = by_status.get(r["status"], 0) + 1
            # daily reset proof: order counts restart — check iteration spread
            stats[bot] = {"rows": len(rows), "by_status": by_status}
            print(f"  {bot}: {len(rows)} rows | {by_status}")

        # distinct sim days touched by decisions (via gateway day marks)
        print("\n--- day rollover marks ---")
        print(json.dumps(day_marks, indent=1))

        # agent logs for each day (evidence of clean day termination)
        print("\n--- ABIDES agent logs per day ---")
        log_root = os.path.join(ROOT, "data", "abides_logs")
        for d in range(have_days):
            p = os.path.join(log_root, f"day_{d}")
            n = len(os.listdir(p)) if os.path.isdir(p) else 0
            print(f"  day_{d}: {n} agent log files "
                  f"{'✓' if n else 'MISSING'}")

        # per-day realized activity: count fills by sim date
        from datetime import datetime, timezone
        from zoneinfo import ZoneInfo
        NY = ZoneInfo("America/New_York")

        def ny_date(ns: int) -> str:
            naive = datetime.fromtimestamp(ns / 1e9, tz=timezone.utc)\
                .replace(tzinfo=None)
            return naive.replace(tzinfo=NY).date().isoformat()

        by_date: dict = {}
        for f in fills:
            d = ny_date(f["time_ns"])
            by_date.setdefault(d, {"fills": 0, "qty": 0})
            by_date[d]["fills"] += 1
            by_date[d]["qty"] += f["quantity"]
        print("\n--- fills by simulated date ---")
        print(json.dumps(by_date, indent=1))

        db_summary = db.summary()
        print("\n--- decision DB summary ---")
        print(json.dumps(db_summary, indent=2))

        ok = (
            summary["stopped_reason"] == "days_exhausted"
            and summary["iterations"] >= args.days * 20   # sanity: sessions ran
            and len(day_marks) >= args.days               # rolled over
            and stats["mock_bot"]["by_status"].get("ok", 0) >= 10
            and stats["broken_bot"]["rows"] >= 10
            and per_bot_fills["mock_bot"] >= 1
            and all(os.path.isdir(os.path.join(log_root, f"day_{d}"))
                    for d in range(have_days))
        )
        print("\nMULTIDAY RESULT:", "PASS" if ok else "FAIL")
        print(json.dumps({
            "iterations": summary["iterations"],
            "reason": summary["stopped_reason"],
            "day_marks": day_marks,
            "fills": per_bot_fills,
            "stats": stats,
        }, indent=1))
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
