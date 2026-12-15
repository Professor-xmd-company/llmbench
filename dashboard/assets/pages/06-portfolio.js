App.page({
  id: "portfolio", path: "portfolio", title: "Portfolio", group: "Account", icon: "wallet", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), kp = h("div", { class: "grid cols-4" });
    const curveBox = chartBox("tall"), donutHost = h("div", { class: "donut-wrap" }), tblHost = h("div"), pnlHost = h("div");
    const snapHost = h("div");
    el.append(U.pageHead("Portfolio", "Combined and per-account value: cash, positions, P&L and realised trades.", [U.fresh(["state", "snapshots"])]), notes, kp,
      h("div", { class: "grid split-8-4 mt" }, U.panel("Total portfolio value", { icon: "activity", sub: "sum of all bots per step", body: curveBox }), U.panel("Allocation", { icon: "wallet", body: donutHost })),
      h("div", { class: "mt" }, U.panel("Accounts & bots", { icon: "list", sub: "start → now mini-bars; MTM at last/mid price", body: tblHost, flush: true })),
      h("div", { class: "mt" }, U.panel("Equity history (this dashboard host)", { icon: "activity", sub: "sampled from live account state", body: snapHost })),
      h("div", { class: "mt" }, U.panel("Realised P&L (FIFO, live fills)", { icon: "check", sub: "from engine fills", body: pnlHost, flush: true })));
    let lc = null;
    const snapBox = chartBox(), snapFoot = h("div", { class: "tiny faint", style: { marginTop: "6px" } });
    snapHost.append(snapBox, snapFoot);
    ctx.watch(["summary", "equity", "market", "state", "fills", "snapshots"], (R) => {
      const live = D.live(R.market) && R.state && R.state.connected, rows = D.bots(R.summary);
      setKids(notes, live ? null : D.recordedNote(R.summary), live ? null : U.offline("No live accounts. Showing the last recorded benchmark portfolio."));
      const acc = live ? D.accounts(R.market, R.state) : [];
      const data = live && acc.length ? acc.map((a) => ({ name: a.name, cash: a.cash, qty: a.qty, value: a.value, equity: a.equity, start: a.start, src: "live" })) : rows.map((r) => ({ name: r.bot, cash: r.cash, qty: r.position_qty, value: r.equity != null && r.cash != null ? r.equity - r.cash : null, equity: r.equity, start: r.start_equity, src: "recorded" }));
      const eq = data.reduce((a, r) => a + (r.equity || 0), 0), cash = data.reduce((a, r) => a + (r.cash || 0), 0), st = data.reduce((a, r) => a + (r.start || 0), 0), pos = data.reduce((a, r) => a + (r.value || 0), 0);
      const pnl = st ? eq - st : null;
      setKids(kp, U.kpi({ label: "Total value", value: data.length ? F.usd(eq, 0) : "—", sub: data.length + " " + ((data[0] && data[0].src === "live") ? "live account" + (data.length === 1 ? "" : "s") : "recorded bot" + (data.length === 1 ? "" : "s")) }), U.kpi({ label: "Cash", value: data.length ? F.usd(cash, 0) : "—", sub: eq ? F.pctp(cash / eq * 100) + " of value" : "" }), U.kpi({ label: "Positions", value: data.length ? F.usd(pos, 0) : "—", sub: "marked at last price" }), U.kpi({ label: "Total P&L", value: pnl === null ? "—" : F.susd(pnl, 0), cls: F.cls(pnl), sub: st ? F.pct(pnl / st * 100) + " vs start" : "no start value" }));
      // total curve
      const curves = D.curves(R.equity), byI = {};
      for (const k of Object.keys(curves)) for (const p of curves[k]) byI[p.i] = (byI[p.i] || 0) + p.equity;
      const pts = Object.keys(byI).map(Number).sort((a, b) => a - b).map((i) => [i, byI[i]]);
      const cfg = { series: [{ name: "Total value", color: C.crim, points: pts }], area: true, yFmt: (v, st) => (st < 1 ? F.usd(v, F.dp(st)) : st < 1000 ? F.usd(v, 0) : F.compact(v)), tipFmt: (v) => F.usd(v), xFmt: (v) => "Step " + Math.round(v), xInt: true };
      if (!pts.length) { curveBox.replaceChildren(U.empty("activity", "No equity history", "Recorded curves appear after a benchmark run.")); lc = null; } else if (!lc || !curveBox.querySelector("canvas")) lc = Charts.lines(curveBox, cfg); else lc.update(cfg);
      setKids(donutHost, eq > 0 ? [Charts.donut([{ name: "Cash", value: cash, color: C.crim }, { name: "Positions", value: Math.max(0, pos), color: C.warn }], { center: F.pctp(cash / eq * 100, 0), sub: "cash", label: "Cash vs positions" }), h("div", { class: "donut-legend" }, h("div", { class: "it" }, h("i", { style: { background: C.crim } }), "Cash ", h("b", { class: "mono" }, F.usd(cash, 0))), h("div", { class: "it" }, h("i", { style: { background: C.warn } }), "Positions ", h("b", { class: "mono" }, F.usd(pos, 0))))] : U.empty("wallet", "Nothing to allocate"));
      /* start → now mini-bar: track spans to max(start, equity)*1.02, the
         white tick marks starting cash — real numbers only, no scaling games */
      const miniBar = (r) => {
        if (!r.start || r.equity == null) return "—";
        const top = Math.max(r.start, r.equity) * 1.02 || 1;
        const w = Math.max(2, Math.min(100, (r.equity / top) * 100));
        const sw = Math.max(1, Math.min(100, (r.start / top) * 100));
        const up = r.equity >= r.start;
        return h("div", { style: { position: "relative", width: "110px", marginLeft: "auto" }, title: `start ${F.usd(r.start, 0)} → now ${F.usd(r.equity, 0)}` },
          h("div", { class: "bar" }, h("i", { style: { width: w + "%", background: up ? "var(--profit)" : "var(--loss)" } })),
          h("span", { style: { position: "absolute", top: "-2px", bottom: "-2px", left: "calc(" + sw + "% - 1px)", width: "2px", background: "rgba(255,255,255,.75)" }, title: "starting cash" }));
      };
      tblHost.replaceChildren(U.table({ rows: data, sortKey: "equity", empty: U.empty("wallet", "No accounts or bots", "Create an account in the terminal or run the benchmark."), rowAttrs: (r) => ({ dataset: { "agent-anchor": "portfolio.equity:" + r.name } }), cols: [{ k: "name", label: "Name", render: (r) => r.src === "recorded" ? U.botLink(r.name) : h("b", null, r.name) }, { k: "src", label: "Source", render: (r) => U.chip(r.src, r.src === "live" ? "ok" : "") }, { k: "bar", label: "Start → now", sortable: false, render: miniBar }, { k: "cash", label: "Cash", num: true, render: (r) => F.usd(r.cash, 0) }, { k: "qty", label: "Shares", num: true, render: (r) => F.int(r.qty) }, { k: "value", label: "Position value", num: true, render: (r) => F.usd(r.value, 0) }, { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "pnl", label: "P&L", num: true, sort: (r) => r.equity - r.start, render: (r) => r.start ? h("span", { class: F.cls(r.equity - r.start) }, F.susd(r.equity - r.start, 0) + " (" + F.pct((r.equity / r.start - 1) * 100) + ")") : "—" }] }).el,
      h("p", { class: "tiny faint", style: { padding: "10px 16px" } }, "Mark-to-market uses the engine's last/mid price. Cost basis per lot is not exposed by the engine, so P&L is shown as equity vs starting cash — nothing is estimated behind the scenes."));

      /* account equity history: real snapshots sampled by the dashboard host */
      const snaps = ((R.snapshots || {}).snapshots) || [];
      const byAcct = {};
      for (const s2 of snaps) (byAcct[s2.account] || (byAcct[s2.account] = [])).push(s2);
      const acctNames = Object.keys(byAcct).sort();
      if (acctNames.length >= 1 && byAcct[acctNames[0]].length >= 2) {
        const cfgS = {
          series: acctNames.map((n) => ({ name: n, color: D.color(n), points: byAcct[n].map((s2, i) => [i, s2.equity_cents / 100]) })),
          yFmt: (v, st) => (st < 1 ? F.usd(v, F.dp(st)) : st < 1000 ? F.usd(v, 0) : F.compact(v)),
          tipFmt: (v) => F.usd(v), xFmt: (v) => "sample " + Math.round(v), xInt: true,
        };
        if (!snapBox._c || !snapBox.querySelector("canvas")) snapBox._c = Charts.lines(snapBox, cfgS); else snapBox._c.update(cfgS);
        snapFoot.textContent = `${snaps.length} sample${snaps.length === 1 ? "" : "s"} since ${new Date(((R.snapshots || {}).first_ts || 0) * 1000).toLocaleString("en-GB", { hour12: false })} · one point per account per advance/mutation/30s`;
      } else {
        snapBox.replaceChildren(U.empty("activity", "No equity samples yet", "The dashboard records one equity point per account while the engine is reachable (on every advance, order mutation, and every 30 s). Offline hosts show none — nothing is faked."));
        snapBox._c = null;
        snapFoot.textContent = "";
      }
      const fills = ((R.fills || {}).fills) || [], f = M.fifo(fills), names = Object.keys(f);
      pnlHost.replaceChildren(names.length ? U.table({ rows: names.map((n) => Object.assign({ name: n }, f[n])), sortKey: "net", compact: true, cols: [{ k: "name", label: "Account", render: (r) => h("b", null, r.name) }, { k: "realized", label: "Realised", num: true, render: (r) => h("span", { class: F.cls(r.realized) }, F.susd(r.realized)) }, { k: "fees", label: "Fees", num: true, render: (r) => F.usd(r.fees) }, { k: "net", label: "Net", num: true, render: (r) => h("span", { class: F.cls(r.net) }, F.susd(r.net)) }, { k: "trades", label: "Closed trades", num: true }, { k: "winRate", label: "Win rate", num: true, render: (r) => r.winRate === null ? "N/A" : F.pctp(r.winRate) }] }).el : U.empty("check", "No fills yet", live ? "Realised P&L appears once trades are closed." : "Needs the live engine (fills are read from it)."));
    });
  },
});
