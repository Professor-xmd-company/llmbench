App.page({
  id: "markets", path: "markets", title: "Markets", group: "Trading", icon: "bars", nav: true,
  mount(ctx) {
    const el = ctx.el;
    const top = h("div", { class: "stack" }), card = h("div"), pxBox = chartBox("tall"), heat = h("div"), sess = h("div"), cfgHost = h("div");
    el.append(U.pageHead("Markets", "The benchmark runs one simulated instrument. Multi-symbol markets are not part of the current engine."), top,
      h("div", { class: "grid split-8-4 mt" }, U.panel("ABM — price history", { icon: "candles", body: pxBox, tools: h("a", { class: "btn btn-sm btn-primary", href: "#/terminal" }, "Trade ABM") }), h("div", { class: "stack" }, U.panel("Instrument", { icon: "info", body: card }), U.panel("Session", { icon: "clock", body: sess }))),
      h("div", { class: "grid cols-2 mt" }, U.panel("Bot performance map", { icon: "grid", sub: "return since start", body: heat }), U.panel("Market configuration", { icon: "gear", sub: "config/market.yaml", body: cfgHost })));
    let ch = null;
    ctx.watch(["market", "state", "summary", "equity", "settings"], (R) => {
      const m = R.market || {}, live = D.live(m) && R.state && R.state.connected, mk = live ? R.state.market : null, ss = live ? R.state.session : null;
      setKids(top, live ? null : U.offline("Showing the last recorded price series."));
      const rec = D.prices(m);
      const bars = live ? (R.state.bars || []).map((b) => [b.time_ns / 1e6, b.close / 100]) : null;
      const cfg = { series: [{ name: "ABM", color: C.crim, points: bars || rec }], area: true, yFmt: (v) => F.num(v, 2), tipFmt: F.usd, xFmt: bars ? (v) => F.simTime(v * 1e6).slice(0, 5) : (v) => "Step " + Math.round(v) };
      if (!(bars || rec).length) { pxBox.replaceChildren(U.empty("candles", "No price history", "Start the engine or run the benchmark.")); ch = null; } else if (!ch || !pxBox.querySelector("canvas")) ch = Charts.lines(pxBox, cfg); else ch.update(cfg);
      const lastRec = rec.length ? rec[rec.length - 1][1] : null;
      card.replaceChildren(U.kv([["Symbol", "ABM"], ["Type", "Simulated equity (ABIDES)"], ["Last", live ? F.cents(mk.last_trade_cents ?? mk.mid_cents) : lastRec !== null ? F.usd(lastRec) + " (recorded)" : "—"], ["Bid / Ask", live ? `${F.cents(mk.bid_cents)} / ${F.cents(mk.ask_cents)}` : "—"], ["Spread", live ? F.cents(mk.spread_cents) : "—"], ["Volume today", live ? F.int(mk.volume_today) : "—"], ["Trades on tape", live ? F.int(mk.tape_len) : "—"]]));
      sess.replaceChildren(ss ? U.kv([["Status", ss.is_open ? "Open" : "Closed", ss.is_open ? "up" : "warn"], ["Sim day", `${(ss.day_index ?? 0) + 1} / ${ss.days_total ?? "—"}`], ["Date", ss.day_date || "—"], ["Opens", F.simDT(ss.open_ns)], ["Closes", F.simDT(ss.close_ns)], ["Next open", F.simDT(ss.next_open_ns)]]) : U.empty("clock", "No session info", "Needs a running engine."));
      const rows = D.botRows(R.summary, R.equity).filter((r) => r.ret !== null);
      heat.replaceChildren(rows.length ? h("div", { class: "heat", style: { gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))" } }, rows.map((r) => { const a = Math.min(1, Math.abs(r.ret) / 5); const col = r.ret >= 0 ? `rgba(47,213,146,${0.12 + a * 0.4})` : `rgba(255,107,120,${0.12 + a * 0.4})`; return h("a", { class: "cell", href: "#/bots/" + encodeURIComponent(r.bot), style: { background: col } }, h("span", null, r.bot), h("b", { class: F.cls(r.ret) }, F.pct(r.ret))); })) : U.empty("grid", "No bots yet", "Run the benchmark to populate this map."));
      const mc = (R.settings || {}).market;
      cfgHost.replaceChildren(mc ? h("pre", { class: "code", style: { maxHeight: "280px", overflow: "auto" } }, JSON.stringify(mc, null, 2)) : U.empty("gear", "Config unavailable", "config/market.yaml could not be read."));
    });
  },
});
