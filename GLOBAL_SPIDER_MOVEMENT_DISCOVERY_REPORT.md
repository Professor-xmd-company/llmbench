# GLOBAL SPIDER MOVEMENT — DISCOVERY REPORT

**Status: DISCOVERY ONLY. No source files were modified. No animation was implemented.**
Date of investigation: 2026-12-15 · Project: `/home/user/llmbench` (Crimson Trading Terminal)
Method: direct source-code reading of frontend, backend, gateway and strategy layers; live data
inspection (decisions.db, gateway API); every claim below is tagged **VERIFIED** (read from source
or live data), **ASSUMPTION** (reasonable but not yet proven), or **UNKNOWN** (evidence missing).

---

## A. Executive Summary — How the two-agent system actually works

**VERIFIED.** The system is a *pull-based* simulated-market benchmark with a passive web dashboard:

1. **Agents live in CLI processes, never in the browser.** An agent is a `LLMStrategy`
   (`llm_side/llm_strategy.py`) instantiated by `run_llm_test.py` (test agents) or
   `run_benchmark.py::build_bots` (production agents, one per *active* registry model).
   Each iteration the agent: builds a prompt from a paused market snapshot → calls its LLM
   provider (blocking, with retries/backoff) → parses strict JSON → passes a code-enforced risk
   engine → submits an order through its own `AbidesBroker` → logs every attempt to SQLite
   (`data/db/decisions.db`). **Agents never click, never navigate, never see the UI.**
2. **Exactly two LLM agents exist with data today:**
   - **Agent A = `mock_bot`** — provider `mock` (deterministic scenario generator), 424 decision rows.
   - **Agent B = `broken_bot`** — provider `broken` (failure injection: garbage/invalid/empty/timeout), 1,020 rows.
   Built by `lumibot_side/run_llm_test.py::main` (phases A then B). In production the same slots are
   filled by `llm_<model-name>` bots from `config/models.yaml` — **which currently contains ZERO
   active models** (VERIFIED: `config/models.yaml` ships empty; `config/benchmark.yaml:llm_models: []`).
3. **One shared execution venue.** All bots (both AI agents + baseline bots `bl_random`,
   `bl_ma_crossover`, `bl_buy_hold`) trade the single symbol **ABM** on **one ABIDES limit-order
   book** (gateway `:8711`). Accounts are separate sub-ledgers inside that one book.
4. **The dashboard observes; it does not drive agents.** `dashboard/server.py` polls the gateway
   and reads `decisions.db`; its `_SimRunner` (server.py:620) only POSTs `/advance` (moves the
   clock) and snapshots equity — **it never executes strategies** (VERIFIED, server.py:666-685).
   Agent decisions reach the UI only because the CLI runner writes them to `decisions.db` and the
   gateway records fills.
5. **No push channel exists in the trading dashboard** — no SSE/WebSocket anywhere in
   `dashboard/` (VERIFIED by repo-wide grep; the only SSE in the repo belongs to the separate
   `xmd/` app). The UI is fed by **polling** with fixed intervals (`Store.RES`, core.js:168-181).
6. **There is no spider implementation anywhere.** Repo-wide, zip-wide and uploads-wide searches
   for `spider|arachnid|eight-leg|dragline|IK` returned **zero files** (see §7, §K).

**Consequence for the spider project:** every spider movement must be derived from *backend
traces that already surface in the UI* (decision rows, fills, state deltas), consumed through
the existing polling resources, or from a new event spine that must first be built (§K).
The spiders are *visualizers of backend operations at their UI representations* — they must
never simulate browser interactions the agents do not perform.

---

## B. Complete Application Interaction Inventory

### B1. Shell (always mounted) — `dashboard/index.html`
| Anchor | Element | Role |
|---|---|---|
| `#bg` | canvas (index.html:14) | static halftone background (`assets/js/bg.js`, drawn once) — the only existing full-screen canvas layer |
| `.nav` / `#nav-scroll` | sidebar navigation | 18 routed pages, grouped Trading/Account/Analysis/Benchmark/Monitor |
| `#chip-engine`, `#chip-kill` | top-bar chips | engine online/offline, kill-switch state |
| `#ctx-pill` (`#ctx-date/#ctx-time/#ctx-day/#ctx-open/#ctx-fresh`) | context pill | session clock — the app's only always-visible *time* anchor |
| `#btn-palette`, `#btn-alerts`, `#alert-count` | top-bar buttons | command palette, alerts |
| `#view` | `<main>` (index.html:45) | **page mount point — replaced on every route change** |
| `#bottom-in` | mobile bottom nav | primary routes + More |
| `#ov-root` | overlay root (index.html:49) | modals, drawers, sheets, palette |
| `#toasts` | toast stack (index.html:50) | transient confirmations |
| `#offline-bar` | banner | dashboard-server unreachable |

### B2. Routed pages (mount/unmount on navigation — VERIFIED `route()` core.js:449-489)
| Route | File | Agent-relevant components |
|---|---|---|
| `#/overview` | pages/01-overview.js | verdict strip `#ov-verdict`, decision-health tick strip `#ov-decstrip` (last 100, click→filtered log), KPIs `#ov-kpis`, equity curves (Equity$/Return% toggle), **grouped decision feed** (bot+status clusters, expandable), Now panel (sim clock, ABM price, **last fill, last decision**, auto-runner), Top-5 ranking |
| `#/terminal` | pages/02-terminal.js | candle chart + `#term-legend` (countdown-to-close), order-book depth + `#term-star` pin, account selector, order ticket (`#term-risk` echo), tabs positions/orders/**fills**, honest empty states |
| `#/markets` | pages/03-markets.js | ABM price history (live bars→recorded→ticks), instrument card (bid/ask/spread/volume/tape), Low/Range/High micro-viz, session timeline, bot performance map, market config |
| `#/watchlist` | pages/04-watchlist.js | pinned instruments (shares pin with Markets `#mk-star`) |
| `#/screener` | pages/05-screener.js | bot filter table (return/DD/Sharpe/activity/**decisions**/trend), Columns control |
| `#/portfolio` | pages/06-portfolio.js | KPIs, total-value chart, allocation, **Accounts & bots table** (source chips), equity history (snapshot samples), realised P&L FIFO |
| `#/orders` | pages/07-orders.js | live orders + **fills with decision attribution** (decision id/bot/Δs) |
| `#/analytics` | pages/08-analytics.js | decisions-by-hour, provider split, latency/confidence, scatter quadrants |
| `#/risk` | pages/09-risk.js | halt banner (`CRIMSON_HALTED_SINCE`), meters (orders-today, daily-loss, LLM limits), `#btn-halt`/`#btn-resume` |
| `#/bots` | pages/10-bots.js | LLM roster (from `/api/models`, enable/disable toggles), bot cards w/ health + decision health |
| `#/leaderboard` | pages/11-leaderboard.js | ranking, run selector (Current + archived), compare, fairness |
| `#/decisions` | pages/12-decisions.js | **THE agent brain log**: URL facets (bot/status/action/provider/iteration), grouped/raw, severity sort, inspector drawer (prev/next, Fields/Raw JSON, `#dec-prev/#dec-next` pagination), `?id=` deep-link |
| `#/simulator` | pages/13-simulator.js | clock controls `#sim-start/#sim-pause/#sim-to-close`, runner badge, step/day display, not-supported rows |
| `#/news` | pages/14-news.js | event feed with **AGENT events generated from real decision rows** (title `${bot}: ${action} (${status})`, link `#/decisions?id=`), SIMULATOR events (session, large prints), SYSTEM events (alerts), hot topics |
| `#/alerts` | pages/15-alerts.js | server-derived alerts (engine offline, kill switch, no agents enabled, missing keys, high failure rate, drawdown), severity+source groups, acknowledge `#alerts-markall` |
| `#/reports` | pages/16-reports.js | CSV exports (equity/prices/**decisions**/fills/leaderboard), print/copy summary, run summary |
| `#/health` | pages/17-health.js | verdict cards, **uptime tick-strips** (dashboard/gateway/decision-db/auto-runner/results), endpoint latencies, recorded results, process list |
| `#/settings` | pages/18-settings.js | shortcuts, density, connection, presence-only API keys, config viewers |
| `99-misc` | pages/99-misc.js | non-navigable scratch page — **unrelated to the trading pipeline** (do not anchor spiders here) |

### B3. Backend API surface — `dashboard/server.py` (all GET unless noted)
`/api/summary` (leaderboard+config), `/api/equity`, `/api/market`, `/api/state` (orders enriched
with decision refs), `/api/fills` (attribution join), `/api/decisions` (filters, summary, facet
vocab), `/api/models` (+POST enable/disable), `/api/sim` (+POST start/pause), `/api/settings`,
`/api/health`, `/api/alerts`, `/api/snapshots`, `/api/runs`, `/api/run?id=`,
`/api/kill-switch` (POST), `/api/market-advance` (POST), `/api/order|/api/cancel|/api/account`
(POST, proxied to gateway — **human** order path), `/api/export/<name>` CSV, `/assets/*`.

### B4. Backend pipeline components
| Component | File | Role |
|---|---|---|
| Decision engine | `llm_side/llm_strategy.py` | per-iteration agent brain (prompt→LLM→risk→execute→log) |
| Providers | `llm_side/provider.py` | Mock / Broken / OpenAI-compat / Anthropic (sync, timeout 30 s) |
| Registry | `llm_side/registry.py` | `models.yaml` loader, `active_models()`, enable toggles |
| Risk engine | `llm_side/risk.py` | deterministic code gates (never prompt-trusted) |
| Decision log | `llm_side/decisions_db.py` | SQLite `decisions` table, statuses `ok\|invalid\|error\|rate_limited\|risk_rejected\|hold` |
| Orchestrator | `lumibot_side/abides_runner.py` | paused-snapshot iteration loop (shared & isolated modes) |
| Benchmark CLI | `lumibot_side/run_benchmark.py` | builds baselines + `llm_*` stacks, packages results/runs |
| Phase-3 test CLI | `lumibot_side/run_llm_test.py` | builds **mock_bot** then **broken_bot** |
| Broker adapter | `lumibot_side/abides_broker.py` | orders→gateway, market→marketable-limit collar ±5 %, fill sync (partial/full) |
| Gateway client | `lumibot_side/gateway_client.py` | HTTP retries/backoff, `/state /order /fills /advance /cancel /account /session /bars /health` |
| ABIDES gateway | `abides_side/gateway/{api_server,gateway_agent,controller}.py` | ThreadingHTTPServer; order book, matching, fills, `order_meta` (carries `decision_iteration`), halt/resume |
| Dashboard | `dashboard/server.py` | static+API server, polling adapters, alerts, snapshots, runs archive, `_SimRunner` (clock only) |

---

## C. Agent A Interaction Map — `mock_bot` (provider: `mock`)

**Identity (VERIFIED):** bot = account = `mock_bot`; provider `mock`, model `mock-json-v1`
(`provider.py::MockLLMProvider`, deterministic cycle buy→hold→sell→hold…, latency 20 ms).
Built in `run_llm_test.py::main` phase A (`build_stack("mock_bot", MockLLMProvider(seed=11), db)`).

| # | Operation (backend) | Information accessed → origin | Retrieved/generated by | UI representation | Agent touches UI? | Next | Evidence it happened |
|---|---|---|---|---|---|---|---|
| A1 | Iteration start, daily reset | sim date | `LLMStrategy._daily_reset` (llm_strategy.py:123) | (none — internal) | No | A2 | internal counters; no row |
| A2 | Prompt build | market snapshot (bid/ask/spread/volume, bars, session) ← `GET /state` via `AbidesRunner._inject_state` (abides_runner.py:117); position/cash ← broker `GET /state` accounts; decision history ← in-memory `_decision_history` | `build_prompt` (llm_strategy.py:137) | **Not displayed** (only `prompt_chars` stored, not exposed by API) | No | A3 | `decisions.prompt_chars` column |
| A3 | Rate-limit gate | wall clock + per-day counters | `_rate_limit_ok` (llm_strategy.py:198) | decision row status `rate_limited` → `#/decisions` facet, overview ticks, news AGENT event | No | HOLD, next iteration | decisions row `status='rate_limited'` |
| A4 | LLM inference (20 ms mock) | prompt | `provider.complete` → `_call_llm` (llm_strategy.py:206) | **No live "thinking" indicator exists** — row appears only AFTER completion | No | A5 | row `status='ok'`, `latency_ms` |
| A5 | Parse + validate strict JSON | raw text | `parse_strict_json` (llm_strategy.py:33) | invalid → row `status='invalid'` (Agent B hits this constantly) | No | retry (A4) or hold | row per attempt (`attempt` column) |
| A6 | Risk evaluation | proposal + cash/position/price/orders/halted | `RiskEngine.evaluate` (risk.py:56) | approved→execute; clipped→`risk_note`; rejected→row `status='risk_rejected'` shown in drawer + analytics | No | A7 or HOLD | row `status`, `risk_note` |
| A7 | Order submission | action/qty | `_execute` (llm_strategy.py:257) → `AbidesBroker._submit_order` (abides_broker.py:53) → `POST /order` (with `decision_iteration`) | gateway `state.orders` → `#/orders`, `#/terminal` orders tab | No | A8 | order_id in `/state`, refusal → row `status='error'` (`submit_error`) |
| A8 | Execution / matching | book liquidity | gateway `controller` matching; market orders converted to **marketable limits ±5 % collar** (abides_broker.py:79-93) | open order visible in `#/orders` + terminal depth | No | A9 | gateway `orders[]` |
| A9 | Fill(s) | trade price/qty | `gateway_agent.order_executed` (gateway_agent.py:246) → fill dict incl. `decision_iteration` (gateway_agent.py:287) | `#/orders` fills (decision columns), `#/portfolio` position/cash, `#/terminal` fills tab + tape print, `#/markets` tape/volume, overview **last fill** | No | A10 | `GET /fills` rows; UI join `decision_id/decision_bot/decision_delta_s` (`_attach_decisions` server.py:250) |
| A10 | Fill sync back to strategy | new fills since cursor | `AbidesBroker.sync_fills` (abides_broker.py:247): partial → `_process_partially_filled_order`, full → `_process_filled_order` | portfolio equity, leaderboard | No | A11 | applied count in runner logs |
| A11 | Post-trade bookkeeping | fills | `_remember` history, `last_decision`, `_orders_today++` | prompt history (internal); `last_decision` → overview Now panel | No | A12 | decisions row + Now panel |
| A12 | Decision logging | full outcome | `DecisionLog.log` (decisions_db.py:57) | **`#/decisions`** (table/drawer), `#ov-decstrip` ticks, news AGENT events, analytics aggregates, reports CSV, bots decision-health, alerts failure-rate | No | next iteration | SQLite row (id, wall_ts, sim_time_ns, iteration, attempt, status, latency_ms…) |
| A13 | Clock advance | — | runner `POST /advance` (abides_runner.py:202) or dashboard `_SimRunner` (server.py:666) | `#ctx-pill` time, `#/simulator` clock, session timeline | No | next iteration | `/api/sim.last`, `crimson:health` tick |

**Destinations Agent A legitimately maps to:** `#/decisions` (own rows, `bot=mock_bot`),
`#ov-decstrip`/grouped feed on `#/overview`, `#/news` AGENT tab, `#/analytics`, `#/orders`
(fills with `decision_bot=mock_bot`), `#/portfolio` (account `mock_bot`), `#/terminal`
(its fills in tape), `#/markets` (shared tape), `#/screener` (decisions column),
`#/leaderboard`, `#/reports` (decisions.csv), `#/risk` (meters include its orders),
`#/bots` (roster/health), `#/alerts` (failure-rate alert), `#/health` (db rows).
**NOT a destination:** `99-misc`, `#/settings` (its provider keys are presence-only, and mock
needs none), the order ticket (that is the *human* path).

## D. Agent B Interaction Map — `broken_bot` (provider: `broken`)

**Identity (VERIFIED):** bot = account = `broken_bot`; provider `broken`, model `broken-v1`,
`BrokenLLMProvider(mode="cycle")` cycles garbage → invalid_json → empty → timeout
(`provider.py::BrokenLLMProvider`). Phase B of `run_llm_test.py`.

Agent B performs **the same operations A1–A13** with these branch differences (all VERIFIED in
`llm_strategy.py` + live data: 379 `error`, 386 `invalid`, 287 `hold`, 392 `ok` rows overall):

| Branch | Trigger | Backend path | UI evidence |
|---|---|---|---|
| B-err1 | transport/HTTP/timeout `LLMError` | `_call_llm` catches, logs `status='error'`, sleeps backoff `1s·2^(n-1)`, retries up to 3 | `#/decisions` red rows; news AGENT event tone `bad`; analytics error share |
| B-inv1 | garbage/truncated JSON `ValueError` | logs `status='invalid'`, same retry loop | `#/decisions` warn rows |
| B-hold1 | retries exhausted | final row `status='hold'`, `error='retries exhausted: …'`, `_remember` outcome `retries_exhausted_hold`; **no order** | overview tick (hold colour), news event, no fill |
| B-risk | (when a parse succeeds) same risk engine | `risk_rejected` / clipped `risk_note` | drawer Risk-engine section |
| B-ok | cycle reaches a valid slot | same as A7–A13 (its own account `broken_bot`) | fills attributed `decision_bot=broken_bot` |

**Timestamps available for B (and A):** `wall_ts` (wall clock of the log write), `sim_time_ns`
(simulated clock), `latency_ms` (per attempt), `attempt` number, fill `time_ns` (sim) +
dashboard fetch time. **There is NO row for "LLM call started"** — only completions/failures
are recorded (§K).

---

## E. Complete Trading Lifecycle (actual sequence, with branches)

VERIFIED from `abides_runner.py::run` + `llm_strategy.py::on_trading_iteration`:

```
INITIALIZE
  build_bots → create_account(name=bot) → LLMStrategy.initialize (rules, risk, db)
  AbidesRunner.run() → _sync() → initialize strategies
LOOP (while not stopped):
  1. _sync()                    GET /state (kernel PAUSED at T)
       ├─ per stack: sync_expired_orders (day rollover → cancelled)
       ├─ per stack: sync_fills (fills since cursor → partial/full applied)
       └─ refresh_positions + update_broker_balances
  2. _inject_state()            every strategy.last_state = same snapshot  ← FAIRNESS
  3. if session closed:         advance(to_next_open) → goto 1  (or stop: days_exhausted)
  4. FOR EACH strategy SEQUENTIALLY:   on_trading_iteration()
       a. _daily_reset (sim date change → counters/halt reset)
       b. iteration += 1 ; sim_ns = clock
       c. build_prompt (snapshot + account + bars + history + hard limits)
       d. rate limit? ──YES→ log rate_limited → HOLD → end iteration
       e. _call_llm: for attempt 1..3:
            provider.complete (blocking; mock 20 ms / real up to 30 s timeout)
            parse_strict_json ──fail→ log error|invalid → sleep backoff → retry
            ok → log ok (latency_ms) → return decision
          all failed → log hold(retries_exhausted) → HOLD → end iteration
       f. RiskEngine.evaluate:
            daily-loss/halted → hold("daily loss limit…")            [no reject]
            invalid action/confidence<0.5 → REJECTED (risk_rejected)
            qty>max → CLIP to max (risk_note) ; position/notional/day caps likewise
            sell&short-disabled&flat → rejected
       g. approved → _execute:
            create_order + order.crimson_decision_iteration = iteration
            submit_order → AbidesBroker._submit_order:
                 market → GET /state mid → marketable LIMIT at mid±5 % collar
                 POST /order {account,side,qty,limit_price,decision_iteration}
                 gateway refuses (halt/unknown/reserve) → raise → outcome submit_error
                 else order_id → _process_new_order (status ok row)
            HOLD path → outcome "hold"
       h. db.log(status ok|error|hold|risk_rejected, risk_note…) ; _remember ; last_decision
  5. on_iteration callback (equity record), max_iterations check
  6. advance(seconds=interval)  → kernel runs to T+60 s → goto 1
STOP: days_exhausted | max_iterations | strategy_stop | external stop
SETTLE: one extra advance+sync (unless days_exhausted) → final snapshot
```

**Branch notes (VERIFIED):**
- Two agents in one runner never run in parallel: step 4 is a `for` loop (abides_runner.py:176-179);
  a slow LLM call by A delays B's iteration in that tick. `run_llm_test.py` runs the two agents
  in *separate sequential phases* (A then B), not simultaneously.
- Isolated mode (`run_benchmark.py::run_isolated`) spawns **one gateway subprocess per bot**
  (`start_gateway(BASE_PORT+10+i, f"iso{i}")`, run_benchmark.py:191-192) — full process isolation;
  this is the only configuration where the two agents could truly run concurrently (two CLIs).
- Human orders (`#/terminal` ticket → `POST /api/order` → gateway `/order`) enter the **same
  book** without `decision_iteration` — they never receive decision attribution (honest absence).
- Dashboard `_SimRunner` advances the clock only; if no CLI runner is attached, **no agent
  decisions occur** — the UI then shows recorded-run data (banner: "Recorded benchmark data").

---

## F. Global Spider Destination Registry

| Activity | Route | Component | DOM target / anchor | Event source (today) | Expected spider action |
|---|---|---|---|---|---|
| Iteration begins (clock step) | any | top bar | `#ctx-pill` / `#ctx-time` | `/api/sim` (3 s), `crimson:health` | both spiders re-gather at clock; small "tick" bob |
| Prompt built / LLM call (no live event) | — | — | **none exists** | UNKNOWN (only post-hoc `latency_ms`) | **cannot be shown live** until start-event exists (§K) |
| Decision logged `ok` | `#/decisions` | table row + drawer | first row of `.list tbody tr` / drawer `.ov-h h3` `#<id>` | Store `decisions` (8 s) | owning spider walks to its new row; inspect (grip on row); display `latency_ms` |
| Decision `invalid`/`error` | `#/decisions`, `#/news` | row (warn/bad) | same + news `.list .item` AGENT chip | same | error-twitch at row, then retreat |
| Decision `rate_limited`/`hold` | `#/decisions` | row (grey) | same | same | brief nod, return to idle perch |
| Risk reject / clip | `#/decisions` drawer | Risk-engine note | drawer `.stack` `risk_note` block | row `risk_note` | inspect drawer risk section |
| Grouped feed entry | `#/overview` | grouped decision feed | `.group-head` (bot+status), expand `.item.click` | Store `decisions` | spider perches on its group head |
| Decision-health tick | `#/overview` | tick strip | `#ov-decstrip` children (last 100) | Store `decisions` | spider taps the newest tick of its colour |
| KPI change (LLM decisions count) | `#/overview` | KPI card | `#ov-kpis` | Store `summary` (6 s) | glance only (shared component) |
| Last fill / last decision | `#/overview` | Now panel rows | Now panel `.item` rows (LAST FILL / LAST DECISION) | Store `fills` (5 s), `decisions` | fill-confirm leap to Now row |
| Order accepted (open) | `#/orders`, `#/terminal` | orders table / ticket result | orders `.list tbody tr` (status open) | Store `state` (2 s) | walk to order row; wait pose |
| Partial fill | `#/orders` | order row filled<qty | same row | Store `state`/`fills` | half-step advance, stay |
| Full fill | `#/orders`, `#/portfolio`, `#/terminal` | fills row, position row, tape | fills `.list tbody tr`; portfolio `Accounts & bots` row (account name); terminal fills tab | Store `fills` (5 s) | fill-confirm animation at fills row → hop to portfolio row |
| Tape print / volume bump | `#/markets`, `#/terminal` | chart + tape + instrument card | markets price-history box; instrument card rows | Store `market` (3 s), `state` (2 s) | both spiders may observe (shared) — queue with offset |
| Position/balance change | `#/portfolio` | account row | row where `NAME = <bot>` (source chip `recorded`/`live`) | Store `state`/`equity` | spider for that account inspects its row |
| Account equity sample | `#/portfolio` | equity history panel | panel body / empty state | Store `snapshots` (30 s) | low priority glide |
| Halt / kill switch | `#/risk`, any | banner + meters | risk halt banner; `#chip-kill` (global) | Store `alerts`/`state` | both spiders freeze (retreat to `#chip-kill`) |
| Engine offline | any | global chip | `#chip-engine`, `#offline-bar` | Store failStreak / `health` (5 s) | spiders dock at `#chip-engine`, idle |
| Alert raised | `#/alerts` | alert row | `.list .item` with source label | Store `alerts` (8 s) | investigating spider to row |
| Agent event in feed | `#/news` | AGENT event row | `.list .item` containing `AGENT` chip | Store `decisions` (8 s) | optional mirror stop (feed is derived) |
| Registry roster change | `#/bots` | roster row | roster `.list .item` | Store `models` (10 s) | spider checks own card |
| Ranking change | `#/leaderboard` | ranking row | `tbody tr` with bot name | Store `summary`/`equity` | glance (shared) |
| Clock controls (human) | `#/simulator` | `#sim-start/#sim-pause/#sim-to-close` | same | `/api/sim` | **human-owned — spiders observe only** |
| Order ticket (human) | `#/terminal` | `.oform` ticket | form fields + submit | local only | **never staged as agent action** |
| CSV export (human) | `#/reports` | export cards | `U.csvBtn` buttons | local only | ignore |
| Idle / no events | any | persistent chrome | `#ctx-pill` or page panel headers | — | perch, subtle idle sway, no fake motion |

**Rule (from mission):** spiders act only on the *Event source* column; where the source does
not exist yet, the row is marked as a gap in §K — never faked.

## G. Shared and Independent Resources

**Shared (both agents + baselines + humans):**
- One ABIDES gateway process & **one order book** (ABM) — `abides_side/gateway/*`; all orders match together (VERIFIED).
- Same paused snapshot per tick (fairness) — `abides_runner.py::_inject_state`.
- `data/db/decisions.db` — one file, `bot` column separates them (VERIFIED).
- Dashboard API/Store resources — every UI panel listed in §B2 is fed by shared endpoints; per-agent identity appears only where rows carry `bot`/`account`.
- Session clock, tape, bars, volume, session timeline — one market.
- Alerts, health, leaderboard, reports — aggregate over all bots.

**Independent per agent:**
- Identity: `mock_bot` vs `broken_bot` (also `llm_<model>` in production).
- Gateway **account sub-ledger**: cash, positions, reservations (`gateway_agent.Account`).
- Own `LLMStrategy` instance: iteration counter, rate-limit counters, `_decision_history`, `last_decision`, `_halted`.
- Own `AbidesBroker` + fill cursor + `_cum_filled`.
- Own provider instance & failure mode.
- Own decision rows (`WHERE bot=?`), own fills (`account=?`), own risk evaluations.

**Conflicts / concurrency (VERIFIED):**
- Within one CLI runner: **serialized** — A's blocking LLM call delays B (same thread loop).
- Across processes (isolated mode or two CLIs on one gateway): the gateway is a
  `ThreadingHTTPServer` (api_server.py:186) → orders/fills interleave safely; shared
  decisions.db writes are SQLite-serialized (separate connections, `DecisionLog.log`).
- Same-tick UI convergence: both agents' rows land in the same 8-second decisions poll →
  spiders must queue at shared destinations (§H).
- Resource conflicts on screen: both appear in shared charts/tables by design (same market) —
  identity must come from colour/label, not from exclusive ownership of a panel.

## H. Two-Spider Movement Plan (across the whole site)

**Architectural facts that shape the plan (VERIFIED):**
1. Only the current route is mounted (`route()` replaces `#view`, `destroyPage()` runs cleanups —
   core.js:449-458). Anchors on other pages **do not exist in the DOM** at all.
2. Two custom events already exist: `crimson:route` (core.js:485) and `crimson:health` (core.js:688).
3. Persistent chrome anchors exist on every route: `#ctx-pill`, `#chip-engine`, `#chip-kill`,
   `#btn-alerts`, nav items, `#bg` canvas.
4. Pages scroll; `#view` height changes; overlays (`#ov-root`) can cover content; toasts stack.

**Plan:**
- **Layer:** one fixed-position, pointer-events-none overlay (sibling of `#bg`, above `#view`,
  below `#ov-root`) hosting both spiders — *proposed, does not exist yet* (§K). `#bg` proves a
  full-viewport canvas pattern already works; it is drawn **once** and cannot host per-frame
  animation without change (bg.js:1-10).
- **Never hijack navigation.** A spider whose target lives on another route must not change the
  user's hash. Instead: *dock* at a persistent chrome anchor (`#ctx-pill` idle perch) with a
  small badge ("A waiting on #orders"), and resume the walk only if/when the user opens that
  route (`crimson:route` listener). Optional, user-enabled "follow" mode may navigate — off by default.
- **Identity:** Agent A (mock) and Agent B (broken) get fixed hues, name tags, and lane offsets;
  both may legitimately stand on the same shared component (chart, tape) — they stack with a
  constant vertical/horizontal offset and never share identical coordinates.
- **Concurrency policy:** event queue processed one action at a time per spider; if both target
  the same anchor (same decisions poll), the newer event's spider waits in a holding pattern at
  the nearest chrome anchor; no teleporting, no overlapping stands.
- **Scroll/resize:** positions are computed from `getBoundingClientRect()` at frame time (viewport
  space), re-resolved after scroll/resize; if an anchor unmounts mid-walk (route change), the
  spider blends to the idle perch instead of walking to a dead coordinate.
- **Overlays:** when `#ov-root` opens (drawer with the decision detail, palette), spiders treat
  the overlay's own anchors (e.g., `.ov-h h3`) as valid destinations — they are in the DOM; when
  the overlay closes, walk back to the underlying row or perch.
- **User browsing elsewhere:** because the overlay is global and route-independent, both spiders
  remain visible on every page; their *work* is only shown where its anchor exists — elsewhere
  they idle/dock honestly rather than mime activity.

## I. Real-Time Event Architecture

**What exists today (VERIFIED):** pure client polling, `Store.RES` (core.js:168-181):

| Resource | Interval | Contains (agent-relevant) |
|---|---|---|
| `state` | 2 s | orders (+decision refs), accounts, session, tape, bars |
| `market` | 3 s | prices, health/halted |
| `sim` | 3 s | runner status, last advance `{at, result}` |
| `fills` | 5 s | fills + `decision_id/decision_bot/decision_delta_s` |
| `health` | 5 s | service checks → `crimson:health` event |
| `summary` | 6 s | leaderboard, config, recorded_at |
| `decisions` | 8 s | last 400 rows: status/action/qty/confidence/reasoning/latency/risk_note/wall/sim_time |
| `alerts` | 8 s | derived alerts |
| `models` | 10 s | registry roster |
| `equity` | 15 s | per-bot curves |
| `snapshots` | 30 s | equity samples per account |
| `settings` | 30 s | config |

Timers arm only while a page subscribes and the tab is visible (core.js:217-222) — a spider
system must keep its own subscription alive regardless of route (or run its own poller).

**Available true timestamps:** decision `wall_ts` + `sim_time_ns` + `latency_ms` + `attempt`;
fill `time_ns` (sim) + dashboard receive time (`Store.at`); advance `last.at` (wall); alert
`checked_at`; snapshot `ts`.

**Recommended architecture (proposal, not implemented):**
1. **Short term — client-side event derived from diffs:** a single always-on store subscription
   diffs `decisions` (new `id`s), `fills` (new `fill_id`s), `state.orders`, `sim.last.at`,
   `alerts` ids and emits a normalized `crimson:agent-event` stream
   `{agent, kind, t_wall, t_sim, anchorRef, payload}`. Zero backend change; bounded by poll
   cadence (worst-case 8 s latency for decisions).
2. **Medium term — true event spine:** a lightweight `GET /api/events?since=<cursor>`
   (SQLite sequence over decisions+fills+advances+alerts) or SSE (in-repo precedent:
   `xmd/server.py` + `xmd/app.js:74` already run `/api/stream` EventSource). This is the only
   way to get *start* events (see below).
3. **Mapping rules:** movement begins only when an event with `t_wall` ≤ now arrives;
   durations use measured `latency_ms`/poll gaps — never decorative timers (§J).

**Handling the hard cases (current capabilities vs needed):**
- Fast operations (mock LLM 20 ms): coalesce — a burst of rows in one poll becomes one walk to
  the decisions list, not N sprints.
- Long real LLM waits (up to 30 s + backoff): **today only knowable after the fact**
  (`latency_ms` on the arriving row). Honest options: (a) show the wait *reconstructed* only if
  clearly labelled as replay of a completed call, or (b) add a start-event (§K) so the spider can
  genuinely wait. Default recommendation: (b) before any "thinking" animation ships.
- Waiting states (rate_limited/hold): instant rows — brief poses only.
- Concurrent actions: queue per spider (§H).
- Failed navigation target (anchor missing): blend to idle perch; log to a debug counter; never
  walk to stale coordinates.
- Page change / scroll / resize: re-resolve via `crimson:route` + rAF rect reads.
- Reconnection (server down): `#offline-bar` + Store failStreak → spiders dock at `#chip-engine`
  in OFFLINE pose until `crimson:health` recovers.
- Delayed/missing events: events carry their own `t_wall`; if a burst arrives late, order by
  `t_wall` but compress travel (no backlog sprints); if `decisions` poll fails, hold position —
  absence of rows is *not* evidence of inactivity (do not invent motion).

## J. Movement and Interaction Rules (grounded, event-driven)

**State machine (proposed, one per spider):**
`IDLE(perch)` → `OBSERVE` (state/market tick) → `TO_WALK` (new own-agent event) →
`INSPECT` (grip/lean at anchor for the event's real duration) → `IDLE` or next queued event.
Failure branch: `ERROR_TWITCH` (invalid/error row) → retreat to perch. Offline branch: `DOCKED`.

Rules:
1. **No motion before evidence.** The trigger is always a received event/poll delta whose data
   row already exists. The spider may not pre-animate an order, a fill, or a "thought".
2. **Speed from data:** base gait is constant; *distances* come from real rect positions;
   *durations* come from real quantities — e.g., pause length at a decision row ∝
   `min(latency_ms, cap)` for completed calls, instant for `rate_limited`, hold-pose for `hold`.
   No random delays (explicitly forbidden by mission) — any variance must derive from measured
   values.
3. **Walk:** eight-leg gait along a path with slight arc (never straight-line teleport);
   body yaw follows velocity; stop = legs settle, body lowers slightly.
4. **Turn/grip:** at an anchor, rotate to face it, front legs grip the edge (row highlight via
   a CSS class the page already owns — e.g., `.item.on` patterns — *proposed, must reuse existing
   highlight styles, no new page markup*).
5. **Inspect:** lean forward for `INSPECT` duration; for drawers/overlays, perch on the overlay
   header (`.ov-h`).
6. **Wait:** at `#ctx-pill` or a dock badge; idle sway amplitude tiny; never loop fake trading.
7. **Interact:** only with rows/panels that represent *its own* events (filter by
   `bot`/`account`/`decision_bot`); shared components (chart, tape) allow both with lane offsets.
8. **Transition:** route change → mid-walk blend to perch; new route with a queued own-event →
   resume walk to that route's anchor.
9. **Identity:** two spiders never occupy the same anchor point simultaneously; second arrival
   holds at offset slot; colours/names constant at all times.
10. **Truthfulness:** if the engine is offline/PAUSED, spiders show parked/idle poses only —
    matching the product's honest-state doctrine (OFFLINE/PAUSED never faked).

## K. Missing Capabilities and Required Improvements (before implementation)

| # | Gap | Evidence | Needed for |
|---|---|---|---|
| K1 | **No spider implementation exists** — no body/leg/IK/movement-controller code anywhere (repo grep `spider|arachnid|eight-leg|dragline|IK` = 0 hits; zip listing has only dashboard/xmd files; `/home/user/uploads` has only halftone background + screenshot) | §7 searches | Everything visual — the mission's "supplied Spider implementation" is **not present in this workspace** (UNKNOWN where it lives; evidence needed: file/path or the asset itself) |
| K2 | **No start/progress events for LLM calls** — decisions rows are written only on attempt *completion* (llm_strategy.py:206-253); nothing records call start | source | Honest "thinking/waiting" spider state; otherwise must ship post-hoc only |
| K3 | **No event bus / SSE in the dashboard** — polling only (core.js:168-181; repo grep EventSource = only `xmd/`) | source | Sub-second fidelity; would need `/api/events` or SSE |
| K4 | **8-second decisions latency** is the fastest agent-trace update today | `Store.RES.decisions.every = 8000` | Timely walks; reduce interval or add events |
| K5 | **No persistent overlay layer for animation** — only `#bg` (static, drawn once) exists; `#ov-root`/`#toasts` are functional, not animation hosts | index.html, bg.js:1-10 | Spider runtime layer |
| K6 | **Anchors are unstable/dynamic** — lists rebuild on every poll (`replaceChildren`), rows get new nodes; few stable ids exist (`#ov-decstrip`, `#term-legend`…); most targets are positional | pages/* | Reliable targeting → needs semantic anchors (e.g., `data-agent-anchor="fill:<id>"`) added at render time |
| K7 | **Only one page mounted at a time** — cross-page destinations vanish from DOM | core.js:449-458 | Dock/queue strategy (§H) — or a route-follow mode |
| K8 | **Two agents are sequential in practice** — same runner serializes iterations; Phase-3 test runs phases back-to-back | abides_runner.py:176, run_llm_test.py:149-154 | Expect rare true simultaneity; don't design for constant dual-motion in shared mode |
| K9 | **Production registry empty** — zero active models; the two live agents are test fixtures (`mock_bot`, `broken_bot`) | config/models.yaml | Confirm with user which two identities the spiders represent when real models are added (names change to `llm_<model>`) |
| K10 | **`prompt_chars`/`raw_response` not exposed by API** — stored in DB but excluded from `/api/decisions` SELECT (server.py:214-217) | source | Any "show the prompt" interaction would need an explicit, deliberate API addition |
| K11 | **No per-agent "current state" endpoint** — e.g., "agent X is calling provider Y right now" does not exist | source | Live status badges above spiders |
| K12 | **`_SimRunner` does not execute strategies** — advancing the dashboard clock alone produces no new agent events | server.py:620-697 | Users may expect spider activity after pressing Start — must reflect reality (idle) unless a CLI runner is attached |

## L. Recommended Implementation Roadmap (dependency-ordered)

1. **Confirm identities & spider asset (unblocks K1, K9):** obtain the spider implementation
   (or specify it must be built); confirm the two agent names (`mock_bot`/`broken_bot` vs two
   real `llm_*` models).
2. **Event spine (K2, K3, K4, K11):** Phase A — client-side differ + `crimson:agent-event`
   (no backend change, ship-able immediately); Phase B — `/api/events` cursor endpoint (and/or
   SSE modeled on `xmd/`), including LLM *start* markers written by `llm_strategy`.
3. **Anchor registry (K6, K7):** add stable `data-agent-anchor` attributes to the ~20 targets
   in §F at render time; central registry mapping `event.kind → selector`; fallback→perch logic.
4. **Spider runtime layer (K5):** fixed overlay sibling of `#bg`; rAF loop; rect-space
   positioning; listeners for `crimson:route`, `crimson:agent-event`, `crimson:health`, scroll,
   resize; pause when `document.hidden`.
5. **Movement engine:** port the supplied spider (once provided) — body/8-leg IK/gait/trail —
   behind a controller that accepts only event-derived targets and durations (§J).
6. **Two-spider choreography:** identity skins, lane offsets, shared-anchor queue, dock badges.
7. **Honest-state integration:** OFFLINE/PAUSED/kill-switch poses bound to `#chip-engine`,
   `#chip-kill`, alerts (same doctrine as the UI).
8. **Testing:** (a) event-fidelity tests — assert no movement precedes its event's `t_wall`
   (record event log vs spider trace); (b) route-change/scroll/resize/overlay soak tests;
   (c) offline/reconnect tests; (d) two-agent queue tests; (e) extend the existing
   `tests/ui/{crawl,flows,interact}.py` patterns with a spider-specific checker.
9. **Roll-out:** behind a settings toggle (`#/settings` display section), default off, so the
   existing UI and test suites stay untouched until verified.

## M. Evidence and Source References

**Verified behaviours (file · symbol · location):**
- Agent iteration cycle — `llm_side/llm_strategy.py::on_trading_iteration` (L286), `_daily_reset` (L123), `build_prompt` (L137), `_rate_limit_ok` (L198), `_call_llm` (L206), `_execute` (L257), `parse_strict_json` (L33).
- Risk gates — `llm_side/risk.py::RiskEngine.evaluate` (L56): daily-loss halt (L76), confidence gate (L85), qty clip (L94); rules defaults `RiskRules` (L14-30).
- Providers — `llm_side/provider.py::MockLLMProvider` (scenario,20 ms), `BrokenLLMProvider` (cycle garbage/invalid_json/empty/timeout), `OpenAICompatProvider`, `AnthropicProvider`.
- Decision log schema/statuses — `llm_side/decisions_db.py` (CREATE TABLE L22, `log` L57); statuses comment L33.
- Registry empty — `config/models.yaml` (`models:` list empty), `config/benchmark.yaml` (`llm_models: []`), `llm_side/registry.py::active_models` (L68).
- Runner loop — `lumibot_side/abides_runner.py::run` (L149): sync (L76), inject (L117), sequential strategy calls (L176-179), advance (L202), settle (L214).
- Two test agents — `lumibot_side/run_llm_test.py::main` (L135: phase A `mock_bot`, phase B `broken_bot`), `build_stack` (L74: `create_account(name=bot_name)`).
- Production bot construction — `lumibot_side/run_benchmark.py::build_bots` (L97): `llm_<model>` (L105-106), account==bot name (L115).
- Isolated per-bot gateways — `run_benchmark.py::run_isolated` (L191-192 `start_gateway(port, f"iso{i}")`).
- Broker execution — `lumibot_side/abides_broker.py::_submit_order` (L53), market→limit collar ±5 % (L79-93), refusal (L96-98), `sync_fills` partial/full (L247, L272), `sync_expired_orders`.
- Gateway client — `lumibot_side/gateway_client.py` (`/state /order /fills /advance …`, retry/backoff `_request`).
- Gateway order/fill with attribution — `abides_side/gateway/gateway_agent.py::submit_order` (L115, `decision_iteration` L223), `order_executed` (L246, fill `decision_iteration` L287), `fills_since` (L546); HTTP routes `abides_side/gateway/api_server.py` (GET `/fills` L87, POST `/halt` L143, `serve` L186 ThreadingHTTPServer).
- Dashboard decision API — `dashboard/server.py::_decisions` (L172; SELECT columns L214-217 excludes raw_response/prompt_chars), `_attach_decisions` (L250), `_fills` (L301), `snapshot_accounts` (L336), `_alerts` (L764: offline/kill-switch/no-agents/missing-keys/failure-rate/drawdown), `_SimRunner` (L620; advance loop L666-697), POST proxy `/api/order` (L936), API list (L992-1069 region).
- SPA mount/unmount — `dashboard/assets/js/core.js::route` (L449), `destroyPage` (L426), `crimson:route` dispatch (L485), `crimson:health` (L688), `Store.RES` intervals (L168-181), timer arming rules (L217-222), palette/overlay stack (L541+, L302).
- Shell anchors — `dashboard/index.html` L14 (`#bg`), L31-41 (chips/pill/buttons), L45 (`#view`), L49-50 (`#ov-root`, `#toasts`).
- Page anchors — `#ov-verdict/#ov-decstrip/#ov-kpis` (01-overview.js:7-9), `#term-legend/#term-risk/#term-star` (02-terminal.js:14,30,38), `#dec-prev/#dec-next` (12-decisions.js:205-206), `#sim-*` (13-simulator.js), `#alerts-markall` (15-alerts.js), `#mk-star` (03-markets.js), `#btn-halt/#btn-resume` (09-risk.js).
- News AGENT events derived from decision rows — `dashboard/assets/pages/14-news.js::events` (L11-40: `k:"agent"`, `href:"#/decisions?id="`).
- Background canvas drawn once — `dashboard/assets/js/bg.js` (L1-10).
- SSE exists only in separate app — `xmd/app.js:74` (`new EventSource("/api/stream")`), `xmd/server.py:11`.
- Live data — `data/db/decisions.db`: bots `mock_bot` (424 rows, provider mock) / `broken_bot` (1,020 rows, provider broken); statuses ok 392 / invalid 386 / error 379 / hold 287.

**Assumptions (reasonable, not yet proven):**
- The intended "two agents" are `mock_bot` + `broken_bot` (they are the only two with decision
  data). If two real models will be registered, identities become `llm_<model>` and every
  `bot`-keyed anchor still works (§F is name-agnostic via row `bot` field).
- A fixed overlay layer can host the spider animation without touching page code (standard
  pattern; `#bg`/`#ov-root` precedent).
- Poll-diff events are sufficient for a first faithful version despite 2–8 s latency.

**Unknown (evidence missing):**
- **Location of the supplied spider implementation** — searched repo (incl. `.git`-adjacent
  files), `llmbench-crimson-ui.zip` listing, `/home/user/uploads`, `find /home/user -iname *spider*`
  → nothing. Needed: path/file or confirmation it must be created.
- Whether spiders may ever navigate the user's route (product decision).
- Which two model identities will exist at launch (K9).
- Whether real LLM providers (latency seconds) or only fixtures will run in the demo (affects
  how long "thinking" states are).

---

*End of discovery report. No implementation performed; no existing source modified; no simulated
event presented as real. Next step per mission: user review of this map before any movement design.*
