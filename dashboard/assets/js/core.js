/* ============================================================================
   CRIMSON core: DOM helper, formatters, API + polling store, overlays,
   toasts and the hash router (with a proper Back-button model).
   Vanilla JS, no build step.
   ========================================================================== */
"use strict";

/* ----------------------------------------------------------------- DOM */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "html") el.innerHTML = v;
      else if (k === "dataset") {
        /* setAttribute path: dataset property assignment rejects hyphenated
           keys (e.g. "agent-anchor"), attribute names accept them */
        for (const [dk, dv] of Object.entries(v)) {
          if (dv === null || dv === undefined) continue;
          el.setAttribute("data-" + dk.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()), String(dv));
        }
      }
      else if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "value" || k === "checked" || k === "disabled" || k === "selected") el[k] = v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else if (k instanceof Node) el.appendChild(k);
    else el.appendChild(document.createTextNode(String(k)));
  }
  return el;
}
function setKids(el, ...kids) { el.replaceChildren(); append(el, kids); return el; }

/* ----------------------------------------------------------------- icons */
const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
  candles: '<path d="M8 3v3"/><rect x="5.5" y="6" width="5" height="8" rx="1"/><path d="M8 14v3"/><path d="M16 7v3"/><rect x="13.5" y="10" width="5" height="9" rx="1"/><path d="M16 19v2"/>',
  bars: '<path d="M3 3v18h18"/><path d="M8 17v-5M13 17V8M18 17V6"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  wallet: '<path d="M3 7a2 2 0 0 1 2-2h13v4"/><path d="M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z"/><circle cx="16.5" cy="14" r="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.4 8.2 8 9 4.6-.8 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H4v1a3 3 0 0 0 3 3M16 6h4v1a3 3 0 0 1-3 3"/><path d="M12 13v4M8 21h8M10 17h4"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  sim: '<circle cx="12" cy="12" r="9"/><path d="m10 8.5 5 3.5-5 3.5z"/>',
  news: '<path d="M5 4h12a2 2 0 0 1 2 2v13a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
  pulse: '<path d="M20.5 8.5c0 5-8.5 11-8.5 11S3.5 13.5 3.5 8.5A4.5 4.5 0 0 1 12 6.7a4.5 4.5 0 0 1 8.5 1.8z"/><path d="M7 12h3l1.5-3 2 6 1.5-3H17"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  play: '<path d="m7 5 12 7-12 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  warn: '<path d="M12 3 2.5 20h19z"/><path d="M12 10v4M12 17h.01"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  power: '<path d="M12 3v9"/><path d="M6.4 6.4a8 8 0 1 0 11.2 0"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  inbox: '<path d="M3 13h5l1 3h6l1-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
};
const _iconTpl = {};
function icon(name, cls) {
  let t = _iconTpl[name];
  if (!t) {
    t = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    t.setAttribute("viewBox", "0 0 24 24");
    t.setAttribute("aria-hidden", "true");
    t.innerHTML = ICONS[name] || ICONS.info;
    _iconTpl[name] = t;
  }
  const c = t.cloneNode(true);
  if (cls) c.setAttribute("class", cls);
  return c;
}

/* ----------------------------------------------------------------- storage */
const LS = {
  get(k, d) { try { const v = localStorage.getItem("crimson." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("crimson." + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};

/* ----------------------------------------------------------------- formatting */
const isNum = (v) => v !== null && v !== undefined && v !== "" && !Number.isNaN(+v);
const F = {
  num(v, dp = 2) { return isNum(v) ? (+v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) : "—"; },
  int(v) { return isNum(v) ? Math.round(+v).toLocaleString("en-US") : "—"; },
  usd(v, dp = 2) { if (!isNum(v)) return "—"; const n = +v; return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }); },
  susd(v, dp = 2) { if (!isNum(v)) return "—"; const n = +v; return (n > 0 ? "+" : n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }); },
  cents(c, dp = 2) { return isNum(c) ? F.usd(+c / 100, dp) : "—"; },
  pct(v, dp = 2) { if (!isNum(v)) return "—"; const n = +v; return (n > 0 ? "+" : "") + n.toFixed(dp) + "%"; },
  pctp(v, dp = 1) { return isNum(v) ? (+v).toFixed(dp) + "%" : "—"; },
  compact(v) { if (!isNum(v)) return "—"; const n = +v, a = Math.abs(n); if (a >= 1e9) return (n / 1e9).toFixed(2) + "B"; if (a >= 1e6) return (n / 1e6).toFixed(2) + "M"; if (a >= 1e4) return (n / 1e3).toFixed(1) + "K"; return F.int(n); },
  cls(v) { return !isNum(v) || +v === 0 ? "" : +v > 0 ? "up" : "down"; },
  /* gateway timestamps are "naive" ns: render with UTC getters, no TZ shift */
  simTime(ns) { if (!isNum(ns) || !+ns) return "—"; return new Date(+ns / 1e6).toISOString().slice(11, 19); },
  simDate(ns) { if (!isNum(ns) || !+ns) return "—"; return new Date(+ns / 1e6).toISOString().slice(0, 10); },
  simDT(ns) { if (!isNum(ns) || !+ns) return "—"; return new Date(+ns / 1e6).toISOString().replace("T", " ").slice(0, 19); },
  /* ISO strings from CSV carry an offset: show their wall time as written */
  isoTime(s) { return s ? String(s).slice(11, 19) : "—"; },
  isoDT(s) { return s ? String(s).slice(0, 19).replace("T", " ") : "—"; },
  clock(d) { return (d || new Date()).toLocaleTimeString("en-GB", { hour12: false }); },
  ago(sec) {
    if (!isNum(sec)) return "—";
    const s = Math.max(0, Date.now() / 1000 - +sec);
    if (s < 5) return "just now";
    if (s < 90) return Math.round(s) + "s ago";
    if (s < 5400) return Math.round(s / 60) + "m ago";
    if (s < 129600) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  },
  ms(v) { return isNum(v) ? (+v >= 1000 ? (+v / 1000).toFixed(2) + " s" : Math.round(+v) + " ms") : "—"; },
  bytes(n) { if (!isNum(n)) return "—"; n = +n; if (n < 1024) return n + " B"; if (n < 1048576) return (n / 1024).toFixed(1) + " KB"; return (n / 1048576).toFixed(1) + " MB"; },
  dp(step) { return step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3; },
  ts(t) { return t ? new Date(t).toLocaleString("en-GB", { hour12: false }) : "—"; },
};

/* ----------------------------------------------------------------- API */
async function api(path, opts = {}) {
  const t0 = performance.now();
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), opts.timeout || 9000);
  try {
    const r = await fetch(path, {
      method: opts.method || "GET",
      headers: opts.body ? { "Content-Type": "application/json" } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctl.signal,
      cache: "no-store",
    });
    const ms = performance.now() - t0;
    let data = null;
    const ctype = r.headers.get("content-type") || "";
    if (ctype.includes("json")) { try { data = await r.json(); } catch (e) { data = null; } }
    else data = await r.text();
    return { ok: r.ok, status: r.status, data, ms, error: r.ok ? null : (data && data.error) || ("HTTP " + r.status) };
  } catch (e) {
    return { ok: false, status: 0, data: null, ms: performance.now() - t0, error: e.name === "AbortError" ? "timeout" : String(e.message || e) };
  } finally { clearTimeout(to); }
}

/* ----------------------------------------------------------------- store */
const Store = (() => {
  const P = { state: { bar_interval: 60, bar_length: 300, tape_limit: 120 } };
  const RES = {
    summary: { url: () => "/api/summary", every: 6000 },
    equity: { url: () => "/api/equity", every: 15000 },
    market: { url: () => "/api/market", every: 3000 },
    state: { url: () => `/api/state?tape_limit=${P.state.tape_limit}&bar_interval=${P.state.bar_interval}&bar_length=${P.state.bar_length}`, every: 2000 },
    fills: { url: () => "/api/fills", every: 5000 },
    decisions: { url: () => "/api/decisions?limit=400", every: 8000 },
    models: { url: () => "/api/models", every: 10000 },
    sim: { url: () => "/api/sim", every: 3000 },
    settings: { url: () => "/api/settings", every: 30000 },
    health: { url: () => "/api/health", every: 5000 },
    alerts: { url: () => "/api/alerts", every: 8000 },
    snapshots: { url: () => "/api/snapshots?limit=500", every: 30000 },
  };
  const S = {};
  for (const k of Object.keys(RES)) S[k] = { data: null, err: null, at: 0, ms: null, status: null, timer: 0, subs: new Set(), busy: false, n: 0 };
  const watchers = new Set();
  let failStreak = 0;
  const listeners = new Set();

  function ready(names) { return names.every((n) => S[n].at > 0); }
  function snapshot(names) {
    const D = {};
    for (const n of names) D[n] = S[n].data;
    D._err = {}; D._ms = {};
    for (const n of names) { D._err[n] = S[n].err; D._ms[n] = S[n].ms; }
    return D;
  }
  function notify(name) {
    for (const w of Array.from(watchers)) {
      if (w.names.includes(name) && ready(w.names)) w.schedule();
    }
  }
  async function load(name) {
    const s = S[name];
    if (!s || s.busy) return;
    s.busy = true;
    const r = await api(RES[name].url());
    s.busy = false;
    s.at = Date.now();
    s.ms = r.ms;
    s.status = r.status;
    if (r.ok && r.data !== null) { s.data = r.data; s.err = null; s.n++; failStreak = 0; }
    else { s.err = r.error || "failed"; if (r.status === 0) failStreak++; }
    for (const fn of listeners) fn(failStreak);
    notify(name);
  }
  function arm(name) {
    const s = S[name];
    clearTimeout(s.timer);
    if (!s.subs.size || document.hidden) return;
    s.timer = setTimeout(async () => { await load(name); arm(name); }, RES[name].every);
  }
  function start(name) {
    const s = S[name];
    if (s.subs.size === 1) { load(name).then(() => arm(name)); }
    else if (s.at === 0 && !s.busy) load(name).then(() => arm(name));
  }
  function stop(name) { const s = S[name]; if (!s.subs.size) clearTimeout(s.timer); }

  function watch(names, cb) {
    const id = Symbol("w");
    let raf = 0;
    const w = {
      names,
      schedule() {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; try { cb(snapshot(names)); } catch (e) { console.error("watch callback failed", e); App.reportError(e); } });
      },
    };
    watchers.add(w);
    for (const n of names) { S[n].subs.add(id); }
    for (const n of names) start(n);
    if (ready(names)) w.schedule();
    return function unwatch() {
      watchers.delete(w);
      if (raf) cancelAnimationFrame(raf);
      for (const n of names) { S[n].subs.delete(id); stop(n); }
    };
  }
  document.addEventListener("visibilitychange", () => {
    for (const n of Object.keys(S)) {
      if (!S[n].subs.size) continue;
      if (document.hidden) clearTimeout(S[n].timer);
      else { load(n).then(() => arm(n)); }
    }
  });
  return {
    P, S, watch,
    get(n) { return S[n]; },
    refresh(...names) { return Promise.all(names.map((n) => load(n))); },
    setParam(res, k, v) { P[res][k] = v; },
    onHealth(fn) { listeners.add(fn); },
  };
})();

/* ----------------------------------------------------------------- toasts */
const Toast = {
  show(msg, kind = "info", ms = 4200) {
    const root = $("#toasts");
    if (!root) return;
    const t = h("div", { class: "toast " + kind, role: "status" }, h("span", { class: "dot " + (kind === "ok" ? "ok" : kind === "bad" ? "bad" : kind === "warn" ? "warn" : "") }), h("div", null, msg));
    root.appendChild(t);
    while (root.children.length > 4) root.firstChild.remove();
    setTimeout(() => t.remove(), ms);
  },
};

/* ----------------------------------------------------------------- overlays
   Every overlay owns one history entry so the browser/phone Back button
   closes it instead of leaving the page.                                   */
const Overlay = (() => {
  const stack = [];
  let waiters = [];

  function focusables(root) { return $$('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])', root).filter((e) => e.offsetParent !== null); }

  function open(o) {
    const kind = o.kind || "modal";
    const id = "ov" + Date.now() + Math.random().toString(36).slice(2, 6);
    const body = h("div", { class: "ov-b" });
    const closeBtn = h("button", { class: "btn btn-ghost btn-icon btn-sm", "aria-label": "Close", onclick: () => close() }, icon("x"));
    const head = h("div", { class: "ov-h" }, h("h3", null, o.title || ""), o.headRight || null, closeBtn);
    const panel = h("div", { class: "ov " + kind, role: "dialog", "aria-modal": "true", "aria-label": o.title || "Dialog" }, kind === "sheet" ? h("div", { class: "grabber" }) : null, head, body, o.footer ? h("div", { class: "ov-f" }, o.footer) : null);
    const back = h("div", { class: "ov-back " + kind, onmousedown: (e) => { if (e.target === back) close(); } }, panel);
    const item = { id, back, panel, body, o, opener: document.activeElement };
    const ctl = { id, body, panel, close: () => close(item), setTitle: (t) => { $("h3", head).textContent = t; } };
    item.ctl = ctl;
    if (typeof o.render === "function") append(body, [o.render(ctl)]);
    $("#ov-root").appendChild(back);
    document.body.classList.add("ov-open");
    stack.push(item);
    const st = history.state && typeof history.state === "object" ? history.state : {};
    history.pushState({ idx: st.idx || 0, ov: id }, "", location.href);
    setTimeout(() => { const f = o.focus ? $(o.focus, panel) : (focusables(body)[0] || closeBtn); if (f) f.focus(); }, 30);
    return ctl;
  }

  function teardown(item) {
    const i = stack.indexOf(item);
    if (i >= 0) stack.splice(i, 1);
    item.back.remove();
    if (!stack.length) document.body.classList.remove("ov-open");
    try { if (item.o.onClose) item.o.onClose(); } catch (e) { console.error(e); }
    try { if (item.opener && item.opener.focus && document.contains(item.opener)) item.opener.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    if (!stack.length) { const w = waiters; waiters = []; w.forEach((fn) => fn()); }
  }

  function close(item) {
    item = item || stack[stack.length - 1];
    if (!item) return Promise.resolve();
    return new Promise((res) => {
      waiters.push(res);
      const st = history.state;
      if (st && st.ov === item.id) { history.back(); setTimeout(() => { if (stack.includes(item)) teardown(item); }, 400); }
      else teardown(item);
    });
  }

  window.addEventListener("popstate", () => {
    const st = history.state;
    // anything above the entry we landed on is no longer in history
    while (stack.length && (!st || st.ov !== stack[stack.length - 1].id)) {
      // landed on an entry that is not the top overlay's: close it
      teardown(stack[stack.length - 1]);
      if (st && st.ov && stack.some((s) => s.id === st.ov)) continue;
      break;
    }
  });
  document.addEventListener("keydown", (e) => {
    if (!stack.length) return;
    const top = stack[stack.length - 1];
    if (e.key === "Escape") { e.preventDefault(); close(top); }
    if (e.key === "Tab") {
      const f = focusables(top.panel);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  return { open, close, count: () => stack.length, closeAll: async () => { while (stack.length) await close(); } };
})();

/* promise-based confirm */
function confirmDialog(o) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const ctl = Overlay.open({
      kind: "modal", title: o.title || "Confirm",
      render: () => h("div", { class: "stack" }, typeof o.body === "string" ? h("p", { class: "muted" }, o.body) : o.body),
      footer: [
        h("button", { class: "btn", onclick: () => { finish(false); ctl.close(); } }, o.cancel || "Cancel"),
        h("button", { class: "btn " + (o.danger ? "btn-danger" : "btn-primary"), id: "confirm-ok", onclick: () => { finish(true); ctl.close(); } }, o.ok || "Confirm"),
      ],
      onClose: () => finish(false),
    });
  });
}

/* ----------------------------------------------------------------- app + router */
const App = (() => {
  const defs = [];
  const state = { cur: null, ctx: null, idx: 0, maxIdx: -1, scroll: {}, sawNav: false };
  const GROUPS = ["Trading", "Account", "Analysis", "Benchmark", "Monitor"];

  function page(def) { defs.push(def); }

  function match(hash) {
    const full = (hash || "").replace(/^#\/?/, "");
    const qi = full.indexOf("?");
    const raw = (qi >= 0 ? full.slice(0, qi) : full).replace(/\/+$/, "");
    const query = {};
    if (qi >= 0) for (const [k, v] of new URLSearchParams(full.slice(qi + 1))) query[k] = v;
    const parts = raw ? raw.split("/") : ["overview"];
    for (const d of defs) {
      const dp = d.path.split("/");
      if (dp.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < dp.length; i++) {
        if (dp[i][0] === ":") params[dp[i].slice(1)] = decodeURIComponent(parts[i]);
        else if (dp[i] !== parts[i]) { ok = false; break; }
      }
      if (ok) return { def: d, params, query };
    }
    return { def: defs.find((d) => d.id === "notfound"), params: {}, query };
  }

  /* Replace the current URL's query string without adding a history entry
     (keeps Back semantics: filters are shareable, not navigable steps). */
  function setQuery(patch) {
    const base = (location.hash || "#/overview").split("?")[0];
    const q = new URLSearchParams((location.hash.split("?")[1]) || "");
    for (const k of Object.keys(patch)) {
      const v = patch[k];
      if (v === null || v === undefined || v === "") q.delete(k);
      else q.set(k, String(v));
    }
    const s = q.toString();
    const url = location.pathname + location.search + "#" + base.replace(/^#/, "") + (s ? "?" + s : "");
    const st = history.state && typeof history.state === "object" ? history.state : { idx: 0 };
    history.replaceState(st, "", url);
  }

  function reportError(e) {
    App.errors.push(String(e && e.stack || e));
    if (App.errors.length > 50) App.errors.shift();
  }

  function trackIdx() {
    const st = history.state;
    if (st && typeof st.idx === "number") state.idx = st.idx;
    else { state.idx = ++state.maxIdx; history.replaceState({ idx: state.idx }, "", location.href); }
    state.maxIdx = Math.max(state.maxIdx, state.idx);
  }

  function destroyPage() {
    const c = state.ctx;
    if (!c) return;
    for (const fn of c._cleanups.splice(0)) { try { fn(); } catch (e) { console.error(e); } }
    state.ctx = null;
  }

  function makeCtx(def, params, el, query) {
    const ctx = {
      def, params, el, query: query || {}, _cleanups: [],
      watch(names, cb) { const u = Store.watch(names, cb); ctx._cleanups.push(u); return u; },
      cleanup(fn) { ctx._cleanups.push(fn); },
      every(ms, fn) { const t = setInterval(fn, ms); ctx._cleanups.push(() => clearInterval(t)); return t; },
      on(target, ev, fn, opt) { target.addEventListener(ev, fn, opt); ctx._cleanups.push(() => target.removeEventListener(ev, fn, opt)); },
      go(path) { location.hash = "#/" + path; },
      setQuery(patch) { App.setQuery(patch); },
    };
    return ctx;
  }

  function route() {
    const viaPop = !!(history.state && typeof history.state.idx === "number");
    const prevIdx = state.idx;
    if (state.cur) state.scroll[prevIdx + "|" + state.cur] = window.scrollY;
    trackIdx();
    const m = match(location.hash);
    destroyPage();
    const view = $("#view");
    view.replaceChildren();
    const el = h("div", { class: "page page-" + m.def.id });
    view.appendChild(el);
    const ctx = makeCtx(m.def, m.params, el, m.query);
    state.ctx = ctx;
    state.cur = location.hash || "#/overview";
    // remember recently visited pages (for the palette's Recent group)
    if (m.def.nav) {
      const key = "#/" + m.def.path;
      const rec = LS.get("recent", []).filter((p) => p !== key);
      rec.unshift(key);
      LS.set("recent", rec.slice(0, 6));
    }
    try { m.def.mount(ctx); }
    catch (e) {
      console.error("page mount failed", e); reportError(e);
      el.replaceChildren(h("div", { class: "panel" }, h("div", { class: "empty" }, h("div", { class: "ico" }, icon("warn")), h("b", null, "This page failed to load"), h("p", null, String(e.message || e)), h("button", { class: "btn", onclick: () => route() }, "Try again"))));
    }
    chrome(m.def, m.params);
    const idxAt = state.idx;
    const key = state.idx + "|" + state.cur;
    const y = viaPop && state.scroll[key] ? state.scroll[key] : 0;
    window.scrollTo(0, y);
    // late content (charts, async tables) changes page height after the
    // first paint — re-apply a few times while the route is still current
    if (y) {
      requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
      [350, 900, 1600].forEach((ms) => setTimeout(() => {
        if (state.cur === (location.hash || "#/overview") && state.idx === idxAt) window.scrollTo(0, y);
      }, ms));
    }
    document.dispatchEvent(new CustomEvent("crimson:route", { detail: { id: m.def.id, params: m.params, query: m.query } }));
  }

  /* title, breadcrumb, nav highlight, back button */
  function chrome(def, params) {
    const title = typeof def.title === "function" ? def.title(params) : def.title;
    $("#top-title").textContent = title;
    $("#top-crumb").textContent = def.crumb ? (typeof def.crumb === "function" ? def.crumb(params) : def.crumb) : def.group ? def.group + " · " + String(defs.filter((d) => d.nav).indexOf(def) + 1).padStart(2, "0") + " / " + defs.filter((d) => d.nav).length : "";
    document.title = title + " · CRIMSON";
    const navId = def.navId || def.id;
    $$(".nav-link, .b-item[data-id], .more-grid a").forEach((a) => a.classList.toggle("on", a.dataset.id === navId));
    // the "More" tab is highlighted when the page is not one of the four primaries
    const primaries = ["overview", "terminal", "portfolio", "leaderboard"];
    const more = $('.b-item[data-id="more"]');
    if (more) more.classList.toggle("on", !primaries.includes(navId));
    document.body.classList.toggle("can-back", !!def.parent);
  }

  function back() {
    const d = state.ctx && state.ctx.def;
    if (state.idx > 0) history.back();
    else location.hash = "#/" + ((d && d.parent) || "overview");
  }

  function buildShell() {
    const navDefs = defs.filter((d) => d.nav);
    const nav = $("#nav-scroll");
    for (const g of GROUPS) {
      const items = navDefs.filter((d) => d.group === g);
      if (!items.length) continue;
      nav.appendChild(h("div", { class: "nav-group" }, h("div", { class: "nav-title" }, g),
        items.map((d) => h("a", { class: "nav-link", href: "#/" + d.path, "data-id": d.id, "data-group": d.group, title: d.title }, icon(d.icon), h("span", { class: "lbl" }, d.title), d.id === "alerts" ? h("span", { class: "badge hide", id: "nav-alert-badge" }, "0") : null))));
    }
    const prim = [["overview", "Overview", "grid"], ["terminal", "Terminal", "candles"], ["portfolio", "Portfolio", "wallet"], ["leaderboard", "Ranking", "trophy"]];
    const bot = $("#bottom-in");
    for (const [id, label, ic] of prim) bot.appendChild(h("a", { class: "b-item", href: "#/" + id, "data-id": id }, icon(ic), h("span", null, label)));
    bot.appendChild(h("button", { class: "b-item", "data-id": "more", type: "button", onclick: openMore }, icon("more"), h("span", null, "More"), h("span", { class: "count hide", id: "more-badge" }, "0")));
  }

  function openMore() {
    const navDefs = defs.filter((d) => d.nav);
    Overlay.open({
      kind: "sheet", title: "All pages",
      render: (ctl) => {
        const root = h("div");
        for (const g of GROUPS) {
          const items = navDefs.filter((d) => d.group === g);
          if (!items.length) continue;
          root.appendChild(h("div", { class: "more-title" }, g));
          root.appendChild(h("div", { class: "more-grid" }, items.map((d) => h("a", { href: "#/" + d.path, "data-id": d.id, class: state.ctx && (state.ctx.def.navId || state.ctx.def.id) === d.id ? "on" : "", onclick: (e) => { e.preventDefault(); ctl.close().then(() => { location.hash = "#/" + d.path; }); } }, icon(d.icon), d.title))));
        }
        return root;
      },
    });
  }

  function openPalette() {
    if (Overlay.count()) return;
    const navDefs = defs.filter((d) => d.nav);
    let items = navDefs.map((d) => ({ label: d.title, grp: d.group, ic: d.icon, hash: "#/" + d.path }));
    const sm = Store.get("summary").data;
    if (sm && sm.leaderboard) for (const r of sm.leaderboard) items.push({ label: "Bot · " + r.bot, grp: "Bots", ic: "cpu", hash: "#/bots/" + encodeURIComponent(r.bot) });
    /* actions (real, confirmed operations — never decorative) */
    const mkt = App.market || {};
    const halted = !!(mkt.health && mkt.health.halted);
    const online = !!mkt.connected;
    if (!window.VIEW_ONLY) items.push(
      { label: online ? (halted ? "Resume trading" : "Engage kill switch") : "Kill switch (engine offline)", grp: "Actions", ic: "power",
        act: async () => {
          if (!online) { Toast.show("Trading engine is offline — the kill switch needs a reachable gateway.", "warn"); return; }
          if (halted) {
            const ok = await confirmDialog({ title: "Resume trading?", ok: "Resume", body: "New orders will be accepted again." });
            if (!ok) return;
            const r = await api("/api/kill-switch", { method: "POST", body: { action: "resume" } });
            if (r.ok && r.data && r.data.ok) { Toast.show("Trading resumed", "ok"); Store.refresh("market", "alerts", "state"); }
            else Toast.show("Failed: " + ((r.data && r.data.error) || r.error), "bad");
          } else {
            const ok = await confirmDialog({ title: "Engage kill switch?", danger: true, ok: "Halt trading", body: "The engine will reject every new order from every account until you resume." });
            if (!ok) return;
            const r = await api("/api/kill-switch", { method: "POST", body: { action: "halt" } });
            if (r.ok && r.data && r.data.ok) { Toast.show("Kill switch engaged — new orders are rejected", "warn"); Store.refresh("market", "alerts", "state"); }
            else Toast.show("Failed: " + ((r.data && r.data.error) || r.error), "bad");
          }
        } },
      { label: "Advance market +5 min", grp: "Actions", ic: "play",
        act: async () => {
          const sim = (Store.get("sim").data) || {}, gw = sim.gateway || {};
          if (!gw.connected) { Toast.show("The simulator cannot move time without the engine.", "warn"); return; }
          if (sim.running) { Toast.show("Auto-run is active — pause it on the Simulator page first.", "warn"); return; }
          const okc = await confirmDialog({ title: "Advance the market +5 minutes?", body: "The clock moves forward and the engine evaluates every agent at the new time.", ok: "Advance +5 min" });
          if (!okc) return;
          const r = await api("/api/market-advance", { method: "POST", body: { seconds: 300 }, timeout: 30000 });
          const d = r.data || {};
          if (r.ok && d.ok !== false && !d.error) { Toast.show("Advanced +5 min", "ok"); Store.refresh("sim", "market", "state", "fills"); }
          else Toast.show("Failed: " + (d.error || r.error), "bad");
        } },
      { label: "New order ticket", grp: "Actions", ic: "zap", hash: "#/terminal" },
    );
    /* recents (this browser, most recent first) */
    const recents = (LS.get("recent", [])).filter((p) => navDefs.some((d) => "#/" + d.path === p)).slice(0, 6);
    if (recents.length) {
      const seen = new Set();
      for (const p of recents) {
        const d = navDefs.find((x) => "#/" + x.path === p);
        if (!d || seen.has(d.title)) continue;
        seen.add(d.title);
        items.push({ label: d.title, grp: "Recent", ic: d.icon || "clock", hash: p, recent: true });
      }
    }
    let sel = 0, list;
    const render = (q) => {
      const ql = q.toLowerCase();
      const f = items.filter((i) => i.label.toLowerCase().includes(ql) || (i.grp || "").toLowerCase().includes(ql));
      sel = Math.min(sel, Math.max(0, f.length - 1));
      list.replaceChildren(...f.map((i, n) => h("div", { class: "pal-item" + (n === sel ? " on" : ""), role: "option", onclick: () => go(i) }, icon(i.ic), i.label, h("span", { class: "grp" }, i.grp))));
      list._f = f;
    };
    let ctl;
    const go = (i) => {
      if (i.act) { ctl.close().then(() => setTimeout(i.act, 60)); return; }
      ctl.close().then(() => { location.hash = i.hash; });
    };
    ctl = Overlay.open({
      kind: "modal", title: "Jump to…", focus: "input",
      render: () => {
        const inp = h("input", { class: "input", placeholder: "Type a page or bot name…", "aria-label": "Search pages", oninput: (e) => { sel = 0; render(e.target.value); }, onkeydown: (e) => {
          const f = list._f || [];
          if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(f.length - 1, sel + 1); render(inp.value); }
          else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); render(inp.value); }
          else if (e.key === "Enter" && f[sel]) { e.preventDefault(); go(f[sel]); }
        } });
        list = h("div", { class: "pal-list", role: "listbox" });
        const root = h("div", null, inp, list);
        render("");
        return root;
      },
    });
  }

  function init() {
    // preferences
    const prefs = LS.get("prefs", {});
    applyPrefs(prefs);
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    buildShell();
    window.addEventListener("hashchange", () => route(false));
    window.addEventListener("popstate", () => { /* overlays handle their own; routes use hashchange */ });
    // a back/forward that lands on an older entry with the same hash does not fire hashchange
    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      const typing = /INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable);
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) { e.preventDefault(); openPalette(); }
    });
    $("#btn-palette").addEventListener("click", openPalette);
    $("#btn-back").addEventListener("click", back);
    $("#btn-alerts").addEventListener("click", () => { location.hash = "#/alerts"; });
    $("#btn-menu").addEventListener("click", openMore);
    if (!location.hash) history.replaceState(null, "", location.pathname + location.search + "#/overview");
    // drop any stale overlay marker left in history by a reload
    if (history.state && history.state.ov) history.replaceState({ idx: history.state.idx || 0 }, "", location.href);
    route(false);
    startChrome();
  }

  /* global status chips + context pill + alert badge */
  function startChrome() {
    const chipEngine = $("#chip-engine"), chipKill = $("#chip-kill");
    const pill = $("#ctx-pill");
    Store.watch(["market", "alerts", "summary"], (D) => {
      const m = D.market || {};
      const on = !!m.connected;
      chipEngine.className = "chip " + (on ? "ok live" : "bad");
      chipEngine.replaceChildren(h("span", { class: "d" }), h("span", { class: "hide-sm" }, on ? "Engine online" : "Engine offline"));
      chipEngine.title = on ? "Trading engine is reachable" : "Trading engine (ABIDES gateway) is not reachable";
      const halted = !!(m.health && m.health.halted);
      chipKill.classList.toggle("hide", !halted);
      const unread = unreadAlerts(D.alerts);
      const badge = $("#alert-count");
      badge.textContent = unread > 9 ? "9+" : String(unread);
      badge.classList.toggle("hide", unread === 0);
      const nb = $("#nav-alert-badge");
      if (nb) { nb.textContent = String(unread); nb.classList.toggle("hide", unread === 0); }
      const mb = $("#more-badge");
      if (mb) { mb.textContent = String(unread); mb.classList.toggle("hide", unread === 0); }
      App.market = m;
      App.summary = D.summary || App.summary;
      paintPill();
    });
    /* session-scoped uptime probes: one tick per health poll (every 5 s) */
    App.uptime = { at: [], dash: [], gw: [], db: [], runner: [], res: [] };
    Store.watch(["health"], (D) => {
      const hd = D.health || {};
      const t = Date.now();
      App.health = hd;
      const ring = (arr, ok) => { arr.push({ t, ok }); if (arr.length > 240) arr.shift(); };
      ring(App.uptime.at, true);
      ring(App.uptime.dash, !!(hd.dashboard && hd.dashboard.ok));
      ring(App.uptime.gw, !!(hd.gateway && hd.gateway.ok));
      ring(App.uptime.db, !!(hd.decision_db && hd.decision_db.ok));
      /* runner ok while it runs, while the user paused it, or before it was ever started (paused by design) */
      ring(App.uptime.runner, hd.sim ? (!!hd.sim.running || hd.sim.stopped_reason === "paused" || hd.sim.started_at == null) : false);
      ring(App.uptime.res, !!(hd.results && Object.values(hd.results).some(Boolean)));
      paintPill();
      document.dispatchEvent(new CustomEvent("crimson:health"));
    });
    if (pill) pill.addEventListener("click", openSessionPanel);
    const tick = () => paintPill();
    tick(); setInterval(tick, 1000);
    Store.onHealth((streak) => {
      const bar = $("#offline-bar");
      if (bar) bar.classList.toggle("hide", streak < 3);
    });
  }

  /* Context pill: sim date · clock · day · open state · data freshness */
  function paintPill() {
    const pill = $("#ctx-pill");
    if (!pill) return;
    const m = App.market || {}, on = !!m.connected;
    const ss = m.session;
    const setDate = $("#ctx-date"), setTime = $("#ctx-time"), setDay = $("#ctx-day"),
      setOpen = $("#ctx-open"), setFresh = $("#ctx-fresh");
    if (setDate) setDate.textContent = on && m.time_ns ? F.simDate(m.time_ns) : (ss && ss.day_date) || "—";
    if (setTime) setTime.textContent = on && m.time_ns ? F.simTime(m.time_ns) : F.clock();
    if (setDay) setDay.textContent = ss ? "day " + ((ss.day_index ?? 0) + 1) + "/" + (ss.days_total ?? "—") : "—";
    if (setOpen) {
      const open = !!(ss && ss.is_open);
      setOpen.className = "ctx-seg ctx-open " + (on && ss ? (open ? "up" : "warn") : "faint");
      setOpen.textContent = on && ss ? (open ? "● OPEN" : "● CLOSED") : "● —";
      setOpen.title = on && ss ? (open ? "Simulated session is open" : "Simulated session is closed") : "Engine offline — session state unknown";
    }
    if (setFresh) {
      /* freshest successful poll across the core resources */
      let newest = 0;
      for (const n of ["summary", "market", "state", "equity"]) {
        const s = Store.S[n];
        if (s && s.at && !s.err) newest = Math.max(newest, s.at);
      }
      const age = newest ? Math.round((Date.now() - newest) / 1000) : null;
      setFresh.textContent = age === null ? "no data" : age < 5 ? "live" : "data " + F.ago(newest / 1000).replace(" ago", "");
      setFresh.className = "ctx-seg ctx-fresh " + (age === null ? "bad" : age > 30 ? "warn" : "up");
    }
    pill.classList.toggle("offline", !on);
  }

  /* Session panel behind the context pill: scope, session timeline, freshness */
  function openSessionPanel() {
    const m = App.market || {}, on = !!m.connected, ss = m.session;
    const freshRows = () => Object.keys(Store.S).map((n) => {
      const s = Store.S[n];
      const ok = s.at > 0 && !s.err;
      return ["/api/" + (n === "state" ? "state" : n),
        !s.at ? "not polled yet" : ok ? F.ago(s.at / 1000) + (s.ms != null ? " · " + F.ms(s.ms) : "") : (s.err || "failed"),
        !s.at ? "faint" : ok ? "up" : "bad"];
    });
    Overlay.open({
      kind: "sheet", title: "Session & data context",
      render: () => h("div", { class: "stack" },
        U.note("crim", h("b", null, "Scope: "), "ABIDES ABM · paper / simulated · one instrument. Times are the engine's simulated clock, not the wall clock."),
        ss ? U.kv([
          ["Sim date", ss.day_date || F.simDate(m.time_ns)],
          ["Sim time", on ? F.simDT(m.time_ns) : "—"],
          ["Session", ss.is_open ? "Open" : "Closed", ss.is_open ? "up" : "warn"],
          ["Day", `${(ss.day_index ?? 0) + 1} / ${ss.days_total ?? "—"}`],
          ["Opens", F.simDT(ss.open_ns)],
          ["Closes", F.simDT(ss.close_ns)],
          ["Next open", F.simDT(ss.next_open_ns)],
        ]) : U.empty("clock", "No session info", on ? "The gateway did not report a session." : "Engine offline — session state is unknown until the gateway is back."),
        h("div", { class: "lab" }, "Data freshness (this browser session)"),
        U.table({ rows: freshRows().map((r) => ({ ep: r[0], st: r[1], cls: r[2] })), sortable: false, compact: true, cards: false,
          cols: [{ k: "ep", label: "Endpoint", cls: "mono" }, { k: "st", label: "Last update", render: (r) => h("span", { class: r.cls }, r.st) }] }).el,
        h("div", { class: "row" },
          U.drawerLink("#/markets", "Markets", "btn btn-sm"),
          U.drawerLink("#/simulator", "Simulator", "btn btn-sm"),
          U.drawerLink("#/health", "System health", "btn btn-sm")),
        h("p", { class: "tiny faint" }, "Freshness is measured from this browser's own poll timestamps — no server-side claims.")),
    });
  }

  function readSet() { return new Set(LS.get("alerts.read", [])); }
  function unreadAlerts(d) {
    if (!d || !d.alerts) return 0;
    const r = readSet();
    return d.alerts.filter((a) => !r.has(a.id)).length;
  }
  function applyPrefs(p) {
    document.body.dataset.density = p.density || "comfortable";
    document.body.dataset.motion = p.motion === "off" ? "off" : "on";
    document.body.dataset.bg = p.bg === "off" ? "off" : "on";
  }

  return { page, init, back, openPalette, openMore, reportError, errors: [], market: null, summary: null, health: null, uptime: null, setQuery, applyPrefs, readSet, unreadAlerts, get idx() { return state.idx; }, defs };
})();

window.addEventListener("error", (e) => App.reportError(e.error || e.message));
window.addEventListener("unhandledrejection", (e) => App.reportError(e.reason));
