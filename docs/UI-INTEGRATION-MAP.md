# UI Integration Map — Crimson Trading Terminal

Discovered by direct inspection of the running services (no assumed endpoints).
Checked against live responses on 2026-12-14: gateway `:8711`, dashboard `:8788`.

## Engine & backend surface (actual)

### ABIDES gateway `http://127.0.0.1:8711` (Stage 1 engine, pull-based)
| Method | Path | Response (actual shape) |
|---|---|---|
| GET | `/health` | `{ok, time_ns, day}` (+`halted` after this rebuild) |
| GET | `/session` | `{open_ns, close_ns, stop_ns, next_open_ns, is_open, day_index, day_date, days_total}` |
| GET | `/state?tape_limit=&bar_interval=&bar_length=` | `{ready, time_ns, day_index, days_completed, session, market, bars, tape, accounts, orders, fills_total, wall_clock_uptime_s}` |
| GET | `/bars?interval_s=&length=` | `{bars:[{time_ns, open, high, low, close, volume}]}` |
| GET | `/fills?since=` | `{fills:[…]}` incremental |
| GET | `/all_fills` | `{fills:[…]}` |
| GET | `/debug` | `{now_ns, day_done, order_meta, gateway_open_orders, queued_bot_orders, fills_total, messages_processed}` |
| POST | `/account` | `{name, cash_cents, short_enabled}` → account snapshot |
| POST | `/order` | `{account, side, quantity, order_type?, limit_price?}` → `{ok, order_id, error?}` |
| POST | `/cancel` | `{account, order_id}` |
| POST | `/advance` | `{to_ns \| seconds \| to_next_open}` → `{time_ns, session, …}` |
| POST | `/halt` **(new)** | kill switch: reject new orders → `{ok, halted:true}` |
| POST | `/resume` **(new)** | `{ok, halted:false}` |
| POST | `/cancel_all` **(new)** | `{account?}` → `{cancelled, errors}` cancels every pending simulated order |

`market` = `snapshot_market(depth=10)`: `{symbol, bid_cents, ask_cents, mid_cents,
spread_cents, last_trade_cents, bids:[[price,size]…], asks:[[price,size]…],
volume_today, tape_len}` — **order book + depth are real**.
`tape` rows: `[time_ns, price_cents, qty]`. `accounts` = per-account
`to_dict()` (cash, positions, …). `orders` = open order metadata list.

### Dashboard API `http://127.0.0.1:8788` (stdlib, preserved contracts)
| Path | Response | Notes |
|---|---|---|
| GET `/api/summary` | `{updated_at, leaderboard:[{bot, mode, type, fills, buy_fills, sell_fills, cash, position_qty, equity, start_equity, live_cash?, live_positions?}]}` | merged shared+isolated results + live gateway overlay; ranking server-side |
| GET `/api/equity` | `{equity:[{bot,cash,equity,iteration,position_qty,time}], prices:[{iteration,mid_cents,time}], iso_equity:[…]}` | from `data/results/*.csv` (recorded runs) |
| GET `/api/market` | gateway `_gateway()` shape, or `{connected:false, prices:[…]}` fallback | |
| GET `/api/health` | `{gateway:{url,ok,detail}, dashboard:{ok,port}, decision_db:{ok,rows,path}, processes:[…], checked_at}` | |
| GET `/api/decisions?limit=&bot=&status=&action=&offset=` **(filters new)** | `{rows:[{id,wall_ts,bot,iteration,attempt,provider,model,status,action,quantity,confidence,reasoning,error,latency_ms,risk_note,wall}], summary:{total, by_status}}` | real rows from `data/db/decisions.db` (1370 rows) |
| GET `/api/fills` | `{fills:[…]}` live gateway fills, newest first | empty when engine offline |
| GET `/api/export/<name>` | CSV: `equity \| prices \| decisions \| fills \| leaderboard`(new) | |
| GET `/api/models` **(new)** | `{models:[{name,type,model,base_url,key_env,key_env_present,enabled,temperature,max_tokens,timeout_s}], active:[…]}` | keys never returned, only presence booleans |
| POST `/api/models` **(new)** | `{name, enabled}` → registry text-edit (same writer style as `scripts/add_model.py`) | start/stop agent participation — real config change |
| GET `/api/sim` **(new)** | `{running, step_seconds, every_ms, last, gateway:{connected, time_ns, session}}` | |
| POST `/api/sim` **(new)** | `{action:start\|pause, step_seconds?, every_ms?}` → dashboard thread POSTs real `/advance` | engine is pull-based; runner drives it |
| POST `/api/kill-switch` **(new)** | `{action:halt\|resume, cancel_orders?}` → gateway `/halt`·`/resume`(+`/cancel_all`) | composed real engine actions, no fake switch |
| GET `/api/settings` **(new)** | masked config: providers env-name+present bool, registry summary, benchmark.yaml values, RiskRules defaults | **no secret values, ever** |
| GET `/api/alerts` **(new)** | computed from real inputs: gateway down, decision error rate, drawdown vs start, zero active models, sim halted… stable ids for read/unread | |

### Supporting sources
| Need | Source |
|---|---|
| Equity curve / ROI / drawdown | `/api/equity` (recorded) + `/api/summary` (final equities) |
| Prices for markets/screener | `/api/equity.prices` (recorded mid_cents) + live `/api/market` |
| Decision log | `/api/decisions` (real records; `market` = symbol `ABM`, single-market benchmark) |
| Fills / fees | gateway `/fills` live; recorded runs store fill counts per bot in `*_results.json` |
| News | **no news source exists in Stage 1** → page shows simulator/session events labelled `SIMULATOR` + explicit “no external news feed configured” (never fabricated news) |
| Alerts history | computed alerts + localStorage read-state |
| Watchlist | no backend → localStorage (documented) |

## Page → endpoint mapping (as implemented)

| Page | Required info | Endpoint/source |
|---|---|---|
| 01 Overview | equity, P&L, ROI, drawdown, win rate, best/worst, activity | `/api/summary`, `/api/equity`, `/api/fills`, `/api/decisions` |
| 02 Trade Terminal | candles, depth, book, trades, order entry, positions, orders, history, balances | `/api/market`(state: bars/tape/market/orders/accounts), `/api/fills`, POST `/order`·`/cancel`·`/account` |
| 03 Markets | pairs, prices, % change, volume, heatmap | `/api/equity.prices` + `/api/market` (single symbol ABM — categories N/A) |
| 04 Watchlist | saved markets | localStorage + live prices from `/api/market` |
| 05 Screener | price/volume/change/volatility filters | computed from `/api/equity.prices` (real recorded series) |
| 06 Portfolio | value, allocation, positions, P&L | `/api/summary` + `/api/market.accounts` |
| 07 Orders & Fills | orders/fills/fees + filters | `/api/fills`, gateway `/state.orders`, `/api/export/fills` |
| 08 Analytics | Sharpe, Sortino, drawdown, expectancy, monthly/daily returns | computed client-side from `/api/equity` (one shared metrics module; N/A when sample < 2) |
| 09 Risk | drawdown, exposure, limits, kill switch | metrics + `/api/settings` RiskRules + POST `/api/kill-switch` (real) |
| 10 LLM Bots | agents, status, controls, config | `/api/models` + `/api/summary` + `/api/decisions` + POST `/api/models` |
| 11 Leaderboard | ranking, fairness fields | `/api/summary` (server-side rank; config echoed from benchmark.yaml via `/api/settings`) |
| 12 Decision Log | decisions + filters | `/api/decisions` (real rows; execution result shown only where recorded, else N/A) |
| 13 Market Simulator | status, time, speed, start/pause | GET/POST `/api/sim` → real `/advance`; Reset/volatility **not supported by engine → disabled with reason** |
| 14 News & Events | news vs synthetic | session/sim events from `/api/market.session` + `/api/sim` labelled SIMULATOR; external news = not configured |
| 15 Alerts | thresholds, failures, read/unread | `/api/alerts` + localStorage read-state |
| 16 Reports | CSV exports | `/api/export/*` (server CSV) + client-side CSV from real API rows |
| 17 System Health | services, latency, logs | `/api/health`, `/api/market`, `/api/models`, `/api/sim` |
| 18 Settings | providers, keys (masked), prefs, benchmark config | `/api/settings` (masked) + localStorage prefs |

## Missing capabilities (honest gaps)

| Capability | Status |
|---|---|
| External news feed | not present in Stage 1 → page labels simulator events only |
| Per-decision fill attribution | not recorded → execution-result column N/A for recorded rows |
| Multi-market pairs | benchmark is single-symbol `ABM` → Markets shows ABM + explains scope |
| Simulation reset / volatility controls | no engine support → controls disabled with reason (no fake buttons) |
| Real-money trading | out of scope — paper/simulated only |
| Holding time per trade | not recorded → N/A |
| LLM run launch from UI | benchmark stays PAUSED until user "START"; UI toggles registry enablement only |

## Protection rules honored
- Engine (`abides_side/`), Lumibot adapter, `llm_side/`, tests, scripts, DB, ABIDES config: **preserved**; only additive endpoints (`/halt`, `/resume`, `/cancel_all`) and an additive `halted` key in `/health`.
- All existing dashboard API contracts preserved; additions are new paths or new optional query params.
- Checkpoint tag before any change: `checkpoint/pre-crimson-ui` (pushed).
