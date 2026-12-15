App.page({
  id: "reports", path: "reports", title: "Reports", group: "Analysis", icon: "file", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), exp = h("div", { class: "grid cols-3" }), sumHost = h("div");
    let summaryTxt = "";
    const copyBtn = h("button", { class: "btn btn-sm no-print", type: "button", id: "btn-copy", onclick: async () => {
      try { await navigator.clipboard.writeText(summaryTxt); Toast.show("Summary copied to clipboard", "ok"); return; }
      catch { /* clipboard API blocked — fall through */ }
      try {
        const ta = document.createElement("textarea");
        ta.value = summaryTxt; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        const done = document.execCommand("copy");
        document.body.removeChild(ta);
        if (done) { Toast.show("Summary copied to clipboard", "ok"); return; }
      } catch { /* fall through to selection */ }
      try {
        const range = document.createRange();
        const node = sumHost.firstChild;
        if (node) { range.selectNodeContents(node); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); }
      } catch { /* nothing selectable */ }
      Toast.show("Clipboard blocked — the summary is selected, press Ctrl+C", "warn", 3600);
    } }, "Copy summary");
    el.append(U.pageHead("Reports", "Download the raw data or print a summary of the latest benchmark run.", [h("button", { class: "btn btn-primary no-print", type: "button", id: "btn-print", onclick: () => window.print() }, icon("file"), "Print summary"), copyBtn]), notes,
      h("div", { class: "grid cols-3" }, [["equity", "Equity curves", "Per-bot equity at every recorded step."], ["prices", "Price series", "Recorded ABM mid price per step."], ["decisions", "LLM decisions", "Every logged decision with reasoning and risk notes."], ["fills", "Fills", "Executions from the live engine (empty when offline)."], ["leaderboard", "Leaderboard", "Final ranking with equity and fills."]].map(([k, t, d]) => U.panel(t, { icon: "download", body: [h("p", { class: "muted small", style: { marginBottom: "12px" } }, d), U.csvBtn(k, "Download " + k + ".csv")] }))),
      h("div", { class: "mt" }, U.panel("Run summary", { icon: "file", body: sumHost })));
    ctx.watch(["summary", "equity", "market"], (R) => {
      const cfg = (R.summary || {}).config, rows = D.botRows(R.summary, R.equity);
      const eq = R.equity || {};
      const recAt = eq.recorded_at || (R.summary || {}).recorded_at || null;
      const eqRows = Array.isArray(eq.equity) ? eq.equity.length : (eq.equity && eq.equity.rows ? eq.equity.rows.length : null);
      const pxRows = Array.isArray(eq.prices) ? eq.prices.length : (eq.price_hist && eq.price_hist.bars ? eq.price_hist.bars.length : null);
      setKids(notes, D.recordedNote(R.summary), D.live(R.market) ? null : U.note("warn", "Fills export is empty while the engine is offline."));
      summaryTxt = [
        "Run summary" + (recAt ? " — recorded " + recAt : " — no recorded run"),
        cfg ? `mode ${cfg.mode} · ${cfg.symbol} · start ${F.usd(cfg.starting_cash_usd, 0)} · seed ${cfg.seed} · interval ${cfg.interval_s}s` : "",
        `bots ${rows.length} · equity rows ${eqRows ?? "n/a"} · price bars ${pxRows ?? "n/a"} · generated ${F.ts(Date.now())}`,
        ...rows.map((r) => `#${r.rank} ${r.bot}  ${F.usd(r.equity, 0)}  ${F.pct(r.ret)}  DD ${r.m && r.m.maxDD != null ? r.m.maxDD.toFixed(2) + "%" : "N/A"}  fills ${r.fills}`),
      ].filter(Boolean).join("\n");
      sumHost.replaceChildren(cfg ? h("div", { class: "stack" }, U.kv([
        ["Mode", cfg.mode], ["Symbol", cfg.symbol], ["Starting cash", F.usd(cfg.starting_cash_usd, 0)],
        ["Seed", cfg.seed], ["Decision interval", cfg.interval_s + " s"],
        ["Recorded at", recAt ? F.isoDT(recAt) + " (" + F.ago(Date.parse(recAt) / 1000) + ")" : "—"],
        ["Row counts", `bots ${rows.length} · equity ${eqRows ?? "n/a"} · prices ${pxRows ?? "n/a"}`],
        ["Generated", F.ts(Date.now()) + " (this browser)"]]), U.table({ rows, sortable: false, compact: true, cols: [{ k: "rank", label: "#" }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "ret", label: "Return", num: true, render: (r) => F.pct(r.ret) }, { k: "dd", label: "Max DD", num: true, render: (r) => r.m && r.m.maxDD !== null ? r.m.maxDD.toFixed(2) + "%" : "N/A" }, { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) }] }).el) : U.empty("file", "No run to report", "Run the benchmark first, then come back to print a summary."));
    });
  },
});
