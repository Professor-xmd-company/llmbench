App.page({
  id: "leaderboard", path: "leaderboard", title: "Leaderboard", group: "Benchmark", icon: "trophy", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), host = h("div"), barBox = chartBox(), fair = h("div"),
      runSegHost = h("div", { style: { minWidth: 0, maxWidth: "100%" } });
    let metric = LS.get("lb.metric", "ret");
    /* ---- archived-run selector (P1: multiple run history) ---- */
    let runs = [], selRun = "current";
    async function loadRuns() {
      const r = await api("/api/runs");
      runs = (r.ok && r.data && r.data.runs) || [];
      if (!runs.length) { runSegHost.replaceChildren(h("span", { class: "tiny faint" }, "One run on disk — each new benchmark result gets archived here automatically.")); return; }
      const shortRun = (rn) => { const t = rn.archived_at || rn.id; return t.includes("T") ? t.slice(5, 19).replace("T", " ") : t.slice(4); };
      runSegHost.replaceChildren(U.seg([{ v: "current", l: "Current" }].concat(runs.slice(0, 5).map((rn) => ({ v: rn.id, l: shortRun(rn) }))), selRun, (v) => { selRun = v; R_ && paint(); }));
    }
    const seg = U.seg([{ v: "ret", l: "Return" }, { v: "equity", l: "Equity" }, { v: "sharpe", l: "Sharpe" }, { v: "dd", l: "Drawdown" }], metric, (v) => { metric = v; LS.set("lb.metric", v); R_ && paint(); });
    el.append(U.pageHead("Leaderboard", "Every bot ranked on the same market, the same starting cash and the same rules.", [U.csvBtn("leaderboard", "Export CSV"), U.fresh(["equity", "summary"])]),
      h("div", { class: "row", style: { marginBottom: "12px", gap: "10px", flexWrap: "wrap" } }, h("span", { class: "lab" }, "Run"), runSegHost), notes,
      h("div", { class: "grid split-8-4" }, U.panel("Ranking", { icon: "trophy", body: host, flush: true }), h("div", { class: "stack" }, U.panel("Compare", { icon: "bars", tools: seg, body: barBox }), U.panel("Fairness", { icon: "shield", body: fair }))));
    let R_ = null, bc = null;
    function paintArchived(bundle) {
      const res = bundle.shared || {};
      const rows = Object.entries(res.per_bot || {}).map(([name, bot]) => ({
        bot: name, type: bot.type, cash: bot.cash,
        ret: bot.equity != null && res.start_equity ? ((bot.equity / res.start_equity - 1) * 100) : null,
        equity: bot.equity, fillCount: bot.fill_count || 0, sharpe: bot.sharpe, max_dd: bot.max_dd,
      })).sort((a, b) => (b.ret ?? -1e9) - (a.ret ?? -1e9));
      rows.forEach((r, i) => r.rank = i + 1);
      setKids(notes, U.note("", h("b", null, "Archived run · "), (bundle.manifest && bundle.manifest.archived_at) || bundle.id, " — copied to runs/ by the dashboard when this result file landed."));
      host.replaceChildren(U.table({ rows, sortKey: "rank", sortDir: 1, compact: true, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No bots in this run", ""), cols: [
        { k: "rank", label: "#", render: (r) => h("span", { class: "rank r" + r.rank }, String(r.rank)) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "type", label: "Type" },
        { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "dd", label: "Max DD", num: true, render: (r) => r.max_dd != null ? Number(r.max_dd).toFixed(2) + "%" : h("span", { class: "faint" }, "N/A") },
        { k: "sh", label: "Sharpe", num: true, render: (r) => r.sharpe != null ? Number(r.sharpe).toFixed(2) : h("span", { class: "faint" }, "N/A") },
        { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fillCount) }] }).el);
      fair.replaceChildren(U.kv([["Bundle", bundle.id], ["Equity rows", bundle.equity ? F.int(bundle.equity.length) : "—"], ["Isolated results", bundle.isolated ? "included" : "not in this bundle"]]), h("p", { class: "tiny faint", style: { marginTop: "10px" } }, "Archived bundles are copies — the live files stay where the benchmark writes them."));
      barBox.replaceChildren(U.empty("bars", "Compare is for the current run", "Switch back to Current to compare bots live."));
      bc = null;
    }
    async function paint() {
      if (!R_) return;
      if (selRun !== "current") {
        const r = await api("/api/run?id=" + encodeURIComponent(selRun));
        if (r.ok && r.data && !r.data.error) return paintArchived(r.data);
        host.replaceChildren(U.empty("trophy", "Run unavailable", (r.data && r.data.error) || r.error || "Could not load this bundle."));
        return;
      }
      const rows = D.botRows(R_.summary, R_.equity), cfg = (R_.summary || {}).config;
      setKids(notes, D.live(R_.market) ? null : D.recordedNote(R_.summary));
      const na = (v, f) => v === null || v === undefined ? h("span", { class: "faint" }, "N/A") : f(v);
      host.replaceChildren(U.table({ rows, sortKey: "rank", sortDir: 1, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No ranking yet", "Run the benchmark and bots will be ranked here."), cols: [
        { k: "rank", label: "#", render: (r) => h("span", { class: "rank r" + r.rank }, String(r.rank)) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "type", label: "Type" },
        { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "dd", label: "Max DD", num: true, sort: (r) => r.m && r.m.maxDD, render: (r) => na(r.m && r.m.maxDD, (v) => v.toFixed(2) + "%") },
        { k: "sh", label: "Sharpe*", num: true, sort: (r) => r.m && r.m.sharpe, render: (r) => na(r.m && r.m.sharpe, (v) => v.toFixed(2)) },
        { k: "spark", label: "Trend", sortable: false, render: (r) => r.curve && r.curve.length > 1 ? h("div", { style: { width: "88px", height: "24px", marginLeft: "auto" } }, Charts.spark(r.curve.map((p) => p.equity))) : h("span", { class: "faint" }, "—") },
        { k: "rec", label: "Run", sortable: false, render: () => h("a", { class: "pill-link", href: "#/reports", title: "A result bundle for this run exists on disk (row counts, recorded-at, copies)" }, "recorded →") },
        { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) }] }).el);
      const val = { ret: (r) => r.ret, equity: (r) => r.equity, sharpe: (r) => r.m && r.m.sharpe, dd: (r) => r.m && r.m.maxDD }[metric];
      const fmt = { ret: (v, st) => v.toFixed(F.dp(st || 1)) + "%", equity: F.compact, sharpe: (v) => v.toFixed(2), dd: (v, st) => v.toFixed(F.dp(st || 1)) + "%" }[metric];
      const items = rows.map((r) => ({ label: r.bot, value: val(r) })).filter((i) => i.value !== null && i.value !== undefined).map((i) => Object.assign(i, metric === "dd" ? { color: C.warn } : metric === "equity" ? { color: C.crim } : {}));
      const bcfg = { name: seg.querySelector(".on") ? seg.querySelector(".on").textContent : "", items, yFmt: fmt, tipFmt: fmt };
      if (!items.length) { barBox.replaceChildren(U.empty("bars", "Nothing to compare", metric === "sharpe" ? "Sharpe needs at least 8 equity steps." : "No data.")); bc = null; } else if (!bc || !barBox.querySelector("canvas")) bc = Charts.bars(barBox, bcfg); else bc.update(bcfg);
      fair.replaceChildren(cfg ? U.kv([["Mode", cfg.mode || "—"], ["Symbol", cfg.symbol || "—"], ["Starting cash", F.usd(cfg.starting_cash_usd, 0)], ["Seed", cfg.seed ?? "—"], ["Decision interval", cfg.interval_s ? cfg.interval_s + " s (sim)" : "—"]]) : U.empty("shield", "No run config", "Fairness settings are recorded with each run."), h("p", { class: "tiny faint", style: { marginTop: "10px" } }, "* Sharpe is per-step, not annualised. Ranking is by final equity."));
    }
    ctx.watch(["summary", "equity", "market"], (R) => { R_ = R; paint(); });
    loadRuns();
  },
});
