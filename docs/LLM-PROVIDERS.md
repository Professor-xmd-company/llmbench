# LLM Providers & Quota-Aware Key Pools — live plan

> The note agreed with the operator (2026-12-16): two live trading agents,
> each behind a multi-key provider pool with quota-aware failover.
> **API keys never live in this file, in `config/models.yaml`, or in git —
> they are read from `.env` (local) / Render environment variables.**

## 1. Model assignment

| Spider | Agent id (journal) | Provider | Model | Key pool (env vars) |
|--------|--------------------|----------|-------|---------------------|
| **QWEN** | `llm_qwen` (tag `qwen`) | Xkiro (`https://api.xkiro.com/v1`) | `qwen/qwen3.8-omni-flash:free` | `XKIRO_API_KEY`, `XKIRO_API_KEY_2` (2, both live) |
| **GPT** | `llm_gpt` (tag `gpt`) | Groq (`https://api.groq.com/openai/v1`) | `openai/gpt-oss-120b` | `GROQ_API_KEY_1..4` (4, all live) |

**Capital: $10,000 per agent** (`starting_cash_usd: 10000`) — each agent
trades its OWN account only; the prompt exposes market data, its own cash/
position/decision history and nothing about the other agent's trades.

Registry entries: `config/models.yaml` (`key_envs:` list ⇒ pool).
Baselines (`random`, `ma_crossover`, `buy_hold`) still run alongside but
emit no LLM events, so they never spawn spiders.

**Key test status at ship time (honest):** Groq **4/4 keys → HTTP 200**.
Xkiro: the original key 1 was live but keys 2 & 3 returned **401 "Invalid
or disabled"**; the operator then supplied a **fresh pair — both verified
HTTP 200** — which replaced the old set (`key_envs` = 2 keys). No key is
ever deleted because a limit hit; auth failures re-test every 10 minutes.

## 2. Architecture: Quota-Aware Provider & Key Manager

One shared layer — `llm_side/keypool.py` (`KeyPoolProvider`) — manages all
keys. Agents never hold keys themselves.

```
Trading agent (qwen / gpt)
   └─ LLMStrategy._call_llm  (retries/backoff, honest journal events)
        └─ KeyPoolProvider.complete
             ├─ pick best AVAILABLE key (not random): eligible =
             │    not invalid · not daily-parked · not minute-cooldowning
             │    · lowest observed RPM/TPM pressure
             ├─ POST /chat/completions
             ├─ 200 → record ACTUAL token usage (never estimated)
             ├─ 429 → classify: short reset = MINUTE cooldown,
             │         far/daily reset = DAILY park → failover next key
             ├─ 401/403 → INVALID (re-tested every 10 min) → failover
             ├─ 5xx/transport → short cooldown → failover
             └─ nothing eligible →
                  some key recovers soon → QUOTA_WAITING (agent HOLDs the
                  iteration; fresh market snapshot next round ⇒ no decision
                  or order is ever duplicated)
                  all daily/invalid   → QUOTA_PAUSED (inference pauses;
                  open orders & risk protections keep running; resume on
                  reset — pool emits llm.quota.resumed)
```

### Rate-limit classification (never mix minute and daily)

| Limit | System response |
|-------|-----------------|
| RPM/TPM (short reset) | key cools down for `Retry-After`/reset-seconds, then returns to the active pool by itself |
| RPD/TPD (daily) | key parked until its daily reset; other keys keep serving |
| all keys parked | `QUOTA_WAITING` (soon) or `QUOTA_PAUSED` (all daily/invalid) |

`quota_scope` caveat: keys from one account/provider may share a higher
level quota — we track **per key** and trust **observed 429s** (headers +
body), never assumptions. Documented, unverified until load testing.

## 3. Journal events (Spider Event Bridge)

| event_type | status | spider shows |
|------------|--------|--------------|
| `llm.key.failover` | degraded | think + "key pool: \<reason\>" |
| `llm.quota.waiting` | waiting | think + "quota: waiting for key reset" |
| `llm.quota.paused` | paused | think + "quota paused — resumes on reset" |
| `llm.quota.resumed` | resumed | observe + "quota resumed" |
| `llm.quota.snapshot` | ok | (monitor data only — never a spider state) |

QUOTA errors are **not** double-recorded as `llm.request.failed` — no raw
429 error spam in the UI (plan §7). One `llm.quota.snapshot` per iteration
feeds the dashboard.

## 4. Dashboard: Provider & Quota Monitor (plan §7)

- Endpoint: `GET /api/llm/quota` → latest snapshot per pool + latest quota
  state event per agent (real journal rows only).
- Panel: **Overview → "Provider & Quota"** — per spider: model, available/
  cooling/daily/invalid counts, per-key state chips, last pool event.
- Honest emptiness: "No key pools reporting" until the engine runs.

## 5. Adding / rotating keys (no code changes)

1. Local: append `NAME=…` to `.env` (gitignored) and list it under the
   entry's `key_envs` in `config/models.yaml`.
2. Render: add the env var in the service dashboard (never in git).
3. A failing key parks itself and retries automatically — replacing a key
   is just swapping the env value.

## 6. Live run

- Engine: `lumibot_side/run_benchmark.py --mode shared` starts the ABIDES
  gateway, builds bots from the active registry (`llm_qwen`, `llm_gpt`),
  and streams real events into `data/db/agent_events.db`.
- Dashboard scope: the spider set is rebuilt per **latest run** — old test
  runs stay in the journal but never linger as ghost spiders.
- Everything visible on the website comes from real events; there is no
  scripted demo mode (removed by operator directive).
