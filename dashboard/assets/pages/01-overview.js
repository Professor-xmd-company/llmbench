App.page({
  id: "overview", path: "overview", title: "Overview", group: "Trading", icon: "grid", nav: true,
  mount(ctx) {
    const el = ctx.el;
    let pct = LS.get("ov.pct", true);
    const kpis = h("div", { class: "grid cols-6", id: "ov-kpis" });
    const eqBox = chartBox("tall"), eqLegend = h("div", { class: "legend" });
    const pxBox = chartBox("short");
    const lbHost = h("div"), decHost = h("div"), alHost = h("div"), noteHost = h("div", { class: "stack" });
    const eqSeg = U.seg([{ v: false, l: "Equity $" }, { v: true, l: "Return %" }], pct, (v) => { pct = v; LS.set("ov.pct", v); last && paintEq(last); });
    el.append(
      U.pageHead("Overview", "Benchmark equity, market price, ranking and the latest LLM activity in one place."),
      noteHost,
      kpis,
      h("div", { class: "grid split-8-4 mt" },
        U.panel("Equity curves", { icon: "activity", tools: eqSeg, body: [eqLegend, eqBox], sub: "all bots" }),
        h("div", { class: "stack" },
          U.panel("ABM price", { icon: "candles", body: pxBox, tools: h("a", { class: "btn btn-sm", href: "#/terminal" }, "Open terminal") }),
          U.panel("Top 5 ranking", { icon: "trophy", tools: h("a", { class: "pill-link", href: "#/leaderboard" }, "Full ranking →"), body: lbHost, flush: true }))),
      h("div", { class: "grid cols-2 mt" },
        U.panel("Latest LLM decisions", { icon: "message", tools: h("a", { class: "pill-link", href: "#/decisions" }, "Decision log →"), body: decHost, flush: true }),
        U.panel("Alerts", { icon: "bell", tools: h("a", { class: "pill-link", href: "#/alerts" }, "All alerts →"), body: alHost, flush: true })));
    let eq, px, last = null, lb;
    const paintEq = (D_) => {
      const curves = D.curves(D_.equity);
      const ser = D.eqSeries(curves, pct);
      const cfg = { series: ser, yFmt: pct ? (v, st) => F.pct(v, F.dp(st || 1)) : (v, st) => (st < 1 ? F.usd(v, F.dp(st)) : st < 1000 ? F.usd(v, 0) : F.compact(v)), tipFmt: pct ? (v) => F.pct(v, 2) : (v) => F.usd(v), xFmt: (v) => "Step " + Math.round(v), xInt: true, baseline: pct ? 0 : undefined, zero: false };
      if (!eq) { eq = Charts.lines(eqBox, cfg); eq.legend(eqLegend); } else eq.update(cfg);
      if (!ser.length) { eqBox.replaceChildren(U.empty("activity", "No equity curve recorded", "Run the benchmark (python -u lumibot_side/run_benchmark.py --mode shared) to record bot equity over time.")); eq = null; }
    };
    ctx.watch(["summary", "equity", "market", "models", "decisions", "alerts"], (D_) => {
      last = D_;
      const sum = D_.summary || {}, rows = D.bots(sum), m = D_.market || {}, live = D.live(m);
      const dec = D_.decisions || {}, ds = (dec.summary) || {}, mod = D_.models || {};
      const tot = rows.reduce((a, r) => a + (r.equity || 0), 0), start = rows.reduce((a, r) => a + (r.start_equity || 0), 0);
      const best = rows.slice().sort((a, b) => (D.retPct(b) ?? -1e9) - (D.retPct(a) ?? -1e9))[0];
      const mk = m.market || {}, prices = D.prices(m), lastRec = prices.length ? prices[prices.length - 1][1] : null;
      const px0 = live ? (mk.mid_cents || mk.last_trade_cents) / 100 : lastRec;
      const okRate = ds.total ? ((ds.by_status.ok || 0) + (ds.by_status.hold || 0)) / ds.total * 100 : null;
      setKids(noteHost, D.recordedNote(sum), live ? null : U.offline("Terminal and live order controls are disabled. Everything below is recorded data."));
      setKids(kpis,
        U.kpi({ label: "Total equity", value: rows.length ? F.usd(tot, 0) : "—", sub: rows.length ? `${rows.length} bots · start ${F.usd(start, 0)}` : "no recorded bots", cls: "" }),
        U.kpi({ label: "Best return", value: best && D.retPct(best) !== null ? F.pct(D.retPct(best), 2) : "—", cls: F.cls(D.retPct(best || {})), sub: best ? best.bot : "no data" }),
        U.kpi({ label: "ABM price", value: px0 !== null && px0 !== undefined ? F.usd(px0) : "—", sub: live ? `live · spread ${F.cents(mk.spread_cents)}` : "last recorded", spark: prices.length > 1 ? Charts.spark(prices.map((p) => p[1])) : null }),
        U.kpi({ label: "LLM decisions", value: ds.total !== undefined ? F.int(ds.total) : "—", sub: okRate !== null ? `${okRate.toFixed(0)}% ok/hold` : "none logged", bad: okRate !== null && okRate < 50 }),
        U.kpi({ label: "Active models", value: mod.models ? `${(mod.active || []).length} / ${mod.models.length}` : "—", sub: "paused until START" }),
        U.kpi({ label: "Engine", value: live ? "Online" : "Offline", cls: live ? "up" : "down", sub: live ? (m.session && m.session.is_open ? "session open" : "session closed") + ` · day ${(m.day_index ?? 0) + 1}` : "gateway unreachable" }));
      paintEq(D_);
      const pser = live && m.bars && m.bars.length ? m.bars.map((b, i) => [i, b.close / 100]) : prices;
      const pcfg = { series: [{ name: "ABM", color: C.crim, points: pser }], area: true, yFmt: (v) => F.num(v, 2), tipFmt: (v) => F.usd(v), xFmt: (v) => (live ? "Bar " : "Step ") + Math.round(v), xInt: true };
      if (!px) px = Charts.lines(pxBox, pcfg); else px.update(pcfg);
      lbHost.replaceChildren(U.table({ rows: rows.slice(0, 5), sortable: false, compact: true, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No ranking yet", "Bots appear here after a benchmark run."),
        cols: [{ k: "n", label: "#", render: (r) => h("span", { class: "rank r" + (rows.indexOf(r) + 1) }, String(rows.indexOf(r) + 1)) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(D.retPct(r)) }, F.pct(D.retPct(r))) }] }).el);
      const drows = (dec.rows || []).slice(0, 5);
      decHost.replaceChildren(drows.length ? h("div", { class: "list" }, drows.map((r) => h("div", { class: "item click", onclick: () => ctx.go("decisions") }, U.statusChip(r.status), h("div", { style: { minWidth: 0, flex: 1 } }, h("b", null, r.bot), " ", h("span", { class: "muted" }, (r.action || "—") + (r.quantity ? " × " + r.quantity : "")), h("div", { class: "tiny faint", style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, r.reasoning || r.error || "")), h("span", { class: "tiny faint" }, F.isoTime(r.wall))))) : U.empty("message", "No decisions logged", "LLM decisions will be listed here once the benchmark is started."));
      const al = ((D_.alerts || {}).alerts || []).slice(0, 4);
      alHost.replaceChildren(al.length ? h("div", { class: "list" }, al.map((a) => h("div", { class: "item click", onclick: () => ctx.go("alerts") }, h("span", { class: "dot " + (a.level === "critical" ? "bad" : a.level === "warning" ? "warn" : "") }), h("div", { style: { minWidth: 0, flex: 1 } }, h("b", null, a.title), h("div", { class: "tiny faint" }, a.detail))))) : U.empty("check", "All clear", "No active alerts."));
    });
  },
});
