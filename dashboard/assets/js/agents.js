/* ============================================================================
   CRIMSON agents — global client/state store for the spider overlay.
   (Global Spider Orchestration Architecture, spec §4 / §15 / §16.)

   Responsibilities:
     * consume the real backend event stream (SSE /api/agent-events/stream,
       with a polling catch-up + EventSource auto-reconnect) — the ONLY
       source of spider activity; nothing here invents events
     * keep per-agent state (latest event, derived view-state, liveness)
       deduplicated by event_id so reconnects can never double-apply
     * expose a tiny subscribe API (Agents.on) to the overlay layer

   Derived view-states (spec §16): observe | think | risk | buy | sell |
   fill | error | offline.  THINKING starts only on a real
   llm.request.started; OFFLINE follows agent.stopped or stale heartbeat;
   transient error/fill states expire back to observe (display only — the
   journal keeps the truth).
   ========================================================================== */
"use strict";

const Agents = (() => {
  /* palette cycle: distinct per agent, stable by first-seen order (§7) */
  const PALETTE_ORDER = ["crimson", "cyan", "amber", "violet"];

  const state = {
    /* transport */
    connected: false,        // SSE open
    lastEventId: 0,          // dedupe cursor (reconnect safety, §15)
    runId: null,
    /* engine liveness (server-authoritative) */
    gatewayOnline: false,    // ABIDES engine running (§16 OFFLINE rule)
    engineOnline: false,     // journal heartbeat
    heartbeatAgeS: null,
    updatedAt: null,
    /* agents */
    order: [],               // stable ids by first appearance
    agents: new Map(),       // id -> record
    startedAt: Date.now(),
  };

  const listeners = new Set();
  let es = null;
  let pollTimer = 0;
  let stateTimer = 0;
  let backoffMs = 1000;

  /* ------------------------------------------------------------- helpers */
  function emit() {
    for (const fn of listeners) {
      try { fn(state); } catch (e) { console.error("Agents listener failed", e); }
    }
  }

  function record(id) {
    let a = state.agents.get(id);
    if (!a) {
      a = {
        id,
        /* display tag: llm_qwen / llm_gpt show as qwen / gpt (spiders) */
        tag: id.startsWith("llm_") ? id.slice(4) : id,
        paletteName: PALETTE_ORDER[state.order.length % PALETTE_ORDER.length],
        viewState: "offline",     // nothing seen yet — honest OFFLINE (§16)
        viewNote: "",
        viewExpiry: 0,            // epoch ms; 0 = persistent
        online: false,
        pending: false,
        iteration: null,
        eventType: null,
        status: null,
        targetKey: null,
        payload: null,
        lastEvent: null,
        lastEventId: 0,
        ts: 0,
        ageS: null,
        firstSeen: Date.now(),
      };
      state.agents.set(id, a);
      state.order.push(id);
    }
    return a;
  }

  /* transient display states expire back to observe (visual only) */
  const TRANSIENT_TTL = { error: 4500, fill: 2600 };

  function setView(a, vs, note, ttl) {
    a.viewState = vs;
    a.viewNote = note || "";
    a.viewExpiry = ttl ? Date.now() + ttl : 0;
  }

  function noteFromPayload(p, fallback) {
    if (!p) return fallback || "";
    if (p.error) return String(p.error).slice(0, 60);
    if (typeof p.quantity === "number" && p.side) return `${p.side} ${p.quantity}`;
    if (typeof p.quantity === "number" && p.action) return `${p.action} ${p.quantity}`;
    if (typeof p.equity === "number") return `equity ${p.equity}`;
    if (typeof p.note === "string" && p.note) return p.note.slice(0, 60);
    return fallback || "";
  }

  /* -------------------------------------------------- event → view-state */
  function applyEvent(e, silent) {
    const id = String(e.agent_id || "");
    if (!id) return;
    if (Number(e.event_id) <= state.lastEventId) return;   // dedupe (§15)
    state.lastEventId = Math.max(state.lastEventId, Number(e.event_id) || 0);
    if (e.run_id) state.runId = e.run_id;

    const a = record(id);
    a.lastEvent = e;
    a.lastEventId = Number(e.event_id);
    a.ts = Number(e.ts) || a.ts;
    a.eventType = e.event_type;
    a.status = e.status;
    if (e.iteration != null) a.iteration = e.iteration;
    if (e.target_key) a.targetKey = e.target_key;
    a.payload = e.payload || null;

    const p = e.payload || {};
    switch (e.event_type) {
      case "agent.started":
        a.online = true;
        setView(a, "observe", "online");
        break;
      case "agent.stopped":
        a.online = false;
        a.pending = false;
        setView(a, "offline", noteFromPayload(p, "stopped"));
        break;
      case "iteration.started":
        a.online = true;
        a.pending = true;
        setView(a, "observe", e.iteration != null ? `iter ${e.iteration}` : "");
        break;
      case "market.snapshot.assigned":
        setView(a, "observe", "reading market");
        break;
      case "llm.request.started":
        /* spec §16: THINKING begins only on a real llm.request.started */
        a.pending = true;
        setView(a, "think", "thinking…");
        break;
      case "llm.request.completed":
        a.pending = false;
        if (a.viewState === "think") setView(a, "observe", "decided");
        break;
      case "llm.request.failed":
        a.pending = false;
        setView(a, "error", noteFromPayload(p, "llm failed"), TRANSIENT_TTL.error);
        break;
      /* Quota-Aware key pool (docs/LLM-PROVIDERS.md) — honest waiting
         states, never raw429 error spam (spec §16 + plan §7) */
      case "llm.key.failover":
        if (a.viewState === "think" || a.viewState === "observe") {
          setView(a, "think",
                  "key pool: " + String(p.reason || "failover").slice(0, 44));
        }
        break;
      case "llm.quota.waiting":
        setView(a, "think", "quota: waiting for key reset");
        break;
      case "llm.quota.paused":
        setView(a, "think", "quota paused — resumes on reset");
        break;
      case "llm.quota.resumed":
        setView(a, "observe", "quota resumed");
        break;
      case "llm.quota.snapshot":
        break;   /* Provider & Quota Monitor data — not a spider state */
      case "decision.invalid":
        setView(a, "error", noteFromPayload(p, "invalid decision"),
                TRANSIENT_TTL.error);
        break;
      case "risk.evaluated":
        if (e.status === "rejected" || e.status === "adjusted") {
          setView(a, "risk", noteFromPayload(p, e.status));
        } else {
          setView(a, "observe", e.status === "hold" ? "hold" : "risk ok");
        }
        break;
      case "order.submit.started":
        /* real decision → BUY/SELL (spec §12) */
        setView(a, p.side === "sell" ? "sell" : "buy",
                noteFromPayload(p, ""));
        break;
      case "order.accepted":
        /* keep current buy/sell view — acceptance is not a new state */
        break;
      case "order.rejected":
        setView(a, "error", noteFromPayload(p, "rejected"),
                TRANSIENT_TTL.error);
        break;
      case "order.partial_fill":
        setView(a, "fill", `partial ${p.quantity ?? ""}/${p.total ?? ""}`.trim(),
                TRANSIENT_TTL.fill);
        break;
      case "order.filled":
        setView(a, "fill", `filled ${p.quantity ?? ""}`.trim(),
                TRANSIENT_TTL.fill);
        break;
      case "portfolio.synced":
        /* bookkeeping: no visual state change beyond iteration context */
        break;
      case "iteration.completed":
        a.pending = false;
        if (a.viewState === "think") setView(a, "observe", "");
        break;
      default:
        break;
    }
    if (!silent) emit();
  }

  /* view-state getter applying transient expiry (display layer only) */
  function viewOf(a) {
    if (a.viewExpiry && Date.now() >= a.viewExpiry) {
      a.viewExpiry = 0;
      a.viewState = a.online ? "observe" : "offline";
      a.viewNote = "";
    }
    if (!a.online && a.viewState !== "offline") {
      /* server says stopped/stale but last visual was active → OFFLINE */
      return "offline";
    }
    return a.viewState;
  }

  /* ------------------------------------------------------------ transport */
  async function fetchJSON(url) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { return null; }
  }

  async function bootstrap() {
    /* latest run only: the journal keeps old test runs, but the live
       spider set is rebuilt per engine run (e.g. qwen + gpt). */
    const st0 = await fetchJSON("/api/agents/state");
    const rid = (st0 && st0.run_id) || "";
    const runQ = rid ? `&run=${encodeURIComponent(rid)}` : "";
    let after = 0;
    for (let page = 0; page < 10; page++) {
      const j = await fetchJSON(
        `/api/agent-events?after=${after}&limit=5000${runQ}`);
      if (!j || !j.events || !j.events.length) break;
      for (const e of j.events) applyEvent(e, true);
      after = state.lastEventId;
      if (j.events.length < 5000) break;
    }
    await refreshState();
    emit();
  }

  async function refreshState() {
    const s = await fetchJSON("/api/agents/state");
    if (!s) return;
    state.gatewayOnline = !!s.gateway_online;
    state.engineOnline = !!s.engine_online;
    state.heartbeatAgeS = s.heartbeat_age_s ?? null;
    state.updatedAt = s.updated_at || null;
    if (s.run_id) state.runId = s.run_id;
    /* server-authoritative liveness for known agents */
    if (s.agents) {
      for (const id of Object.keys(s.agents)) {
        const srv = s.agents[id];
        const a = record(id);
        if (srv.online !== undefined) {
          const was = a.online;
          a.online = !!srv.online;
          a.ageS = srv.age_s ?? null;
          if (was && !a.online && a.viewState !== "offline") {
            setView(a, "offline", "stopped");
          }
        }
      }
    }
    if (s.pending) {
      for (const a of state.agents.values()) a.pending = !!s.pending[a.id];
    }
    /* new engine run (run_id changed) → rebuild the spider set from that
       run's events; old runs never linger as ghost spiders */
    if (s.run_id && state.runId && s.run_id !== state.runId) {
      state.agents.clear();
      state.order.length = 0;
      state.lastEventId = 0;
      state.runId = s.run_id;
      const j = await fetchJSON(
        `/api/agent-events?after=0&limit=5000&run=${encodeURIComponent(s.run_id)}`);
      if (j && j.events) for (const e of j.events) applyEvent(e, true);
    }
  }

  async function catchUp() {
    /* polling safety net: even if SSE dies silently, progress continues */
    const j = await fetchJSON(
      `/api/agent-events?after=${state.lastEventId}&limit=500`);
    if (j && j.events && j.events.length) {
      for (const e of j.events) applyEvent(e, true);
      emit();
    }
  }

  function openSSE() {
    if (typeof EventSource === "undefined") return;
    try { if (es) es.close(); } catch (e) { /* ignore */ }
    const url = `/api/agent-events/stream?after=${state.lastEventId}&poll=1000`;
    try {
      es = new EventSource(url);
    } catch (e) {
      state.connected = false;
      return;
    }
    es.addEventListener("open", () => {
      state.connected = true;
      backoffMs = 1000;
      emit();
    });
    es.addEventListener("agent-event", (ev) => {
      try {
        const e = JSON.parse(ev.data);
        applyEvent(e, false);
      } catch (err) { console.error("bad agent-event", err); }
    });
    es.addEventListener("error", () => {
      /* EventSource auto-reconnects with the same URL; dedupe by
         event_id keeps replays harmless (spec §19 reconnect rule).
         If it stays down, the catch-up poll keeps state fresh. */
      state.connected = false;
      emit();
    });
  }

  function connect() {
    if (state._running) return;
    state._running = true;
    bootstrap().then(() => {
      openSSE();
      pollTimer = setInterval(catchUp, 8000);
      stateTimer = setInterval(() => { refreshState().then(emit); }, 15000);
    });
  }

  function disconnect() {
    state._running = false;
    try { if (es) es.close(); } catch (e) { /* ignore */ }
    es = null;
    clearInterval(pollTimer);
    clearInterval(stateTimer);
    state.connected = false;
    emit();
  }

  /* --------------------------------------------------------------- public */
  return {
    state,
    PALETTE_ORDER,
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    connect,
    disconnect,
    refreshState,
    get(id) { return state.agents.get(id); },
    list() {
      return state.order
        .map((id) => state.agents.get(id))
        .filter(Boolean);
    },
    viewOf,
    /* test/debug helper: apply one event through the real path */
    _apply: applyEvent,
  };
})();
