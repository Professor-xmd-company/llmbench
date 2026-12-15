# Crimson Trading Terminal — dashboard UI

Vanilla JS single-page app (no build step) served by `dashboard/server.py` (stdlib).
Paper trading only. LLM benchmark stays **paused**; no API keys ever reach the browser.

## Layout
- `dashboard/index.html` — shell (sidebar, sticky top bar, phone bottom nav, overlay + toast roots)
- `assets/css/{theme,layout,components}.css` — crimson tokens, layout, components
- `assets/js/core.js` (DOM helper, API, polling Store, Router, Overlay, Toast, palette) · `charts.js` (canvas charts) · `metrics.js` · `ui.js` · `bg.js` (crimson halftone wave)
- `assets/pages/01..18-*.js` one module per page, `99-misc.js` = 404

## Pages (hash routes)
01 `#/overview` · 02 `#/terminal` · 03 `#/markets` · 04 `#/watchlist` · 05 `#/screener` · 06 `#/portfolio` · 07 `#/orders` · 08 `#/analytics` · 09 `#/risk` · 10 `#/bots` (+ `#/bots/<name>` detail) · 11 `#/leaderboard` · 12 `#/decisions` · 13 `#/simulator` · 14 `#/news` · 15 `#/alerts` · 16 `#/reports` · 17 `#/health` · 18 `#/settings`

## Back-button behaviour
- Pages are hash routes, so browser/phone Back and Forward move between pages; scroll position is restored.
- Every drawer, modal, the phone "More" sheet and the Ctrl+K palette owns one history entry: Back, Esc, the X button or a backdrop click close it and you stay on the page.
- Bot detail has a top-bar Back button and an in-page "All bots" button (falls back to `#/bots` on a deep link).

## API used
Existing: `/api/summary equity market health decisions fills models sim settings alerts export/*`, POST `/api/order cancel account market-advance kill-switch models sim`.
Added (additive): `GET /api/state` — passthrough of the gateway `/state` (tape, bars, open orders, accounts); returns `{ready:false,connected:false}` when the engine is offline.

## Honest gaps (by design — nothing is faked)
- Engine offline → live pages show an offline note and recorded data; order controls are disabled with a reason.
- Order history is derived from fills (gateway exposes only open orders + fills).
- News & Events: no external feed exists; only items labelled SIMULATOR/SYSTEM derived from real data.
- Single instrument (ABM). Simulator reset/volatility/seed/rewind are shown disabled with the reason.
- Sharpe/Sortino are per-step, not annualised, and show N/A below 8 equity steps.

## Tests (`tests/ui/`, Playwright + Chromium)
- `fake_gateway.py` — TEST-ONLY synthetic gateway (random walk) to exercise "engine online" screens. Screenshots from it are prefixed `testgateway-`; they are not market data.
- `crawl.py BASE OUT TAG` — all routes at 1440×900, 820×1180, 390×844: console/page errors, failed requests, horizontal overflow, full-page screenshots.
- `interact.py BASE OUT` — Back/Forward, drawer/sheet/palette closing via Back/Esc/X, bot detail Back, scroll restore, sticky top bar, tap targets, 16px inputs.
- `flows.py BASE OUT` — market/limit order, oversell block, cancel, new account, kill switch + resume, simulator advance (needs the fake gateway).

Run: `python3 dashboard/server.py &` then `python3 tests/ui/crawl.py http://localhost:8788 /tmp/shots offline`.
Last result: 60/60 route checks clean (offline and test-gateway), all interaction and flow checks pass. Screenshots are written to the OUTDIR passed to the test script (e.g. `/tmp/shots`) and are regenerable — stored copies were cleaned out.
