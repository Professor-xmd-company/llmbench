/* ============================================================================
   CRIMSON charts: HiDPI canvas charts without any library.
   candles(+volume, MA, order lines), lines/area, bars, depth; SVG donut/spark.
   ========================================================================== */
"use strict";

const C = {
  up: "#2FD592", down: "#FF6B78", crim: "#DC143C", warn: "#F4B456",
  grid: "rgba(255,255,255,.06)", axis: "rgba(255,255,255,.34)", ink: "#f2eff5", ink2: "#b9b3c2",
  series: ["#DC143C", "#F4B456", "#2FD592", "#ff9db0", "#d9955a", "#8fd6b8", "#cfd3dc", "#9b8f7a", "#ff6b78", "#b8a24a"],
};
const FONT = '11px "SF Mono", ui-monospace, Menlo, Consolas, monospace';

function _fit(box) {
  const cv = h("canvas", { "aria-hidden": "true" });
  box.appendChild(cv);
  const o = { cv, ctx: cv.getContext("2d"), w: 0, h: 0, dpr: 1 };
  o.resize = () => {
    const r = box.getBoundingClientRect();
    const w = Math.max(10, Math.floor(r.width)), hh = Math.max(10, Math.floor(r.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (w === o.w && hh === o.h && dpr === o.dpr) return false;
    o.w = w; o.h = hh; o.dpr = dpr;
    cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr);
    o.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  };
  o.resize();
  return o;
}

function _loop(box, o, draw) {
  let raf = 0;
  const sched = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!box.isConnected) return; o.resize(); draw(); }); };
  let ro = null;
  if (window.ResizeObserver) { ro = new ResizeObserver(() => { if (o.resize()) sched(); }); ro.observe(box); }
  const destroy = () => { if (ro) ro.disconnect(); if (raf) cancelAnimationFrame(raf); };
  return { sched, destroy };
}

function _niceStep(range, n) {
  const raw = range / Math.max(1, n), p = Math.pow(10, Math.floor(Math.log10(raw || 1))), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}
function _ticks(lo, hi, n) {
  if (!(hi > lo)) { hi = lo + 1; }
  const st = _niceStep(hi - lo, n), out = [];
  for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-6; v += st) out.push(+v.toFixed(10));
  return out;
}
function _tip(box) { const t = h("div", { class: "tip", style: { display: "none" } }); box.appendChild(t); return t; }
function _placeTip(box, tip, x, y) {
  tip.style.display = "block";
  const bw = box.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
  let l = x + 14; if (l + tw > bw - 4) l = x - tw - 14; if (l < 4) l = 4;
  let t = y - th / 2; t = Math.max(4, Math.min(box.clientHeight - th - 4, t));
  tip.style.left = l + "px"; tip.style.top = t + "px";
}
function _evPos(box, e) { const r = box.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function _text(ctx, s, x, y, color, align, base) { ctx.fillStyle = color; ctx.textAlign = align || "left"; ctx.textBaseline = base || "alphabetic"; ctx.fillText(s, x, y); }

const Charts = {};

/* ---------------------------------------------------------------- lines */
Charts.lines = function (box, opt) {
  box.replaceChildren();
  const o = _fit(box), tip = _tip(box);
  let cfg = opt, hover = null;
  const hidden = new Set();
  const pad = { l: 58, r: 14, t: 12, b: 26 };
  const sx = (x, d) => pad.l + ((x - d.x0) / (d.x1 - d.x0 || 1)) * (o.w - pad.l - pad.r);
  const sy = (y, d) => pad.t + (1 - (y - d.y0) / (d.y1 - d.y0 || 1)) * (o.h - pad.t - pad.b);
  function dom() {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const s of cfg.series) { if (hidden.has(s.name)) continue; for (const p of s.points) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } }
    if (cfg.baseline !== undefined) { y0 = Math.min(y0, cfg.baseline); y1 = Math.max(y1, cfg.baseline); }
    if (!isFinite(x0)) return null;
    if (cfg.zero) { y0 = Math.min(y0, 0); y1 = Math.max(y1, 0); }
    if (y1 === y0) { y1 += 1; y0 -= 1; }
    /* minSpan: never render noise as a cliff — keep a floor on the y-range */
    if (cfg.minSpan && (y1 - y0) < cfg.minSpan) {
      const c = (y0 + y1) / 2;
      y0 = c - cfg.minSpan / 2; y1 = c + cfg.minSpan / 2;
      if (cfg.baseline !== undefined) { y0 = Math.min(y0, cfg.baseline); y1 = Math.max(y1, cfg.baseline); }
      if (cfg.zero) { y0 = Math.min(y0, 0); y1 = Math.max(y1, 0); }
    }
    const m = (y1 - y0) * 0.08; y0 -= m; y1 += m;
    if (x1 === x0) x1 = x0 + 1;
    return { x0, x1, y0, y1 };
  }
  function draw() {
    const ctx = o.ctx; ctx.clearRect(0, 0, o.w, o.h); ctx.font = FONT;
    const d = dom();
    if (!d) { _text(ctx, "No data to plot", o.w / 2, o.h / 2, C.axis, "center", "middle"); return; }
    const yf = cfg.yFmt || ((v) => F.num(v, 0));
    const yt = _ticks(d.y0, d.y1, Math.max(3, Math.floor(o.h / 54))), ystep = yt.length > 1 ? yt[1] - yt[0] : 1;
    pad.l = Math.max(40, Math.ceil(Math.max(...yt.map((v) => ctx.measureText((cfg.yFmt || ((x) => F.num(x, 0)))(v, ystep)).width))) + 16);
    for (const v of yt) {
      const y = Math.round(sy(v, d)) + .5;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke();
      _text(ctx, yf(v, ystep), pad.l - 8, y + 4, C.axis, "right");
    }
    const xf = cfg.xFmt || ((v) => String(Math.round(v)));
    const nx = Math.max(2, Math.floor((o.w - pad.l - pad.r) / 96));
    const xt = []; 
    if (cfg.xInt) { for (const v of _ticks(d.x0, d.x1, nx)) { const r = Math.round(v); if (r >= d.x0 - 1e-9 && r <= d.x1 + 1e-9 && !xt.includes(r)) xt.push(r); } }
    else for (let i = 0; i <= nx; i++) xt.push(d.x0 + (d.x1 - d.x0) * (i / nx));
    xt.forEach((v, i) => { const x = sx(v, d); _text(ctx, xf(v), Math.min(o.w - pad.r - 2, Math.max(pad.l + 2, x)), o.h - 8, C.axis, i === 0 ? "left" : i === xt.length - 1 ? "right" : "center"); });
    if (cfg.baseline !== undefined) {
      const y = Math.round(sy(cfg.baseline, d)) + .5;
      ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,255,255,.28)"; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke(); ctx.setLineDash([]);
    }
    cfg.series.forEach((s, i) => {
      if (hidden.has(s.name) || !s.points.length) return;
      const col = s.color || C.series[i % C.series.length];
      ctx.beginPath();
      s.points.forEach((p, j) => { const x = sx(p[0], d), y = sy(p[1], d); if (j) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      if (cfg.area && cfg.series.length === 1) {
        const g = ctx.createLinearGradient(0, pad.t, 0, o.h - pad.b); g.addColorStop(0, col + "55"); g.addColorStop(1, col + "00");
        ctx.save(); ctx.lineTo(sx(s.points[s.points.length - 1][0], d), o.h - pad.b); ctx.lineTo(sx(s.points[0][0], d), o.h - pad.b); ctx.closePath(); ctx.fillStyle = g; ctx.fill(); ctx.restore();
        ctx.beginPath(); s.points.forEach((p, j) => { const x = sx(p[0], d), y = sy(p[1], d); if (j) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      }
      ctx.lineWidth = s.width || 2; ctx.strokeStyle = col; ctx.lineJoin = "round"; ctx.stroke();
      if (s.points.length < 40) { ctx.fillStyle = col; for (const p of s.points) { ctx.beginPath(); ctx.arc(sx(p[0], d), sy(p[1], d), 2.4, 0, 6.3); ctx.fill(); } }
    });
    if (hover) {
      ctx.strokeStyle = "rgba(255,255,255,.3)"; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(hover.px + .5, pad.t); ctx.lineTo(hover.px + .5, o.h - pad.b); ctx.stroke(); ctx.setLineDash([]);
      for (const r of hover.rows) { ctx.fillStyle = r.color; ctx.beginPath(); ctx.arc(hover.px, sy(r.y, d), 4, 0, 6.3); ctx.fill(); ctx.strokeStyle = "#050508"; ctx.lineWidth = 1.5; ctx.stroke(); }
    }
  }
  const L = _loop(box, o, draw);
  function nearest(s, x) {
    const pts = s.points; let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] < x) lo = m; else hi = m; }
    return Math.abs(pts[lo][0] - x) <= Math.abs(pts[hi][0] - x) ? pts[lo] : pts[hi];
  }
  function move(e) {
    const d = dom(); if (!d) return;
    const p = _evPos(box, e);
    if (p.x < pad.l || p.x > o.w - pad.r) { leave(); return; }
    const xv = d.x0 + ((p.x - pad.l) / (o.w - pad.l - pad.r)) * (d.x1 - d.x0);
    const rows = []; let px = p.x, xs = xv;
    cfg.series.forEach((s, i) => { if (hidden.has(s.name) || !s.points.length) return; const pt = nearest(s, xv); rows.push({ name: s.name, color: s.color || C.series[i % C.series.length], y: pt[1], x: pt[0] }); });
    if (!rows.length) return;
    rows.sort((a, b) => b.y - a.y);
    xs = rows[0].x; px = sx(xs, d);
    hover = { px, rows };
    const yf = cfg.tipFmt || cfg.yFmt || ((v) => F.num(v, 2));
    tip.replaceChildren(h("div", { class: "t" }, (cfg.xTipFmt || cfg.xFmt || String)(xs)), ...rows.slice(0, 10).map((r) => h("div", { class: "r" }, h("span", { class: "n" }, h("i", { style: { background: r.color } }), r.name), h("b", null, yf(r.y)))));
    _placeTip(box, tip, px, p.y);
    L.sched();
  }
  function leave() { hover = null; tip.style.display = "none"; L.sched(); }
  box.addEventListener("pointermove", move); box.addEventListener("pointerleave", leave);
  box.addEventListener("pointerdown", move);
  draw();
  const api = {
    update(next) { cfg = next || cfg; hover = null; tip.style.display = "none"; draw(); legendSync(); },
    toggle(name) { if (hidden.has(name)) hidden.delete(name); else hidden.add(name); draw(); legendSync(); },
    hidden, destroy: L.destroy,
  };
  let legendEl = null;
  function legendSync() {
    if (!legendEl) return;
    legendEl.replaceChildren(...cfg.series.map((s, i) => h("button", { type: "button", class: hidden.has(s.name) ? "off" : "", "aria-pressed": String(!hidden.has(s.name)), onclick: () => api.toggle(s.name) }, h("i", { style: { background: s.color || C.series[i % C.series.length] } }), s.name)));
  }
  api.legend = (el) => { legendEl = el; legendSync(); };
  return api;
};

/* ---------------------------------------------------------------- bars */
Charts.bars = function (box, opt) {
  box.replaceChildren();
  const o = _fit(box), tip = _tip(box);
  let cfg = opt, hover = -1, rects = [];
  const pad = { l: 54, r: 10, t: 14, b: 34 };
  function draw() {
    const ctx = o.ctx; ctx.clearRect(0, 0, o.w, o.h); ctx.font = FONT; rects = [];
    const items = cfg.items || [];
    if (!items.length) { _text(ctx, "No data to plot", o.w / 2, o.h / 2, C.axis, "center", "middle"); return; }
    let lo = Math.min(0, ...items.map((i) => i.value)), hi = Math.max(0, ...items.map((i) => i.value));
    if (hi === lo) hi = lo + 1;
    const m = (hi - lo) * 0.1; if (hi > 0) hi += m; if (lo < 0) lo -= m;
    const sy = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (o.h - pad.t - pad.b);
    const yf = cfg.yFmt || ((v) => F.num(v, 0));
    const bt = _ticks(lo, hi, 4), bstep = bt.length > 1 ? bt[1] - bt[0] : 1;
    for (const v of bt) { const y = Math.round(sy(v)) + .5; ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke(); _text(ctx, yf(v, bstep), pad.l - 8, y + 4, C.axis, "right"); }
    const n = items.length, slot = (o.w - pad.l - pad.r) / n, bw = Math.max(3, Math.min(54, slot * 0.7));
    const y0 = sy(0);
    ctx.strokeStyle = "rgba(255,255,255,.25)"; ctx.beginPath(); ctx.moveTo(pad.l, Math.round(y0) + .5); ctx.lineTo(o.w - pad.r, Math.round(y0) + .5); ctx.stroke();
    const every = Math.ceil(n / Math.max(1, Math.floor((o.w - pad.l) / 56)));
    items.forEach((it, i) => {
      const x = pad.l + slot * i + (slot - bw) / 2, y = sy(it.value);
      const col = it.color || (it.value >= 0 ? C.up : C.down);
      ctx.fillStyle = hover === i ? col : col + "cc";
      const top = Math.min(y, y0), hh = Math.max(1, Math.abs(y - y0));
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, top, bw, hh, 3); else ctx.rect(x, top, bw, hh); ctx.fill();
      rects.push({ x, w: bw, i });
      if (i % every === 0) { let lbl = it.label; const mx = Math.floor(slot * every / 6.5); if (lbl.length > mx) lbl = lbl.slice(0, Math.max(3, mx - 1)) + "…"; _text(ctx, lbl, x + bw / 2, o.h - 12, C.axis, "center"); }
    });
  }
  const L = _loop(box, o, draw);
  function move(e) {
    const p = _evPos(box, e); const items = cfg.items || []; if (!items.length) return;
    const slot = (o.w - pad.l - pad.r) / items.length;
    const i = Math.floor((p.x - pad.l) / slot);
    if (i < 0 || i >= items.length) { leave(); return; }
    hover = i; const it = items[i];
    tip.replaceChildren(h("div", { class: "t" }, it.label), h("div", { class: "r" }, h("span", { class: "n" }, cfg.name || "Value"), h("b", null, (cfg.tipFmt || cfg.yFmt || ((v) => F.num(v, 2)))(it.value))), it.sub ? h("div", { class: "t" }, it.sub) : null);
    _placeTip(box, tip, pad.l + slot * (i + .5), p.y); L.sched();
  }
  function leave() { hover = -1; tip.style.display = "none"; L.sched(); }
  box.addEventListener("pointermove", move); box.addEventListener("pointerleave", leave); box.addEventListener("pointerdown", move);
  draw();
  return { update(n) { cfg = n; draw(); }, destroy: L.destroy };
};

/* ---------------------------------------------------------------- depth */
Charts.depth = function (box, opt) {
  box.replaceChildren();
  const o = _fit(box), tip = _tip(box);
  let cfg = opt, cum = null, hv = null;
  const pad = { l: 8, r: 8, t: 10, b: 24 };
  function build() {
    const bids = (cfg.bids || []).slice().sort((a, b) => b[0] - a[0]), asks = (cfg.asks || []).slice().sort((a, b) => a[0] - b[0]);
    let c = 0; const B = bids.map((r) => (c += r[1], [r[0], c]));
    c = 0; const A = asks.map((r) => (c += r[1], [r[0], c]));
    cum = { B, A };
  }
  function draw() {
    build();
    const ctx = o.ctx; ctx.clearRect(0, 0, o.w, o.h); ctx.font = FONT;
    const { B, A } = cum;
    if (!B.length && !A.length) { _text(ctx, "Order book is empty", o.w / 2, o.h / 2, C.axis, "center", "middle"); return; }
    const all = B.concat(A);
    let p0 = Math.min(...all.map((r) => r[0])), p1 = Math.max(...all.map((r) => r[0]));
    if (p1 === p0) { p0 -= 1; p1 += 1; }
    const cmax = Math.max(1, ...all.map((r) => r[1])) * 1.1;
    const sx = (p) => pad.l + ((p - p0) / (p1 - p0)) * (o.w - pad.l - pad.r), sy = (c) => o.h - pad.b - (c / cmax) * (o.h - pad.b - pad.t);
    const area = (pts, col) => {
      if (!pts.length) return;
      ctx.beginPath(); ctx.moveTo(sx(pts[0][0]), sy(0));
      pts.forEach((p, i) => { if (i) ctx.lineTo(sx(p[0]), sy(pts[i - 1][1])); ctx.lineTo(sx(p[0]), sy(p[1])); });
      ctx.lineTo(sx(pts[pts.length - 1][0]), sy(0)); ctx.closePath();
      const g = ctx.createLinearGradient(0, pad.t, 0, o.h); g.addColorStop(0, col + "66"); g.addColorStop(1, col + "08"); ctx.fillStyle = g; ctx.fill();
      ctx.beginPath(); pts.forEach((p, i) => { if (i) ctx.lineTo(sx(p[0]), sy(pts[i - 1][1])); if (i) ctx.lineTo(sx(p[0]), sy(p[1])); else ctx.moveTo(sx(p[0]), sy(p[1])); }); ctx.strokeStyle = col; ctx.lineWidth = 1.8; ctx.stroke();
    };
    area(B, C.up); area(A, C.down);
    const mid = cfg.mid; if (mid) { const x = sx(mid); ctx.setLineDash([3, 3]); ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.beginPath(); ctx.moveTo(x + .5, pad.t); ctx.lineTo(x + .5, o.h - pad.b); ctx.stroke(); ctx.setLineDash([]); }
    for (const p of [p0, (p0 + p1) / 2, p1]) _text(ctx, F.num(p, 2), Math.min(o.w - 4, Math.max(4, sx(p))), o.h - 7, C.axis, p === p0 ? "left" : p === p1 ? "right" : "center");
    if (hv) { ctx.strokeStyle = "rgba(255,255,255,.4)"; ctx.beginPath(); ctx.moveTo(hv.x + .5, pad.t); ctx.lineTo(hv.x + .5, o.h - pad.b); ctx.stroke(); }
    o._d = { p0, p1 };
  }
  const L = _loop(box, o, draw);
  function move(e) {
    if (!o._d || !cum) return;
    const p = _evPos(box, e), { p0, p1 } = o._d;
    const price = p0 + ((p.x - pad.l) / (o.w - pad.l - pad.r)) * (p1 - p0);
    const side = cfg.mid && price < cfg.mid ? "bid" : "ask";
    const arr = side === "bid" ? cum.B : cum.A;
    let best = null; for (const r of arr) { if (!best || Math.abs(r[0] - price) < Math.abs(best[0] - price)) best = r; }
    if (!best) return;
    hv = { x: p.x };
    tip.replaceChildren(h("div", { class: "t" }, side === "bid" ? "Bids" : "Asks"), h("div", { class: "r" }, h("span", { class: "n" }, "Price"), h("b", null, F.usd(best[0]))), h("div", { class: "r" }, h("span", { class: "n" }, "Cumulative"), h("b", null, F.int(best[1]) + " sh")));
    _placeTip(box, tip, p.x, p.y); L.sched();
  }
  function leave() { hv = null; tip.style.display = "none"; L.sched(); }
  box.addEventListener("pointermove", move); box.addEventListener("pointerleave", leave); box.addEventListener("pointerdown", move);
  draw();
  return { update(n) { cfg = n; draw(); }, destroy: L.destroy };
};

/* ---------------------------------------------------------------- candles */
Charts.candles = function (box, opt) {
  box.replaceChildren();
  const o = _fit(box), tip = _tip(box);
  let cfg = opt, view = { n: 70, off: 0 }, ch = null, fresh = true, last = { len: 0 };
  const pad = { l: 8, r: 62, t: 10, b: 24 };
  const ma = (bars, n) => bars.map((_, i) => i < n - 1 ? null : bars.slice(i - n + 1, i + 1).reduce((a, b) => a + b.c, 0) / n);
  function layout() {
    const bars = cfg.bars || [];
    const n = Math.max(8, Math.min(view.n, Math.max(bars.length, 8)));
    const end = bars.length - Math.max(0, Math.min(view.off, Math.max(0, bars.length - 8)));
    const start = Math.max(0, end - n);
    return { bars, start, end, n };
  }
  function draw() {
    const ctx = o.ctx; ctx.clearRect(0, 0, o.w, o.h); ctx.font = FONT;
    const { bars, start, end, n } = layout();
    if (!bars.length) { _text(ctx, cfg.emptyText || "No price bars yet", o.w / 2, o.h / 2, C.axis, "center", "middle"); o._d = null; return; }
    const vis = bars.slice(start, end);
    const volH = Math.round((o.h - pad.t - pad.b) * 0.18), pTop = pad.t, pBot = o.h - pad.b - volH - 6;
    let lo = Math.min(...vis.map((b) => b.l)), hi = Math.max(...vis.map((b) => b.h));
    for (const l of cfg.lines || []) { if (l.price >= lo * 0.97 && l.price <= hi * 1.03) { lo = Math.min(lo, l.price); hi = Math.max(hi, l.price); } }
    if (hi === lo) { hi += 1; lo -= 1; }
    const m = (hi - lo) * 0.08; lo -= m; hi += m;
    const sy = (v) => pTop + (1 - (v - lo) / (hi - lo)) * (pBot - pTop);
    const slot = (o.w - pad.l - pad.r) / n, cw = Math.max(1, Math.min(18, slot * 0.68));
    const sx = (i) => pad.l + (i - start + 0.5 + (n - vis.length)) * slot;
    for (const v of _ticks(lo, hi, Math.max(3, Math.floor((pBot - pTop) / 50)))) { const y = Math.round(sy(v)) + .5; ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke(); _text(ctx, F.num(v, 2), o.w - pad.r + 6, y + 4, C.axis, "left"); }
    const vmax = Math.max(1, ...vis.map((b) => b.v || 0));
    vis.forEach((b, k) => {
      const i = start + k, x = sx(i), up = b.c >= b.o, col = up ? C.up : C.down;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, sy(b.h)); ctx.lineTo(Math.round(x) + .5, sy(b.l)); ctx.stroke();
      const yo = sy(b.o), yc = sy(b.c);
      ctx.fillRect(x - cw / 2, Math.min(yo, yc), cw, Math.max(1, Math.abs(yo - yc)));
      const vh = ((b.v || 0) / vmax) * volH; ctx.globalAlpha = .35; ctx.fillRect(x - cw / 2, o.h - pad.b - vh, cw, vh); ctx.globalAlpha = 1;
    });
    for (const [N, col] of [[9, C.warn], [21, "#ff9db0"]]) {
      if (!(cfg.ma || {})[N]) continue;
      const arr = ma(bars, N); ctx.beginPath(); let started = false;
      for (let i = start; i < end; i++) { if (arr[i] == null) continue; const x = sx(i), y = sy(arr[i]); if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; } }
      ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke();
    }
    for (const l of cfg.lines || []) {
      if (l.price < lo || l.price > hi) continue;
      const y = Math.round(sy(l.price)) + .5; ctx.setLineDash([5, 4]); ctx.strokeStyle = l.color; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke(); ctx.setLineDash([]);
      const t = l.label + " " + F.num(l.price, 2), tw = ctx.measureText(t).width + 10;
      ctx.fillStyle = l.color; ctx.fillRect(pad.l + 4, y - 9, tw, 17); _text(ctx, t, pad.l + 9, y + 4, "#07060a", "left");
    }
    const lastB = bars[bars.length - 1], yl = sy(lastB.c);
    if (end === bars.length) { ctx.fillStyle = lastB.c >= lastB.o ? C.up : C.down; ctx.fillRect(o.w - pad.r, yl - 9, pad.r - 2, 18); _text(ctx, F.num(lastB.c, 2), o.w - pad.r + 5, yl + 4, "#07060a", "left"); }
    const nx = Math.max(2, Math.floor((o.w - pad.l - pad.r) / 100));
    for (let k = 0; k <= nx; k++) { const i = Math.min(end - 1, start + Math.round(((end - start - 1) * k) / nx)); const b = bars[i]; if (!b) continue; _text(ctx, (cfg.tFmt || String)(b.t), Math.min(o.w - pad.r - 2, Math.max(pad.l + 2, sx(i))), o.h - 7, C.axis, k === 0 ? "left" : k === nx ? "right" : "center"); }
    if (ch) {
      const i = Math.max(start, Math.min(end - 1, Math.round(((ch.x - pad.l) / slot) - 0.5 - (n - vis.length) + start)));
      const b = bars[i];
      if (b) { const x = sx(i); ctx.strokeStyle = "rgba(255,255,255,.3)"; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, pTop); ctx.lineTo(Math.round(x) + .5, o.h - pad.b); ctx.moveTo(pad.l, Math.round(ch.y) + .5); ctx.lineTo(o.w - pad.r, Math.round(ch.y) + .5); ctx.stroke(); ctx.setLineDash([]); o._hi = i; }
    }
    o._d = { start, end, n, slot };
  }
  const L = _loop(box, o, draw);
  function hoverAt(e) {
    const d = o._d; if (!d) return;
    const p = _evPos(box, e);
    if (p.x > o.w - pad.r || p.x < pad.l) { leave(); return; }
    ch = p; draw();
    const b = (cfg.bars || [])[o._hi]; if (!b) return;
    const chg = b.o ? ((b.c - b.o) / b.o) * 100 : 0;
    tip.replaceChildren(h("div", { class: "t" }, (cfg.tFmt || String)(b.t)),
      ...[["Open", b.o], ["High", b.h], ["Low", b.l], ["Close", b.c]].map(([k, v]) => h("div", { class: "r" }, h("span", { class: "n" }, k), h("b", null, F.num(v, 2)))),
      h("div", { class: "r" }, h("span", { class: "n" }, "Volume"), h("b", null, F.int(b.v))),
      h("div", { class: "r" }, h("span", { class: "n" }, "Change"), h("b", { class: F.cls(chg) }, F.pct(chg))));
    _placeTip(box, tip, p.x, p.y);
  }
  function leave() { ch = null; tip.style.display = "none"; L.sched(); }
  let drag = null;
  box.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, off: view.off, moved: false }; try { box.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } hoverAt(e); });
  box.addEventListener("pointermove", (e) => {
    if (drag && o._d) {
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (drag.moved) { view.off = Math.max(0, drag.off + Math.round(dx / o._d.slot)); fresh = false; leave(); draw(); return; }
    }
    hoverAt(e);
  });
  box.addEventListener("pointerup", () => { drag = null; });
  box.addEventListener("pointercancel", () => { drag = null; });
  box.addEventListener("pointerleave", () => { if (!drag) leave(); });
  box.addEventListener("wheel", (e) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); api.zoom(e.deltaY > 0 ? 1.15 : 0.87); }, { passive: false });
  const api = {
    update(next) { cfg = next || cfg; if (fresh && (cfg.bars || []).length !== last.len) view.off = 0; last.len = (cfg.bars || []).length; draw(); },
    zoom(f) { view.n = Math.round(Math.max(12, Math.min(400, view.n * f))); draw(); },
    fit() { view = { n: 70, off: 0 }; fresh = true; draw(); },
    destroy: L.destroy,
    get view() { return view; },
  };
  last.len = (cfg.bars || []).length; draw();
  return api;
};

/* ---------------------------------------------------------------- scatter
   cfg: { points:[{label,x,y,color}], xLabel, yLabel, xFmt, yFmt, tipFmt,
          xRef, yRef, quadLabels:[tl,tr,bl,br], onClick }                     */
Charts.scatter = function (box, opt) {
  box.replaceChildren();
  const o = _fit(box), tip = _tip(box);
  let cfg = opt, hover = -1;
  const pad = { l: 56, r: 16, t: 16, b: 34 };
  let xs = [], ys = [], rects = [];
  function dom() {
    const pts = cfg.points || [];
    if (!pts.length) return null;
    let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
    if (cfg.xRef !== undefined) { x0 = Math.min(x0, cfg.xRef); x1 = Math.max(x1, cfg.xRef); }
    if (cfg.yRef !== undefined) { y0 = Math.min(y0, cfg.yRef); y1 = Math.max(y1, cfg.yRef); }
    if (x1 === x0) { x1 += 1; x0 -= 1; }
    if (y1 === y0) { y1 += 1; y0 -= 1; }
    const mx = (x1 - x0) * 0.1, my = (y1 - y0) * 0.12;
    return { x0: x0 - mx, x1: x1 + mx, y0: y0 - my, y1: y1 + my };
  }
  function draw() {
    const ctx = o.ctx; ctx.clearRect(0, 0, o.w, o.h); ctx.font = FONT; rects = [];
    const d = dom();
    if (!d) { _text(ctx, "No data to plot", o.w / 2, o.h / 2, C.axis, "center", "middle"); return; }
    xs = (v) => pad.l + ((v - d.x0) / (d.x1 - d.x0 || 1)) * (o.w - pad.l - pad.r);
    ys = (v) => pad.t + (1 - (v - d.y0) / (d.y1 - d.y0 || 1)) * (o.h - pad.t - pad.b);
    const xf = cfg.xFmt || ((v) => F.num(v, 1)), yf = cfg.yFmt || ((v) => F.num(v, 1));
    for (const v of _ticks(d.y0, d.y1, Math.max(3, Math.floor(o.h / 54)))) {
      const y = Math.round(ys(v)) + .5;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke();
      _text(ctx, yf(v), pad.l - 8, y + 4, C.axis, "right");
    }
    const xt = _ticks(d.x0, d.x1, Math.max(3, Math.floor((o.w - pad.l - pad.r) / 90)));
    for (const v of xt) { const x = xs(v); _text(ctx, xf(v), Math.min(o.w - pad.r - 2, Math.max(pad.l + 2, x)), o.h - 10, C.axis, "center"); }
    /* quadrant guides + labels */
    if (cfg.yRef !== undefined && cfg.yRef >= d.y0 && cfg.yRef <= d.y1) {
      const y = Math.round(ys(cfg.yRef)) + .5;
      ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,255,255,.3)"; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(o.w - pad.r, y); ctx.stroke(); ctx.setLineDash([]);
    }
    if (cfg.xRef !== undefined && cfg.xRef >= d.x0 && cfg.xRef <= d.x1) {
      const x = Math.round(xs(cfg.xRef)) + .5;
      ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,255,255,.3)"; ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, o.h - pad.b); ctx.stroke(); ctx.setLineDash([]);
    }
    const ql = cfg.quadLabels || [];
    if (ql.length === 4) {
      ctx.globalAlpha = .55;
      _text(ctx, ql[0], pad.l + 8, pad.t + 14, C.ink2, "left");
      _text(ctx, ql[1], o.w - pad.r - 8, pad.t + 14, C.ink2, "right");
      _text(ctx, ql[2], pad.l + 8, o.h - pad.b - 8, C.ink2, "left");
      _text(ctx, ql[3], o.w - pad.r - 8, o.h - pad.b - 8, C.ink2, "right");
      ctx.globalAlpha = 1;
    }
    (cfg.points || []).forEach((p, i) => {
      const x = xs(p.x), y = ys(p.y), col = p.color || C.crim;
      ctx.beginPath(); ctx.arc(x, y, hover === i ? 7 : 5, 0, 6.3);
      ctx.fillStyle = hover === i ? col : col + "cc"; ctx.fill();
      ctx.strokeStyle = "#050508"; ctx.lineWidth = 1.4; ctx.stroke();
      rects.push({ x, y, i });
      if ((cfg.points || []).length <= 14) _text(ctx, p.label, x + 9, y + 4, C.ink2, "left");
    });
    if (cfg.xLabel) _text(ctx, cfg.xLabel, (pad.l + o.w - pad.r) / 2, o.h - 10, C.axis, "center");
    if (cfg.yLabel) { ctx.save(); ctx.translate(12, (pad.t + o.h - pad.b) / 2); ctx.rotate(-Math.PI / 2); _text(ctx, cfg.yLabel, 0, 0, C.axis, "center"); ctx.restore(); }
  }
  const L = _loop(box, o, draw);
  function move(e) {
    const p = _evPos(box, e);
    let best = -1, bd = 18 * 18;
    for (const r of rects) { const dx = r.x - p.x, dy = r.y - p.y, dd = dx * dx + dy * dy; if (dd < bd) { bd = dd; best = r.i; } }
    if (best < 0) { leave(); return; }
    hover = best;
    const it = (cfg.points || [])[best];
    tip.replaceChildren(h("div", { class: "t" }, it.label),
      h("div", { class: "r" }, h("span", { class: "n" }, cfg.xLabel || "x"), h("b", null, (cfg.xFmt || ((v) => F.num(v, 1)))(it.x))),
      h("div", { class: "r" }, h("span", { class: "n" }, cfg.yLabel || "y"), h("b", null, (cfg.yFmt || ((v) => F.num(v, 1)))(it.y))),
      it.sub ? h("div", { class: "t" }, it.sub) : null);
    _placeTip(box, tip, rects[best].x, rects[best].y);
    box.style.cursor = cfg.onClick ? "pointer" : "";
    L.sched();
  }
  function leave() { hover = -1; tip.style.display = "none"; box.style.cursor = ""; L.sched(); }
  box.addEventListener("pointermove", move); box.addEventListener("pointerleave", leave);
  box.addEventListener("pointerdown", (e) => { move(e); if (hover >= 0 && cfg.onClick) cfg.onClick((cfg.points || [])[hover]); });
  draw();
  return { update(n) { cfg = n; hover = -1; draw(); }, destroy: L.destroy };
};

/* ---------------------------------------------------------------- svg bits */
Charts.spark = function (values, color, w = 100, hh = 26) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hh}`); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("class", "spark"); svg.setAttribute("aria-hidden", "true");
  const v = (values || []).filter((x) => isNum(x)).map(Number);
  if (v.length < 2) return svg;
  const lo = Math.min(...v), hi = Math.max(...v), rg = hi - lo || 1;
  const pts = v.map((x, i) => [(i / (v.length - 1)) * w, hh - 3 - ((x - lo) / rg) * (hh - 6)]);
  const d = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const col = color || (v[v.length - 1] >= v[0] ? C.up : C.down);
  const area = document.createElementNS(NS, "path"); area.setAttribute("d", d + ` L${w} ${hh} L0 ${hh}Z`); area.setAttribute("fill", col); area.setAttribute("opacity", ".13");
  const line = document.createElementNS(NS, "path"); line.setAttribute("d", d); line.setAttribute("fill", "none"); line.setAttribute("stroke", col); line.setAttribute("stroke-width", "1.6"); line.setAttribute("vector-effect", "non-scaling-stroke"); line.setAttribute("stroke-linejoin", "round");
  svg.append(area, line);
  return svg;
};

Charts.donut = function (items, o = {}) {
  const NS = "http://www.w3.org/2000/svg", size = o.size || 150, r = size / 2 - 12, cx = size / 2, sw = 18;
  const total = items.reduce((a, b) => a + Math.max(0, b.value), 0);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`); svg.setAttribute("width", size); svg.setAttribute("height", size); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", o.label || "Allocation");
  const bg = document.createElementNS(NS, "circle"); bg.setAttribute("cx", cx); bg.setAttribute("cy", cx); bg.setAttribute("r", r); bg.setAttribute("fill", "none"); bg.setAttribute("stroke", "rgba(255,255,255,.07)"); bg.setAttribute("stroke-width", sw); svg.appendChild(bg);
  const circ = 2 * Math.PI * r; let acc = 0;
  items.forEach((it, i) => {
    if (total <= 0 || it.value <= 0) return;
    const len = (it.value / total) * circ;
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", cx); c.setAttribute("cy", cx); c.setAttribute("r", r); c.setAttribute("fill", "none");
    c.setAttribute("stroke", it.color || C.series[i % C.series.length]); c.setAttribute("stroke-width", sw);
    c.setAttribute("stroke-dasharray", `${Math.max(0, len - 2)} ${circ - Math.max(0, len - 2)}`); c.setAttribute("stroke-dashoffset", String(-acc)); c.setAttribute("transform", `rotate(-90 ${cx} ${cx})`);
    svg.appendChild(c); acc += len;
  });
  const t1 = document.createElementNS(NS, "text"); t1.setAttribute("x", cx); t1.setAttribute("y", cx - 2); t1.setAttribute("text-anchor", "middle"); t1.setAttribute("fill", "#f2eff5"); t1.setAttribute("font-size", "17"); t1.setAttribute("font-weight", "700"); t1.setAttribute("font-family", "ui-monospace,monospace"); t1.textContent = o.center || "";
  const t2 = document.createElementNS(NS, "text"); t2.setAttribute("x", cx); t2.setAttribute("y", cx + 15); t2.setAttribute("text-anchor", "middle"); t2.setAttribute("fill", "#8b8795"); t2.setAttribute("font-size", "10.5"); t2.textContent = o.sub || "";
  svg.append(t1, t2);
  return svg;
};

/* a labelled box that charts mount into */
function chartBox(size) { return h("div", { class: "chart " + (size || "") }); }
