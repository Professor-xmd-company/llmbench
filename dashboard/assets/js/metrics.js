/* ============================================================================
   CRIMSON metrics: computed from recorded equity curves and live fills only.
   Ratios are per-step (NOT annualised) and return null when the sample is
   too small so the UI can show "N/A" instead of a made-up number.
   ========================================================================== */
"use strict";

const M = {
  ret(v) { return v.length > 1 && v[0] ? ((v[v.length - 1] - v[0]) / v[0]) * 100 : null; },
  drawdown(v) {
    let peak = -Infinity, max = 0;
    for (const x of v) { if (x > peak) peak = x; if (peak > 0) max = Math.max(max, ((peak - x) / peak) * 100); }
    const cur = peak > 0 && v.length ? ((peak - v[v.length - 1]) / peak) * 100 : 0;
    return { max: v.length > 1 ? max : null, cur: v.length > 1 ? cur : null };
  },
  stepReturns(v) { const r = []; for (let i = 1; i < v.length; i++) if (v[i - 1]) r.push(v[i] / v[i - 1] - 1); return r; },
  sharpe(v, minN = 8) {
    const r = M.stepReturns(v); if (r.length < minN) return null;
    const mu = r.reduce((a, b) => a + b, 0) / r.length, sd = Math.sqrt(r.reduce((a, b) => a + (b - mu) ** 2, 0) / (r.length - 1));
    return sd > 0 ? mu / sd : null;
  },
  sortino(v, minN = 8) {
    const r = M.stepReturns(v); if (r.length < minN) return null;
    const mu = r.reduce((a, b) => a + b, 0) / r.length, dn = Math.sqrt(r.reduce((a, b) => a + Math.min(0, b) ** 2, 0) / r.length);
    return dn > 0 ? mu / dn : null;
  },
  stepWin(v) { const r = M.stepReturns(v); const m = r.filter((x) => x !== 0); return m.length ? (m.filter((x) => x > 0).length / m.length) * 100 : null; },
  /* FIFO realised P&L per account from fills (cents in -> USD out) */
  fifo(fills) {
    const by = {};
    const sorted = fills.slice().sort((a, b) => (a.time_ns - b.time_ns) || (a.fill_id - b.fill_id));
    for (const f of sorted) {
      const a = by[f.account] || (by[f.account] = { lots: [], realized: 0, fees: 0, closed: [], buys: 0, sells: 0, volume: 0, count: 0 });
      a.count++; a.fees += (f.fee_cents || 0) / 100; a.volume += f.quantity * f.price_cents / 100;
      const px = f.price_cents / 100;
      if (f.side === "buy") a.buys += f.quantity; else a.sells += f.quantity;
      let q = f.quantity;
      const dir = f.side === "buy" ? 1 : -1;
      // close opposite lots first
      while (q > 0 && a.lots.length && Math.sign(a.lots[0].q) === -dir) {
        const l = a.lots[0], take = Math.min(q, Math.abs(l.q));
        const pnl = (l.q > 0 ? px - l.px : l.px - px) * take;
        a.realized += pnl; a.closed.push(pnl);
        l.q += dir * take; q -= take; if (Math.abs(l.q) < 1e-9) a.lots.shift();
      }
      if (q > 0) a.lots.push({ q: dir * q, px });
    }
    for (const k of Object.keys(by)) {
      const a = by[k], w = a.closed.filter((x) => x > 0), l = a.closed.filter((x) => x < 0);
      a.trades = a.closed.length; a.winRate = a.trades ? (w.length / a.trades) * 100 : null;
      const gl = Math.abs(l.reduce((x, y) => x + y, 0)), gw = w.reduce((x, y) => x + y, 0);
      a.profitFactor = gl > 0 ? gw / gl : (gw > 0 ? Infinity : null);
      a.expectancy = a.trades ? a.realized / a.trades : null;
      a.avgWin = w.length ? gw / w.length : null; a.avgLoss = l.length ? -gl / l.length : null;
      a.net = a.realized - a.fees;
    }
    return by;
  },
  /* group CSV equity rows by bot -> {bot: [{i, t, equity, cash, qty}]} */
  groupEquity(rows) {
    const g = {};
    for (const r of rows || []) {
      const b = r.bot; if (!b) continue;
      (g[b] || (g[b] = [])).push({ i: +r.iteration, t: r.time, equity: +r.equity, cash: +r.cash, qty: +r.position_qty });
    }
    for (const k of Object.keys(g)) g[k].sort((a, b) => a.i - b.i);
    return g;
  },
  full(eq) {
    const v = eq.map((p) => p.equity);
    const dd = M.drawdown(v);
    return { ret: M.ret(v), maxDD: dd.max, curDD: dd.cur, sharpe: M.sharpe(v), sortino: M.sortino(v), stepWin: M.stepWin(v), n: v.length, last: v[v.length - 1], first: v[0] };
  },
  hist(values, bins = 12) {
    if (values.length < 2) return [];
    const lo = Math.min(...values), hi = Math.max(...values), w = (hi - lo) / bins || 1;
    const c = Array.from({ length: bins }, (_, i) => ({ x0: lo + i * w, x1: lo + (i + 1) * w, n: 0 }));
    for (const x of values) c[Math.min(bins - 1, Math.floor((x - lo) / w))].n++;
    return c;
  },
};
