/* ============================================================================
   CRIMSON spider-layer v2 — world-space overlay + purposeful choreography.

   What changed vs v1 (user feedback):
     1. WORLD SPACE.  Spiders live in DOCUMENT coordinates.  The overlay canvas
        is fixed, but everything is drawn with the scroll offset subtracted, so
        a spider that is working on the chart STAYS on the chart: scroll down and
        it scrolls away with the page (you simply stop seeing it), scroll back
        and it is still there.  Nothing is clamped to the viewport any more.
     2. REAL PLACES.  Every action resolves to a real DOM element (chart, order
        book, ticket, fills table row, risk meter, decision rows…).  Per-page
        profiles pick *which* element each action means on *that* dashboard.
     3. MEANINGFUL MOTION.  Each action has its own gait with a purpose:
          observe → crawl (web-crawler route over the page's regions, scanning each)
          think   → orbit  (circling the data it is reasoning about)
          risk    → patrol (pacing the meters, back and forth)
          buy/sell→ strike (stalk from the side, dash, slam on the ticket)
          fill    → rows   (walks down the fills / rows, pulse on the first)
          error   → jitter (agitated zig-zag on the failing thing)
        Movement is stop-and-go like a jumping spider: fast bursts + short
        pauses, and it never stops moving while an agent is active.
     4. Faster (≈11 body-lengths/s), bigger (desktop ~3× v1, phone ~1.4×).

   Hard rules kept: observation only (never navigates; Camera auto-scroll is ON by default
   and only SCROLLS), pointer-events:none, never fabricates activity —
   Demo is scripted, labelled DEMO and writes nothing to the Agents store.
   ========================================================================== */
"use strict";

(() => {
  /* ------------------------------------------------------------ settings */
  const CFG = {
    speed: 11.5,         // body-lengths per second at pace 1 (v1: 4.2)
    slotGapS: 1.15,      // lane spacing between agents sharing a place (× body)
    minPairS: 1.6,       // min separation between two spiders (× body)
    followIdleMs: 1800,  // user input suspends Follow this long
    queueMax: 24,
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
  const scroll = () => ({ x: window.pageXOffset || 0, y: window.pageYOffset || 0 });

  /* target_key prefix → owning page (spec §8 cross-page map) */
  const KEY_PAGE = {
    "bots.agent-card": "bots", "llm.streaming": "bots", "llm.tokens": "bots",
    "market.candles": "markets", "risk-meter": "risk",
    "orders.ticket": "orders", "orders.fills": "orders",
    "decisions.decision-row": "decisions", "portfolio.equity": "portfolio",
  };
  const VIEW_TO_RIG = {
    observe: "observe", think: "think", risk: "risk", buy: "buy",
    sell: "sell", fill: "fill", error: "error", offline: "idle",
  };

  /* ------------------------------------------------------------ DOM utils */
  function currentPage() {
    const raw = (location.hash || "#/overview").replace(/^#\/?/, "");
    const qi = raw.indexOf("?");
    const clean = (qi >= 0 ? raw.slice(0, qi) : raw).replace(/\/+$/, "");
    return clean.split("/")[0] || "overview";
  }
  const keyBase = (k) => { const i = String(k).indexOf(":"); return i < 0 ? String(k) : String(k).slice(0, i); };
  const agentOfKey = (k) => { const p = String(k).split(":"); return p.length > 1 ? p[1] : null; };

  function sized(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 8 && r.height > 8 && !el.closest("#spider-controls");
  }
  const viewRoot = () => document.getElementById("view") || document.body;
  function all(css) {
    try { return Array.from(viewRoot().querySelectorAll(css)).filter(sized); }
    catch (e) { return []; }
  }
  const first = (css) => all(css)[0] || null;
  function findExact(key) {
    try {
      const list = document.querySelectorAll(`[data-agent-anchor="${CSS.escape(key)}"]`);
      for (const el of list) if (sized(el)) return el;
    } catch (e) { /* ignore */ }
    return null;
  }
  function findPrefix(key) {
    try {
      const list = document.querySelectorAll(`[data-agent-anchor^="${CSS.escape(key)}"]`);
      for (const el of list) if (sized(el)) return el;
    } catch (e) { /* ignore */ }
    return null;
  }
  function byTitle(re) {
    for (const p of all(".panel")) {
      const h = p.querySelector(".panel-h") || p;
      if (re.test((h.textContent || "").slice(0, 90))) return p;
    }
    return null;
  }
  function rowsOf(par) {
    if (!par) return [];
    const rows = Array.from(par.querySelectorAll("tbody tr, .item, li, .row")).filter(sized);
    return rows.length ? rows : [par];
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
      x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height,
      visible: r.width > 0 && r.height > 0,
      inView: r.bottom > 8 && r.top < innerHeight - 8 && r.right > 8 && r.left < innerWidth - 8,
    };
  }

  /* kept for API/test compatibility: viewport-space target resolution */
  const Registry = {
    resolve(key) {
      if (!key) return null;
      const base = keyBase(key);
      const page = KEY_PAGE[base] || null;
      let el = findExact(key);
      if (!el && (base === "llm.streaming" || base === "llm.tokens")) {
        const aid = agentOfKey(key);
        if (aid) el = findExact("bots.agent-card:" + aid);
      }
      if (el) {
        const c = rectCenter(el);
        if (c.visible && (c.inView || page === currentPage())) {
          return { mode: "direct", key, page, el, ...c };
        }
      }
      if (page) {
        const nav = navForPage(page);
        if (nav) return { mode: "dock", key, page, el: nav, ...rectCenter(nav) };
        return { mode: "dock", key, page, el: null, x: 0, y: 0 };
      }
      return null;
    },
    currentPage,
  };

  /* --------------------------------------------------------- place specs
     A "place" is a string spec resolved lazily to a REAL element each frame
     (so re-renders / layout shifts never break a walk):
       key:<anchor>   data-agent-anchor prefix      css:<selector>
       title:<regex>  panel whose header matches    chart | kpis
       table:<n|last> n-th table                    panel:<n>
       rows:<k>:<spec> k-th row inside another place                      */
  const PCache = new Map();
  function resolveEl(spec) {
    const now = performance.now();
    const c = PCache.get(spec);
    if (c && c.el && sized(c.el) && now - c.t < 350) return c.el;
    const el = lookup(spec);
    PCache.set(spec, { el, t: now });
    return el;
  }
  function lookup(spec) {
    const i = spec.indexOf(":");
    const k = i < 0 ? spec : spec.slice(0, i);
    const arg = i < 0 ? "" : spec.slice(i + 1);
    switch (k) {
      case "key": return findPrefix(arg);
      case "css": return first(arg);
      case "title": try { return byTitle(new RegExp(arg, "i")); } catch (e) { return null; }
      case "chart": {
        const c = all("canvas").filter((e) => e.getBoundingClientRect().width > 180)[0];
        return c ? (c.closest(".panel-b") || c.parentElement || c) : first(".spark-wrap");
      }
      case "kpis": { const kp = first(".panel.kpi"); return kp ? (kp.parentElement || kp) : null; }
      case "table": {
        const t = all(".tbl-wrap, table");
        if (!t.length) return null;
        const n = arg === "last" ? t.length - 1 : (+arg || 0);
        return t[clamp(n, 0, t.length - 1)];
      }
      case "panel": {
        const p = all(".panel:not(.kpi)");
        return p.length ? p[Math.min(+arg || 0, p.length - 1)] : null;
      }
      case "rows": {
        const j = arg.indexOf(":");
        const n = +arg.slice(0, j) || 0;
        const rows = rowsOf(resolveEl(arg.slice(j + 1)));
        return rows[Math.min(n, rows.length - 1)] || null;
      }
      default: return null;
    }
  }
  function docRect(el) {
    const r = el.getBoundingClientRect(), s = scroll();
    return { x: r.left + s.x, y: r.top + s.y, w: r.width, h: r.height };
  }

  /* ------------------------------------------------ per-dashboard profiles
     WHICH real place each action means on each page, and HOW the spider moves
     there (style) + how hectic that dashboard feels (pace).               */
  const DEF = {
    observe: ["kpis", "chart", "table:0", "panel:1", "panel:2"],
    think:   ["chart", "panel:0", "kpis"],
    risk:    ["key:risk-meter", "css:.bar", "kpis", "panel:0"],
    buy:     ["key:orders.ticket", "css:form", "table:0", "panel:0"],
    sell:    ["key:orders.ticket", "css:form", "table:0", "panel:0"],
    fill:    ["key:orders.fills", "table:0", "panel:2", "panel:0"],
    error:   ["css:.note.bad", "key:decisions.decision-row", "css:.tickstrip", "table:0", "panel:0"],
  };
  const PAGE = {
    overview: {
      observe: ["css:#ov-kpis", "chart", "css:#ov-decstrip", "title:decision|feed|now"],
      think: ["title:decision|feed", "css:#ov-decstrip"],
      risk: ["css:#ov-verdict", "css:#ov-kpis"],
      buy: ["title:now", "css:#ov-kpis"], sell: ["title:now", "css:#ov-kpis"],
      fill: ["title:now", "title:top|rank"],
      error: ["css:#ov-decstrip", "css:#ov-verdict"],
      style: { think: "scan", fill: "scan" }, pace: 1,
    },
    terminal: {
      observe: ["key:market.candles", "css:#term-legend", "title:recent trades", "title:order book"],
      think: ["title:order book|depth", "key:market.candles"],
      risk: ["css:#term-risk", "title:order book"],
      buy: ["key:orders.ticket"], sell: ["key:orders.ticket"],
      fill: ["title:recent trades", "table:last", "title:depth"],
      error: ["css:#term-risk", "title:order book", "key:orders.ticket"],
      style: { observe: "trace", think: "orbit", fill: "rows" }, pace: 1.18,
    },
    markets: {
      observe: ["key:market.candles", "kpis", "title:tape|trades|session"],
      think: ["key:market.candles", "title:session|timeline"],
      fill: ["title:tape|trades", "table:0"],
      style: { observe: "trace", think: "orbit" }, pace: 1.1,
    },
    orders: {
      observe: ["table:0", "css:.timeline", "key:orders.fills"],
      think: ["css:.timeline", "table:0"],
      buy: ["key:orders.ticket", "table:0"], sell: ["key:orders.ticket", "table:0"],
      fill: ["key:orders.fills", "table:last", "table:0"],
      style: { observe: "rows", think: "scan", fill: "rows" }, pace: 1.05,
    },
    decisions: {
      observe: ["table:0", "key:decisions.decision-row"],
      think: ["table:0", "key:decisions.decision-row"],
      error: ["key:decisions.decision-row", "table:0"],
      fill: ["table:0"],
      style: { observe: "rows", think: "rows", fill: "rows", error: "jitter" }, pace: 0.95,
    },
    bots: {
      observe: ["key:bots.agent-card", "table:0", "panel:0"],
      think: ["key:bots.agent-card", "panel:1"],
      style: { observe: "rows", think: "orbit" }, pace: 1,
    },
    portfolio: {
      observe: ["kpis", "key:portfolio.equity", "chart"],
      think: ["chart", "key:portfolio.equity"],
      fill: ["key:portfolio.equity", "table:0"],
      style: { observe: "trace", think: "orbit", fill: "rows" }, pace: 1,
    },
    risk: {
      observe: ["key:risk-meter", "css:.item", "panel:0"],
      think: ["key:risk-meter", "panel:0"],
      risk: ["key:risk-meter", "css:.bar"],
      error: ["key:risk-meter", "css:#btn-halt"],
      style: { observe: "patrol", think: "patrol", risk: "patrol" }, pace: 0.85,
    },
    analytics: { style: { observe: "trace", think: "scan" }, pace: 1 },
    news: {
      observe: ["css:.list", "panel:0"], think: ["css:.list"],
      style: { observe: "rows", think: "rows", fill: "rows" }, pace: 1,
    },
    leaderboard: { style: { observe: "rows", think: "scan" }, pace: 1 },
    alerts: {
      observe: ["css:.list", "table:0"], error: ["css:.list", "css:.note.bad"],
      style: { observe: "rows", error: "jitter" }, pace: 1,
    },
    health: {
      observe: ["css:.tickstrip", "panel:0", "panel:1"],
      think: ["css:.tickstrip", "panel:1"],
      style: { observe: "trace", think: "scan" }, pace: 0.9,
    },
    simulator: {
      observe: ["css:#sim-start", "panel:0", "panel:1"],
      think: ["panel:0"],
      style: { observe: "scan", think: "orbit" }, pace: 1,
    },
  };
  /* nothing profiled exists on this page (empty/edge page) → still crawl real regions */
  const FALLBACK = ["panel:0", "kpis", "chart", "table:0", "panel:1", "css:.list", "css:.item"];
  const STYLE_DEF = {
    observe: "crawl", think: "orbit", risk: "patrol", buy: "strike",
    sell: "strike", fill: "rows", error: "jitter",
  };

  function specsFor(page, view) {
    const p = PAGE[page];
    return (p && p[view]) || DEF[view] || DEF.observe;
  }
  const styleFor = (page, view) =>
    ((PAGE[page] || {}).style || {})[view] || STYLE_DEF[view] || "crawl";
  const paceFor = (page) => (PAGE[page] || {}).pace || 1;

  /* ------------------------------------------------------ gait generators
     Each returns { wps, mode }.  A waypoint is relative to a REAL element:
     {spec, fx, fy, ox, oy (body-lengths), dwell (s), sp (speed×), strike}    */
  function ellipse(spec) {
    const el = resolveEl(spec);
    if (!el) return { rx: 0.45, ry: 0.45 };
    const r = docRect(el);
    return { rx: Math.min(0.46, 210 / Math.max(r.w, 1)), ry: Math.min(0.46, 120 / Math.max(r.h, 1)) };
  }
  const G = {
    scan(spec, par, view, n = 5) {
      const wps = [];
      for (let k = 0; k < n; k++) {
        const t = k / (n - 1);
        wps.push({ spec, fx: 0.08 + 0.84 * (par % 2 ? 1 - t : t), fy: k % 2 ? 0.74 : 0.26, dwell: 0.1, sp: 1 });
      }
      return { wps, mode: "pingpong" };
    },
    trace(spec, par, view, n = 9) {          // follows a price-line-like path
      const wps = [];
      for (let k = 0; k < n; k++) {
        const t = k / (n - 1);
        wps.push({ spec, fx: 0.04 + 0.92 * (par % 2 ? 1 - t : t), fy: 0.5 + 0.3 * Math.sin(k * 1.15 + par), dwell: 0.03, sp: 0.8 });
      }
      return { wps, mode: "pingpong" };
    },
    orbit(spec, par, view, n = 10) {
      const { rx, ry } = ellipse(spec);
      const dir = par % 2 ? 1 : -1, a0 = par * Math.PI;
      const wps = [];
      for (let k = 0; k < n; k++) {
        const a = a0 + dir * (k / n) * Math.PI * 2;
        wps.push({ spec, fx: 0.5 + rx * Math.cos(a), fy: 0.5 + ry * Math.sin(a), dwell: 0, sp: 0.85 });
      }
      return { wps, mode: "cycle" };
    },
    patrol(spec, par) {
      const xs = par % 2 ? [0.93, 0.5, 0.07, 0.5] : [0.07, 0.5, 0.93, 0.5];
      return { wps: xs.map((fx, k) => ({ spec, fx, fy: k % 2 ? 0.28 : 0.62, dwell: 0.16, sp: 1.05 })), mode: "cycle" };
    },
    strike(spec, par, view) {
      const side = view === "sell" ? 1 : -1;      // buy from the left, sell from the right
      return {
        wps: [
          { spec, fx: side > 0 ? 1 : 0, fy: 0.5, ox: side * 2.6, dwell: 0.05, sp: 1.7 },
          { spec, fx: 0.5, fy: 0.5, dwell: 0.8, sp: 2.0, strike: true },
          { spec, fx: 0.5, fy: 0, oy: -1.8, dwell: 0.12, sp: 1.3 },
        ],
        mode: "cycle",
      };
    },
    rows(spec, par, view, n = 6) {
      const wps = [];
      for (let k = 0; k < n; k++) {
        wps.push({ spec: `rows:${k}:${spec}`, fx: 0.14 + (k % 2) * 0.1, fy: 0.5, dwell: k === 0 && view === "fill" ? 0.5 : 0.16, sp: 1.15, strike: k === 0 && view === "fill" });
      }
      return { wps, mode: "pingpong" };
    },
    jitter(spec, par) {
      const o = [[0.2, 0.2], [-0.22, 0.05], [0.1, -0.28], [-0.18, -0.12], [0.26, -0.05], [-0.04, 0.3]];
      return {
        wps: o.map(([dx, dy], k) => ({ spec, fx: 0.5 + dx * (par % 2 ? -1 : 1), fy: 0.5 + dy, dwell: 0.02, sp: 1.6, strike: k === 0 })),
        mode: "cycle",
      };
    },
  };

  function buildPlan(view, page, rec, exactKey) {
    const par = rec.slotIdx || 0;
    let specs = specsFor(page, view);
    let primary = null;
    if (exactKey && findExact(exactKey)) primary = "key:" + exactKey;
    let live = specs.filter((s) => resolveEl(s));
    if (!live.length) live = FALLBACK.filter((s) => resolveEl(s));
    if (!primary) primary = live[0] || null;
    if (!primary) return null;
    const style = styleFor(page, view);
    let out;
    if (style === "crawl") {
      /* web-crawler route: visit up to 4 distinct regions, scan each; agents
         start on different regions and walk the route in opposite order */
      let route = live.length ? live.slice(0, 4) : [primary];
      if (par % 2) route = route.slice().reverse();
      const r0 = (par * 2) % route.length;
      route = route.slice(r0).concat(route.slice(0, r0));
      const wps = [];
      for (const sp of route) wps.push(...G.scan(sp, par, view, 4).wps);
      out = { wps, mode: "cycle" };
    } else if (G[style]) {
      out = G[style](primary, par, view);
    } else {
      out = G.scan(primary, par, view);
    }
    return { ...out, primary, style, i: 0, dir: 1, wait: 0, fails: 0 };
  }

  /* ---------------------------------------------------------------- layer */
  const Layer = {
    canvas: null, ctx: null,
    rigs: new Map(),
    paused: false, follow: true, followSuspendedUntil: 0,
    cam: { lead: null, holdUntil: 0, moving: false },
    dpr: 1, lastTs: 0, started: false,
    lastFollowAt: 0,
  };

  const isMobile = () => innerWidth < 720;
  function spiderSize() {
    return isMobile()
      ? clamp(Math.round(innerWidth * 0.08), 28, 34)                 // v1 ≈ 22
      : clamp(Math.round(Math.min(innerWidth, innerHeight) * 0.06), 46, 66); // v1 ≤ 30
  }
  /* home is a DOCUMENT point at the top of the page (title row, right side) */
  function homeOf(index) {
    const m = isMobile();
    const s = spiderSize();
    return {
      x: innerWidth - (m ? 44 : 120) - index * (s * 2.4),
      y: (m ? 108 : 120) + (index % 2) * s * 0.9,
    };
  }

  function ensureRig(a) {
    let rec = Layer.rigs.get(a.id);
    if (rec) return rec;
    const palette = (window.PALETTES || {})[a.paletteName] || window.PALETTES.crimson;
    const idx = Layer.rigs.size;
    const home = homeOf(idx);
    const rig = new window.SpiderRig({
      id: a.id, tag: a.tag, palette, size: spiderSize(),
      x: home.x, y: home.y, showLabel: true, showTrail: true, trailLife: 2.4,
    });
    rig.setState("idle", "offline");
    rec = {
      rig, home, queue: [], wantKey: null, wantPt: null, dockPage: null,
      slotIdx: idx, stateApplied: "", plan: null, planSig: "", retryAt: 0,
      boost: 0, lane: { x: 0, y: 0 }, desired: null,
    };
    Layer.rigs.set(a.id, rec);
    return rec;
  }

  /* ------------------------------------------------------------ demo mode
     Scripted + clearly labelled.  Never touches the Agents store.  Now it
     drives the SAME page-aware choreography as live events, on every page. */
  const Demo = { on: false, timers: new Map() };
  const DEMO_STEPS = [
    { view: "observe", note: "demo · reading market", hold: 3.4 },
    { view: "think", note: "demo · thinking…", hold: 3.2 },
    { view: "risk", note: "demo · risk check", hold: 2.6 },
    { view: "buy", note: "demo · BUY signal", hold: 2.6 },
    { view: "fill", note: "demo · filled", hold: 2.6 },
    { view: "observe", note: "demo · crawling page", hold: 3.2 },
    { view: "think", note: "demo · re-evaluating", hold: 2.8 },
    { view: "sell", note: "demo · SELL signal", hold: 2.6 },
    { view: "fill", note: "demo · filled", hold: 2.4 },
    { view: "error", note: "demo · rejected", hold: 2.4 },
  ];
  function demoStepFor(id, now) {
    let st = Demo.timers.get(id);
    if (!st) {
      const rr = Layer.rigs.get(id);
      st = { i: ((rr ? rr.slotIdx : hash(id)) % 2) * 5, t: now };   // two agents → different phases
      Demo.timers.set(id, st);
    }
    let step = DEMO_STEPS[st.i % DEMO_STEPS.length];
    if (now - st.t >= step.hold * 1000) {
      st.i = (st.i + 1) % DEMO_STEPS.length;
      st.t = now;
      step = DEMO_STEPS[st.i];
    }
    return step;
  }
  function setDemo(on) {
    Demo.on = on;
    Demo.timers.clear();
    const el = document.getElementById("spider-controls");
    const btn = document.getElementById("sp-demo");
    const count = document.getElementById("sp-count");
    if (el) el.classList.toggle("is-demo", on);
    if (count) {
      if (on) count.textContent = "DEMO — scripted, not live events";
      else {
        const list = Agents.list();
        const online = list.filter((a) => Agents.viewOf(a) !== "offline").length;
        count.textContent = list.length ? `${online}/${list.length} agent${list.length > 1 ? "s" : ""}` : "no agents";
      }
    }
    if (btn) {
      btn.setAttribute("aria-pressed", String(on));
      btn.textContent = on ? "Stop demo" : "Demo";
    }
    for (const rec of Layer.rigs.values()) { rec.stateApplied = ""; rec.planSig = ""; }
  }

  function slotOffset(agentId, key) {
    const ids = [];
    for (const [id, rec] of Layer.rigs) if (rec.wantKey === key) ids.push(id);
    ids.sort();
    const i = ids.indexOf(agentId);
    if (i < 0 || ids.length === 1) return { dx: 0, dy: 0 };
    const mid = (ids.length - 1) / 2;
    const gap = Math.max(46, spiderSize() * CFG.slotGapS);
    return { dx: (i - mid) * gap, dy: (i - mid) * gap * 0.55 };
  }

  /* ---------------------------------------------------------- per-frame AI */
  function wpPoint(wp, rec) {
    if (wp.spec === "home") return { x: rec.home.x, y: rec.home.y };
    const el = resolveEl(wp.spec);
    if (!el) return null;
    const r = docRect(el), S = rec.rig.s;
    return { x: r.x + r.w * wp.fx + (wp.ox || 0) * S, y: r.y + r.h * wp.fy + (wp.oy || 0) * S };
  }
  function advance(plan) {
    const n = plan.wps.length;
    if (n < 2) return;
    if (plan.mode === "pingpong") {
      plan.i += plan.dir;
      if (plan.i >= n) { plan.dir = -1; plan.i = n - 2; }
      else if (plan.i < 0) { plan.dir = 1; plan.i = 1; }
    } else plan.i = (plan.i + 1) % n;
  }

  function intentFor(a, rec) {
    if (Demo.on) {
      const s = demoStepFor(a.id, Date.now());
      return { view: s.view, key: null, note: s.note, demo: true };
    }
    const view = Agents.viewOf(a);
    return { view, key: a.targetKey, note: a.viewNote || "", demo: false };
  }

  function think(a, rec, dt, now) {
    const it = intentFor(a, rec);
    const page = currentPage();
    if (!rec.intent || rec.intent.view !== it.view) rec.changedAt = now;
    rec.intent = it;
    /* offline → walk home and rest */
    let sig;
    if (it.view === "offline") sig = "home";
    else {
      const exact = it.key && !it.demo && findExact(it.key) ? it.key : "";
      sig = [page, it.view, exact, rec.slotIdx].join("|");
    }
    if (sig !== rec.planSig && now >= rec.retryAt) {
      let plan = null;
      if (sig === "home") plan = { wps: [{ spec: "home", fx: 0, fy: 0, dwell: 0, sp: 0.9 }], mode: "cycle", primary: "home", style: "home", i: 0, dir: 1, wait: 0, fails: 0 };
      else plan = buildPlan(it.view, page, rec, sig.split("|")[2]);
      if (!plan) {                         // page still rendering → retry soon, wait at current spot
        rec.retryAt = now + 250;
        rec.plan = null;
      } else {
        rec.plan = plan;
        rec.planSig = sig;
        rec.boost = 0.7;                    // burst: react to the new action immediately
      }
    }
    rec.wantKey = rec.plan ? rec.plan.primary : null;
    rec.desired = rec.plan ? { kind: rec.plan.style === "home" ? "home" : "direct", key: rec.plan.primary } : null;
  }

  function drive(a, rec, dt, now) {
    const plan = rec.plan, rig = rec.rig, S = rig.s;
    rec.boost = Math.max(0, rec.boost - dt);
    if (!plan) return;
    if (plan.wait > 0) {                    // stop-and-go: freeze between bursts
      plan.wait -= dt;
      rig.stop();
      return;
    }
    const wp = plan.wps[plan.i];
    let pt = wpPoint(wp, rec);
    if (!pt) {
      plan.fails++;
      advance(plan);
      if (plan.fails > plan.wps.length + 1) { rec.planSig = ""; rec.plan = null; rec.retryAt = now + 250; }
      return;
    }
    plan.fails = 0;
    /* lanes for agents sharing a place + soft separation between spiders */
    if (wp.spec !== "home") {
      const off = slotOffset(a.id, rec.wantKey);
      pt.x += off.dx; pt.y += off.dy;
    }
    const minD = CFG.minPairS * S;
    for (const [id, o] of Layer.rigs) {
      if (o === rec || o.slotIdx > rec.slotIdx) continue;     // earlier agent holds the lane
      const dx = pt.x - o.rig.pos.x, dy = pt.y - o.rig.pos.y, d = Math.hypot(dx, dy);
      if (d < minD) {
        const u = d < 0.01 ? { x: 0, y: 1 } : { x: dx / d, y: dy / d };
        pt.x = o.rig.pos.x + u.x * minD; pt.y = o.rig.pos.y + u.y * minD;
      }
    }
    if (!isFinite(pt.x) || !isFinite(pt.y)) return;
    const pace = paceFor(currentPage()) * (rec.boost > 0 ? 1.35 : 1);
    rig.moveTo(pt.x, pt.y, { speed: CFG.speed * pace * (wp.sp || 1) });
    rec.wantPt = pt;
    const dist = Math.hypot(pt.x - rig.pos.x, pt.y - rig.pos.y);
    if (dist < Math.max(0.55 * S, 9)) {
      if (wp.strike) {
        rig.strikeT = 0;
        const col = rig.state === "sell" ? [255, 94, 120] : rig.base;
        rig.pulse(rig.pos.x, rig.pos.y, col, 2.0);
        rig.burst(col, 6);
      }
      plan.wait = (wp.dwell || 0) * (0.85 + Math.random() * 0.3);
      advance(plan);
    }
  }

  function applyRigState(a, rec) {
    const it = rec.intent || { view: "offline", note: "" };
    const rigState = VIEW_TO_RIG[it.view] || "observe";
    let note = it.note || "";
    if (!it.demo && it.key && KEY_PAGE[keyBase(it.key)] && KEY_PAGE[keyBase(it.key)] !== currentPage() && it.view !== "offline") {
      note = (note ? note + " " : "") + "→ " + KEY_PAGE[keyBase(it.key)];
    }
    const sig = rigState + "|" + note;
    if (sig !== rec.stateApplied) {
      rec.rig.setState(rigState, note);
      rec.stateApplied = sig;
    }
  }

  function syncAgents(dt, now) {
    const list = Agents.list();
    for (const a of list) {
      const rec = ensureRig(a);
      think(a, rec, dt, now);
      drive(a, rec, dt, now);
      applyRigState(a, rec);
    }
    cameraStep(list, dt, now);
  }

  /* ------------------------------------------------------------- camera
     Automatic: the page scrolls by itself so the viewer always sees the agent
     that just acted.  Lead = most recent action (held >= 3.5 s so two agents
     don't make the camera ping-pong).  Dead-zone + easing = smooth, no jitter.
     Manual wheel/touch/key pauses it briefly, then it resumes. */
  function cameraStep(list, dt, now) {
    const cam = Layer.cam;
    if (!Layer.follow || now < Layer.followSuspendedUntil) { cam.moving = false; return; }
    let lead = cam.lead && cam.lead.intent && cam.lead.intent.view !== "offline" ? cam.lead : null;
    if (!lead || now >= cam.holdUntil) {
      let best = null;
      for (const a of list) {
        const rec = Layer.rigs.get(a.id);
        if (!rec || !rec.intent || rec.intent.view === "offline") continue;
        if (!best || (rec.changedAt || 0) > (best.changedAt || 0)) best = rec;
      }
      if (best && best !== lead) { lead = best; cam.holdUntil = now + 3500; }
      else if (best && !cam.holdUntil) cam.holdUntil = now + 3500;
    }
    cam.lead = lead;
    if (!lead) { cam.moving = false; return; }
    const H = innerHeight, sy = scroll().y;
    const maxY = Math.max(0, document.documentElement.scrollHeight - H);
    const want = clamp(lead.rig.pos.y - H * 0.5 + 30, 0, maxY);   // +30: sticky top bar
    const off = Math.abs(lead.rig.pos.y - (sy + H * 0.5));
    if (off > H * 0.2) cam.moving = true;
    else if (off < H * 0.06) cam.moving = false;
    if (!cam.moving) return;
    let step = (want - sy) * (1 - Math.exp(-4.2 * dt));
    step = clamp(step, -2400 * dt, 2400 * dt);
    if (Math.abs(step) < 0.3) return;
    window.scrollTo({ top: sy + step, left: scroll().x, behavior: "instant" });
  }

  /* ----------------------------------------------------------------- frame */
  function frame(ts) {
    requestAnimationFrame(frame);
    const now = Date.now();
    let dt = (ts - Layer.lastTs) / 1000;
    Layer.lastTs = ts;
    if (!isFinite(dt) || dt < 0) dt = 0;
    dt = Math.min(dt, 0.05);
    const ctx = Layer.ctx;
    if (!ctx) return;
    const w = innerWidth, h = innerHeight;

    if (!Layer.paused) {
      try {
        syncAgents(dt, now);
        for (const rec of Layer.rigs.values()) rec.rig.update(dt);
      } catch (e) { console.error("spider-layer update failed", e); }
    }
    /* clear in screen space, then draw in WORLD space (scroll subtracted) */
    const d = Layer.dpr;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const sc = scroll();
    ctx.setTransform(d, 0, 0, d, -sc.x * d, -sc.y * d);
    for (const rec of Layer.rigs.values()) {
      const p = rec.rig.pos, m = rec.rig.s * 6;
      if (p.x < sc.x - m || p.x > sc.x + w + m || p.y < sc.y - m || p.y > sc.y + h + m) continue;   // off-screen: not drawn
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
    const size = spiderSize();
    for (const rec of Layer.rigs.values()) {
      const atHome = !rec.rig.isMoving &&
        Math.hypot(rec.rig.position.x - rec.home.x, rec.rig.position.y - rec.home.y) < 8;
      rec.home = homeOf(rec.slotIdx);
      if (rec.rig.s !== size) rec.rig.setSize(size);
      if (atHome) rec.rig.teleport(rec.home.x, rec.home.y);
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
    followBtn.title = "Camera follows the active spider (auto-scroll). ON by default — the screen scrolls by itself to show each action. Scrolling yourself pauses it for a moment.";

    pauseBtn.addEventListener("click", () => {
      Layer.paused = !Layer.paused;
      pauseBtn.setAttribute("aria-pressed", String(Layer.paused));
      pauseBtn.textContent = Layer.paused ? "Resume" : "Pause";
      el.classList.toggle("is-paused", Layer.paused);
    });
    followBtn.setAttribute("aria-pressed", "true");
    el.classList.add("is-follow");
    followBtn.addEventListener("click", () => {
      Layer.follow = !Layer.follow;
      followBtn.setAttribute("aria-pressed", String(Layer.follow));
      el.classList.toggle("is-follow", Layer.follow);
      Layer.followSuspendedUntil = 0;
      Layer.lastFollowAt = 0;
    });
    const demoBtn = document.getElementById("sp-demo");
    if (demoBtn) {
      demoBtn.addEventListener("click", () => {
        if (!Demo.on && !Agents.list().length) return;
        setDemo(!Demo.on);
      });
    }
    const suspend = () => {
      if (Layer.follow) Layer.followSuspendedUntil = Date.now() + CFG.followIdleMs;
    };
    for (const ev of ["wheel", "touchstart", "keydown", "pointerdown"]) {
      window.addEventListener(ev, suspend, { passive: true });
    }
    Agents.on((st) => {
      const list = Agents.list();
      const online = list.filter((a) => Agents.viewOf(a) !== "offline").length;
      if (!Demo.on) {
        count.textContent = list.length ? `${online}/${list.length} agent${list.length > 1 ? "s" : ""}` : "no agents";
      }
      dot.classList.toggle("on", !!st.gatewayOnline);
      dot.classList.toggle("flow", !!st.engineOnline);
      el.classList.toggle("hide", false);
      el.title = st.gatewayOnline
        ? "Engine online — spiders mirror real backend events"
        : "Engine offline — spiders idle (no fabricated activity)";
      const db = document.getElementById("sp-demo");
      if (db) {
        db.disabled = !list.length && !Demo.on;
        db.title = list.length
          ? "Scripted visual demo of spider movement — clearly labelled DEMO, writes no events, engine state unchanged"
          : "No agents in the event journal yet — nothing to animate";
      }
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
    buildControls();
    Agents.connect();
    Layer.lastTs = performance.now();
    requestAnimationFrame(frame);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.SpiderLayer = Layer;
  window.SpiderRegistry = Registry;
  Layer._slotOffset = slotOffset;
  Layer._setDemo = setDemo;
  Layer.demo = Demo;
  Layer.PAGE = PAGE;
})();
