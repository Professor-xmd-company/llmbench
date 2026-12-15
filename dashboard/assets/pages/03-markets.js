App.page({
  id: "markets", path: "markets", title: "Markets", group: "Trading", icon: "bars", nav: true,
  mount(ctx) {
    const el = ctx.el;
    const top = h("div", { class: "stack" }), card = h("div"), pxBox = chartBox("tall"), heat = h("div"), sess = h("div"), cfgHost = h("div");
    pxBox.dataset.agentAnchor = "market.candles";   /* spider target (spec §8) */
    /* scope chip (read-only: this product has exactly one world) + star pin */
    const scopeChip = h("span", { class: "chip crim", title: "The dashboard talks to one engine, one instrument, one simulated clock" }, "Scope · ABIDES ABM · simulated");
    const starBtn = h("button", { class: "btn btn-sm", type: "button", id: "mk-star", onclick: () => {
      const w = D.watchGet(), i = w.indexOf("sym:ABM");
      if (i >= 0) { w.splice(i, 1); D.watchSet(w); Toast.show("Removed ABM from watchlist", "info", 1800); }
      else { w.push("sym:ABM"); D.watchSet(w); Toast.show("ABM pinned to watchlist", "ok", 1800); }
      paintStar();
    } }, icon("star"), "Pin");
    function paintStar() {
      const on = D.watchGet().includes("sym:ABM");
      starBtn.classList.toggle("on", on);
      starBtn.lastChild.textContent = on ? "Pinned" : "Pin";
      starBtn.title = on ? "Pinned to your Watchlist (saved in this browser)" : "Pin ABM to your Watchlist";
    }
    paintStar();
    el.append(U.pageHead("Markets", "The benchmark runs one simulated instrument. Multi-symbol markets are not part of the current engine.", [scopeChip, starBtn]), top,
      h("div", { class: "grid split-8-4 mt" }, U.panel("ABM — price history", { icon: "candles", tools: [U.fresh(["market", "state"]), h("a", { class: "btn btn-sm btn-primary", href: "#/terminal" }, "Trade ABM")], body: pxBox, sub: "live bars → recorded steps → live ticks" }), h("div", { class: "stack" }, U.panel("Instrument", { icon: "info", body: card }), U.panel("Session", { icon: "clock", body: sess }))),
      h("div", { class: "grid cols-2 mt" }, U.panel("Bot performance map", { icon: "grid", sub: "return since start", body: heat }), U.panel("Market configuration", { icon: "gear", sub: "config/market.yaml", body: cfgHost })));
    let ch = null;
    ctx.watch(["market", "state", "summary", "equity", "settings"], (R) => {
      const m = R.market || {}, live = D.live(m) && R.state && R.state.connected, mk = live ? R.state.market : null, ss = live ? R.state.session : null;
      setKids(top, live ? null : U.offline("Showing the last recorded price series."));
      const rec = D.prices(m);
      const bars = live ? (R.state.bars || []).map((b) => [b.time_ns / 1e6, b.close / 100]) : [];
      /* honest series priority: completed live bars → recorded steps → live tick tape */
      const tapeS = live ? (R.state.tape || []).map((t) => [t[0], t[1] / 100]) : [];
      let pts = null, xmode = "step";
      if (bars.length) { pts = bars; xmode = "time"; }
      else if (rec.length) { pts = rec; xmode = "step"; }
      else if (tapeS.length) { pts = tapeS; xmode = "time"; }
      const cfg = { series: [{ name: "ABM", color: C.crim, points: pts || [] }], area: true, yFmt: (v) => F.num(v, 2), tipFmt: F.usd, xFmt: xmode === "time" ? (v) => F.simTime(v * 1e6).slice(0, 5) : (v) => "Step " + Math.round(v) };
      if (!pts) { pxBox.replaceChildren(U.empty("candles", "No price history yet", live ? "The engine has no completed bars or ticks in the window yet — advance the clock or wait for trades." : "Start the engine or run the benchmark.")); ch = null; } else if (!ch || !pxBox.querySelector("canvas")) ch = Charts.lines(pxBox, cfg); else ch.update(cfg);
      const lastRec = rec.length ? rec[rec.length - 1][1] : null;
      /* instrument card: price + sparkline + session high/low range bar */
      const series = pts || [];
      const pxSpark = series.length > 1 ? h("div", { style: { width: "120px", height: "30px", marginLeft: "auto" } }, Charts.spark(series.map((p) => p[1]))) : null;
      const closes = series.map((p) => p[1]);
      const hi = closes.length ? Math.max(...closes) : null, lo = closes.length ? Math.min(...closes) : null;
      const lastNow = live && mk ? (mk.last_trade_cents ?? mk.mid_cents) / 100 : lastRec;
      const inRange = hi !== null && lastNow !== null && hi > lo;
      const posPct = inRange ? ((lastNow - lo) / (hi - lo)) * 100 : null;
      const rangeBar = inRange ? h("div", { style: { marginTop: "8px" } },
        h("div", { class: "row", style: { justifyContent: "space-between", fontSize: "11px", color: "var(--ink-3)" } }, h("span", null, "Low " + F.usd(lo)), h("span", null, "Range"), h("span", null, "High " + F.usd(hi))),
        h("div", { class: "bar", style: { marginTop: "4px", position: "relative" } },
          h("i", { style: { width: "100%", background: "linear-gradient(90deg, rgba(255,107,120,.35), rgba(47,213,146,.35))" } }),
          h("span", { style: { position: "absolute", top: "-2px", bottom: "-2px", left: "calc(" + posPct.toFixed(1) + "% - 1px)", width: "2px", background: "var(--crimson)", boxShadow: "0 0 6px var(--crimson)" }, title: "last price in the loaded range" })))
        : null;
      /* null args to replaceChildren become literal "null" text nodes — filter */
      card.replaceChildren(...[
        U.kv([[ "Symbol", "ABM"], ["Type", "Simulated equity (ABIDES)"], ["Last", live ? F.cents(mk.last_trade_cents ?? mk.mid_cents) : lastRec !== null ? F.usd(lastRec) + " (recorded)" : "—"], ["Bid / Ask", live ? `${F.cents(mk.bid_cents)} / ${F.cents(mk.ask_cents)}` : "—"], ["Spread", live ? F.cents(mk.spread_cents) : "—"], ["Volume today", live ? F.int(mk.volume_today) : "—"], ["Trades on tape", live ? F.int(mk.tape_len) : "—"]]),
        rangeBar,
        pxSpark ? h("div", { class: "row", style: { justifyContent: "flex-end", marginTop: "8px" } }, h("span", { class: "tiny faint" }, series.length + " points"), pxSpark) : null,
      ].filter(Boolean));
      /* session panel: timeline strip first, then the kv facts */
      const timeline = ss ? buildTimeline(ss, m.time_ns) : null;
      sess.replaceChildren(...[
        timeline || U.empty("clock", "No session info", "Needs a running engine."),
        ss ? U.kv([["Status", ss.is_open ? "Open" : "Closed", ss.is_open ? "up" : "warn"], ["Sim day", `${(ss.day_index ?? 0) + 1} / ${ss.days_total ?? "—"}`], ["Date", ss.day_date || "—"], ["Opens", F.simDT(ss.open_ns)], ["Closes", F.simDT(ss.close_ns)], ["Next open", F.simDT(ss.next_open_ns)]]) : null,
      ].filter(Boolean));
      const rows = D.botRows(R.summary, R.equity).filter((r) => r.ret !== null);
      heat.replaceChildren(rows.length ? h("div", { class: "heat", style: { gridTemplateColumns: "repeat(auto-fill,minmax(130px,1fr))" } }, rows.map((r) => { const a = Math.min(1, Math.abs(r.ret) / 5); const col = r.ret >= 0 ? `rgba(47,213,146,${0.12 + a * 0.4})` : `rgba(255,107,120,${0.12 + a * 0.4})`; return h("a", { class: "cell", href: "#/bots/" + encodeURIComponent(r.bot), style: { background: col } }, h("span", null, r.bot), h("b", { class: F.cls(r.ret) }, F.pct(r.ret))); })) : U.empty("grid", "No bots yet", "Run the benchmark to populate this map."));
      const mc = (R.settings || {}).market;
      cfgHost.replaceChildren(mc ? h("pre", { class: "code", style: { maxHeight: "280px", overflow: "auto" } }, JSON.stringify(mc, null, 2)) : U.empty("gear", "Config unavailable", "config/market.yaml could not be read."));
    });

    /* day timeline: pre → open → closed with a live now-marker (real session ns) */
    function buildTimeline(ss, nowNs) {
      const open = +ss.open_ns, close = +ss.close_ns;
      if (!(open > 0) || !(close > open)) return null;
      const preStart = open - 1800e9, postEnd = close + 1800e9;
      const span = postEnd - preStart;
      const now = nowNs && +nowNs > preStart ? Math.min(+nowNs, postEnd) : null;
      const w = (a, b) => Math.max(4, ((b - a) / span) * 100);
      const nowPct = now !== null ? ((now - preStart) / span) * 100 : null;
      const wPre = w(preStart, open), wOpen = w(open, close), wCls = w(close, postEnd);
      return h("div", { style: { marginBottom: "12px" } },
        h("div", { class: "sesstrip", title: "Simulated trading day (pre-market → open → closed)" },
          h("div", { class: "seg2 pre", style: { width: wPre + "%" }, title: "pre-market " + F.simTime(preStart) + " → " + F.simTime(open) }, wPre >= 16 ? "Pre" : ""),
          h("div", { class: "seg2 open", style: { width: wOpen + "%" }, title: "open " + F.simTime(open) + " → " + F.simTime(close) }, wOpen >= 16 ? (ss.is_open ? "Open now" : "Open") : ""),
          h("div", { class: "seg2 closed", style: { width: wCls + "%" }, title: "closed " + F.simTime(close) + " → " + F.simTime(postEnd) }, wCls >= 16 ? "Closed" : ""),
          nowPct !== null ? h("div", { class: "now", style: { left: nowPct.toFixed(2) + "%" }, title: "current sim time" }) : null),
        h("div", { class: "seslabels" }, h("span", null, F.simTime(preStart)), h("span", null, "open " + F.simTime(open)), h("span", null, "close " + F.simTime(close)), h("span", null, F.simTime(postEnd))));
    }
  },
});
