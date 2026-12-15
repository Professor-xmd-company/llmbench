App.page({
  id: "reports", path: "reports", title: "Reports", group: "Analysis", icon: "file", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), exp = h("div", { class: "grid cols-3" }), sumHost = h("div");
    el.append(U.pageHead("Reports", "Download the raw data or print a summary of the latest benchmark run.", [h("button", { class: "btn btn-primary no-print", type: "button", id: "btn-print", onclick: () => window.print() }, icon("file"), "Print summary")]), notes,
      h("div", { class: "grid cols-3" }, [["equity", "Equity curves", "Per-bot equity at every recorded step."], ["prices", "Price series", "Recorded ABM mid price per step."], ["decisions", "LLM decisions", "Every logged decision with reasoning and risk notes."], ["fills", "Fills", "Executions from the live engine (empty when offline)."], ["leaderboard", "Leaderboard", "Final ranking with equity and fills."]].map(([k, t, d]) => U.panel(t, { icon: "download", body: [h("p", { class: "muted small", style: { marginBottom: "12px" } }, d), U.csvBtn(k, "Download " + k + ".csv")] }))),
      h("div", { class: "mt" }, U.panel("Run summary", { icon: "file", body: sumHost })));
    ctx.watch(["summary", "equity", "market"], (R) => {
      const cfg = (R.summary || {}).config, rows = D.botRows(R.summary, R.equity);
      setKids(notes, D.recordedNote(R.summary), D.live(R.market) ? null : U.note("warn", "Fills export is empty while the engine is offline."));
      sumHost.replaceChildren(cfg ? h("div", { class: "stack" }, U.kv([["Mode", cfg.mode], ["Symbol", cfg.symbol], ["Starting cash", F.usd(cfg.starting_cash_usd, 0)], ["Seed", cfg.seed], ["Decision interval", cfg.interval_s + " s"], ["Generated", F.ts(Date.now())]]), U.table({ rows, sortable: false, compact: true, cols: [{ k: "rank", label: "#" }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "ret", label: "Return", num: true, render: (r) => F.pct(r.ret) }, { k: "dd", label: "Max DD", num: true, render: (r) => r.m && r.m.maxDD !== null ? r.m.maxDD.toFixed(2) + "%" : "N/A" }, { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) }] }).el) : U.empty("file", "No run to report", "Run the benchmark first, then come back to print a summary."));
    });
  },
});
