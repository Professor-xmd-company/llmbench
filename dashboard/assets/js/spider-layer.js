/* ============================================================================
   CRIMSON spider-layer — global overlay, target registry, movement engine
   and collision coordinator (Global Spider Orchestration Architecture).

   Components (spec §6–§8, §13–§15):
     TargetRegistry  resolve(target_key) → viewport point, mode direct|dock|none
     overlay         fixed transparent canvas + control cluster (§14/§18)
     movement        event-driven walking, per-agent slots, follow mode (§15)
     collision       pairwise target separation, shared-destination slots (§16)

   Hard rules (§14/§17): observation only — never navigates (Follow Agent
   default OFF), never blocks input (pointer-events:none), never teleports,
   never fabricates activity (Agents store is the only event source).
   ========================================================================== */
"use strict";

(() => {
  /* ------------------------------------------------------------ settings */
  const CFG = {
    speed: 4.2,          // body-sizes per second (rig units)
    slotGap: 34,         // px between agents sharing one destination
    minPair: 40,         // px min separation between any two spiders
    retargetPx: 16,      // re-walk if desired target drifted this much
    queueMax: 24,        // follow-mode target history per agent
    followIdleMs: 2200,  // user input suspends Follow this long (§15)
    homePadX: 96,
    homePadY: 120,
  };

  /* target_key prefix → owning page (spec §8 cross-page map) */
  const KEY_PAGE = {
    "bots.agent-card": "bots",
    "llm.streaming": "bots",
    "llm.tokens": "bots",
    "market.candles": "markets",
    "risk-meter": "risk",
    "orders.ticket": "orders",
    "orders.fills": "orders",
    "decisions.decision-row": "decisions",
    "portfolio.equity": "portfolio",
  };

  /* derived view-state → rig state (spec §16/§17) */
  const VIEW_TO_RIG = {
    observe: "observe", think: "think", risk: "risk",
    buy: "buy", sell: "sell", fill: "fill",
    error: "error", offline: "idle",
  };

  /* ------------------------------------------------------------- registry */
  function currentPage() {
    const raw = (location.hash || "#/overview").replace(/^#\/?/, "");
    const qi = raw.indexOf("?");
    const clean = (qi >= 0 ? raw.slice(0, qi) : raw).replace(/\/+$/, "");
    return clean.split("/")[0] || "overview";
  }

  function keyBase(key) {
    const i = String(key).indexOf(":");
    return i < 0 ? String(key) : String(key).slice(0, i);
  }

  function agentOfKey(key) {
    /* "llm.streaming:mock_bot:1:1" → "mock_bot" (identity from backend) */
    const parts = String(key).split(":");
    return parts.length > 1 ? parts[1] : null;
  }

  function findExact(key) {
    try {
      return document.querySelector(
        `[data-agent-anchor="${CSS.escape(key)}"]`);
    } catch (e) { return null; }
  }

  function navForPage(page) {
    const sel = `a[href="#/${page}"]`;
    const side = document.querySelector(".nav " + sel);
    if (side && side.offsetParent !== null) return side;
    const bottom = document.querySelector("#bottom-in " + sel);
    if (bottom && bottom.offsetParent !== null) return bottom;
    return null;
  }

  function rectCenter(el) {
    const r = el.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: r.width,
      h: r.height,
      visible: r.width > 0 && r.height > 0,
      inView: r.bottom > 8 && r.top < innerHeight - 8 &&
              r.right > 8 && r.left < innerWidth - 8,
    };
  }

  const Registry = {
    /* → {x, y, mode: "direct"|"dock", key, page, el} | null (no movement) */
    resolve(key) {
      if (!key) return null;
      const base = keyBase(key);
      const page = KEY_PAGE[base] || null;

      let el = findExact(key);
      /* pattern fallbacks: llm.* rides on the agent card (§8) */
      if (!el && (base === "llm.streaming" || base === "llm.tokens")) {
        const aid = agentOfKey(key);
        if (aid) el = findExact("bots.agent-card:" + aid);
      }

      if (el) {
        const c = rectCenter(el);
        if (c.visible) {
          if (c.inView || page === currentPage()) {
            /* same page: walk (clamped into the viewport by movement) */
            return { mode: "direct", key, page, el, ...c };
          }
        }
      }

      /* cross-page or unresolvable right now → dock at the page's nav
         entry with a visible indicator — NEVER navigates (spec §14) */
      if (page) {
        const nav = navForPage(page);
        if (nav) {
          const c = rectCenter(nav);
          return { mode: "dock", key, page, el: nav, ...c };
        }
        /* nav hidden (very small viewports) → home dock with indicator */
        return { mode: "dock", key, page, el: null, x: 0, y: 0 };
      }
      return null;
    },
    currentPage,
  };

  /* ---------------------------------------------------------------- layer */
  const Layer = {
    canvas: null, ctx: null,
    rigs: new Map(),          // agent id -> {rig, slot, queue, wantKey, wantPt, lastHome}
    paused: false,
    follow: false,            // spec §15: default OFF
    followSuspendedUntil: 0,
    dpr: 1,
    lastTs: 0,
    started: false,
    ctlHiddenBeforeData: true,
  };

  function homeOf(index) {
    const mobile = innerWidth < 720;
    const x = mobile ? 46 + index * 44
                     : (parseFloat(getComputedStyle(document.documentElement)
                         .getPropertyValue("--nav-w")) || 236) + CFG.homePadX
                       + index * 48;
    /* diagonal stagger so two home labels never stack on top of each other */
    const y = innerHeight - (mobile ? 150 : CFG.homePadY) - (index % 3) * 52;
    return { x, y };
  }

  function ensureRig(a) {
    let rec = Layer.rigs.get(a.id);
    if (rec) return rec;
    const palette = (window.PALETTES || {})[a.paletteName]
                    || window.PALETTES.crimson;
    const idx = Layer.rigs.size;
    const home = homeOf(idx);
    const size = Math.max(18, Math.min(30, Math.round(
      Math.min(innerWidth, innerHeight) * 0.055)));
    const rig = new window.SpiderRig({
      id: a.id, tag: a.tag, palette, size,
      x: home.x, y: home.y,
      showLabel: true, showTrail: true,
    });
    rig.setState("idle", "offline");
    rec = {
      rig, home, queue: [], wantKey: null, wantPt: null,
      dockPage: null, slotIdx: idx, stateApplied: "",
    };
    Layer.rigs.set(a.id, rec);
    return rec;
  }

  function desiredFor(a, rec, now) {
    /* pick the destination for this agent right now (spec §14/§15) */
    const view = Agents.viewOf(a);
    if (view === "offline") {
      /* walk home — always with real coordinates (never NaN, §19) */
      const h = rec.home || homeOf(rec.slotIdx || 0);
      return { kind: "home", key: null, x: h.x, y: h.y };
    }

    let key = a.targetKey;
    let queueMode = Layer.follow && now >= Layer.followSuspendedUntil;
    if (queueMode && rec.queue.length) {
      const q = rec.queue[0];
      key = q.key;
    } else if (queueMode === false && rec.queue.length) {
      rec.queue.length = 0;   // follow OFF → only latest target counts
    }

    const res = Registry.resolve(key);
    if (!res) return null;
    if (res.mode === "dock") {
      if (!res.el && !res.page) return null;
      let x = res.x, y = res.y;
      if (!res.el) { const h = homeOf(rec.slotIdx); x = h.x; y = h.y; }
      return { kind: "dock", key, page: res.page, x, y };
    }
    /* direct: clamp into viewport so a scrolled-away element becomes an
       edge wait instead of walking off-canvas (scroll-safe, §19) */
    const pad = rec.rig.s * 1.2;
    return {
      kind: "direct", key, page: res.page,
      x: Math.max(pad, Math.min(innerWidth - pad, res.x)),
      y: Math.max(pad + 44, Math.min(innerHeight - pad, res.y)),
    };
  }

  function slotOffset(agentId, key) {
    /* agents sharing a destination get deterministic lanes (§16: both can
       reach the same chart without overlapping) */
    const ids = [];
    for (const [id, rec] of Layer.rigs) {
      if (rec.wantKey === key) ids.push(id);
    }
    ids.sort();
    const i = ids.indexOf(agentId);
    if (i < 0 || ids.length === 1) return { dx: 0, dy: 0 };
    const mid = (ids.length - 1) / 2;
    return { dx: (i - mid) * CFG.slotGap, dy: (i - mid) * CFG.slotGap * 0.55 };
  }

  function syncAgents(dt, now) {
    const list = Agents.list();
    /* 1. resolve desired destination for every agent */
    for (const a of list) {
      const rec = ensureRig(a);
      const d = desiredFor(a, rec, now);
      rec.desired = d;
      rec.wantKey = d ? (d.key || ("home:" + a.id)) : null;
      /* follow queue: record every new real target (§15) */
      if (d && d.key && (rec.queue.length === 0 ||
          rec.queue[rec.queue.length - 1].key !== d.key)) {
        rec.queue.push({ key: d.key, page: d.page });
        if (rec.queue.length > CFG.queueMax) rec.queue.shift();
      }
      if (d && d.kind === "direct" && d.key === (rec.queue[0] || {}).key &&
          Layer.follow && now >= Layer.followSuspendedUntil) {
        /* consumed the head target once arrived */
        if (!rec.rig.isMoving) rec.queue.shift();
      }
    }

    /* 2. slots for shared destinations + pairwise separation (collision) */
    const pts = [];
    for (const a of list) {
      const rec = Layer.rigs.get(a.id);
      if (!rec || !rec.desired) continue;
      let { x, y } = rec.desired;
      if (rec.desired.kind !== "home") {
        const off = slotOffset(a.id, rec.wantKey);
        x += off.dx; y += off.dy;
      }
      pts.push({ a, rec, x, y });
    }
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const p = pts[i], q = pts[j];
        let dx = q.x - p.x, dy = q.y - p.y;
        let d = Math.hypot(dx, dy);
        const min = CFG.minPair + (p.rec.rig.s + q.rec.rig.s) * 0.25;
        if (d >= min) continue;
        if (d < 0.001) { dx = 1; dy = 0; d = 1; }
        /* earlier-seen agent holds the lane; later one yields (deterministic,
           no oscillation) */
        const push = (min - d);
        q.x += (dx / d) * push;
        q.y += (dy / d) * push;
      }
    }

    /* 3. drive rigs */
    for (const p of pts) {
      const { a, rec, x, y } = p;
      const rig = rec.rig;
      if (!isFinite(x) || !isFinite(y)) continue;   // never feed NaN to a rig
      const moved = Math.hypot(x - (rec.wantPt ? rec.wantPt.x : -1e9),
                               y - (rec.wantPt ? rec.wantPt.y : -1e9));
      const sameKey = rec.appliedKey === p.rec.wantKey;
      if (!sameKey || moved > CFG.retargetPx || (!rig.isMoving && moved > 4)) {
        rig.moveTo(x, y, {
          speed: CFG.speed * (rec.desired.kind === "home" ? 0.8 : 1),
          onArrive: () => {},
        });
        rec.wantPt = { x, y };
        rec.appliedKey = p.rec.wantKey;
      }
      /* state + note (label) */
      const view = Agents.viewOf(a);
      const rigState = VIEW_TO_RIG[view] || "observe";
      let note = a.viewNote || "";
      if (rec.desired.kind === "dock") note = `→ ${rec.desired.page}`;
      const sig = rigState + "|" + note;
      if (sig !== rec.stateApplied) {
        rig.setState(rigState, note);
        rec.stateApplied = sig;
      }
    }

    /* agents that vanished from the store (shouldn't happen) keep last pose */
  }

  function frame(ts) {
    requestAnimationFrame(frame);
    const now = Date.now();
    let dt = (ts - Layer.lastTs) / 1000;
    Layer.lastTs = ts;
    if (!isFinite(dt) || dt < 0) dt = 0;
    dt = Math.min(dt, 0.05);

    const ctx = Layer.ctx;
    if (!ctx) return;
    const w = Layer.canvas.clientWidth, h = Layer.canvas.clientHeight;

    if (!Layer.paused) {
      try {
        syncAgents(dt, now);
        for (const rec of Layer.rigs.values()) rec.rig.update(dt);
      } catch (e) {
        console.error("spider-layer update failed", e);
      }
    }
    /* always repaint (paused = frozen poses, resize-safe) */
    ctx.clearRect(0, 0, w, h);
    for (const rec of Layer.rigs.values()) {
      try { rec.rig.draw(ctx); } catch (e) { console.error(e); }
    }
  }

  function resize() {
    if (!Layer.canvas) return;
    Layer.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth, h = window.innerHeight;
    Layer.canvas.width = Math.max(1, Math.round(w * Layer.dpr));
    Layer.canvas.height = Math.max(1, Math.round(h * Layer.dpr));
    Layer.canvas.style.width = w + "px";
    Layer.canvas.style.height = h + "px";
    Layer.ctx = Layer.canvas.getContext("2d");
    Layer.ctx.setTransform(Layer.dpr, 0, 0, Layer.dpr, 0, 0);
    /* homes recompute lazily for agents still at rest */
    let i = 0;
    for (const rec of Layer.rigs.values()) {
      const atHome = !rec.rig.isMoving &&
        Math.hypot(rec.rig.position.x - rec.home.x,
                   rec.rig.position.y - rec.home.y) < 8;
      rec.home = homeOf(rec.slotIdx != null ? rec.slotIdx : i);
      if (atHome) rec.rig.teleport(rec.home.x, rec.home.y);
      i++;
    }
  }

  /* ------------------------------------------------------------ controls */
  function buildControls() {
    const el = document.getElementById("spider-controls");
    if (!el) return;
    const pauseBtn = document.getElementById("sp-pause");
    const followBtn = document.getElementById("sp-follow");
    const count = document.getElementById("sp-count");
    const dot = document.getElementById("sp-dot");

    pauseBtn.addEventListener("click", () => {
      Layer.paused = !Layer.paused;
      pauseBtn.setAttribute("aria-pressed", String(Layer.paused));
      pauseBtn.textContent = Layer.paused ? "Resume" : "Pause";
      el.classList.toggle("is-paused", Layer.paused);
    });
    followBtn.addEventListener("click", () => {
      Layer.follow = !Layer.follow;   // default OFF (spec §15)
      followBtn.setAttribute("aria-pressed", String(Layer.follow));
      el.classList.toggle("is-follow", Layer.follow);
      if (!Layer.follow) {
        for (const rec of Layer.rigs.values()) rec.queue.length = 0;
      }
    });
    /* Follow suspends while the user navigates/scrolls (spec §15) */
    const suspend = () => {
      if (Layer.follow) {
        Layer.followSuspendedUntil = Date.now() + CFG.followIdleMs;
      }
    };
    for (const ev of ["wheel", "touchstart", "keydown", "pointerdown"]) {
      window.addEventListener(ev, suspend, { passive: true });
    }

    Agents.on((st) => {
      const list = Agents.list();
      const online = list.filter((a) => Agents.viewOf(a) !== "offline").length;
      count.textContent = list.length
        ? `${online}/${list.length} agent${list.length > 1 ? "s" : ""}`
        : "no agents";
      dot.classList.toggle("on", !!st.gatewayOnline);
      dot.classList.toggle("flow", !!st.engineOnline);
      el.classList.toggle("hide", false);
      el.title = st.gatewayOnline
        ? "Engine online — spiders mirror real backend events"
        : "Engine offline — spiders idle (no fabricated activity)";
    });
  }

  /* ---------------------------------------------------------------- init */
  function init() {
    if (Layer.started) return;
    Layer.started = true;
    Layer.canvas = document.getElementById("spider-overlay");
    if (!Layer.canvas) return;
    Layer.ctx = Layer.canvas.getContext("2d");
    resize();
    window.addEventListener("resize", resize);
    /* hash changes only affect target resolution (done per frame) —
       the layer NEVER writes location itself (no navigation hijack) */
    buildControls();
    Agents.connect();
    Layer.lastTs = performance.now();
    requestAnimationFrame(frame);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.SpiderLayer = Layer;
  window.SpiderRegistry = Registry;
  /* test hook: shared-destination slot math (spec §16 no-overlap) */
  Layer._slotOffset = slotOffset;
})();
