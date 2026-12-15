App.page({
  id: "leaderboard", path: "leaderboard", title: "Leaderboard", group: "Benchmark", icon: "trophy", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), host = h("div"), barBox = chartBox(), fair = h("div");
    let metric = LS.get("lb.metric", "ret");
    const seg = U.seg([{ v: "ret", l: "Return" }, { v: "equity", l: "Equity" }, { v: "sharpe", l: "Sharpe" }, { v: "dd", l: "Drawdown" }], metric, (v) => { metric = v; LS.set("lb.metric", v); R_ && paint(); });
    el.append(U.pageHead("Leaderboard", "Every bot ranked on the same market, the same starting cash and the same rules.", [U.csvBtn("leaderboard", "Export CSV")]), notes,
      h("div", { class: "grid split-8-4" }, U.panel("Ranking", { icon: "trophy", body: host, flush: true }), h("div", { class: "stack" }, U.panel("Compare", { icon: "bars", tools: seg, body: barBox }), U.panel("Fairness", { icon: "shield", body: fair }))));
    let R_ = null, bc = null;
    function paint() {
      const rows = D.botRows(R_.summary, R_.equity), cfg = (R_.summary || {}).config;
      setKids(notes, D.recordedNote(R_.summary));
      const na = (v, f) => v === null || v === undefined ? h("span", { class: "faint" }, "N/A") : f(v);
      host.replaceChildren(U.table({ rows, sortKey: "rank", sortDir: 1, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No ranking yet", "Run the benchmark and bots will be ranked here."), cols: [
        { k: "rank", label: "#", render: (r) => h("span", { class: "rank r" + r.rank }, String(r.rank)) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "type", label: "Type" },
        { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "dd", label: "Max DD", num: true, sort: (r) => r.m && r.m.maxDD, render: (r) => na(r.m && r.m.maxDD, (v) => v.toFixed(2) + "%") },
        { k: "sh", label: "Sharpe*", num: true, sort: (r) => r.m && r.m.sharpe, render: (r) => na(r.m && r.m.sharpe, (v) => v.toFixed(2)) },
        { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) }] }).el);
      const val = { ret: (r) => r.ret, equity: (r) => r.equity, sharpe: (r) => r.m && r.m.sharpe, dd: (r) => r.m && r.m.maxDD }[metric];
      const fmt = { ret: (v, st) => v.toFixed(F.dp(st || 1)) + "%", equity: F.compact, sharpe: (v) => v.toFixed(2), dd: (v, st) => v.toFixed(F.dp(st || 1)) + "%" }[metric];
      const items = rows.map((r) => ({ label: r.bot, value: val(r) })).filter((i) => i.value !== null && i.value !== undefined).map((i) => Object.assign(i, metric === "dd" ? { color: C.warn } : metric === "equity" ? { color: C.crim } : {}));
      const bcfg = { name: seg.querySelector(".on") ? seg.querySelector(".on").textContent : "", items, yFmt: fmt, tipFmt: fmt };
      if (!items.length) { barBox.replaceChildren(U.empty("bars", "Nothing to compare", metric === "sharpe" ? "Sharpe needs at least 8 equity steps." : "No data.")); bc = null; } else if (!bc || !barBox.querySelector("canvas")) bc = Charts.bars(barBox, bcfg); else bc.update(bcfg);
      fair.replaceChildren(cfg ? U.kv([["Mode", cfg.mode || "—"], ["Symbol", cfg.symbol || "—"], ["Starting cash", F.usd(cfg.starting_cash_usd, 0)], ["Seed", cfg.seed ?? "—"], ["Decision interval", cfg.interval_s ? cfg.interval_s + " s (sim)" : "—"]]) : U.empty("shield", "No run config", "Fairness settings are recorded with each run."), h("p", { class: "tiny faint", style: { marginTop: "10px" } }, "* Sharpe is per-step, not annualised. Ranking is by final equity."));
    }
    ctx.watch(["summary", "equity"], (R) => { R_ = R; paint(); });
  },
});
