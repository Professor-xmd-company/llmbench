/* ============================================================================
   CRIMSON DARK — app core: router, API client, shared UI primitives.
   Vanilla JS, no build step (existing architecture preserved).
   ========================================================================== */
"use strict";

const App = (() => {

  /* ---------------------------------------------------------- page registry */
  const pages = {};
  let current = null;          // { id, timerIds: [], cleanups: [] }

  function page(id, def) { pages[id] = def; }

  /* ---------------------------------------------------------- formatting */
  const fmt = {
    money(v, dp = 2) {
      if (v === null || v === undefined || v === "" || Number.isNaN(+v)) return "—";
      const n = +v;
      const s = Math.abs(n).toLocaleString("en-US",
        { minimumFractionDigits: dp, maximumFractionDigits: dp });
      return (n < 0 ? "-$" : "$") + s;
    },
    num(v, dp = 2) {
      if (v === null || v === undefined || v === "" || Number.isNaN(+v)) return "—";
      return (+v).toLocaleString("en-US",
        { minimumFractionDigits: dp, maximumFractionDigits: dp });
    },
    int(v) {
      if (v === null || v === undefined || v === "" || Number.isNaN(+v)) return "—";
      return Math.round(+v).toLocaleString("en-US");
    },
    pct(v, dp = 2) {
      if (v === null || v === undefined || v === "" || Number.isNaN(+v)) return "—";
      const n = +v;
      return (n > 0 ? "+" : "") + n.toFixed(dp) + "%";
    },
    px(v, dp = 2) {
      if (v === null || v === undefined || v === "" || Number.isNaN(+v)) return "—";
      return "$" + (+v).toLocaleString("en-US",
        { minimumFractionDigits: dp, maximumFractionDigits: dp });
    },
    qty(v) {
      if (v === null || v === undefined || v === "" || Number.isNaN(+v)) return "—";
      return (+v).toLocaleString("en-US");
    },
    time(ns) {
      if (!ns) return "—";
      return new Date(Number(ns) / 1e6).toLocaleTimeString("en-GB",
        { hour12: false });
    },
    dateTime(v) {
      if (!v) return "—";
      const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
      if (Number.isNaN(d.getTime())) return String(v);
      return d.toLocaleString("en-GB", { hour12: false });
    },
    ago(iso) {
      if (!iso) return "—";
      const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
      if (s < 60) return Math.round(s) + "s ago";
      if (s < 3600) return Math.round(s / 60) + "m ago";
      if (s < 86400) return Math.round(s / 3600) + "h ago";
      return Math.round(s / 86400) + "d ago";
    },
    signClass(v) {
      const n = +v;
      if (!n || Number.isNaN(n)) return "";
      return n > 0 ? "pos" : "neg";
    },
    date8(ns) {
      if (!ns) return "—";
      const d = new Date(Number(ns) / 1e6);
      return d.toISOString().slice(0, 10);
    },
  };

  /* ---------------------------------------------------------- toasts */
  function toast(title, detail, kind = "info", ms = 4200) {
    const root = document.getElementById("toasts");
    const el = document.createElement("div");
    el.className = "toast " + (kind === "info" ? "" : kind);
    el.innerHTML = `<div class="grow"><b></b><span class="t-detail"></span></div>`;
    el.querySelector("b").textContent = title;
    el.querySelector(".t-detail").textContent = detail || "";
    root.appendChild(el);
    setTimeout(() => {
      el.style.transition = "opacity .25s, transform .25s";
      el.style.opacity = "0";
      el.style.transform = "translateX(12px)";
      setTimeout(() => el.remove(), 260);
    }, ms);
  }

  /* ---------------------------------------------------------- modal */
  function modal({ title, bodyHTML, footHTML, onMount, width }) {
    const root = document.getElementById("modal-root");
    root.innerHTML = "";
    const veil = document.createElement("div");
    veil.className = "modal-veil";
    veil.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" ${width ? `style="width:min(${width}px,100%)"` : ""}>
        <div class="modal-head"><div class="modal-title"></div>
          <button class="btn btn-ghost btn-sm x" data-close aria-label="Close">✕</button></div>
        <div class="modal-body">${bodyHTML || ""}</div>
        <div class="modal-foot">${footHTML || ""}</div>
      </div>`;
    const close = () => { root.innerHTML = ""; };
    veil.addEventListener("click", e => {
      if (e.target === veil || e.target.closest("[data-close]")) close();
    });
    document.addEventListener("keydown", function esc(e) {
      if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); }
    });
    root.appendChild(veil);
    veil.querySelector(".modal-title").textContent = title || "";
    if (onMount) onMount(veil, close);
    return close;
  }

  /* confirm dialog — used by kill switch and destructive actions */
  function confirmDialog({ title, bodyHTML, confirmLabel = "Confirm",
                           danger = true, onConfirm }) {
    return modal({
      title,
      bodyHTML,
      footHTML: `
        <button class="btn" data-close>Cancel</button>
        <button class="btn ${danger ? "btn-primary" : "btn-success"}" data-confirm>${confirmLabel}</button>`,
      onMount(veil, close) {
        veil.querySelector("[data-confirm]").addEventListener("click", async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.innerHTML = `<span class="spin"></span> Working…`;
          try {
            await onConfirm(veil, close);
          } catch (err) {
            toast("Action failed", String(err && err.message || err), "err");
            btn.disabled = false;
            btn.textContent = confirmLabel;
          }
        });
      },
    });
  }

  /* ---------------------------------------------------------- states */
  function stateBlock(icon, title, detail, actionHTML = "") {
    return `<div class="state">
      <div class="state-icon">${icon}</div>
      <div class="state-title">${title}</div>
      <div class="state-detail">${detail || ""}</div>
      ${actionHTML}
    </div>`;
  }
  function skeletonRows(n = 5) {
    let s = "";
    for (let i = 0; i < n; i++)
      s += `<div class="skeleton sk-line ${["w80", "w60", "w40"][i % 3]}"></div>`;
    return s;
  }
  function emptyTable(cols, msg) {
    return `<tr><td colspan="${cols}"><div class="tbl-empty">${msg}</div></td></tr>`;
  }

  /* ---------------------------------------------------------- API client */
  async function api(path, { method = "GET", body, timeout = 9000 } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      let data = null;
      const text = await res.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!res.ok) {
        const msg = (data && (data.error || data.message)) ||
          `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(t);
    }
  }

  /* polling helper: registers an interval on the active page */
  function poll(fn, ms) {
    fn();
    const id = setInterval(fn, ms);
    if (current) current.timerIds.push(id);
    return id;
  }
  function everySecond(fn) { return poll(fn, 1000); }

  /* ---------------------------------------------------------- shared state */
  const state = {
    health: null,       // last /api/health
    settings: null,     // last /api/settings (cached)
    alerts: [],
    mode: "SIM",        // SIM | DEMO | LIVE (badge)
    simRunning: false,
  };

  const MODES = { SIM: "mode-sim", DEMO: "mode-demo", LIVE: "mode-live" };

  function setMode(m) {
    state.mode = m;
    const chip = document.getElementById("mode-chip");
    chip.className = "mode-chip " + (MODES[m] || MODES.SIM);
    chip.textContent = "MODE · " + m;
    chip.title = m === "LIVE"
      ? "Live LLM trading session detected"
      : m === "DEMO"
        ? "Demo data — clearly labeled, not a live session"
        : "Recorded / simulated data (paper trading only)";
  }

  async function refreshHealth() {
    try {
      const h = await api("/api/health");
      state.health = h;
      const halted = !!(h.gateway && h.gateway.detail && h.gateway.detail.halted);
      document.getElementById("halt-chip").classList.toggle("on", halted);
    } catch (e) {
      state.health = { gateway: { ok: false, error: String(e.message || e) } };
      document.getElementById("halt-chip").classList.add("on");
    }
  }

  async function refreshAlerts() {
    try {
      const d = await api("/api/alerts");
      state.alerts = (d && d.alerts) || [];
      const crit = state.alerts.filter(a => a.level === "critical").length;
      const warn = state.alerts.filter(a => a.level === "warning").length;
      const n = crit + warn;
      const el = document.getElementById("alert-count");
      el.textContent = String(n);
      el.classList.toggle("calm", n === 0);
      document.getElementById("alert-pill").title =
        n === 0 ? "No open warnings" : state.alerts.map(a => a.title).join(" · ");
    } catch { /* alerts are non-critical */ }
  }

  async function getSettings(force = false) {
    if (state.settings && !force) return state.settings;
    state.settings = await api("/api/settings");
    return state.settings;
  }

  /* ---------------------------------------------------------- nav */
  const NAV = [
    { group: "Terminal", items: [
      ["01-overview", "◎", "Overview"],
      ["02-terminal", "⌁", "Trade Terminal"],
      ["03-markets", "▤", "Markets"],
      ["04-watchlist", "☆", "Watchlist"],
      ["05-screener", "⌕", "Screener"],
    ]},
    { group: "Portfolio", items: [
      ["06-portfolio", "◈", "Portfolio"],
      ["07-orders", "⇄", "Orders & Fills"],
    ]},
    { group: "Benchmark", items: [
      ["08-analytics", "◔", "Analytics"],
      ["09-risk", "⚠", "Risk"],
      ["10-llm-bots", "⬡", "LLM Bots"],
      ["11-leaderboard", "🥇", "Leaderboard"],
      ["12-decision-log", "☰", "Decision Log"],
    ]},
    { group: "Environment", items: [
      ["13-simulator", "⚙", "Market Simulator"],
      ["14-news", "✦", "News & Events"],
      ["15-alerts", "⚑", "Alerts"],
      ["16-reports", "⇩", "Reports"],
      ["17-health", "♥", "System Health"],
      ["18-settings", "🛠", "Settings"],
    ]},
  ];

  function buildNav() {
    const nav = document.getElementById("nav");
    nav.innerHTML = NAV.map(g => `
      <div class="nav-group-label">${g.group}</div>
      ${g.items.map(([id, ico, label], i) => `
        <a class="nav-item" data-nav="${id}" href="#/${id}">
          <span class="nav-ico">${ico}</span>
          <span>${label}</span>
          <span class="nav-num">${id.slice(0, 2)}</span>
        </a>`).join("")}
    `).join("");
  }

  /* ---------------------------------------------------------- router */
  function parseHash() {
    const h = (location.hash || "").replace(/^#\/?/, "");
    return pages[h] ? h : "01-overview";
  }

  function stopCurrent() {
    if (!current) return;
    current.timerIds.forEach(clearInterval);
    current.cleanups.forEach(fn => { try { fn(); } catch (e) { /* noop */ } });
    current = null;
  }

  async function render(id) {
    stopCurrent();
    const def = pages[id];
    if (!def) return;
    current = { id, timerIds: [], cleanups: [] };

    document.querySelectorAll("[data-nav]").forEach(a =>
      a.classList.toggle("active", a.dataset.nav === id));
    document.getElementById("page-title").textContent = def.title;
    document.getElementById("page-kicker").textContent =
      id.slice(0, 2) + " / 18" + (def.kicker ? " · " + def.kicker : "");
    document.title = def.title + " — Crimson Terminal";

    const view = document.getElementById("view");
    view.innerHTML = `<div class="panel"><div class="panel-body">${skeletonRows(6)}</div></div>`;
    try {
      await def.render(view, current);
    } catch (err) {
      view.innerHTML = stateBlock("⚠", "Page failed to load",
        String(err && err.message || err),
        `<button class="btn mt8" onclick="location.reload()">Retry</button>`);
      console.error("page render failed:", id, err);
    }
    // close drawer on navigation (mobile)
    document.getElementById("sidebar").classList.remove("open");
  }

  function start() {
    buildNav();
    // halftone canvas is prepended by Halftone(); keep it behind content
    const hc = document.getElementById("halftone-canvas");
    if (hc) hc.style.zIndex = "0";

    window.addEventListener("hashchange", () => render(parseHash()));

    // burger drawer
    document.getElementById("burger").addEventListener("click", () =>
      document.getElementById("sidebar").classList.toggle("open"));

    // clock (terminal feel)
    const tick = () => {
      document.getElementById("clock").textContent =
        new Date().toLocaleTimeString("en-GB", { hour12: false }) + " EAT";
    };
    tick();
    setInterval(tick, 1000);

    // alerts pill → alerts page
    document.getElementById("alert-pill").addEventListener("click", () =>
      (location.hash = "#/15-alerts"));

    setMode("SIM");
    refreshHealth();
    refreshAlerts();
    setInterval(refreshHealth, 8000);
    setInterval(refreshAlerts, 20000);

    render(parseHash());
  }

  /* ---------------------------------------------------------- exports */
  return {
    start, page, api, fmt, toast, modal, confirmDialog,
    stateBlock, skeletonRows, emptyTable, poll, everySecond,
    state, setMode, refreshHealth, refreshAlerts, getSettings,
    get pages() { return pages; },
  };
})();
