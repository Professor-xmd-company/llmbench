App.page({
  id: "analytics", path: "analytics", title: "Analytics", group: "Analysis", icon: "activity", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), kp = h("div", { class: "grid cols-4" });
    const retBox = chartBox(), ddBox = chartBox(), histBox = chartBox(), cumBox = chartBox("tall"), cumLegend = h("div", { class: "legend" });
    const scatterBox = chartBox("scatter"), latBox = chartBox("short"), latNote = h("span", { class: "tiny faint" });
    const mHost = h("div"), pnlHost = h("div");
    el.append(U.pageHead("Analytics", "Return, drawdown and risk-adjusted metrics, computed from the recorded equity curves.", [U.fresh(["equity", "decisions"])]), notes, kp,
      h("div", { class: "grid cols-2 mt" }, U.panel("Total return by bot", { icon: "bars", body: retBox }), U.panel("Maximum drawdown by bot", { icon: "bars", body: ddBox })),
      h("div", { class: "grid cols-2 mt" },
        U.panel("Return vs risk", { icon: "grid", sub: "click a dot to open the bot", body: scatterBox }),
        U.panel("Decision latency", { icon: "clock", tools: latNote, sub: "loaded decision rows", body: latBox })),
      h("div", { class: "grid split-8-4 mt" }, U.panel("Cumulative return", { icon: "activity", body: [cumLegend, cumBox] }), U.panel("Step-return distribution", { icon: "bars", sub: "all bots", body: histBox })),
      h("div", { class: "mt" }, U.panel("Metrics by bot", { icon: "list", body: mHost, flush: true })),
      h("div", { class: "mt" }, U.panel("Trade statistics (FIFO, live fills)", { icon: "check", body: pnlHost, flush: true })),
      h("p", { class: "tiny faint mt" }, "Sharpe and Sortino are per-step (not annualised) and show N/A below 8 equity steps. Win rate counts steps where equity rose. Trade statistics use closed round-trips from live fills."));
    let cum = null, charts = {};
    ctx.watch(["summary", "equity", "market", "fills", "decisions"], (R) => {
      const rows = D.botRows(R.summary, R.equity).filter((r) => r.m);
      setKids(notes, D.live(R.market) ? null : D.recordedNote(R.summary));
      const best = rows.slice().sort((a, b) => (b.m.ret ?? -1e9) - (a.m.ret ?? -1e9))[0], worstDD = rows.slice().sort((a, b) => (b.m.maxDD ?? 0) - (a.m.maxDD ?? 0))[0];
      const shs = rows.filter((r) => r.m.sharpe !== null), bestSh = shs.sort((a, b) => b.m.sharpe - a.m.sharpe)[0];
      setKids(kp, U.kpi({ label: "Best return", value: best ? F.pct(best.m.ret) : "—", cls: best ? F.cls(best.m.ret) : "", sub: best ? best.bot : "no data" }), U.kpi({ label: "Deepest drawdown", value: worstDD && worstDD.m.maxDD !== null ? worstDD.m.maxDD.toFixed(2) + "%" : "—", cls: "down", sub: worstDD ? worstDD.bot : "no data" }), U.kpi({ label: "Best Sharpe (step)", value: bestSh ? bestSh.m.sharpe.toFixed(2) : "N/A", sub: bestSh ? bestSh.bot : "needs ≥ 8 steps" }), U.kpi({ label: "Bots analysed", value: String(rows.length), sub: rows.length ? rows[0].m.n + " equity steps each" : "" }));
      const mk = (box, key, cfg, empty) => { if (!cfg.items.length) { box.replaceChildren(U.empty("bars", empty)); charts[key] = null; } else if (!charts[key] || !box.querySelector("canvas")) charts[key] = Charts.bars(box, cfg); else charts[key].update(cfg); };
      mk(retBox, "ret", { name: "Return", items: rows.map((r) => ({ label: r.bot, value: r.m.ret || 0 })), yFmt: (v, st) => v.toFixed(F.dp(st || 1)) + "%", tipFmt: (v) => F.pct(v, 2) }, "No equity data");
      mk(ddBox, "dd", { name: "Max drawdown", items: rows.map((r) => ({ label: r.bot, value: r.m.maxDD || 0, color: C.warn })), yFmt: (v, st) => v.toFixed(F.dp(st || 1)) + "%", tipFmt: (v) => v.toFixed(3) + "%" }, "No equity data");
      const all = []; rows.forEach((r) => all.push(...M.stepReturns(r.curve.map((p) => p.equity)).map((x) => x * 100)));
      const hist = M.hist(all, 12);
      mk(histBox, "hist", { name: "Steps", items: hist.map((b) => ({ label: b.x0.toFixed(2), value: b.n, color: (b.x0 + b.x1) / 2 >= 0 ? C.up : C.down, sub: `${b.x0.toFixed(3)}% to ${b.x1.toFixed(3)}%` })), yFmt: (v) => String(Math.round(v)), tipFmt: (v) => v + " steps" }, "Not enough steps");
      /* return-vs-risk scatter: real points only, quadrants labelled */
      const sPts = rows.filter((r) => r.m && r.m.maxDD !== null && r.m.ret !== null)
        .map((r) => ({ label: r.bot, x: r.m.maxDD, y: r.m.ret, color: r.m.ret >= 0 ? C.up : C.down, sub: `Sharpe ${r.m.sharpe === null ? "N/A" : r.m.sharpe.toFixed(2)} · ${r.m.n} steps` }));
      if (sPts.length) {
        const med = (() => { const a = sPts.map((p) => p.x).sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; })();
        const scfg = {
          points: sPts, xLabel: "Max drawdown (%)", yLabel: "Return (%)",
          xFmt: (v) => v.toFixed(1) + "%", yFmt: (v) => v.toFixed(1) + "%",
          xRef: med, yRef: 0,
          quadLabels: ["lower DD · positive return", "deeper DD · positive return", "lower DD · negative return", "deeper DD · negative return"],
          onClick: (pt) => ctx.go("bots/" + encodeURIComponent(pt.label)),
        };
        if (!scatterBox._c || !scatterBox.querySelector("canvas")) scatterBox._c = Charts.scatter(scatterBox, scfg); else scatterBox._c.update(scfg);
      } else { scatterBox.replaceChildren(U.empty("grid", "No points", "Needs recorded equity with drawdown per bot.")); scatterBox._c = null; }

      /* latency histogram over the loaded decision rows (sample size shown) */
      const latRows = ((R.decisions || {}).rows || []).filter((r) => r.latency_ms != null).map((r) => +r.latency_ms);
      latNote.textContent = latRows.length ? `n = ${latRows.length} loaded rows` : "no samples";
      const lhist = latRows.length >= 4 ? M.hist(latRows, 12) : [];
      if (lhist.length) {
        const lcfg = { name: "Latency", items: lhist.map((b) => ({ label: b.x0 >= 1000 ? (b.x0 / 1000).toFixed(1) + "s" : Math.round(b.x0) + "ms", value: b.n, color: C.warn, sub: `${Math.round(b.x0)}–${Math.round(b.x1)} ms` })), yFmt: (v) => String(Math.round(v)), tipFmt: (v) => v + " decisions" };
        if (!latBox._c || !latBox.querySelector("canvas")) latBox._c = Charts.bars(latBox, lcfg); else latBox._c.update(lcfg);
      } else { latBox.replaceChildren(U.empty("clock", "Not enough samples", "Needs ≥ 4 decision rows with measured latency (the loaded window).")); latBox._c = null; }

      const ccfg = { series: D.eqSeries(D.curves(R.equity), true), baseline: 0, yFmt: (v, st) => F.pct(v, F.dp(st || 1)), tipFmt: (v) => F.pct(v, 2), xFmt: (v) => "Step " + Math.round(v), xInt: true };
      if (!ccfg.series.length) { cumBox.replaceChildren(U.empty("activity", "No equity data")); cum = null; } else if (!cum || !cumBox.querySelector("canvas")) { cum = Charts.lines(cumBox, ccfg); cum.legend(cumLegend); } else cum.update(ccfg);
      const na = (v, f) => v === null || v === undefined ? h("span", { class: "faint" }, "N/A") : f(v);
      mHost.replaceChildren(U.table({ rows, sortKey: "ret", onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("list", "No metrics", "Needs recorded equity curves."), cols: [{ k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "ret", label: "Return", num: true, sort: (r) => r.m.ret, render: (r) => h("span", { class: F.cls(r.m.ret) }, F.pct(r.m.ret)) }, { k: "dd", label: "Max DD", num: true, sort: (r) => r.m.maxDD, render: (r) => na(r.m.maxDD, (v) => v.toFixed(2) + "%") }, { k: "cdd", label: "Current DD", num: true, sort: (r) => r.m.curDD, render: (r) => na(r.m.curDD, (v) => v.toFixed(2) + "%") }, { k: "sh", label: "Sharpe", num: true, sort: (r) => r.m.sharpe, render: (r) => na(r.m.sharpe, (v) => v.toFixed(2)) }, { k: "so", label: "Sortino", num: true, sort: (r) => r.m.sortino, render: (r) => na(r.m.sortino, (v) => v.toFixed(2)) }, { k: "sw", label: "Up-step rate", num: true, sort: (r) => r.m.stepWin, render: (r) => na(r.m.stepWin, (v) => v.toFixed(0) + "%") }, { k: "n", label: "Steps", num: true, sort: (r) => r.m.n, render: (r) => String(r.m.n) }] }).el);
      const f = M.fifo(((R.fills || {}).fills) || []), names = Object.keys(f);
      pnlHost.replaceChildren(names.length ? U.table({ rows: names.map((n) => Object.assign({ name: n }, f[n])), compact: true, sortKey: "net", cols: [{ k: "name", label: "Account", render: (r) => h("b", null, r.name) }, { k: "trades", label: "Closed trades", num: true }, { k: "winRate", label: "Win rate", num: true, render: (r) => na(r.winRate, F.pctp) }, { k: "profitFactor", label: "Profit factor", num: true, sort: (r) => r.profitFactor === Infinity ? 1e9 : r.profitFactor, render: (r) => na(r.profitFactor, (v) => v === Infinity ? "∞" : v.toFixed(2)) }, { k: "expectancy", label: "Expectancy", num: true, render: (r) => na(r.expectancy, (v) => F.susd(v)) }, { k: "avgWin", label: "Avg win", num: true, render: (r) => na(r.avgWin, F.usd) }, { k: "avgLoss", label: "Avg loss", num: true, render: (r) => na(r.avgLoss, F.usd) }, { k: "net", label: "Net P&L", num: true, render: (r) => h("span", { class: F.cls(r.net) }, F.susd(r.net)) }] }).el : U.empty("check", "No live fills", "Trade statistics need fills from the live engine."));
    });
  },
});
