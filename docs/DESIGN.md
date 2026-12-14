# DESIGN — ABIDES ⇄ Lumibot adapter

## Why an adapter is needed

Lumibot has no ABIDES support, and the two systems disagree on time:

- **ABIDES** runs on its own discrete-event kernel (a priority queue of
  messages with nanosecond timestamps). Simulated time advances as fast as the
  CPU allows — a full 6.5-hour session takes ~30 s of wall clock.
- **Lumibot** expects a `Broker` + `DataSource` pair and drives a `Strategy`
  through `on_trading_iteration()` calls, asking the broker for time,
  positions, cash and prices.

## Chosen architecture: in-kernel gateway agent + HTTP API + Lumibot adapter

```
 ┌────────────────────────── ABIDES process (Python 3.9) ─────────────────────────┐
 │  MarketController (controller.py)                                             │
 │    ├─ builds one kernel per simulated session (day), loops N days             │
 │    ├─ run_until(target_ns): steps the event queue up to a target time         │
 │    └─ owns GatewayAgent (one per day, account state carried across days)      │
 │                                                                               │
 │  GatewayAgent (gateway_agent.py)  — a real ABIDES TradingAgent                │
 │    ├─ hosts N named sub-accounts (cash ledger, positions, reservations)       │
 │    ├─ submits orders through the REAL exchange message path                   │
 │    │    (LimitOrderMsg / MarketOrderMsg / CancelOrderMsg → ExchangeAgent)     │
 │    ├─ receives OrderExecutedMsg / OrderCancelledMsg like any agent            │
 │    ├─ charges configured fees on every fill                                   │
 │    └─ snapshots: L2 book, trade tape (from exchange log + book history),      │
 │         1-minute bars, per-account state                                     │
 │                                                                               │
 │  HTTP API (api_server.py, stdlib, JSON, port 8711, global lock)              │
 │    GET  /health /state /bars /fills /orders /session                          │
 │    POST /account /order /cancel /advance                                      │
 └──────────────────────────────────────┬────────────────────────────────────────┘
                                        │ HTTP over localhost (JSON)
 ┌──────────────────────────────────────┴────────────────────────────────────────┐
 │  Lumibot process (Python 3.13)                                                │
 │    GatewayClient  — thin HTTP client                                          │
 │    AbidesBroker(Broker)        — _submit_order, cancel, balances, positions   │
 │    AbidesDataSource(DataSource)— get_datetime, get_last_price, bars           │
 │    AbidesRunner — drives strategy.on_trading_iteration() in a loop:           │
 │        state → strategy decides → orders → advance(interval) → sync fills     │
 │    LLMStrategy / baselines — ordinary Lumibot Strategies                      │
 └───────────────────────────────────────────────────────────────────────────────┘
```

### Why this design (vs. alternatives)

1. **Gateway agent inside ABIDES** (chosen): orders enter the exchange through
   the same message path every background agent uses, so spread, slippage,
   latency and price impact emerge naturally from the real order book. Fees are
   not native to ABIDES, so the gateway charges them on fills against the bot
   ledger (documented, configurable in `market.yaml`).
2. *Alternative A — patch Lumibot's backtester to replay ABIDES logs*: rejected.
   Orders would not go through the live book, so bots could not affect each
   other or the book, violating the "real order book" requirement.
3. *Alternative B — run ABIDES-Gym's step() as the outer loop*: rejected.
   `abides-gym` imports `ray[rllib]` (heavy, pins old RL stack we do not need);
   its stepping model wraps a *gym agent* rather than giving an external
   process time control. We reuse the same kernel-level technique (the kernel's
   `runner()` already supports stopping on an agent signal) but implement a
   minimal `run_until(target)` ourselves — ~60 lines, no ray dependency.

## Time control — no lookahead

- The kernel is **paused** between iterations, parked at simulated time `T`.
- `GET /state` answers from data at `T` only (book snapshot, tape, bars all
  truncated at `T`). A strategy can never see past `T`.
- The strategy decides and submits orders *while paused*; the API applies them
  immediately at time `T` (they enter the latency pipeline and reach the
  exchange at `T + gateway→exchange latency`).
- `POST /advance` resumes the kernel until `T + Δ` (or an explicit target):
  background agents, market makers, and the bots' pending orders all process
  during `(T, T+Δ]`. Then the kernel pauses again and the next iteration reads
  state at `T + Δ`.
- Mapping: **one Lumibot iteration = one decision interval of simulated time**
  (configurable, e.g. 60 s). The Lumibot side never sleeps on wall clock; wall
  time is irrelevant.

### Session / day rollover

- Each simulated session (day) is one kernel run (09:30 → 16:00, stop 16:01),
  matching the reference configs. The controller loops `continuous.days`
  sessions: at day end it terminates the kernel (writing logs), then builds the
  next day with `seed + day_index` (or fixed seed), **carries over bot account
  ledgers (cash, positions, open-order expiry)** and continues.
- Simulated time jumps across the overnight gap; the API exposes
  `session.open_ns / close_ns / next_open_ns / is_open` so the Lumibot runner
  only makes decisions inside a session and jumps to the next open otherwise.
- Background population is re-instantiated each day with the same parameters
  (fresh positions for noise/value/momentum agents, oracle restarts at
  `start_price`). Limitation: no cross-day drift of the fundamental; documented
  in README.

## Order flow (bot → book → fill)

1. `AbidesBroker._submit_order(lumibot_order)` → `POST /order`
   (side, market/limit, qty, limit price in cents).
2. Gateway validates: account exists, qty > 0, no short sale unless enabled,
   cash reservation sufficient for buys.
3. Gateway calls `place_limit_order` / `place_market_order` with a
   pre-assigned `order_id` from a dedicated high range (900,000,000+) so it
   never collides with ABIDES' global autoincrement ids. Order `tag` = account
   name.
4. ABIDES delivers the order to the exchange through its latency model;
   the exchange matches it against real resting liquidity.
5. Fills come back as `OrderExecutedMsg` to the gateway: cash/position ledger
   updated, fee deducted, fill appended to the fills log.
6. After each `advance`, the Lumibot side pulls new fills and feeds them into
   Lumibot's own order/position bookkeeping
   (`_process_partially_filled_order` / `_process_filled_order` /
   `_pull_positions`), so `self.get_position()`, `self.cash`,
   `self.portfolio_value` are ABIDES-truth.

## Fairness (Phase 5)

- `market.yaml → benchmark.mode`:
  - `shared` — all bots trade the same live market (they interact; realistic
    but order-dependent).
  - `isolated` — each bot gets its own market process with identical settings
    and identical seeds (same background evolution); fair head-to-head
    comparison. The orchestrator launches one gateway per bot.
- Same starting cash, same decision interval, same risk rules for every bot
  (enforced in code, not in prompts).

## Failure policy (Phase 3)

LLM output is never trusted: strict JSON schema validation, quantity/limit
bounds, retry with backoff on timeout/API error/invalid JSON, and finally
`hold`. Every decision (prompt hash, raw response, parsed action, latency,
tokens, error, resulting order id) goes to SQLite before the next iteration.

## Implementation decisions & findings (Phases 2–6, as built)

### Stepped kernel (Phase 2)
- `run_until` must assign `self.current_time` on **both branches** (real event
  and park). A missing assignment caused an infinite requeue storm
  (messages requeued forever at `agent_current_times > current_time`).
  A 20 M processed-message guard raises loudly if it ever recurs.
- Day termination: `advance_to` checks `kernel.day_done` **before** the
  `target <= now` early-return, otherwise a day whose queue drained never
  terminates and agent logs are never written.
- `_start_next_day` terminates the previous kernel (writes logs) before the
  day-exhaustion check so the final day's logs always land on disk.
- Gateway agent clock (`agent.current_time`) only advances when messages
  arrive; every HTTP-facing read calls `sync_clock()` first so
  timestamps/bars/tape reflect the paused kernel time.

### Order path (Phase 2)
- Bot order ids are pre-assigned ≥ 900 000 000 (ABIDES counts from 0).
- Fees: ABIDES has none → charged in the gateway ledger on fill (cents),
  configurable in `market.yaml`. Cash reservations held for buys and
  released on fill/cancel/expire.
- **Market orders**: ABIDES drops them silently when the book is momentarily
  thin. The adapter converts Lumibot market orders into marketable limits
  (±5 % collar around mid): fill against real liquidity, or rest visibly.
- Runner "settle": after the strategy stops, one final advance + sync lets
  orders from the last iteration reach the book before results are read.

### Lumibot integration (Phase 2/3)
- `initialize(**parameters_subset)` — strategy_executor passes only the
  kwargs named in the `initialize` signature; unknown keys are absorbed.
- Fill sync is **cumulative-quantity based** (idempotent across restarts).
- Timezone: ABIDES naive ns are *labeled* as America/New_York wall clock
  (no shift) so 09:30 shows 09:30 to strategies and on the dashboard.

### Risk & failure policy (Phase 3, enforced in code)
- Caps: per-order quantity/notional, position quantity/notional, orders/day,
  daily-loss halt, confidence floor, no-short, cash sufficiency. Proposals
  are clipped, not trusted.
- Retry ladder: `max_retries` with exponential backoff
  (`backoff_base * 2^n`), then HOLD for the iteration. Rate limits:
  min wall-interval between calls + per-sim-day call budget (logged as
  `rate_limited`). Nothing in the pipeline raises out of the runner.

### Registry (Phase 4)
- `models.yaml` ships `models: []`; `add_model.py` edits it textually
  (preserves comments); `build_provider()` maps `type` → provider class;
  keys are read from the env var named by `key_env` (loaded from `.env`).

### Dashboard (Phase 6)
- Stdlib `http.server` + single-file HTML with inline SVG charts (no CDN —
  works in sandboxed previews). Polls `/api/*` every 5 s client-side.
- Endpoints: `/api/summary` (leaderboard), `/api/equity`, `/api/market`
  (live gateway state), `/api/health`, `/api/decisions`, `/api/fills`,
  `/api/export/<equity|prices|decisions|fills>` (CSV).

### Fairness verification (Phase 5)
- `--mode isolated --probe` forces zero orders: same-seed markets must have
  identical mid-price series for the FULL run (hard PASS/FAIL).
- Normal isolated runs compare the common prefix up to each bot's first
  fill (after that, own-impact may legally diverge the series).
