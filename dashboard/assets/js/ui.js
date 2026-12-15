/* ============================================================================
   CRIMSON ui: reusable building blocks shared by every page.
   ========================================================================== */
"use strict";

const U = {};

U.panel = function (title, o = {}) {
  const head = (title || o.tools || o.sub) ? h("div", { class: "panel-h" },
    h("h3", null, o.icon ? icon(o.icon) : null, title, o.sub ? h("span", { class: "sub" }, o.sub) : null),
    o.tools ? h("div", { class: "tools" }, o.tools) : null) : null;
  const body = h("div", { class: "panel-b " + (o.flush ? "flush " : "") + (o.tight ? "tight " : "") + (o.bodyCls || "") }, o.body);
  return h("section", { class: "panel " + (o.cls || ""), id: o.id }, head, body, o.foot ? h("div", { class: "panel-f" }, o.foot) : null);
};

U.kpi = function (o) {
  const el = h("div", { class: "panel kpi" + (o.bad ? " k-bad" : ""), title: o.title || null },
    h("div", { class: "lbl" }, o.label, o.chip || null),
    h("div", { class: "val " + (o.cls || "") }, o.value === undefined ? "—" : o.value),
    o.spark ? h("div", { class: "spark-wrap", style: { height: "26px" } }, o.spark) : null,
    h("div", { class: "sub" }, o.sub || " "));
  return el;
};
/* update a kpi built by U.kpi without re-creating it */
U.kpiSet = function (el, o) {
  const v = $(".val", el); v.textContent = o.value; v.className = "val " + (o.cls || "");
  const s = $(".sub", el); s.textContent = o.sub || " ";
  el.classList.toggle("k-bad", !!o.bad);
  if (o.spark !== undefined) { const w = $(".spark-wrap", el); if (w) w.replaceChildren(o.spark); }
};

U.chip = (text, kind, live) => h("span", { class: "chip " + (kind || "") + (live ? " live" : "") }, h("span", { class: "d" }), text);

U.empty = function (ic, title, text, action) {
  return h("div", { class: "empty" }, h("div", { class: "ico" }, icon(ic || "inbox")), h("b", null, title), text ? h("p", null, text) : null, action || null);
};

U.note = (kind, ...kids) => h("div", { class: "note " + (kind || "") }, icon(kind === "ok" ? "check" : kind === "bad" || kind === "warn" ? "warn" : "info"), h("div", null, ...kids));

U.skeleton = function (rows = 3) {
  return h("div", { class: "skel-stack", "aria-busy": "true", "aria-label": "Loading" }, Array.from({ length: rows }, (_, i) => h("div", { class: "skel", style: { width: (92 - i * 11) + "%", height: "16px" } })));
};

U.pageHead = function (title, desc, actions) {
  return h("div", { class: "page-head" }, h("div", null, h("h2", null, title), desc ? h("p", null, desc) : null), actions ? h("div", { class: "page-actions row" }, actions) : null);
};

U.seg = function (options, value, onChange, cls) {
  const el = h("div", { class: "seg " + (cls || ""), role: "group" });
  const render = (v) => {
    el.replaceChildren(...options.map((o) => {
      const opt = typeof o === "object" ? o : { v: o, l: String(o) };
      return h("button", { type: "button", class: (opt.v === v ? "on " : "") + (opt.cls || ""), "aria-pressed": String(opt.v === v), onclick: () => { render(opt.v); onChange(opt.v); } }, opt.l);
    }));
  };
  render(value);
  el.set = render;
  return el;
};

U.tabs = function (tabs, value, onChange) {
  const el = h("div", { class: "tabs", role: "tablist" });
  const render = (v) => {
    el.replaceChildren(...tabs.map((t) => h("button", { type: "button", role: "tab", class: t.v === v ? "on" : "", "aria-selected": String(t.v === v), "data-tab": t.v, onclick: () => { render(t.v); onChange(t.v); } }, t.l, t.n !== undefined ? h("span", { class: "n" }, String(t.n)) : null)));
  };
  render(value);
  el.set = render; el.setCounts = (m) => { $$("button", el).forEach((b) => { const n = m[b.dataset.tab]; const s = $(".n", b); if (s && n !== undefined) s.textContent = String(n); }); };
  return el;
};

/* table: cols [{k,label,num,cls,render(row),sort(row),hide}] rows [] */
U.table = function (o) {
  const state = { key: o.sortKey || null, dir: o.sortDir || -1 };
  const wrap = h("div", { class: "tbl-wrap" + (o.scrollY ? " tbl-scroll-y" : "") });
  function paint() {
    let rows = (o.rows || []).slice();
    if (state.key) {
      const col = o.cols.find((c) => c.k === state.key);
      if (col) { const get = col.sort || ((r) => r[col.k]); rows.sort((a, b) => { const x = get(a), y = get(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (typeof x === "string" ? x.localeCompare(y) : x - y) * state.dir; }); }
    }
    if (o.limit) rows = rows.slice(0, o.limit);
    if (!rows.length) { wrap.replaceChildren(o.empty || U.empty("inbox", "Nothing here yet")); return; }
    const head = h("tr", null, o.cols.map((c) => h("th", { class: (c.num ? "num " : "") + (c.sortable !== false && o.sortable !== false && (c.sort || c.k) ? "sortable " : "") + (c.cls || ""), onclick: c.sortable === false || o.sortable === false ? null : () => { if (state.key === c.k) state.dir *= -1; else { state.key = c.k; state.dir = c.num ? -1 : 1; } paint(); }, "aria-sort": state.key === c.k ? (state.dir > 0 ? "ascending" : "descending") : null }, c.label, state.key === c.k ? h("span", { class: "arr" }, state.dir > 0 ? "▲" : "▼") : null)));
    const body = rows.map((r) => {
      const tr = h("tr", { class: (o.onRow ? "click " : "") + (o.rowCls ? o.rowCls(r) || "" : ""), tabindex: o.onRow ? "0" : null, onclick: o.onRow ? () => o.onRow(r) : null, onkeydown: o.onRow ? (e) => { if (e.key === "Enter") o.onRow(r); } : null });
      for (const c of o.cols) {
        const v = c.render ? c.render(r) : r[c.k];
        tr.appendChild(h("td", { class: (c.num ? "num " : "") + (c.cls || ""), "data-label": c.label }, v === undefined || v === null || v === "" ? "—" : v));
      }
      return tr;
    });
    wrap.replaceChildren(h("table", { class: "tbl " + (o.compact ? "compact " : "") + (o.cards === false ? "" : "cards ") + (o.cls || "") }, h("thead", null, head), h("tbody", null, body)));
  }
  paint();
  return { el: wrap, update(rows) { o.rows = rows; paint(); }, state };
};

U.kv = (pairs) => h("dl", { class: "kv" }, pairs.map(([k, v, cls]) => [h("dt", null, k), h("dd", { class: cls || "" }, v === undefined || v === null || v === "" ? "—" : v)]));

U.field = (label, input, hint) => h("div", { class: "field" }, h("label", null, label), input, hint ? h("div", { class: "tiny faint" }, hint) : null);

U.sw = function (checked, onChange, o = {}) {
  const inp = h("input", { type: "checkbox", checked: !!checked, disabled: !!o.disabled, "aria-label": o.label || "toggle", onchange: (e) => onChange(e.target.checked, e) });
  return h("label", { class: "switch", title: o.title || null }, inp, h("i"));
};

U.copy = async function (text, label) {
  try { await navigator.clipboard.writeText(text); Toast.show((label || "Copied") + " to clipboard", "ok", 2000); }
  catch (e) {
    const ta = h("textarea", { style: { position: "fixed", opacity: 0 } }, text); document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); Toast.show((label || "Copied") + " to clipboard", "ok", 2000); } catch (x) { Toast.show("Copy failed — select the text and copy manually", "bad"); }
    ta.remove();
  }
};
U.copyBlock = (text, label) => h("div", { class: "copyrow" }, h("pre", { class: "code" }, text), h("button", { class: "btn btn-icon", "aria-label": "Copy command", title: "Copy", onclick: () => U.copy(text, label) }, icon("copy")));

U.csvBtn = (name, label) => h("a", { class: "btn btn-sm", href: "/api/export/" + name, download: name + ".csv" }, icon("download"), label || "CSV");

U.offline = function (what) {
  return U.note("warn", h("b", null, "Trading engine offline. "), what || "Live market data is unavailable. Recorded benchmark data is shown where it exists.");
};

U.botLink = (name) => h("a", { href: "#/bots/" + encodeURIComponent(name), class: "crim", style: { fontWeight: 650 } }, name);

U.sideChip = (s) => h("span", { class: "chip " + (s === "buy" ? "ok" : "bad") }, String(s || "").toUpperCase());
U.statusChip = function (s) {
  const m = { ok: "ok", hold: "", invalid: "warn", error: "bad", filled: "ok", open: "crim", accepted: "crim", partially_filled: "warn", cancelled: "", cancel_requested: "warn", rejected: "bad" };
  return h("span", { class: "chip " + (m[s] || "") }, String(s || "—"));
};

/* generic CSV for client-side exports */
U.downloadCSV = function (name, rows) {
  if (!rows || !rows.length) { Toast.show("Nothing to export", "warn"); return; }
  const cols = Object.keys(rows[0]);
  const esc = (v) => { v = v === null || v === undefined ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const txt = [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
  const a = h("a", { href: URL.createObjectURL(new Blob([txt], { type: "text/csv" })), download: name });
  document.body.appendChild(a); a.click(); a.remove();
};

/* shared data helpers */
const D = {
  bots(sum) { return (sum && sum.leaderboard) || []; },
  curves(eq) { return M.groupEquity(eq && eq.equity); },
  live(market) { return !!(market && market.connected); },
  /* accounts dict -> array with computed equity at mid */
  accounts(market, st) {
    const src = (st && st.accounts) || (market && market.accounts) || {};
    const mk = (st && st.market) || (market && market.market) || {};
    const mid = (mk.mid_cents || mk.last_trade_cents || 0) / 100, sym = mk.symbol || "ABM";
    return Object.keys(src).map((name) => {
      const a = src[name], pos = a.positions || {}, qty = pos[sym] || 0, cash = a.cash_usd !== undefined ? a.cash_usd : (a.cash_cents || 0) / 100;
      const start = (a.starting_cash_cents || 0) / 100;
      return { name, cash, qty, mid, value: qty * mid, equity: cash + qty * mid, start, pnl: start ? cash + qty * mid - start : null, reserved: (a.reserved_buy_cents || 0) / 100, short: !!a.short_enabled, symbol: sym };
    });
  },
};

/* ---- shared series helpers ---- */
D.color = function (name) { let x = 0; for (let i = 0; i < name.length; i++) x = (x * 31 + name.charCodeAt(i)) >>> 0; return C.series[x % C.series.length]; };
D.eqSeries = (curves, pct, only) => Object.keys(curves).filter((n) => !only || only.includes(n)).sort().map((n) => ({ name: n, color: D.color(n), points: curves[n].map((p) => [p.i, pct ? (p.equity / curves[n][0].equity - 1) * 100 : p.equity]) }));
D.retPct = (r) => (r && r.equity != null && r.start_equity ? (r.equity / r.start_equity - 1) * 100 : null);
D.recordedNote = function (sum) {
  if (!sum || sum.data_source !== "recorded") return null;
  return U.note("crim", h("b", null, "Recorded benchmark data. "), "Figures come from the last saved run (", F.ago(Date.parse(sum.recorded_at) / 1000), "), not from a live session.");
};
D.sessionChip = function (s) {
  if (!s) return null;
  return U.chip(s.is_open ? "Session open" : "Session closed", s.is_open ? "ok" : "warn");
};
D.prices = (mkt) => (mkt && mkt.prices ? mkt.prices.map((r) => [+r.iteration, +r.mid_cents / 100]) : []);

D.botRows = function (sum, eq) {
  const curves = D.curves(eq);
  return D.bots(sum).map((r, i) => {
    const c = curves[r.bot] || [], m = c.length ? M.full(c) : null;
    return Object.assign({}, r, { rank: i + 1, ret: D.retPct(r), m, curve: c });
  });
};
D.watchGet = () => LS.get("watch", ["sym:ABM"]);
D.watchSet = (v) => LS.set("watch", v);
