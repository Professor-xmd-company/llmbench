/* XMD LIVE WORKSPACE — application core
   Canvas2D project environment · SSE event stream · inspector · timeline ·
   replay · mobile.  Vanilla JS, no dependencies, no framework. */
"use strict";

/* ============================================================ utilities */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtTime = (ts) => {
  const d = new Date(ts * 1000);
  return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0").slice(0, 2);
};
const fmtDur = (ms) => ms == null ? "—" : ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms";
const relTime = (ts) => {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return Math.round(s) + "s ago";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  return Math.round(s / 3600) + "h ago";
};

const C = {
  bg: "#20221E", border: "#414239", text: "#E9E4D9", text2: "#B5B0A3",
  text3: "#858477", copper: "#BD8758", amber: "#D0A05E", olive: "#898E70",
  success: "#8BA184", error: "#C47865", surface: "#272923",
  surface2: "#2D2F29", elevated: "#34362F",
};

const reducedMotion = () => document.body.classList.contains("reduced-motion");

/* ============================================================ state */
const S = {
  mode: "LIVE",              // LIVE | REPLAY | DEMO
  connected: false,
  events: [],                // all loaded events (history + live)
  byId: new Map(),
  graph: { nodes: [], edges: [] },
  nodeById: new Map(),
  adj: new Map(),
  selected: null,            // {kind, id}
  hover: null,
  search: "",
  filter: "all",
  cam: { x: 0, y: 0, z: 1 },
  camAnim: null,
  pulses: [],                // {node, t0, dur, color, w}
  particles: [],             // {pts, t, spd, color, size, born}
  evQueue: [],
  rendering: false,
  raf: 0,
  feed: [],
  commands: [],              // for terminal
  session: null,
  replay: { on: false, events: [], i: 0, timer: null, speed: 2 },
  stats: { total: 0 },
  bounds: null,
};

/* ============================================================ toasts */
function toast(msg, ms = 3200) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/* ============================================================ SSE stream */
let es = null;
function connectStream() {
  if (es) { try { es.close(); } catch (e) {} }
  es = new EventSource("/api/stream");
  const onAny = (e) => {
    try { enqueueEvent(JSON.parse(e.data)); } catch (err) {}
  };
  // named events + generic message
  ["session.started", "file.created", "file.modified", "file.deleted",
   "file.read", "file.opened", "command.executed", "process.started",
   "process.exited", "test.started", "test.passed", "test.failed",
   "data.transfer", "service.status", "task.started", "task.completed",
   "error", "component.activated", "message"].forEach((t) => {
    es.addEventListener(t, onAny);
  });
  es.onopen = () => setConnected(true);
  es.onerror = () => setConnected(false);   // EventSource auto-reconnects
}
function setConnected(ok) {
  S.connected = ok;
  const p = $("#pill-conn");
  p.className = "pill " + (ok ? "live" : "");
  p.querySelector(".lbl").textContent = ok ? "stream live" : "reconnecting…";
}

/* initial history (restores environment after restarts) */
async function loadHistory() {
  const r = await fetch("/api/events?limit=500");
  const d = await r.json();
  for (const ev of d.events || []) {
    if (!S.byId.has(ev.event_id)) {
      S.byId.set(ev.event_id, ev);
      S.events.push(ev);
    }
  }
  S.events.sort((a, b) => a.event_id - b.event_id);
  // terminal/runtime panels must show REAL history, not only live commands
  S.commands = S.events.filter((e) => e.event_type === "command.executed")
    .slice(-120);
  refreshCounters();
  renderTimeline(true);
  // classify mode from dominant session
  if (S.events.length) {
    const last = S.events[S.events.length - 1];
    if (String(last.session_id || "").startsWith("demo-")) setMode("DEMO");
    else setMode("LIVE");
  }
}

function setMode(m) {
  S.mode = m;
  $("#mode-label").textContent = m;
  $("#tl-mode").textContent = m;
  const p = $("#pill-mode");
  p.className = "pill " + (m === "LIVE" ? "live" : m === "REPLAY" ? "replay" : "demo");
  p.querySelector(".lbl").textContent = m;
}

function refreshCounters() {
  $("#pill-events").querySelector(".lbl").textContent = S.stats.total + " events";
  $("#tl-count").textContent = S.events.length + " events";
  $("#m-tl-count").textContent = S.events.length;
}

/* ============================================================ event pipeline */
function enqueueEvent(ev) {
  S.evQueue.push(ev);
  if (S.evQueue.length > 400) S.evQueue.splice(0, S.evQueue.length - 400);
  scheduleFlush();
}
let flushScheduled = false;
function scheduleFlush() {
  if (flushScheduled) return;
  flushScheduled = true;
  requestAnimationFrame(() => {
    flushScheduled = false;
    const batch = S.evQueue.splice(0, S.evQueue.length);
    for (const ev of batch) applyEvent(ev);
    refreshCounters();
    renderTimeline();
    renderMobile();
  });
}

function eventClass(t) {
  if (t.startsWith("file.")) return "file";
  if (t === "command.executed") return "cmd";
  if (t.startsWith("test.")) return "test";
  if (t.startsWith("process.")) return "proc";
  if (t === "data.transfer") return "data";
  if (t === "error" || (t === "service.status" && false)) return "err";
  return "sys";
}

function applyEvent(ev) {
  if (S.byId.has(ev.event_id)) return;   // dedupe (history + stream overlap)
  S.byId.set(ev.event_id, ev);
  S.events.push(ev);
  S.stats.total = Math.max(S.stats.total, ev.event_id || 0);

  const cls = eventClass(ev.event_type);
  const failed = ev.status === "error" || ev.status === "failed";

  /* ---- feed ---- */
  pushFeed(ev, cls, failed);

  /* ---- graph visuals ---- */
  visualize(ev, failed);

  /* ---- terminal ---- */
  if (ev.event_type === "command.executed") {
    if (!S.commands.some((c) => c.event_id === ev.event_id)) {
      S.commands.push(ev);
      if (S.commands.length > 120) S.commands.shift();
    }
    renderTerminal();
  }
}

/* map an event to real graph activity */
function visualize(ev, failed) {
  const now = performance.now();
  const color = failed ? C.error
    : ev.event_type === "test.passed" ? C.success
    : ev.event_type.startsWith("file.") ? C.copper
    : ev.event_type === "command.executed" ? C.amber
    : ev.event_type === "data.transfer" ? C.olive
    : C.amber;

  // find target node(s)
  let target = null;
  if (ev.file_path) target = S.nodeById.get("file:" + ev.file_path);
  if (!target && ev.component_id) target = S.nodeById.get("comp:" + ev.component_id);
  if (!target && ev.process_id) target = S.nodeById.get("proc:" + ev.process_id);

  if (target) {
    S.pulses.push({ node: target, t0: now, dur: failed ? 2600 : 2000,
                    color, w: failed ? 3 : 2 });
    if (!reducedMotion()) {
      // send a particle from the target's parent / related edge
      const edge = firstEdgeFor(target.id);
      if (edge) spawnParticle(edge, color, ev.event_type.startsWith("file.") && ev.event_type !== "file.read" ? 1.9 : 1.25);
      // for commands: flow from agent-runtime
      if (ev.event_type === "command.executed") {
        const e2 = edgeBetween("comp:agent-runtime", target.id) ||
                   edgeBetween("comp:agent-runtime", "comp:xmd");
        if (e2) spawnParticle(e2, C.amber, 2.2);
      }
      if (ev.event_type === "data.transfer") {
        const from = ev.payload && ev.payload.from;
        const to = ev.payload && ev.payload.to;
        const e3 = (from && to) ? edgeBetween("comp:" + from, "comp:" + to) : null;
        if (e3) spawnParticle(e3, C.olive, 1.6);
      }
    }
  }
  if (ev.event_type === "process.started" && ev.process_id) {
    addProcessNode(ev);
  }
  kick();
}

function firstEdgeFor(nodeId) {
  for (const e of S.graph.edges) {
    if (e.target === nodeId) return e;
    if (e.source === nodeId) return e;
  }
  return null;
}
function edgeBetween(a, b) {
  for (const e of S.graph.edges) {
    if ((e.source === a && e.target === b) || (e.source === b && e.target === a))
      return e;
  }
  return null;
}

function addProcessNode(ev) {
  const id = "proc:" + ev.process_id;
  if (S.nodeById.has(id)) return;
  const cmd = (ev.payload && (ev.payload.command || ev.payload.cmd)) || "process";
  const label = String(cmd).split("/").pop().split(" ").slice(0, 3).join(" ");
  const anchor = S.nodeById.get("comp:agent-runtime") ||
                 S.nodeById.get("comp:xmd") || S.graph.nodes[0];
  const n = { id, label: "pid " + ev.process_id, kind: "process",
              process: { pid: ev.process_id, command: cmd },
              x: (anchor?.x || 0) + 70 + Math.random() * 50,
              y: (anchor?.y || 0) + 60 + Math.random() * 50 };
  S.graph.nodes.push(n);
  S.nodeById.set(id, n);
  S.graph.edges.push({ source: "comp:agent-runtime", target: id, kind: "spawns" });
  reindexAdj();
  S.pulses.push({ node: n, t0: performance.now(), dur: 2200, color: C.amber, w: 2 });
}

function pushFeed(ev, cls, failed) {
  const feed = $("#feed");
  const el = document.createElement("div");
  el.className = "feed-item " + (failed ? "error" : cls === "test" ? "ok" : cls === "cmd" ? "wait" : "");
  const desc = describeEvent(ev);
  el.innerHTML = `<div class="t">${fmtTime(ev.timestamp)} · ${esc(ev.event_type)}</div>
                  <div class="m">${esc(desc.main)}</div>
                  <div class="s">${esc(desc.sub)}</div>`;
  el.onclick = () => selectEvent(ev);
  feed.prepend(el);
  while (feed.children.length > 5) feed.lastChild.remove();
  setTimeout(() => { el.classList.add("fading"); setTimeout(() => el.remove(), 500); }, 6000);
}

function describeEvent(ev) {
  const p = ev.payload || {};
  switch (ev.event_type) {
    case "file.created": return { main: "Created " + (ev.file_path || ""), sub: (p.size ?? "") + " bytes · " + (ev.source || "") };
    case "file.modified": return { main: "Modified " + (ev.file_path || ""), sub: p.diff ? `+${p.diff.added ?? "?"} −${p.diff.removed ?? "?"} lines` : "content change detected" };
    case "file.deleted": return { main: "Deleted " + (ev.file_path || ""), sub: ev.source || "" };
    case "file.read": return { main: "Read " + (ev.file_path || ""), sub: (p.lines ? p.lines + " lines · " : "") + (ev.source || "agent") };
    case "file.opened": return { main: "Opened " + (ev.file_path || ""), sub: ev.source || "agent" };
    case "command.executed": return {
      main: (p.argv || p.cmd || "command").join ? (p.argv || [p.cmd]).join(" ") : String(p.cmd || ""),
      sub: `exit ${p.exit_code ?? "?"} · ${fmtDur(ev.duration_ms)}`,
    };
    case "process.started": return { main: "Process started · pid " + ev.process_id, sub: (p.command || "").slice(0, 70) };
    case "process.exited": return { main: "Process exited · pid " + ev.process_id, sub: "" };
    case "test.started": return { main: "Tests started", sub: p.suite || "" };
    case "test.passed": return { main: `Tests passed — ${p.passed ?? "?"} ok`, sub: fmtDur(ev.duration_ms) };
    case "test.failed": return { main: `Tests FAILED — ${p.failed ?? "?"} failed`, sub: p.error || "" };
    case "data.transfer": return { main: `${p.from || "?"} → ${p.to || "?"}`, sub: (p.bytes ? p.bytes + " B · " : "") + (ev.operation || "") };
    case "service.status": return { main: (ev.component_id || "service") + " → " + ev.status, sub: p.url || "" };
    case "task.started": return { main: "Task started", sub: p.task || "" };
    case "task.completed": return { main: "Task completed", sub: p.result || "" };
    case "session.started": return { main: "XMD session started", sub: "port " + (p.port || "") };
    case "error": return { main: "Error in " + (ev.component_id || "?"), sub: (p.error || "").slice(0, 90) };
    default: return { main: ev.event_type + (ev.operation ? " · " + ev.operation : ""), sub: ev.file_path || ev.component_id || "" };
  }
}

/* ============================================================ graph model */
function reindexAdj() {
  S.nodeById = new Map(S.graph.nodes.map((n) => [n.id, n]));
  S.adj = new Map();
  for (const e of S.graph.edges) {
    if (!S.adj.has(e.source)) S.adj.set(e.source, []);
    if (!S.adj.has(e.target)) S.adj.set(e.target, []);
    S.adj.get(e.source).push(e);
    S.adj.get(e.target).push(e);
  }
}

async function loadGraph() {
  const r = await fetch("/api/graph");
  const g = await r.json();
  layoutGraph(g);
  S.graph = g;
  reindexAdj();
  computeBounds();
  fitCamera(true);
}

/* deterministic radial layout: components outer ring, dirs mid ring,
   files fanned around their directory */
function layoutGraph(g) {
  const dirs = g.nodes.filter((n) => n.kind === "dir");
  const comps = g.nodes.filter((n) => n.kind === "component" || n.kind === "service" || n.kind === "db");
  const files = g.nodes.filter((n) => n.kind === "file");
  const procs = g.nodes.filter((n) => n.kind === "process");

  const root = dirs.find((d) => d.path === "") || dirs[0];
  if (root) { root.x = 0; root.y = 0; root.r = 34; }

  const topDirs = dirs.filter((d) => d.path && !d.path.includes("/"));
  const R_DIR = 265;
  topDirs.forEach((d, i) => {
    const a = -Math.PI / 2 + (i / Math.max(1, topDirs.length)) * Math.PI * 2;
    d.x = Math.cos(a) * R_DIR;
    d.y = Math.sin(a) * R_DIR;
    d.r = 24;
    d._a = a;
  });
  // nested dirs near parent
  dirs.filter((d) => d.path && d.path.includes("/")).forEach((d, i) => {
    const parentPath = d.path.split("/").slice(0, -1).join("/");
    const parent = dirs.find((x) => x.path === parentPath) || root;
    const ang = (parent?._a ?? (i * 0.7)) + (i % 2 ? 0.4 : -0.4);
    d.x = (parent?.x || 0) + Math.cos(ang) * 95;
    d.y = (parent?.y || 0) + Math.sin(ang) * 95;
    d.r = 18;
    d._a = ang;
  });
  // files fanned around their dir
  const byDir = new Map();
  for (const f of files) {
    const dirPath = f.path.split("/").slice(0, -1).join("/");
    if (!byDir.has(dirPath)) byDir.set(dirPath, []);
    byDir.get(dirPath).push(f);
  }
  for (const [dirPath, list] of byDir) {
    const dir = dirs.find((d) => d.path === dirPath) || root;
    const base = dir?._a ?? 0;
    list.sort((a, b) => a.label.localeCompare(b.label));
    list.forEach((f, i) => {
      const spread = Math.min(Math.PI * 1.4, 0.22 * list.length);
      const a = base - spread / 2 + (list.length === 1 ? 0 : (i / (list.length - 1)) * spread);
      const rr = 58 + (i % 3) * 16;
      f.x = (dir?.x || 0) + Math.cos(a) * rr;
      f.y = (dir?.y || 0) + Math.sin(a) * rr;
      f.r = 7;
      f._dir = dirPath;
    });
  }
  // components ring
  const R_COMP = 560;
  comps.forEach((c, i) => {
    const a = -Math.PI / 2 + 0.35 + (i / Math.max(1, comps.length)) * Math.PI * 2;
    c.x = Math.cos(a) * R_COMP * 1.12;
    c.y = Math.sin(a) * R_COMP * 0.80;
    c.r = 30;
    c._a = a;
  });
  // processes near agent-runtime
  const ar = comps.find((c) => c.id === "comp:agent-runtime") || comps[0];
  procs.forEach((p, i) => {
    p.x = (ar?.x || 0) + 66 + (i % 3) * 34;
    p.y = (ar?.y || 0) + 58 + Math.floor(i / 3) * 34;
    p.r = 13;
  });

  // light relaxation among dirs+comps for organic spacing
  const movers = [...topDirs, ...comps];
  for (let it = 0; it < 80; it++) {
    for (let i = 0; i < movers.length; i++) {
      for (let j = i + 1; j < movers.length; j++) {
        const a = movers[i], b = movers[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy || 1;
        const min = (a.kind === "dir" && b.kind === "component") ||
                    (b.kind === "dir" && a.kind === "component") ? 210 : 150;
        if (d2 < min * min) {
          const d = Math.sqrt(d2), push = (min - d) / d * 0.5;
          a.x -= dx * push; a.y -= dy * push;
          b.x += dx * push; b.y += dy * push;
        }
      }
    }
  }
}

function computeBounds() {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const n of S.graph.nodes) {
    if (n.x == null) continue;
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y);
  }
  S.bounds = { x0, y0, x1, y1 };
}

/* ============================================================ camera */
const canvas = $("#graph");
const ctx = canvas.getContext("2d");
let W = 0, H = 0, DPR = 1;

function resize() {
  const wrap = $("#canvas-wrap");
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = wrap.clientWidth; H = wrap.clientHeight;
  canvas.width = W * DPR; canvas.height = H * DPR;
  canvas.style.width = W + "px"; canvas.style.height = H + "px";
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  kick();
}

function worldToScreen(x, y) {
  return { x: (x - S.cam.x) * S.cam.z + W / 2,
           y: (y - S.cam.y) * S.cam.z + H / 2 };
}
function screenToWorld(x, y) {
  return { x: (x - W / 2) / S.cam.z + S.cam.x,
           y: (y - H / 2) / S.cam.z + S.cam.y };
}

function fitCamera(instant = false) {
  if (!S.bounds) return;
  const b = S.bounds;
  const bw = Math.max(200, b.x1 - b.x0 + 140);
  const bh = Math.max(200, b.y1 - b.y0 + 140);
  const z = clamp(Math.min(W / bw, H / bh), 0.25, 1.4);
  animateCam({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, z }, instant);
}

function animateCam(target, instant = false) {
  if (instant || reducedMotion()) {
    S.cam = { ...target }; S.camAnim = null; kick(); return;
  }
  S.camAnim = { from: { ...S.cam }, to: { ...target }, t0: performance.now(), dur: 650 };
  kick();
}
function stepCamAnim(now) {
  if (!S.camAnim) return;
  const a = S.camAnim;
  const p = clamp((now - a.t0) / a.dur, 0, 1);
  const e = 1 - Math.pow(1 - p, 3);
  S.cam.x = a.from.x + (a.to.x - a.from.x) * e;
  S.cam.y = a.from.y + (a.to.y - a.from.y) * e;
  S.cam.z = a.from.z + (a.to.z - a.from.z) * e;
  if (p >= 1) S.camAnim = null;
}

function centerOn(node, z = null) {
  if (!node) return;
  animateCam({ x: node.x, y: node.y, z: z ?? Math.max(S.cam.z, 1.05) });
}

/* ============================================================ particles */
function spawnParticle(edge, color, speed = 1.5) {
  const a = S.nodeById.get(edge.source);
  const b = S.nodeById.get(edge.target);
  if (!a || !b || a.x == null || b.x == null) return;
  const dir = Math.random() < 0.5;
  const p0 = dir ? a : b, p1 = dir ? b : a;
  const mx = (p0.x + p1.x) / 2 + (p0.y - p1.y) * 0.12;
  const my = (p0.y + p1.y) / 2 + (p1.x - p0.x) * 0.12;
  S.particles.push({
    pts: [{ x: p0.x, y: p0.y }, { x: mx, y: my }, { x: p1.x, y: p1.y }],
    t: 0, spd: 0.0009 * speed, color, size: 3.2, born: performance.now(),
    trail: [],
  });
  if (S.particles.length > 140) S.particles.splice(0, S.particles.length - 140);
}

function bez(p0, p1, p2, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/* ============================================================ render loop */
function kick() {
  if (!S.raf) S.raf = requestAnimationFrame(frame);
}
let lastFrame = 0;
function frame(now) {
  S.raf = 0;
  let busy = false;

  stepCamAnim(now);

  // advance pulses
  S.pulses = S.pulses.filter((p) => now - p.t0 < p.dur);
  if (S.pulses.length) busy = true;

  // advance particles
  if (!reducedMotion()) {
    for (const pt of S.particles) {
      pt.t += pt.spd * Math.min(40, now - (pt._last || now - 16));
      pt._last = now;
      const pos = bez(pt.pts[0], pt.pts[1], pt.pts[2], clamp(pt.t, 0, 1));
      pt.trail.push(pos);
      if (pt.trail.length > 14) pt.trail.shift();
    }
    S.particles = S.particles.filter((p) => p.t < 1.15);
    if (S.particles.length) busy = true;
  } else {
    S.particles = [];
  }
  if (S.camAnim) busy = true;

  draw(now);
  if (busy || S._dirty) { S._dirty = false; S.raf = requestAnimationFrame(frame); }
}

/* ============================================================ drawing */
function nodeColor(n) {
  switch (n.kind) {
    case "component": return C.copper;
    case "service": return C.copper;
    case "db": return C.amber;
    case "dir": return C.olive;
    case "file": return C.text2;
    case "process": return C.amber;
    default: return C.text3;
  }
}

function draw(now) {
  ctx.clearRect(0, 0, W, H);
  const z = S.cam.z;

  // ---------- edges ----------
  for (const e of S.graph.edges) {
    const a = S.nodeById.get(e.source), b = S.nodeById.get(e.target);
    if (!a || !b || a.x == null || b.x == null) continue;
    const pa = worldToScreen(a.x, a.y), pb = worldToScreen(b.x, b.y);
    const mx = (pa.x + pb.x) / 2 + (pa.y - pb.y) * 0.10;
    const my = (pa.y + pb.y) / 2 + (pb.x - pa.x) * 0.10;
    const rel = e.kind === "relates" || ["commands", "instrument", "HTTP",
      "wraps", "hosts", "writes", "reads", "exercises", "kernel", "polls",
      "archives", "coexists", "spawns"].includes(e.kind);
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.quadraticCurveTo(mx, my, pb.x, pb.y);
    if (rel) {
      ctx.strokeStyle = "rgba(189,135,88,.34)";
      ctx.lineWidth = 1.3;
      ctx.setLineDash([6, 7]);
    } else {
      ctx.strokeStyle = "rgba(137,142,112,.20)";
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // ---------- particles ----------
  for (const p of S.particles) {
    if (p.t > 1) continue;
    const t = clamp(p.t, 0, 1);
    // trail
    for (let i = 0; i < p.trail.length; i++) {
      const s = worldToScreen(p.trail[i].x, p.trail[i].y);
      const f = i / p.trail.length;
      ctx.globalAlpha = f * 0.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, p.size * f * 0.85, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    const pos = bez(
      worldToScreen(p.pts[0].x, p.pts[0].y),
      worldToScreen(p.pts[1].x, p.pts[1].y),
      worldToScreen(p.pts[2].x, p.pts[2].y), t);
    // glow head (restrained)
    const g = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, 14);
    g.addColorStop(0, p.color + "cc");
    g.addColorStop(1, p.color + "00");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(pos.x, pos.y, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#f2ecdf";
    ctx.beginPath(); ctx.arc(pos.x, pos.y, p.size * 0.7, 0, Math.PI * 2); ctx.fill();
  }

  // ---------- nodes ----------
  const q = S.search.trim().toLowerCase();
  for (const n of S.graph.nodes) {
    if (n.x == null) continue;
    const s = worldToScreen(n.x, n.y);
    if (s.x < -80 || s.x > W + 80 || s.y < -60 || s.y > H + 60) continue;
    const col = nodeColor(n);
    const dim = q && !matchesSearch(n, q);
    ctx.globalAlpha = dim ? 0.22 : 1;

    // pulses
    for (const p of S.pulses) {
      if (p.node !== n) continue;
      const f = (now - p.t0) / p.dur;
      const rr = n.r * z + 6 + f * 30;
      ctx.globalAlpha = (1 - f) * 0.75;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.w * (1 - f * 0.5);
      ctx.beginPath(); ctx.arc(s.x, s.y, rr, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = dim ? 0.22 : 1;
    }

    const r = Math.max(5, n.r * z * (n.kind === "file" ? 1 : 1));

    // ambient shadow
    ctx.shadowColor = "rgba(0,0,0,.5)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;

    if (n.kind === "process") {
      ctx.save();
      ctx.translate(s.x, s.y); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = C.surface2;
      ctx.strokeStyle = col; ctx.lineWidth = 1.6;
      roundRect(ctx, -r, -r, r * 2, r * 2, 4);
      ctx.fill(); ctx.stroke();
      ctx.restore();
    } else if (n.kind === "file") {
      ctx.fillStyle = C.surface2;
      ctx.strokeStyle = col; ctx.lineWidth = 1.3;
      roundRect(ctx, s.x - r, s.y - r * 0.8, r * 2, r * 1.6, 3);
      ctx.fill(); ctx.stroke();
    } else {
      // pill for components, circle for dirs/root
      const w = n.kind === "component" || n.kind === "service" || n.kind === "db"
        ? Math.max(86, (n.label.length * 6.4 + 34)) * Math.min(1.15, z)
        : r * 2;
      const h = n.kind === "component" || n.kind === "service" || n.kind === "db"
        ? 34 * Math.min(1.15, z) : r * 2;
      const grad = ctx.createLinearGradient(s.x, s.y - h / 2, s.x, s.y + h / 2);
      grad.addColorStop(0, "#33352E");
      grad.addColorStop(1, "#262822");
      ctx.fillStyle = grad;
      ctx.strokeStyle = col;
      ctx.lineWidth = n.kind === "component" || n.kind === "service" ? 1.8 : 1.4;
      if (n.kind === "dir" || n.kind === "root") {
        ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
      } else {
        roundRect(ctx, s.x - w / 2, s.y - h / 2, w, h, h / 2);
        ctx.fill(); ctx.stroke();
      }
      n._w = w; n._h = h;
    }
    ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;

    // selection / hover ring
    const isSel = S.selected && S.selected.id === n.id;
    const isHov = S.hover === n.id;
    if (isSel || isHov) {
      ctx.strokeStyle = isSel ? C.copper : "rgba(233,228,217,.5)";
      ctx.lineWidth = isSel ? 2.2 : 1.4;
      const pad = 7;
      if (n.kind === "file" || n.kind === "process") {
        ctx.beginPath(); ctx.arc(s.x, s.y, r + pad, 0, Math.PI * 2); ctx.stroke();
      } else {
        const w = (n._w || r * 2) + pad * 2, h = (n._h || r * 2) + pad * 2;
        roundRect(ctx, s.x - w / 2, s.y - h / 2, w, h, 12);
        ctx.stroke();
      }
      if (isSel && !reducedMotion()) {
        ctx.globalAlpha = 0.5 + 0.5 * Math.sin(now / 300);
        ctx.strokeStyle = C.copper;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(s.x, s.y, r + pad + 5, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = dim ? 0.22 : 1;
      }
    }

    // labels — files & processes appear when zoomed / hovered / selected
    const isComp = n.kind === "component" || n.kind === "service" || n.kind === "db";
    const showLabel = (n.kind !== "file" && n.kind !== "process") ||
      z > 1.15 || isSel || isHov || (q && matchesSearch(n, q));
    if (showLabel) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      let fs = n.kind === "file" ? 10 : n.kind === "process" ? 9.5 : 11;
      fs = clamp(fs * (0.75 + z * 0.3), 9, 14);
      ctx.font = `${isComp ? "600 " : ""}${fs}px "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = n.kind === "file" || n.kind === "process" ? C.text3 : C.text;
      const label = (n.kind === "file" || n.kind === "process") ? n.label
        : n.label.length > 22 && n.kind !== "root" ? n.label.slice(0, 20) + "…" : n.label;
      let lx = s.x;
      if (isComp) lx = s.x - 7;           // leave room for status dot
      const ly = isComp ? s.y
        : (n.kind === "file" ? s.y + r + 9
        : (n.kind === "dir" || n.kind === "root") ? s.y + r + 12
        : n.kind === "process" ? s.y + r + 11 : s.y);
      ctx.fillText(label, lx, ly);
      // status dot at top-right corner of component pills
      if (isComp && n.component) {
        const st = n.component.status;
        const c = st === "active" ? C.success : st === "paused" ? C.olive
          : st === "empty" ? C.text3 : st === "monitored" ? C.amber : C.text3;
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(s.x + ((n._w || 60) / 2) - 9, s.y - ((n._h || 30) / 2) + 9, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // search hint
  if (q) {
    const hits = S.graph.nodes.filter((n) => matchesSearch(n, q)).length;
    ctx.font = "11px 'Segoe UI', system-ui";
    ctx.fillStyle = C.text3;
    ctx.textAlign = "left";
    ctx.fillText(`${hits} match${hits === 1 ? "" : "es"} for “${S.search}” — Enter to focus`, 16, H - 54);
  }
}

function roundRect(c, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function matchesSearch(n, q) {
  if (!q) return true;
  const label = (n.label || "").toLowerCase();
  const path = (n.path || "").toLowerCase();
  const comp = n.component ? (n.component.desc || "").toLowerCase() : "";
  return label.includes(q) || path.includes(q) || comp.includes(q) ||
         n.id.toLowerCase().includes(q);
}

/* ============================================================ interaction */
let dragging = false, dragMoved = false, lastPt = null, pointers = new Map(),
    pinchDist = 0;

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (pointers.size === 1) {
    dragging = true; dragMoved = false;
    lastPt = { x: e.offsetX, y: e.offsetY };
    canvas.classList.add("dragging");
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (pointers.has(e.pointerId))
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });

  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist) {
      const f = d / pinchDist;
      zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, f);
    }
    pinchDist = d;
    return;
  }

  if (dragging && lastPt) {
    const dx = e.offsetX - lastPt.x, dy = e.offsetY - lastPt.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
    S.cam.x -= dx / S.cam.z;
    S.cam.y -= dy / S.cam.z;
    lastPt = { x: e.offsetX, y: e.offsetY };
    S.camAnim = null;
    kick();
  } else {
    const n = pick(e.offsetX, e.offsetY);
    const id = n ? n.id : null;
    if (id !== S.hover) { S.hover = id; canvas.style.cursor = n ? "pointer" : "grab"; kick(); }
  }
});
canvas.addEventListener("pointerup", (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchDist = 0;
  dragging = false;
  canvas.classList.remove("dragging");
  if (!dragMoved) {
    const n = pick(e.offsetX, e.offsetY);
    if (n) selectNode(n);
    else closeInspector();
  }
});
canvas.addEventListener("pointercancel", (e) => { pointers.delete(e.pointerId); dragging = false; pinchDist = 0; });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  zoomAt(e.offsetX, e.offsetY, Math.pow(0.998, e.deltaY));
}, { passive: false });

function zoomAt(sx, sy, factor) {
  const before = screenToWorld(sx, sy);
  S.cam.z = clamp(S.cam.z * factor, 0.18, 3.2);
  const after = screenToWorld(sx, sy);
  S.cam.x += before.x - after.x;
  S.cam.y += before.y - after.y;
  S.camAnim = null;
  kick();
}

function pick(sx, sy) {
  const w = screenToWorld(sx, sy);
  let best = null, bestD = 1e9;
  for (const n of S.graph.nodes) {
    if (n.x == null) continue;
    const dx = n.x - w.x, dy = n.y - w.y;
    const rad = (n.kind === "file" ? 14 : Math.max(18, n.r + 8)) / 1 + 0;
    const d = Math.hypot(dx, dy);
    const hitR = (n.kind === "file" ? 16 : Math.max(20, (n._w ? n._w / 2 : n.r + 6)));
    if (d < hitR + 6 && d < bestD) { bestD = d; best = n; }
  }
  return best;
}

/* ============================================================ inspector */
function openInspector() {
  $("#inspector").classList.remove("closed");
  if (window.innerWidth <= 900) $("#backdrop").classList.add("on");
}
function closeInspector() {
  $("#inspector").classList.add("closed");
  $("#backdrop").classList.remove("on");
  S.selected = null;
  kick();
}
$("#insp-close").onclick = closeInspector;
$("#backdrop").onclick = closeInspector;

function setInsp(glyph, title, sub) {
  $("#insp-glyph").textContent = glyph;
  $("#insp-title").textContent = title;
  $("#insp-sub").textContent = sub;
  openInspector();
}

function selectNode(n) {
  S.selected = { kind: "node", id: n.id };
  kick();
  if (n.kind === "file") showFileInspector(n);
  else if (n.kind === "component" || n.kind === "service" || n.kind === "db")
    showComponentInspector(n);
  else if (n.kind === "process") showProcessInspector(n);
  else if (n.kind === "dir") showDirInspector(n);
  else showNodeInspector(n);
}

function selectEvent(ev) {
  S.selected = { kind: "event", id: ev.event_id };
  kick();
  showEventInspector(ev);
}

/* ---------- syntax highlight ---------- */
function highlight(code, lang) {
  const src = esc(code);
  if (lang === "diff") return src;
  // single-pass tokenizer: markup produced for one token can never be
  // re-scanned by a later rule (the multi-pass version corrupted its own
  // <span class="…"> attributes, e.g. the keyword "class")
  return src.replace(
    /(&quot;(?:[^&]|&(?!quot;))*?&quot;|&#39;(?:[^&]|&(?!&#39;))*?&#39;|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(#.*$)|\bdef(\s+)([A-Za-z_]\w*)|\b(def|class|import|from|return|if|elif|else|for|while|try|except|finally|with|as|and|or|not|in|is|None|True|False|lambda|yield|raise|pass|async|await|global)\b|\b(\d+\.?\d*)\b/gm,
    (m, str, com, defSp, defName, kw, num) => {
      if (str !== undefined) return `<span class="tok-str">${str}</span>`;
      if (com !== undefined) return `<span class="tok-com">${com}</span>`;
      if (defName !== undefined) {
        return `<span class="tok-kw">def</span>${defSp}<span class="tok-fn">${defName}</span>`;
      }
      if (kw !== undefined) return `<span class="tok-kw">${kw}</span>`;
      if (num !== undefined) return `<span class="tok-num">${num}</span>`;
      return m;
    }
  );
}
function langOf(path) {
  if (!path) return "";
  if (path.endsWith(".py")) return "py";
  if (path.endsWith(".yaml") || path.endsWith(".yml")) return "yaml";
  if (path.endsWith(".sh")) return "sh";
  if (path.endsWith(".md")) return "md";
  if (path.endsWith(".json")) return "json";
  return "";
}

function renderCode(content, { startLine = 1, adds = null, dels = null } = {}) {
  const lines = content.split("\n");
  const lang = "";
  let out = "";
  lines.forEach((ln, i) => {
    const n = startLine + i;
    let cls = "ln";
    if (adds && adds.has(n)) cls += " add";
    if (dels && dels.has(n)) cls += " del";
    out += `<span class="${cls}" data-n="${n}">${highlight(ln) || " "}</span>`;
  });
  return `<div class="code-scroll"><pre class="code">${out}</pre></div>`;
}

function renderDiff(diff) {
  // diff: {added, removed, hunks:[{type:'add'|'del'|'ctx', text, oldN, newN}]}
  if (!diff || !diff.hunks) return `<div class="empty">No content diff captured for this change.<br/>Telemetry recorded the modification, not the bytes.</div>`;
  let out = "";
  for (const h of diff.hunks) {
    const cls = h.type === "add" ? "ln add" : h.type === "del" ? "ln del" : "ln";
    const n = h.type === "del" ? (h.oldN ?? "") : (h.newN ?? "");
    out += `<span class="${cls}" data-n="${n}">${highlight(h.text) || " "}</span>`;
  }
  return `<div class="code-scroll"><pre class="code">${out}</pre></div>`;
}

/* ---------- file ---------- */
async function showFileInspector(n) {
  setInsp("▤", n.label, n.path);
  const body = $("#insp-body");
  body.innerHTML = `<div class="empty"><div class="big">◌</div>loading file…</div>`;
  let file = null;
  try {
    const r = await fetch("/api/file?path=" + encodeURIComponent(n.path));
    if (r.ok) file = await r.json();
  } catch (e) {}

  const evs = S.events.filter((e) => e.file_path === n.path).slice(-8).reverse();
  const lastMod = evs.find((e) => e.event_type === "file.modified" || e.event_type === "file.created");
  // prefer an event that actually captured a before/after diff (the newest
  // change may be a watcher event without payload bytes)
  const diffEv = evs.find((e) =>
    (e.event_type === "file.modified" || e.event_type === "file.created") &&
    e.payload && e.payload.diff) || lastMod;
  const diff = diffEv && diffEv.payload && diffEv.payload.diff;

  let html = `
    <dl class="kv">
      <dt>Path</dt><dd class="mono">${esc(n.path)}</dd>
      <dt>Status</dt><dd>${file ? `<span class="tag ok">exists</span>` : `<span class="tag err">unavailable</span>`}</dd>
      <dt>Size</dt><dd>${file ? file.size + " bytes · " + file.lines + " lines" : "—"}</dd>
      <dt>Modified</dt><dd>${file ? relTime(file.mtime) : "—"}</dd>
      <dt>Changed by</dt><dd>${lastMod ? esc(lastMod.event_type + " · " + (lastMod.source || "agent") + " · " + relTime(lastMod.timestamp)) : "no captured change"}</dd>
    </dl>`;

  if (diff) {
    html += `<div class="sec-title">Actual change · ${esc(diffEv.event_type)}</div>
      <div class="code-wrap"><div class="code-head"><span class="fn">diff</span>
      <span>+${diff.added ?? "?"} −${diff.removed ?? "?"}</span></div>
      ${renderDiff(diff)}</div>`;
  }

  html += `<div class="sec-title">Content</div>
    <div class="code-wrap"><div class="code-head"><span class="fn">${esc(n.path)}</span>
    <span>${file ? file.lines + " lines" : ""}</span></div>
    ${file ? renderCode(file.content) : `<div class="empty">file content unavailable</div>`}</div>`;

  if (evs.length) {
    html += `<div class="sec-title">Related activity</div><div class="mini-list">`;
    for (const e of evs) {
      const d = describeEvent(e);
      html += `<div class="mini-item" data-ev="${e.event_id}">
        <div class="mi-t">${esc(d.main)}</div>
        <div class="mi-s">${fmtTime(e.timestamp)} · ${esc(e.event_type)}</div></div>`;
    }
    html += `</div>`;
  }
  body.innerHTML = html;
  body.querySelectorAll("[data-ev]").forEach((el) => {
    el.onclick = () => {
      const e = S.byId.get(Number(el.dataset.ev));
      if (e) showEventInspector(e);
    };
  });
}

/* ---------- component ---------- */
function showComponentInspector(n) {
  const c = n.component;
  setInsp("◈", c.label, c.kind + " · " + c.id);
  const evs = S.events.filter((e) => e.component_id === c.id).slice(-10).reverse();
  const files = c.paths || [];
  const procs = (S.events.filter((e) => e.component_id === c.id && e.process_id)
    .map((e) => e.process_id));
  const statusTag = c.status === "active" ? "ok" : c.status === "paused" ? "warn"
    : c.status === "empty" ? "" : "copper";

  let html = `
    <dl class="kv">
      <dt>Status</dt><dd><span class="tag ${statusTag}">${esc(c.status)}</span></dd>
      <dt>Kind</dt><dd>${esc(c.kind)}</dd>
      <dt>Description</dt><dd>${esc(c.desc)}</dd>
    </dl>
    <div class="sec-title">Related paths</div><div class="mini-list">`;
  for (const p of files) {
    html += `<div class="mini-item" data-path="${esc(p)}">
      <div class="mi-t">${esc(p.split("/").pop())}</div>
      <div class="mi-s">${esc(p)}</div></div>`;
  }
  html += `</div>`;

  if (c.id === "abides-gateway" || c.id === "dashboard") {
    html += `<div class="sec-title">Live service</div>
      <dl class="kv"><dt>Endpoint</dt><dd class="mono">:${c.id === "abides-gateway" ? "8711" : "8788"}</dd>
      <dt>Access</dt><dd>read-only telemetry (GET)</dd>
      <dt>Trading</dt><dd><span class="tag warn">paused until START</span></dd></dl>`;
  }
  if (c.id === "database") {
    const rows = S.stats.total;
    html += `<div class="sec-title">Store</div>
      <dl class="kv"><dt>Engine</dt><dd>SQLite (WAL)</dd>
      <dt>Events seen</dt><dd>${rows}</dd></dl>`;
  }

  if (evs.length) {
    html += `<div class="sec-title">Recent events</div><div class="mini-list">`;
    for (const e of evs) {
      const d = describeEvent(e);
      html += `<div class="mini-item" data-ev="${e.event_id}">
        <div class="mi-t">${esc(d.main)}</div>
        <div class="mi-s">${fmtTime(e.timestamp)} · ${esc(e.event_type)}</div></div>`;
    }
    html += `</div>`;
  } else {
    html += `<div class="sec-title">Recent events</div>
      <div class="empty">No observed events for this component yet.<br/>
      <small>Telemetry unavailable — not inferred.</small></div>`;
  }

  const body = $("#insp-body");
  body.innerHTML = html;
  body.querySelectorAll("[data-ev]").forEach((el) => {
    el.onclick = () => { const e = S.byId.get(Number(el.dataset.ev)); if (e) showEventInspector(e); };
  });
  body.querySelectorAll("[data-path]").forEach((el) => {
    el.onclick = () => {
      const node = S.nodeById.get("file:" + el.dataset.path) ||
                   S.nodeById.get("dir:" + el.dataset.path);
      if (node) { selectNode(node); centerOn(node); }
      else toast("Path not in graph index: " + el.dataset.path);
    };
  });
}

/* ---------- process ---------- */
function showProcessInspector(n) {
  const p = n.process || {};
  setInsp("⚙", "pid " + (p.pid || "?"), "process");
  const evs = S.events.filter((e) => String(e.process_id) === String(p.pid)).slice(-8).reverse();
  let html = `<dl class="kv">
    <dt>PID</dt><dd class="mono">${esc(p.pid || "?")}</dd>
    <dt>Command</dt><dd class="mono">${esc((p.command || "").slice(0, 180))}</dd>
    <dt>Observed</dt><dd>${evs.length ? relTime(evs[0].timestamp) : "—"}</dd>
  </dl><div class="sec-title">Lifecycle events</div><div class="mini-list">`;
  for (const e of evs) {
    const d = describeEvent(e);
    html += `<div class="mini-item" data-ev="${e.event_id}">
      <div class="mi-t">${esc(d.main)}</div>
      <div class="mi-s">${fmtTime(e.timestamp)} · ${esc(e.event_type)}</div></div>`;
  }
  html += `</div>`;
  const body = $("#insp-body");
  body.innerHTML = html;
  body.querySelectorAll("[data-ev]").forEach((el) => {
    el.onclick = () => { const e = S.byId.get(Number(el.dataset.ev)); if (e) showEventInspector(e); };
  });
}

/* ---------- dir ---------- */
function showDirInspector(n) {
  const rel = n.path || "";
  setInsp("▦", rel === "" ? "project root" : rel, "directory");
  const children = S.graph.nodes.filter((x) => {
    if (x.kind === "file") return (x.path.split("/").slice(0, -1).join("/")) === rel;
    if (x.kind === "dir" && x.path) return (x.path.split("/").slice(0, -1).join("/")) === rel;
    return false;
  });
  const evs = S.events.filter((e) => e.file_path && (rel === "" ? true :
    e.file_path.startsWith(rel + "/"))).slice(-8).reverse();
  let html = `<dl class="kv"><dt>Path</dt><dd class="mono">${esc(rel || ".")}</dd>
    <dt>Children</dt><dd>${children.length}</dd></dl>
    <div class="sec-title">Contents</div><div class="mini-list">`;
  for (const c of children.slice(0, 30)) {
    html += `<div class="mini-item" data-node="${esc(c.id)}">
      <div class="mi-t">${esc(c.label)}</div>
      <div class="mi-s">${esc(c.path || c.id)}</div></div>`;
  }
  html += `</div>`;
  if (evs.length) {
    html += `<div class="sec-title">Recent file activity</div><div class="mini-list">`;
    for (const e of evs) {
      const d = describeEvent(e);
      html += `<div class="mini-item" data-ev="${e.event_id}">
        <div class="mi-t">${esc(d.main)}</div>
        <div class="mi-s">${fmtTime(e.timestamp)}</div></div>`;
    }
    html += `</div>`;
  }
  const body = $("#insp-body");
  body.innerHTML = html;
  body.querySelectorAll("[data-node]").forEach((el) => {
    el.onclick = () => { const nd = S.nodeById.get(el.dataset.node); if (nd) selectNode(nd); };
  });
  body.querySelectorAll("[data-ev]").forEach((el) => {
    el.onclick = () => { const e = S.byId.get(Number(el.dataset.ev)); if (e) showEventInspector(e); };
  });
}

function showNodeInspector(n) {
  setInsp("◇", n.label, n.kind);
  $("#insp-body").innerHTML = `<dl class="kv">
    <dt>Id</dt><dd class="mono">${esc(n.id)}</dd>
    <dt>Kind</dt><dd>${esc(n.kind)}</dd></dl>`;
}

/* ---------- event ---------- */
function showEventInspector(ev) {
  S.selected = { kind: "event", id: ev.event_id };
  kick();
  const glyph = eventClass(ev.event_type) === "file" ? "▤"
    : eventClass(ev.event_type) === "cmd" ? "▸"
    : eventClass(ev.event_type) === "test" ? "✓"
    : eventClass(ev.event_type) === "err" ? "✕" : "◈";
  setInsp(glyph, ev.event_type, fmtTime(ev.timestamp) + " · " + (ev.source || "runtime"));

  const p = ev.payload || {};
  const d = describeEvent(ev);
  let html = `<dl class="kv">
    <dt>Event ID</dt><dd class="mono">#${ev.event_id}</dd>
    <dt>Session</dt><dd class="mono">${esc(ev.session_id)}</dd>
    <dt>Time</dt><dd>${fmtTime(ev.timestamp)} <span style="color:var(--text-3)">(${relTime(ev.timestamp)})</span></dd>
    <dt>Component</dt><dd>${esc(ev.component_id || "—")}</dd>
    ${ev.file_path ? `<dt>File</dt><dd class="mono">${esc(ev.file_path)}</dd>` : ""}
    ${ev.process_id ? `<dt>Process</dt><dd class="mono">pid ${esc(ev.process_id)}</dd>` : ""}
    <dt>Status</dt><dd><span class="tag ${ev.status === "error" || ev.status === "failed" ? "err" : "ok"}">${esc(ev.status || "—")}</span></dd>
    <dt>Duration</dt><dd>${fmtDur(ev.duration_ms)}</dd>
    <dt>Source</dt><dd>${esc(ev.source || "agent")}</dd>
  </dl>`;

  if (ev.event_type === "command.executed") {
    const out = (p.output || "").slice(0, 4000);
    html += `<div class="sec-title">Command</div>
      <div class="term"><div class="term-head"><span class="lamp ${p.exit_code === 0 ? "g" : "r"}"></span>
      exit ${p.exit_code ?? "?"} · ${fmtDur(ev.duration_ms)}</div>
      <div class="term-body"><span class="cmd">$ ${(p.argv || [p.cmd]).join(" ")}</span>
<span class="dim">${esc(p.cwd || "")}</span>
${esc(out)}${p.exit_code === 0 ? '\n<span class="ok">✓ exit 0</span>' : `\n<span class="err">✗ exit ${p.exit_code}</span>`}</div></div>`;
  }
  if (ev.event_type.startsWith("test.")) {
    html += `<div class="sec-title">Result</div><dl class="kv">
      <dt>Passed</dt><dd>${p.passed ?? "—"}</dd>
      <dt>Failed</dt><dd>${p.failed ?? "—"}</dd>
      ${p.error ? `<dt>Error</dt><dd class="mono">${esc(p.error)}</dd>` : ""}
      ${p.duration_s ? `<dt>Wall</dt><dd>${p.duration_s}s</dd>` : ""}</dl>`;
  }
  if (p.diff && p.diff.hunks) {
    html += `<div class="sec-title">Change diff</div>
      <div class="code-wrap"><div class="code-head"><span class="fn">${esc(ev.file_path || "")}</span>
      <span>+${p.diff.added ?? "?"} −${p.diff.removed ?? "?"}</span></div>${renderDiff(p.diff)}</div>`;
  }

  html += `<div class="sec-title">Payload</div>
    <div class="code-wrap"><div class="code-head"><span class="fn">json</span></div>
    <div class="code-scroll"><pre class="code">${highlight(JSON.stringify(p, null, 2))}</pre></div></div>`;

  // locate action
  if (ev.file_path || ev.component_id) {
    html += `<div class="sec-title">Navigate</div>
      <div class="mini-item" id="ev-locate"><div class="mi-t">⌖ Locate in environment</div>
      <div class="mi-s">${esc(ev.file_path || ev.component_id)}</div></div>`;
  }

  const body = $("#insp-body");
  body.innerHTML = html;
  const loc = $("#ev-locate");
  if (loc) loc.onclick = () => {
    const node = (ev.file_path && S.nodeById.get("file:" + ev.file_path)) ||
                 (ev.component_id && S.nodeById.get("comp:" + ev.component_id));
    if (node) { selectNode(node); centerOn(node); }
  };
}

/* ============================================================ terminal */
function renderTerminal() {
  const body = $("#term-body");
  if (!body) return;
  let html = "";
  for (const ev of S.commands.slice(-40)) {
    const p = ev.payload || {};
    const ok = p.exit_code === 0;
    html += `<div><span class="dim">${fmtTime(ev.timestamp)}</span> <span class="cmd">$ ${(p.argv || [p.cmd || "?"]).join(" ")}</span></div>`;
    const out = (p.output || "").trim();
    if (out) {
      const lines = out.split("\n");
      const shown = lines.slice(-6).join("\n");
      html += `<div class="${ok ? "ok" : "err"}">${esc(shown)}</div>`;
      if (lines.length > 6) html += `<div class="dim">… ${lines.length - 6} lines</div>`;
    }
    html += `<div class="${ok ? "ok" : "err"}">${ok ? "✓ exit 0" : "✗ exit " + p.exit_code} <span class="dim">· ${fmtDur(ev.duration_ms)}</span></div><br/>`;
  }
  if (!html) html = `<span class="dim">Waiting for real command events…</span>`;
  body.innerHTML = html;
  body.scrollTop = body.scrollHeight;
  const lamp = $("#term-lamp");
  const last = S.commands[S.commands.length - 1];
  lamp.className = "lamp " + (last ? (last.payload.exit_code === 0 ? "g" : "r") : "");
  $("#term-meta").textContent = S.commands.length + " commands";
  $("#m-runtime-status").textContent = S.commands.length + " cmds";
}

function toggleRuntime(force) {
  const dock = $("#runtime-dock");
  const open = force !== undefined ? force : !dock.classList.contains("open");
  dock.classList.toggle("open", open);
  $("#btn-runtime").classList.toggle("active", open);
  if (open) renderTerminal();
}
$("#btn-runtime").onclick = () => toggleRuntime();
$("#hud-term").onclick = () => toggleRuntime();

/* ============================================================ timeline */
const FILTER_MAP = {
  all: () => true,
  file: (e) => e.event_type.startsWith("file."),
  cmd: (e) => e.event_type === "command.executed",
  test: (e) => e.event_type.startsWith("test."),
  proc: (e) => e.event_type.startsWith("process."),
  err: (e) => e.status === "error" || e.status === "failed" || e.event_type === "error",
  data: (e) => e.event_type === "data.transfer" || e.event_type === "service.status",
};

function renderTimeline(force = false) {
  const strip = $("#tl-strip");
  const rows = $("#tl-rows");
  const recent = S.events.slice(-90);
  strip.innerHTML = recent.map((e) =>
    `<span class="tl-dot ${eventClass(e.event_type)} ${e._new ? "new" : ""}" data-ev="${e.event_id}" title="${esc(e.event_type)} · ${fmtTime(e.timestamp)}"></span>`
  ).join("");
  strip.querySelectorAll("[data-ev]").forEach((el) => {
    el.onclick = (ev) => { ev.stopPropagation(); selectEvent(S.byId.get(Number(el.dataset.ev))); };
  });

  const f = FILTER_MAP[S.filter] || FILTER_MAP.all;
  const list = S.events.filter(f).slice(-300).reverse();
  rows.innerHTML = list.map((e) => {
    const d = describeEvent(e);
    const cls = eventClass(e.event_type);
    const st = e.status || "";
    return `<div class="ev-row ${S.selected && S.selected.id === e.event_id ? "sel" : ""}" data-ev="${e.event_id}">
      <span class="tm">${fmtTime(e.timestamp)}</span>
      <span class="ty"><span class="badge ${cls} ${st === "error" || st === "failed" ? "err" : ""}"></span>${esc(e.event_type)}</span>
      <span class="ds" title="${esc(d.sub)}">${esc(d.main)}</span>
      <span class="st ${st}">${esc(st || (e.duration_ms ? fmtDur(e.duration_ms) : ""))}</span>
    </div>`;
  }).join("") || `<div class="empty"><div class="big">◌</div>No events match this filter.</div>`;
  rows.querySelectorAll("[data-ev]").forEach((el) => {
    el.onclick = () => selectEvent(S.byId.get(Number(el.dataset.ev)));
  });
  refreshCounters();
}

$("#tl-bar").onclick = () => {
  const tl = $("#timeline");
  const open = !tl.classList.contains("expanded");
  tl.classList.toggle("expanded", open);
  $("#tl-body").style.display = open ? "block" : "none";
  $("#tl-toggle").querySelector("svg").style.transform = open ? "rotate(180deg)" : "";
  if (open) renderTimeline();
};
$("#tl-toggle").onclick = (e) => { e.stopPropagation(); $("#tl-bar").click(); };

$("#tl-filters").onclick = (e) => {
  const chip = e.target.closest(".filter-chip");
  if (!chip) return;
  $$("#tl-filters .filter-chip").forEach((c) => c.classList.remove("on"));
  chip.classList.add("on");
  S.filter = chip.dataset.f;
  renderTimeline();
};

/* ============================================================ replay */
async function openReplay() {
  const ctl = $("#replay-ctl");
  ctl.classList.toggle("on");
  $("#timeline").classList.add("expanded");
  $("#tl-body").style.display = "block";
  if (ctl.classList.contains("on")) {
    const r = await fetch("/api/events?session=__sessions__");
    const d = await r.json();
    const sel = $("#replay-session");
    sel.innerHTML = `<option value="">select session…</option>` +
      (d.sessions || []).map((s) =>
        `<option value="${esc(s.session_id)}">${esc(s.session_id)} · ${s.count} events</option>`).join("");
  }
}
$("#btn-replay").onclick = openReplay;

$("#rp-play").onclick = () => {
  const sid = $("#replay-session").value;
  if (!sid) { toast("Choose a session first"); return; }
  startReplay(sid);
};
$("#rp-pause").onclick = () => { clearInterval(S.replay.timer); S.replay.timer = null; };
$("#rp-stop").onclick = () => {
  clearInterval(S.replay.timer);
  S.replay.timer = null;
  S.replay.on = false;
  setMode(String(S.session || "").startsWith("demo-") ? "DEMO" : "LIVE");
  $("#rp-prog").style.width = "0%";
  $("#rp-count").textContent = "0 / 0";
  toast("Replay stopped — back to " + S.mode);
};

async function startReplay(sid) {
  const r = await fetch("/api/events?session=" + encodeURIComponent(sid) + "&limit=1000");
  const d = await r.json();
  const evs = (d.events || []).sort((a, b) => a.timestamp - b.timestamp);
  if (!evs.length) { toast("Session has no events"); return; }
  clearInterval(S.replay.timer);
  S.replay.on = true;
  S.replay.events = evs;
  S.replay.i = 0;
  setMode(String(sid).startsWith("demo-") ? "DEMO" : "REPLAY");
  $("#feed").innerHTML = "";
  S.commands = [];
  renderTerminal();
  toast(`Replaying ${sid} (${evs.length} events)`);
  const speed = () => Number($("#rp-speed").value) || 2;
  const tick = () => {
    if (!S.replay.on) return;
    const batch = Math.max(1, Math.round(speed()));
    for (let k = 0; k < batch && S.replay.i < evs.length; k++) {
      const ev = evs[S.replay.i++];
      // replay events bypass dedupe by using negative pseudo ids
      const clone = { ...ev, event_id: "r" + S.replay.i + "_" + ev.event_id };
      S.byId.set(clone.event_id, clone);
      const cls = eventClass(ev.event_type);
      const failed = ev.status === "error" || ev.status === "failed";
      pushFeed(ev, cls, failed);
      visualize(ev, failed);
      if (ev.event_type === "command.executed") { S.commands.push(ev); renderTerminal(); }
      S.events.push(clone);
    }
    $("#rp-prog").style.width = (S.replay.i / evs.length * 100) + "%";
    $("#rp-count").textContent = `${S.replay.i} / ${evs.length}`;
    renderTimeline();
    if (S.replay.i >= evs.length) {
      clearInterval(S.replay.timer);
      S.replay.timer = null;
      toast("Replay complete");
    }
  };
  S.replay.timer = setInterval(tick, 420);
  tick();
}

/* ============================================================ search */
$("#search").addEventListener("input", (e) => { S.search = e.target.value; kick(); });
$("#search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const q = S.search.trim().toLowerCase();
    if (!q) return;
    const hit = S.graph.nodes.find((n) => matchesSearch(n, q));
    if (hit) { selectNode(hit); centerOn(hit, 1.2); }
    else toast("No match for “" + S.search + "”");
  }
  if (e.key === "Escape") { S.search = ""; e.target.value = ""; kick(); }
});

/* ============================================================ controls */
$("#btn-fit").onclick = () => fitCamera();
$("#hud-fit").onclick = () => fitCamera();
$("#hud-zoom-in").onclick = () => zoomAt(W / 2, H / 2, 1.25);
$("#hud-zoom-out").onclick = () => zoomAt(W / 2, H / 2, 0.8);
$("#btn-motion").onclick = () => {
  document.body.classList.toggle("reduced-motion");
  const on = document.body.classList.contains("reduced-motion");
  $("#btn-motion").classList.toggle("active", on);
  toast(on ? "Reduced motion ON" : "Reduced motion OFF");
};
if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.body.classList.add("reduced-motion");
  $("#btn-motion").classList.add("active");
}

document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== $("#search")) {
    e.preventDefault(); $("#search").focus();
  } else if (e.key === "f" && document.activeElement !== $("#search")) fitCamera();
  else if (e.key === "t" && document.activeElement !== $("#search")) toggleRuntime();
  else if (e.key === "Escape") { closeInspector(); }
});

/* ============================================================ status poll */
async function pollStatus() {
  try {
    const r = await fetch("/api/status");
    const d = await r.json();
    S.stats = d.events || S.stats;
    S.session = d.session_id;
    refreshCounters();
  } catch (e) {}
}

/* ============================================================ mobile */
function renderMobile() {
  // files panel
  const files = S.graph.nodes.filter((n) => n.kind === "file").slice(0, 60);
  $("#m-files-count").textContent = S.graph.nodes.filter((n) => n.kind === "file").length;
  $("#m-files-list").innerHTML = files.map((f) => {
    const evs = S.events.filter((e) => e.file_path === f.path);
    const last = evs[evs.length - 1];
    return `<div class="m-card" data-node="${esc(f.id)}">
      <div class="mc-t"><span>${esc(f.label)}</span>
      <span class="tag ${last ? "copper" : ""}">${last ? esc(last.event_type.split(".")[1]) : "idle"}</span></div>
      <div class="mc-s">${esc(f.path)}</div>
      ${last ? `<div class="mc-b">${esc(describeEvent(last).main)} · ${relTime(last.timestamp)}</div>` : ""}
    </div>`;
  }).join("");
  $("#m-files-list").querySelectorAll("[data-node]").forEach((el) => {
    el.onclick = () => {
      const n = S.nodeById.get(el.dataset.node);
      if (n) { selectNode(n); showMobile("env"); centerOn(n); }
    };
  });

  // runtime panel
  const cmds = S.commands.slice(-25).reverse();
  $("#m-runtime-list").innerHTML = (cmds.length ? cmds : []).map((ev) => {
    const p = ev.payload || {};
    const ok = p.exit_code === 0;
    return `<div class="m-card" data-ev="${ev.event_id}">
      <div class="mc-t"><span class="mono">${esc((p.argv || [p.cmd || "?"]).join(" ").slice(0, 60))}</span>
      <span class="tag ${ok ? "ok" : "err"}">${ok ? "exit 0" : "exit " + p.exit_code}</span></div>
      <div class="mc-s">${fmtTime(ev.timestamp)} · ${fmtDur(ev.duration_ms)}</div>
      <div class="mc-b mono" style="max-height:60px;overflow:hidden">${esc((p.output || "").trim().split("\n").slice(-2).join(" ⏎ ").slice(0, 140))}</div>
    </div>`;
  }).join("") || `<div class="empty"><div class="big">▸</div>No command events yet.</div>`;

  // timeline panel
  const evs = S.events.slice(-60).reverse();
  $("#m-tl-list").innerHTML = evs.map((ev) => {
    const d = describeEvent(ev);
    const cls = eventClass(ev.event_type);
    return `<div class="m-card" data-ev="${ev.event_id}">
      <div class="mc-t"><span><span class="tl-dot ${cls}" style="display:inline-block;margin-right:8px"></span>${esc(ev.event_type)}</span>
      <span class="tag ${ev.status === "error" || ev.status === "failed" ? "err" : ""}">${esc(ev.status || "")}</span></div>
      <div class="mc-b">${esc(d.main)}</div>
      <div class="mc-s">${fmtTime(ev.timestamp)} · ${esc(ev.source || "")}</div>
    </div>`;
  }).join("");

  $$("#m-runtime-list [data-ev], #m-tl-list [data-ev]").forEach((el) => {
    el.onclick = () => { const e = S.byId.get(Number(el.dataset.ev)); if (e) selectEvent(e); };
  });
}

function showMobile(tab) {
  $$("#mobile-nav button").forEach((b) => b.classList.toggle("on", b.dataset.m === tab));
  $$(".m-panel").forEach((p) => p.classList.remove("on"));
  const canvasVisible = tab === "env";
  $("#canvas-wrap").style.visibility = canvasVisible ? "visible" : "hidden";
  if (tab === "files") $("#m-files").classList.add("on");
  if (tab === "runtime") $("#m-runtime").classList.add("on");
  if (tab === "timeline") $("#m-timeline").classList.add("on");
  if (tab !== "env") closeInspector();
  $("#m-badge").style.display = "none";
  if (tab === "env") { resize(); fitCamera(true); }
}
$("#mobile-nav").onclick = (e) => {
  const b = e.target.closest("button");
  if (b) showMobile(b.dataset.m);
};

/* ============================================================ boot */
async function boot() {
  if (window.innerWidth <= 900) showMobile("env");
  resize();
  await loadGraph();
  await loadHistory();
  renderTerminal();
  renderMobile();
  renderTimeline(true);
  connectStream();
  pollStatus();
  setInterval(pollStatus, 5000);
  window.addEventListener("resize", () => { resize(); });
  // idle heartbeat redraw
  setInterval(() => { if (S.pulses.length || S.particles.length) kick(); }, 1000);
  kick();
}
boot();
