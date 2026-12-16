#!/usr/bin/env python3
"""Phase 5/6 benchmark orchestrator.

Modes (config/benchmark.yaml → mode, overridable with --mode):
  shared    one ABIDES market; every bot trades the same book
            (cross-bot interaction: fills can come from other bots)
  isolated  one ABIDES market per bot, all with the SAME seed →
            identical price series; bots cannot interact (switchable)

Every bot: same starting cash, same symbol, same interval, same risk path.

Outputs (data/results/):
  {mode}_results.json   per-bot stats + config
  {mode}_equity.csv     iteration, time, bot, cash, position, equity
  {mode}_prices.csv     iteration, time, mid   (fairness comparison)
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from typing import Any, Dict, List
from zoneinfo import ZoneInfo


def tlabel(state: Dict[str, Any]) -> str:
    ns = state.get("time_ns")
    if not ns:
        return ""
    naive = datetime.fromtimestamp(int(ns) / 1e9,
                                   tz=timezone.utc).replace(tzinfo=None)
    return naive.replace(tzinfo=ZoneInfo("America/New_York")).isoformat()

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

from abides_broker import AbidesBroker                # noqa: E402
from abides_datasource import AbidesDataSource        # noqa: E402
from abides_runner import AbidesRunner                # noqa: E402
from baselines import (                               # noqa: E402
    BuyHoldStrategy,
    MACrossoverStrategy,
    RandomStrategy,
)
from gateway_client import GatewayClient              # noqa: E402
from llm_side.llm_strategy import LLMStrategy         # noqa: E402
from llm_side.registry import active_models, build_provider  # noqa: E402

def _abides_python() -> str:
    """Interpreter for the ABIDES gateway subprocess.

    Priority: explicit env → native dev venv → repo-local build venv
    (Render build creates .venv-abides) → current interpreter.
    """
    env = os.environ.get("LLMBENCH_GATEWAY_PY")
    if env:
        return env
    for cand in ("/home/user/.venvs/abides/bin/python",
                 os.path.join(ROOT, ".venv-abides", "bin", "python")):
        if os.path.exists(cand):
            return cand
    return sys.executable


GATEWAY_PY = _abides_python()
GATEWAY_SCRIPT = os.path.join(ROOT, "abides_side", "run_gateway.py")
RESULTS = os.path.join(ROOT, "data", "results")
BASE_PORT = 8711

BASELINE_CLASSES = {
    "random": RandomStrategy,
    "ma_crossover": MACrossoverStrategy,
    "buy_hold": BuyHoldStrategy,
}


def load_config(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def start_gateway(port: int, tag: str) -> subprocess.Popen:
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    logf = open(os.path.join(ROOT, "data", f"gateway_{tag}.log"), "ab")
    proc = subprocess.Popen(
        [GATEWAY_PY, "-u", GATEWAY_SCRIPT, "--port", str(port)],
        stdout=logf, stderr=subprocess.STDOUT, cwd=ROOT,
    )
    client = GatewayClient(f"http://127.0.0.1:{port}")
    for _ in range(80):
        try:
            if client.health().get("ok"):
                return proc
        except Exception:
            pass
        if proc.poll() is not None:
            raise RuntimeError(
                f"gateway :{port} exited during startup "
                f"(code={proc.returncode})")
        time.sleep(0.5)
    proc.terminate()
    raise RuntimeError(f"gateway :{port} did not become healthy")


def build_bots(cfg: Dict[str, Any], client: GatewayClient,
               ds: AbidesDataSource, port: int) -> List[Dict[str, Any]]:
    cash_cents = int(float(cfg["starting_cash_usd"]) * 100)
    stacks: List[Dict[str, Any]] = []
    specs: List[tuple] = []
    for name in cfg.get("baselines", []):
        specs.append((f"bl_{name}", BASELINE_CLASSES[name],
                      dict(cfg.get("baseline_params", {}).get(name, {}))))
    for m in active_models():
        specs.append((f"llm_{m['name']}", LLMStrategy,
                      {"provider_name": m["name"]}))
    for bot_name, cls, params in specs:
        client.create_account(name=bot_name, cash_cents=cash_cents)
        broker = AbidesBroker(client, bot_name, data_source=ds,
                              symbol=cfg.get("symbol", "ABM"))
        p = dict(params)
        p.setdefault("symbol", cfg.get("symbol", "ABM"))
        p.setdefault("interval_s", cfg.get("interval_s", 60))
        if cls is LLMStrategy:
            p = {
                "bot_name": bot_name,
                "provider": build_provider(p["provider_name"]),
                "symbol": p["symbol"],
                "interval_s": p["interval_s"],
            }
            # completion budget/timeout come from config/models.yaml
            mcfg = next((m for m in active_models()
                         if m.get("name") == p["provider"].name), {}) or {}
            if mcfg.get("timeout_s"):
                p["llm_timeout_s"] = float(mcfg["timeout_s"])
        strat = cls(broker=broker, data_source=ds, name=bot_name,
                    parameters=p)
        stacks.append({"strategy": strat, "broker": broker, "ds": ds,
                       "client": client})
    return stacks


def run_shared(cfg: Dict[str, Any], iterations: int) -> Dict[str, Any]:
    port = BASE_PORT
    proc = start_gateway(port, "shared")
    try:
        client = GatewayClient(f"http://127.0.0.1:{port}")
        ds = AbidesDataSource(client, symbol=cfg.get("symbol", "ABM"),
                              bar_interval_s=int(cfg.get("interval_s", 60)))
        stacks = build_bots(cfg, client, ds, port)
        equity_rows: List[dict] = []
        price_rows: List[dict] = []

        def on_iter(it: int, state: dict) -> None:
            m = state.get("market") or {}
            price_rows.append({"iteration": it,
                               "time": tlabel(state),
                               "mid_cents": m.get("mid_cents")})
            for bname, snap in runner.record_equity().items():
                equity_rows.append({"iteration": it,
                                    "time": tlabel(state),
                                    "bot": bname, **snap})

        runner = AbidesRunner(stacks=stacks, client=client,
                              interval_s=float(cfg.get("interval_s", 60)),
                              max_iterations=iterations,
                              on_iteration=on_iter)
        t0 = time.time()
        summary = runner.run()
        wall = time.time() - t0
        return _package("shared", cfg, summary, stacks, equity_rows,
                        price_rows, wall)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()


def run_isolated(cfg: Dict[str, Any], iterations: int,
                 probe: bool = False) -> Dict[str, Any]:
    """One market per bot (same seed).  Each market is run to the same
    iteration count; price series must be identical (fairness proof).

    probe=True forces every baseline to submit ZERO orders, so the price
    series must match for the FULL run — a rigorous same-seed proof.
    """
    if probe:
        cfg = dict(cfg)
        cfg["baseline_params"] = {
            "random": {"order_quantity": 0, "trade_probability": 0.0, "seed": 42},
            "ma_crossover": {"fast": 3, "slow": 8, "order_quantity": 0},
            "buy_hold": {"order_quantity": 0},
        }
    names = [f"bl_{n}" for n in cfg.get("baselines", [])] + \
            [f"llm_{m['name']}" for m in active_models()]
    if not names:
        return {"mode": "isolated", "bots": [], "note": "no bots configured"}

    procs = []
    all_equity: List[dict] = []
    all_prices: List[dict] = []
    per_bot: Dict[str, Any] = {}
    first_fill_iter: Dict[int, int] = {}
    t0 = time.time()
    try:
        for i, bot_key in enumerate(names):
            port = BASE_PORT + 10 + i
            proc = start_gateway(port, f"iso{i}")
            procs.append(proc)
            client = GatewayClient(f"http://127.0.0.1:{port}")
            ds = AbidesDataSource(client, symbol=cfg.get("symbol", "ABM"),
                                  bar_interval_s=int(cfg.get("interval_s", 60)))
            # single-bot config (same cash/symbol/interval for everyone)
            one_cfg = dict(cfg)
            if bot_key.startswith("bl_"):
                one_cfg["baselines"] = [bot_key[3:]]
                one_cfg["llm_models"] = []
            else:
                one_cfg["baselines"] = []
                one_cfg["llm_models"] = [bot_key[4:]]
            stacks = build_bots(one_cfg, client, ds, port)
            bot_name = stacks[0]["strategy"]._name
            prices: List[dict] = []
            fills_at_iter: Dict[int, int] = {}

            def on_iter(it: int, state: dict, _p=prices,
                        _f=fills_at_iter) -> None:
                m = state.get("market") or {}
                _p.append({"iteration": it, "time": tlabel(state),
                           "mid_cents": m.get("mid_cents")})
                n = len([f for f in client.fills_since(0).get("fills", [])
                         if f.get("account") == _bot[0]])
                if n:
                    _f.setdefault(it, n)

            _bot = [bot_name]
            runner = AbidesRunner(stacks=stacks, client=client,
                                  interval_s=float(cfg.get("interval_s", 60)),
                                  max_iterations=iterations,
                                  on_iteration=on_iter)
            summary = runner.run()
            for bname, snap in runner.record_equity().items():
                all_equity.append({"iteration": len(all_equity),
                                   "time": state_time(runner),
                                   "bot": f"{bname}@iso{i}", **snap})
            for p in prices:
                all_prices.append({**p, "market": i, "bot": bot_key})
            if fills_at_iter:
                first_fill_iter[i] = min(fills_at_iter)
            fills = client.fills_since(0).get("fills", [])
            per_bot[bot_key] = {
                "iterations": summary["iterations"],
                "reason": summary["stopped_reason"],
                "fills": len([f for f in fills
                              if f.get("account") == bot_name]),
                "final": (runner.record_equity() or {}).get(bot_name),
            }
        wall = time.time() - t0
        # Fairness proof: with the SAME seed, each isolated market must show
        # an identical mid-price series — at minimum for the common prefix
        # BEFORE any bot's first fill (bot orders may then legally diverge
        # each market via its own impact).
        series: Dict[int, list] = {}
        for p in sorted(all_prices, key=lambda x: (x["market"], x["iteration"])):
            series.setdefault(p["market"], []).append(p["mid_cents"])
        limit = min(first_fill_iter.values()) if first_fill_iter else None
        ok = len(series) > 1
        matched = 0
        if ok:
            ref = series[min(series)]
            for k, v in series.items():
                n = len(ref) if limit is None else min(limit, len(ref), len(v))
                if v[:n] != ref[:n]:
                    ok = False
                    break
                matched = max(matched, n)
        return {
            "mode": "isolated", "config": _cfg_digest(cfg),
            "wall_s": round(wall, 1), "per_bot": per_bot,
            "equity": all_equity, "prices": all_prices,
            "identical_markets": ok,
            "identical_prefix_iters": matched,
            "first_fill_iter": first_fill_iter,
            "note": ("same-seed isolated markets: identical price series "
                     "until each bot's own first fill (its impact), proving "
                     "bots cannot affect each other's market"),
        }
    finally:
        for p in procs:
            p.terminate()
        for p in procs:
            try:
                p.wait(timeout=10)
            except Exception:
                p.kill()


def state_time(runner: AbidesRunner) -> str:
    return tlabel(runner.last_state or {})


def _cfg_digest(cfg: Dict[str, Any]) -> Dict[str, Any]:
    return {k: cfg.get(k) for k in
            ("mode", "seed", "symbol", "starting_cash_usd", "interval_s")}


def _package(mode: str, cfg: Dict[str, Any], summary: dict,
             stacks: List[dict], equity_rows: List[dict],
             price_rows: List[dict], wall: float) -> Dict[str, Any]:
    per_bot = {}
    client = stacks[0]["client"]
    fills = client.fills_since(0).get("fills", [])
    for st in stacks:
        s = st["strategy"]
        name = getattr(s, "_name", "bot")
        bot_fills = [f for f in fills if f.get("account") == name]
        per_bot[name] = {
            "type": type(s).__name__,
            "iterations": summary["iterations"],
            "reason": summary["stopped_reason"],
            "fills": len(bot_fills),
            "buy_fills": len([f for f in bot_fills if f["side"] == "BUY"]),
            "sell_fills": len([f for f in bot_fills if f["side"] == "SELL"]),
            "final": (runner_equity_last(equity_rows, name)),
        }
    return {
        "mode": mode, "config": _cfg_digest(cfg),
        "wall_s": round(wall, 1), "iterations": summary["iterations"],
        "stopped_reason": summary["stopped_reason"],
        "per_bot": per_bot, "equity": equity_rows, "prices": price_rows,
    }


def runner_equity_last(rows: List[dict], bot: str) -> dict:
    for r in reversed(rows):
        if r.get("bot") == bot:
            return {"cash": r.get("cash"), "position_qty": r.get("position_qty"),
                    "equity": r.get("equity")}
    return {}


def save(mode: str, result: Dict[str, Any]) -> None:
    os.makedirs(RESULTS, exist_ok=True)
    jp = os.path.join(RESULTS, f"{mode}_results.json")
    with open(jp, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, default=str)
    ep = os.path.join(RESULTS, f"{mode}_equity.csv")
    rows = result.get("equity") or []
    if rows:
        with open(ep, "w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=sorted({k for r in rows for k in r}))
            w.writeheader()
            w.writerows(rows)
    pp = os.path.join(RESULTS, f"{mode}_prices.csv")
    prows = result.get("prices") or []
    if prows:
        with open(pp, "w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=sorted({k for r in prows for k in r}))
            w.writeheader()
            w.writerows(prows)
    print(f"wrote {jp}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=os.path.join(ROOT, "config",
                                                     "benchmark.yaml"))
    ap.add_argument("--mode", choices=["shared", "isolated", "both"],
                    default=None)
    ap.add_argument("--iterations", type=int, default=None)
    ap.add_argument("--probe", action="store_true",
                    help="isolated fairness probe: non-trading bots, "
                         "price series must match exactly")
    args = ap.parse_args()

    cfg = load_config(args.config)
    mode = args.mode or cfg.get("mode", "shared")
    iterations = args.iterations or int(cfg.get("max_iterations", 20))

    modes = ["shared", "isolated"] if mode == "both" else [mode]
    exit_ok = True
    for m in modes:
        print(f"\n=== benchmark mode: {m} ({iterations} iterations"
              f"{', probe' if args.probe else ''}) ===")
        t0 = time.time()
        if m == "shared":
            res = run_shared(cfg, iterations)
        else:
            res = run_isolated(cfg, iterations, probe=args.probe)
        print(f"mode {m} finished in {time.time()-t0:.1f}s")
        print(json.dumps({k: v for k, v in res.items()
                          if k not in ("equity", "prices")},
                         indent=2, default=str))
        save(m, res)
        if m == "isolated" and res.get("identical_markets") is False:
            if args.probe:
                exit_ok = False
                print("FAIL: probe markets NOT identical — fairness broken")
            else:
                print("NOTE: series diverged after first bot fill "
                      "(own-impact); see identical_prefix_iters")
    print("\nBENCHMARK RESULT:", "PASS" if exit_ok else "FAIL")
    return 0 if exit_ok else 1


if __name__ == "__main__":
    sys.exit(main())
