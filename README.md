# LLM Trading Benchmark

A complete simulated LLM trading benchmark: **ABIDES market** (JPMorgan's
agent-based limit-order market) + **Lumibot trading bots** + **LLM
decision-making** + **auto-refreshing dashboard**.

```
┌────────────┐  HTTP (paused-kernel API)  ┌──────────────────────────────┐
│ Lumibot    │ ─────────────────────────► │ ABIDES gateway (stepped      │
│ strategies │ ◄───────────────────────── │ kernel, real order book)     │
│ + LLMs     │  state/fills/orders/advance└──────────────────────────────┘
└─────┬──────┘
      │ every decision → SQLite (data/db/decisions.db)
      ▼
┌────────────┐
│ dashboard  │  http://localhost:8788   (auto-refresh, 5 s)
└────────────┘
```

## Status

All 7 phases built and tested. **LLM trading is PAUSED**: the model registry
(`config/models.yaml`) ships with **zero active models**. Nothing trades until
the user sends `START` together with a model list + API keys.

## Ports & URLs

| Service        | Port | URL                          |
|----------------|------|------------------------------|
| ABIDES gateway | 8711 | http://localhost:8711/health |
| Dashboard      | 8788 | http://localhost:8788/       |

## Quick commands

```bash
# start / stop / status (native; docker compose also provided)
bash scripts/start.sh
bash scripts/status.sh
bash scripts/stop.sh

# full test suite: Phase 2 adapter, Phase 3 LLM (mock+broken),
# Phase 5 shared benchmark, isolated fairness probe, isolated run
bash scripts/run_tests.sh

# multi-day test (requires config/market.yaml continuous.days >= 3)
python -u lumibot_side/run_multiday_test.py --days 3

# benchmark modes
python -u lumibot_side/run_benchmark.py --mode shared --iterations 20
python -u lumibot_side/run_benchmark.py --mode isolated --probe   # fairness proof
python -u lumibot_side/run_benchmark.py --mode isolated

# model registry (ships with ZERO active models)
python scripts/add_model.py --list
python scripts/add_model.py --name my-gpt --type openai_compat \
        --model gpt-4o-mini --key-env OPENAI_API_KEY
python scripts/add_model.py --remove my-gpt
```

Venvs: ABIDES side → `/home/user/.venvs/abides` (Python 3.9),
Lumibot/dashboard side → `/home/user/.venvs/lumibot` (Python 3.13).

## Layout

```
llmbench/
├── config/
│   ├── market.yaml        # ABIDES market: symbol ABM, $1000, seed 42, days=30
│   ├── benchmark.yaml     # mode shared|isolated, cash, interval, bots
│   └── models.yaml        # LLM registry — ships with ZERO active models
├── abides_side/           # Phase 1 + 2: market runner & gateway
│   ├── run_market.py      #   standalone market (Phase 1 evidence)
│   └── gateway/           #   stepped kernel + HTTP API + ledger agent
├── lumibot_side/          # Phase 2 + 5: adapter, runner, baselines
│   ├── gateway_client.py  #   HTTP client for the gateway
│   ├── abides_datasource.py / abides_broker.py   # Lumibot↔ABIDES adapter
│   ├── abides_runner.py   #   paused-snapshot iteration loop (multi-bot)
│   ├── baselines.py       #   random / MA-crossover / buy-hold
│   ├── run_trivial_test.py / run_llm_test.py / run_multiday_test.py
│   └── run_benchmark.py   #   orchestrator (shared/isolated modes)
├── llm_side/              # Phase 3 + 4: LLM strategy & registry
│   ├── llm_strategy.py    #   strict-JSON prompt → risk → order → SQLite
│   ├── provider.py        #   openai_compat/anthropic + mock/broken fixtures
│   ├── risk.py            #   code-enforced risk rules
│   ├── decisions_db.py    #   SQLite decision log
│   └── registry.py        #   models.yaml loader (no code changes to add)
├── dashboard/             # stdlib server + crimson trading UI (see docs/UI.md)
├── scripts/               # Phase 7: start/stop/status/run_tests/add_model
├── docker/ + docker-compose.yml   # deployment configs (see Limitations)
├── docs/DESIGN.md         # architecture & decisions
└── data/
    ├── abides_logs/day_*  # ABIDES agent logs per simulated day
    ├── db/decisions.db    # every LLM attempt, with status
    ├── results/           # benchmark JSON + equity/price CSVs
    └── evidence/          # test evidence (screenshots, DBs, transcripts)
```

## How a decision cycle works

1. Gateway kernel is **paused** at simulated time *T* (all agents stopped).
2. Runner fetches one snapshot (market, bars, tape, accounts, session).
   Every bot sees the **same snapshot** (fairness).
3. `LLMStrategy.on_trading_iteration()` builds a strict prompt, calls the
   provider, parses exactly one JSON object:
   `{"action": buy|sell|hold, "quantity": int, "reasoning": str,
   "confidence": 0..1}`.
   * invalid JSON / schema mismatch / provider error → **retry with
     exponential backoff** → after `max_retries` → **HOLD** (never crashes).
   * every attempt is logged to `data/db/decisions.db` (status ok/invalid/
     error/rate_limited/hold/risk_rejected).
4. **Risk engine (code, not prompt)** approves/clips/blocks:
   order size & notional caps, position caps, confidence floor, orders/day,
   daily-loss halt, no-short, cash sufficiency.
5. Order goes through `AbidesBroker` → real ABIDES order book
   (fees, spread, slippage, impact all natural). ABIDES has no fees, so the
   gateway ledger charges a per-share fee at fill time (config).
6. Runner advances the kernel by one decision interval, syncs
   fills/positions/cash, repeats. Session end → next day (fresh background
   agents, bot cash/positions carry over) until `continuous.days` is spent.

### Market-order note
ABIDES silently drops market orders when the book is momentarily thin
(native behaviour). `AbidesBroker` therefore converts Lumibot market orders
into **marketable limits with a ±5 % collar**: they execute against the real
book when liquidity exists and otherwise **rest visibly** (cancellable,
expiring at session end) instead of vanishing.

## Fairness modes (Phase 5)

| Mode       | Market                     | Interaction |
|------------|----------------------------|-------------|
| `shared`   | one ABIDES book for all bots | bots can fill against each other; each order still hits real background liquidity |
| `isolated` | one market per bot, **same seed** | no interaction; price series proven identical until each bot's first fill (`--probe` proves full-series identity with non-trading bots) |

Every bot, in both modes: same starting cash (`starting_cash_usd`), same
symbol, same decision interval, same risk path, same snapshot per iteration.
Switch with `config/benchmark.yaml → mode` or `--mode`.

## Model registry (Phase 4)

`config/models.yaml` ships **zero active models** (commented example only).
Adding an LLM = one CLI call + one line in `.env` — **no code changes**:

```bash
echo 'OPENAI_API_KEY=sk-...' >> .env
python scripts/add_model.py --name gpt --type openai_compat --model gpt-4o-mini
```

Supported types: `openai_compat` (OpenAI/vLLM/Ollama/LiteLLM),
`anthropic`, plus test fixtures `mock` and `broken`. Keys live only in
`.env` (gitignored; `.env.example` provided).

## Testing evidence (all PASS)

| Test | Command | Result |
|------|---------|--------|
| Phase 2 adapter | `run_trivial_test.py` | buy 10 @ $1050.38, sell 10 @ $1000.08, fees, cash math exact, ABIDES logs show `LimitOrderMsg→OrderAcceptedMsg→OrderExecutedMsg` |
| Phase 3 LLM | `run_llm_test.py` | mock: 12 ok decisions, 4 fills, confidence gate fires; broken: 10 invalid + 8 error rows with retries/backoff → HOLD, no crash |
| Phase 5 shared | `run_benchmark.py --mode shared` | 3 baselines, one book, fills & equity recorded |
| Fairness probe | `--mode isolated --probe` | identical price series across same-seed markets (12/12 iters) |
| Multi-day | `run_multiday_test.py --days 3` | 237 iterations, days 0→1→2 rollover, 1120 agent logs ×3 days, mock 124 fills (42/41/41 per day), broken 948 rows all handled, `days_exhausted` |
| Full suite | `bash scripts/run_tests.sh` | `ALL TEST SUITES PASSED` |

Artifacts: `data/evidence/` (screenshots, decision DBs, agent-log archive,
transcripts), `data/results/` (JSON + CSVs), `data/db/decisions.db`.

## Limitations

* **No Docker on this host** — `docker-compose.yml` + Dockerfiles are
  written and config-checked but **not executed here**; all testing was done
  natively (commands above). Treat the compose path as unverified until run
  on a Docker-capable host.
* Background-agent performance: ~475 k messages/30 s per simulated day
  (1,117 agents); long `interval_s` with thin decisions is cheap, but
  many bots × many iterations add wall-time HTTP overhead.
* Weekend dates (Feb 6–7 2021) are simulated like weekdays — ABIDES rmsc04
  does not skip non-trading days.
* The dashboard shows the **latest** benchmark run per mode (files in
  `data/results/` are overwritten per run).
* LLM token/cost accounting is not tracked (only calls/latency/status).

## Waiting for START

The system is idle: gateway up, dashboard up, registry empty, no bot runs.
Send **`START`** with the model list and API keys (in `.env`) to begin LLM
trading.
