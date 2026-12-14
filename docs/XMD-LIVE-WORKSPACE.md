# XMD — LIVE WORKSPACE

A premium, production-quality visual workspace for the llmbench project that shows the
agent's working environment **as it actually happens**: a central interactive project
graph, file universe with real diffs, live command/terminal inspection, a compact
replayable timeline — all fed by a real event pipeline. It is an observation layer,
not a chatbot and not a control panel.

- **Status:** implemented, functionally tested, visually tested (desktop + mobile)
- **Runs:** `python xmd/server.py --port 8790` → http://127.0.0.1:8790/
- **Trading benchmark:** untouched and **PAUSED** (no orders, no API keys, no LLM trading)

---

## 1. Architecture

```
 agent runtime ──POST /api/events──┐
                                   ▼
 ┌──────────────────────────────────────────────────────────────────┐
 │ xmd/server.py  (Python stdlib, ThreadingHTTPServer — same        │
 │ convention as dashboard/server.py, zero new dependencies)        │
 │                                                                  │
 │  collector ─► validate/normalize ─► redact (secrets) ─► store    │
 │      ▲                                                    │      │
 │      │ fs watcher (thread, mtime/hash, skips data/, .git, │      │
 │      │              node_modules, artifacts)               │      │
 │      │ process poller (pgrep: gateway/dashboard/xmd)       ▼      │
 │      │ gateway probe (GET /health only)            SQLite WAL    │
 │      └────────────── service status poll          data/xmd/      │
 │                                                  events.db       │
 │  hub (pub/sub) ◄── every insert ──────────────────────┘          │
 │      │                                                           │
 │      ├── SSE /api/stream (Last-Event-ID backfill, ?since=)       │
 │      └── GET /api/events (history, filters, session listing)     │
 └──────────────────────────────────────────────────────────────────┘
                                   │ SSE
                                   ▼
 ┌──────────────────────────────────────────────────────────────────┐
 │ xmd/index.html + style.css + app.js  (vanilla JS, Canvas2D)      │
 │                                                                  │
 │  rAF-batched event pipeline ─► graph renderer (nodes, edges,     │
 │       │                        pulses, particles)                │
 │       ├─► activity feed (top-right, transient)                   │
 │       ├─► timeline strip + expandable rows + filters             │
 │       ├─► terminal dock (real argv/output/exit/duration)         │
 │       ├─► inspectors (file / component / process / event / dir)  │
 │       └─► replay engine (session replay with speed control)      │
 └──────────────────────────────────────────────────────────────────┘
```

**Design decisions**

| Decision | Rationale |
|---|---|
| Python stdlib HTTP server + vanilla JS/Canvas2D | matches the repo's existing convention (`dashboard/server.py`), zero new runtime dependencies, no build step |
| SSE instead of WebSocket | one-directional telemetry; EventSource gives free auto-reconnect + `Last-Event-ID` semantics |
| SQLite (WAL) event store | persistent, queryable history, survives restarts, stdlib `sqlite3` |
| Redaction at insert time | secrets never reach disk or the stream |
| Graph = directory walk + declared components + live processes | real structure, extensible, 60 s cache |
| rAF-batched rendering, particles only on real events | no render storms; animation is evidence, not decoration |
| Modes LIVE / REPLAY / DEMO via session id | `demo-*` sessions always render as DEMO — demo is never presented as live |

### Event schema (extensible)

Top-level fields (columns): `event_id, session_id, timestamp, event_type,
component_id, operation, file_path, process_id, status, duration_ms, created_at`,
plus `source` and free-form `payload` (JSON, redacted) stored together. New event
types require **no schema migration** — only a new `event_type` string.

### Data-flow guarantees

- **Validate:** POST requires `event_type`; timestamps default to now; ids assigned by store.
- **Normalize:** history reads unwrap the stored envelope so REST and SSE always
  expose the same shape (`payload` = inner dict, `source` on the event).
- **Reconnect:** browser loses the stream → pill shows `reconnecting…` → native
  EventSource retry with `Last-Event-ID` → server backfills missed events (verified
  by killing the server under a live page, restarting, posting an event in the gap,
  and observing recovery: event id 175, pill returned to `stream live`).
- **History recovery:** `loadHistory()` re-fetches `/api/events?limit=500` on boot,
  so a restarted server or fresh tab restores the environment (graph, timeline,
  terminal) from the store.
- **Telemetry unavailable:** operations that cannot be observed simply produce no
  event (no fabrication). Server/gateway health is GET-only; if the gateway is down
  the probe emits `status: "error"` with the real exception text.

---

## 2. Event collection

| Source | What it captures | How |
|---|---|---|
| Agent runtime (this AI agent) | `task.*`, `file.read/created/modified`, `command.executed`, `test.started/passed/failed`, `data.transfer` | POST `/api/events` with **real** command output, exit codes and durations captured at the execution boundary (see `xmd-test/real_session.py`) |
| Filesystem watcher | independent corroboration of file writes (`file.created/modified`, `source: fs-watcher`) | polling thread, mtime+size+hash, skip-list |
| Process poller | `process.started/exited` for gateway, dashboard, xmd server | `pgrep` snapshots |
| Service poller | `service.status` for the ABIDES gateway | `GET http://127.0.0.1:8711/health` (read-only) |
| Gateway probe endpoint | `data.transfer` with real bytes/status/latency | `POST /api/probe/gateway` performs a real GET |
| Demo seed | explicitly-marked `source: demo` events in a `demo-*` session | `POST /api/demo/seed` (labelled DEMO in UI) |

**Observable vs unobservable**

- *Observable:* file system changes, commands executed through the collector,
  HTTP GET health/latency, process liveness, test results posted by the runner.
- *Not observable (shown as absent, never faked):* internal reasoning, actions of
  processes not polled, anything outside the workspace's read surface. If the
  collector is not attached to an operation, no event appears — the UI shows
  "Waiting for real command events…" rather than placeholder output.

---

## 3. Visual environment

Warm graphite / layered charcoal, copper + amber + olive accents — no blue/purple
gradients, no neon, no pure black, no glow spam.

- **Background** `#1B1C19` · **canvas** `#20221E` · surfaces `#272923/#2D2F29/#34362F`
- **Border** `#414239` · **text** `#E9E4D9 / #B5B0A3 / #858477`
- **Copper** `#BD8758` · **amber** `#D0A05E` · **olive** `#898E70` · success `#8BA184` · error `#C47865`
- Ambient light layer, vignette, faint grid, layered panel materials, restrained
  pulses; `prefers-reduced-motion` respected + manual toggle (clock button).

**Central graph (Canvas2D):** root project → directories (olive discs) → files
(squares, labels at zoom/hover) + 12 declared components (copper pills: Agent
Runtime, ABIDES Gateway/Market/Adapter, Lumibot Bots, Trading Strategies, Model
Registry, Decision DB, Benchmark Dashboard, Test Engine, Logging System, XMD) +
live processes (amber diamonds) + DB/service nodes. Edges are real relationships
(configured paths, ownership, data flow).

- zoom (wheel/pinch/buttons), pan (drag), fit, click-to-select, `/`-search with
  Enter-to-focus, camera easing, node hover states.
- **Particles and edge pulses fire only when a real event names the involved
  nodes** (e.g. `data.transfer adapter → abides-gateway` after a real health GET).
  Idle graph is calm; there is no ambient fake traffic.

**Contextual inspector** (right panel / mobile bottom sheet): opens on any click —
file (path, status, size, mtime, changed-by, **syntax-highlighted content with
line numbers, real before/after diff when captured**, related activity),
component (status, description, related paths, recent events), process, directory,
event details. The canvas stays visible; the panel overlays without permanently
covering it.

**Timeline:** always-visible strip of event dots (colored by class), expand to a
filterable row list (all / files / commands / tests / processes / errors / data
flow), click a row to inspect, jump to related node. **Replay:** pick any stored
session → events re-stream at 1×–8× with progress; mode pill switches to REPLAY
(and DEMO for `demo-*` sessions); Stop returns to LIVE.

**Runtime dock:** real commands only — `$ argv`, real stdout/stderr tail, real
exit code, real duration. Secrets are redacted server-side before storage.

---

## 4. Desktop & mobile behavior

**Desktop-first** (1920×1080, 1600×900, 1440×900, 1366×768): top nav with pills
(stream / mode / benchmark-paused / event count), dominant canvas, right
contextual inspector (absolute overlay, 400 px), bottom timeline with replay
controls, runtime dock over the canvas, HUD chips (zoom/fit/runtime).

**Purpose-built mobile** (390×844, 375×812, 430×932): bottom navigation —
**Environment / Files / Runtime / Timeline**; each tab is a dedicated view, not a
shrunken desktop. Environment = pinch-zoomable canvas; Files = card list → tap
opens the file inspector as a bottom sheet; Runtime = command cards; Timeline =
event cards. Desktop timeline/dock/legend are hidden below 768 px. Pinch zoom is
handled on the canvas; sheets dismiss via close/backdrop.

---

## 5. Running it

```bash
# from /home/user/llmbench
/home/user/.venvs/lumibot/bin/python -u xmd/server.py --port 8790
# → XMD LIVE WORKSPACE listening on 0.0.0.0:8790 (session=live-…)
```

Open **http://127.0.0.1:8790/** (or the Arena preview URL). Optional flags:
`--port N`. Data lives in `data/xmd/events.db` (created automatically, WAL mode).

Interact with it:

```bash
# post a real event (the agent runtime does this)
curl -X POST http://127.0.0.1:8790/api/events -H 'Content-Type: application/json' \
  -d '{"event_type":"command.executed","component_id":"agent-runtime","status":"ok",
       "payload":{"argv":["bash","scripts/status.sh"],"exit_code":0,"output":"..."}}'

# real gateway probe -> emits a real data.transfer event
curl -X POST http://127.0.0.1:8790/api/probe/gateway

# history / sessions / graph / file / status
curl 'http://127.0.0.1:8790/api/events?limit=50'
curl 'http://127.0.0.1:8790/api/events?session=__sessions__'
curl 'http://127.0.0.1:8790/api/graph'
curl 'http://127.0.0.1:8790/api/file?path=llm_side/risk.py'
curl 'http://127.0.0.1:8790/api/status'

# SSE stream
curl -N http://127.0.0.1:8790/api/stream
```

### API surface

| Route | Purpose |
|---|---|
| `GET /` `/style.css` `/app.js` | UI |
| `POST /api/events` | ingest event (agent runtime) |
| `GET /api/events` | history; `?limit`, `?since`, `?session`, `?type`, `?path`, `?component`, `session=__sessions__` for the session list |
| `GET /api/stream` | SSE with `Last-Event-ID` / `?since=` backfill |
| `GET /api/graph` | nodes + edges (dirs/files/components/procs, 60 s cache) |
| `GET /api/file?path=` | file content + size/lines/mtime |
| `GET /api/processes` `GET /api/services` | live process/service snapshots |
| `GET /api/status` | session, mode, event counts, fs-watch flag, stream clients, `benchmark: "paused"` |
| `POST /api/probe/gateway` | real read-only GET → `data.transfer` event |
| `POST /api/demo/seed` | seeded **DEMO** session (labelled DEMO in UI) |

---

## 6. How the agent runtime connects

The agent (this AI) is the primary producer. At the execution boundary it POSTs an
event for each observable operation:

1. run the operation for real (file write, command, test, HTTP GET);
2. capture genuine output / exit code / duration;
3. `POST /api/events` with `event_type`, `component_id`, `file_path`/`payload`,
   `status`, `duration_ms` — the server validates, redacts, stores, and fans out
   over SSE within milliseconds;
4. the UI updates: feed item, timeline dot, graph pulse/particle (if the event
   names nodes), terminal line (commands), inspector refresh (open file).

The filesystem watcher independently confirms writes (`source: fs-watcher`), so
file activity is double-sourced. Nothing in the pipeline invents activity: if no
event is posted and no watcher fires, the UI shows no change.

---

## 7. Testing (evidence)

Functional (real browser + real HTTP, all passing):

- smoke suite `xmd-test/smoke.js` → **exit 0, zero page errors** (title, canvas
  painted, pills, timeline dots, search→inspector, timeline rows, runtime dock).
- event ingest → SSE delivery → UI (`event_id 165 visible in S.byId`).
- real session `xmd-test/real_session.py`: real file create/modify with diffs,
  real `bash scripts/status.sh` (exit 0, real output), real risk-engine test
  (`risk clip OK`), real gateway GET → all ingested; watcher independently
  emitted `file.created` for `llm_side/version.py` (`source: fs-watcher`).
- **reconnect + history recovery:** kill server under live page → pill
  `reconnecting…` (readyState 0) → restart → post event #175 during the gap →
  native retry + `Last-Event-ID` backfill → `recovered: true`, pill
  `stream live`, 175 events in UI, no page errors.
- **replay:** session list (5 sessions) → play → mode `REPLAY`, progress
  `7 / 7` → stop → mode returns to `LIVE`.
- **redaction:** POST with fake `sk-…`/Bearer/api_key values → stored event
  contains `***REDACTED***`, never the raw secret.
- payload-shape parity REST ↔ SSE verified (`payload` inner dict, `source`
  present) after the unwrap fix.

Visual — genuine Chromium captures (Playwright, pinned 1.63.0), no concept images:

| File | Viewport | Verifies |
|---|---|---|
| `artifacts/screenshots/desktop/01-full-environment.png` | 1920×1080 | full environment, pills, live feed |
| `artifacts/screenshots/desktop/02-animated-data-connections.png` | 1920×1080 | live data-transfer feed + adapter pulse + mid-flight particles (pixel-probed: 392 bright px at adapter, 38 in flight corridor, control region 0) |
| `artifacts/screenshots/desktop/03-file-inspection-code.png` | 1920×1080 | file inspector: syntax-highlighted content + real diff `+2 −1` (pixel-probed: 328 copper title px) |
| `artifacts/screenshots/desktop/04-runtime-terminal.png` | 1920×1080 | terminal with real commands/output/exit/durations |
| `artifacts/screenshots/desktop/05-execution-timeline.png` | 1920×1080 | expanded timeline, filters, 156 rows |
| `artifacts/screenshots/mobile/01-environment.png` | 390×844 | mobile environment + bottom nav |
| `artifacts/screenshots/mobile/02-file-inspection.png` | 390×844 | file inspection bottom sheet with diff |
| `artifacts/screenshots/mobile/03-runtime.png` | 390×844 | runtime tab, 18 command cards |
| `artifacts/screenshots/mobile/04-timeline.png` | 390×844 | timeline tab, 60 event cards |

All screenshots are captures of the running app with **real events** — none show
demo data, so no DEMO labels are required. (The demo path exists and would be
labelled `DEMO`.)

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Pill shows `reconnecting…` | server down or restarting — it auto-recovers; history backfills on reconnect |
| No particles/pulses | no events naming those nodes — by design; POST an event or `POST /api/probe/gateway` |
| Terminal says "Waiting for real command events…" | no `command.executed` events yet — post one with real output |
| File diff section missing | the change event carried no `payload.diff` (e.g. watcher-only detection shows content but no diff) — agent-posted writes include diffs |
| Port already in use | `--port 8791` or stop the previous instance |
| DB locked/corrupt | stop server, move `data/xmd/events.db*` aside (history is recreated as events arrive) |
| Graph looks sparse | files appear at depth ≤3 from the project root; components are declared in `server.py` |

## 9. Known limitations

- SSE is fire-and-forget with backfill; a browser offline longer than the store's
  retained window (500 events per fetch) may miss very old gaps — full state is
  always recoverable via `GET /api/events`.
- The filesystem watcher polls (≈2 s), so watcher-sourced events trail real writes
  slightly; agent-posted events are immediate.
- Diff capture depends on the producer sending before/after hunks; watcher events
  record the change but not the bytes.
- Process detection uses `pgrep` name patterns — renamed binaries won't be seen.
- No auth on the XMD ports (local observation tool); it never exposes secrets
  (redaction at insert) and never submits orders (gateway access is GET-only).
- Docker Compose for the benchmark is written but **unverified** in this
  environment (no Docker available); XMD itself runs natively with stdlib only.
- Reduced-motion mode disables particles/pulses but keeps state changes visible
  via colors and counts.

---

*Files:* `xmd/server.py` (collector/store/SSE/API), `xmd/index.html`,
`xmd/style.css`, `xmd/app.js` (UI), `data/xmd/events.db` (store),
`xmd-test/` (Playwright harness: `smoke.js`, `real_session.py`, `shots.js`),
`artifacts/screenshots/` (mandatory captures).
