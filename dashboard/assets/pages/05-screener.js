App.page({
  id: "screener", path: "screener", title: "Screener", group: "Trading", icon: "filter", nav: true,
  mount(ctx) {
    const el = ctx.el, host = h("div"), count = h("span", { class: "muted small" }), sampleNote = h("span", { class: "tiny faint" });
    const F_ = { q: "", dir: "all", type: "all", minfills: 0, maxdd: "any", minret: "", mix: "any" };
    let R_ = null, decMix = {};   // per-bot status mix from the decisions loaded in this browser
    const q = h("input", { class: "input grow", placeholder: "Search bots…", "aria-label": "Search bots", oninput: (e) => { F_.q = e.target.value.toLowerCase(); paint(); } });
    const dir = h("select", { class: "select", "aria-label": "Return filter", onchange: (e) => { F_.dir = e.target.value; paint(); } }, [[ "all", "Any return"], ["pos", "Positive only"], ["neg", "Negative only"]].map(([v, l]) => h("option", { value: v }, l)));
    const type = h("select", { class: "select", "aria-label": "Bot type", onchange: (e) => { F_.type = e.target.value; paint(); } }, h("option", { value: "all" }, "All types"));
    const fills = h("select", { class: "select", "aria-label": "Minimum fills", onchange: (e) => { F_.minfills = +e.target.value; paint(); } }, [[0, "Any activity"], [1, "≥ 1 fill"], [10, "≥ 10 fills"], [50, "≥ 50 fills"]].map(([v, l]) => h("option", { value: v }, l)));
    const maxdd = h("select", { class: "select", "aria-label": "Maximum drawdown", onchange: (e) => { F_.maxdd = e.target.value; paint(); } }, [["any", "Any drawdown"], ["5", "Max DD ≤ 5%"], ["10", "Max DD ≤ 10%"], ["10+", "Max DD > 10%"]].map(([v, l]) => h("option", { value: v }, l)));
    const minret = h("input", { class: "input", style: { width: "110px" }, inputmode: "decimal", placeholder: "Min return %", "aria-label": "Minimum return percent", oninput: (e) => { F_.minret = e.target.value.trim(); paint(); } });
    const mix = h("select", { class: "select", "aria-label": "Decision health mix", onchange: (e) => { F_.mix = e.target.value; paint(); } }, [["any", "Any decision health"], ["good", "≥ 50% ok/hold"], ["bad", "< 50% ok/hold"]].map(([v, l]) => h("option", { value: v }, l)));
    /* column visibility (Coinbase-style Columns control, persisted per table) */
    const PICK = [["bot", "Bot"], ["type", "Type"], ["ret", "Return"], ["equity", "Equity"], ["dd", "Max DD"], ["sh", "Sharpe*"], ["fills", "Fills"], ["mix", "Decisions"], ["spark", "Trend"], ["bs", "Buy / Sell"]].map(([k, label]) => ({ k, label }));
    const colCtl = U.colPicker("screener", PICK, U.colsGet("screener"), () => paint());
    el.append(U.pageHead("Screener", "Filter and sort every bot by return, drawdown, risk-adjusted score, activity and decision health."),
      U.panel("Bots", { icon: "filter", tools: [count, sampleNote, colCtl], body: [h("div", { class: "toolbar", style: { marginBottom: "12px" } }, q, dir, type, fills, maxdd, minret, mix), host] }));
    function paint() {
      if (!R_) return;
      let rows = D.botRows(R_.summary, R_.equity);
      const types = Array.from(new Set(rows.map((r) => r.type).filter(Boolean)));
      if (type.options.length !== types.length + 1) type.replaceChildren(h("option", { value: "all" }, "All types"), ...types.map((t) => h("option", { value: t }, t)));
      type.value = F_.type;
      const minret = F_.minret === "" ? null : Number(F_.minret);
      rows = rows.filter((r) => {
        if (F_.q && !r.bot.toLowerCase().includes(F_.q)) return false;
        if (F_.dir === "pos" && !((r.ret ?? 0) > 0)) return false;
        if (F_.dir === "neg" && !((r.ret ?? 0) < 0)) return false;
        if (F_.type !== "all" && r.type !== F_.type) return false;
        if ((r.fills || 0) < F_.minfills) return false;
        const dd = r.m && r.m.maxDD;
        if (F_.maxdd === "5" && !(dd !== null && dd !== undefined && dd <= 5)) return false;
        if (F_.maxdd === "10" && !(dd !== null && dd !== undefined && dd <= 10)) return false;
        if (F_.maxdd === "10+" && !(dd > 10)) return false;
        if (minret !== null && !Number.isNaN(minret) && !((r.ret ?? -1e9) >= minret)) return false;
        if (F_.mix !== "any") {
          const mx = decMix[r.bot];
          if (!mx) return false;                       // no loaded decisions for this bot → cannot assert
          if (F_.mix === "good" && mx.okShare < 50) return false;
          if (F_.mix === "bad" && mx.okShare >= 50) return false;
        }
        return true;
      });
      count.textContent = rows.length + " result" + (rows.length === 1 ? "" : "s");
      const na = (v, f) => v === null || v === undefined ? h("span", { class: "faint", title: "Not enough data" }, "N/A") : f(v);
      host.replaceChildren(U.table({ rows, sortKey: "ret", hidden: U.colsGet("screener"), empty: U.empty("filter", "No bots match these filters", "Clear a filter or run the benchmark to record more bots."), onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), cols: [
        { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "type", label: "Type" },
        { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) },
        { k: "dd", label: "Max DD", num: true, sort: (r) => r.m && r.m.maxDD, render: (r) => na(r.m && r.m.maxDD, (v) => h("span", { class: v > 5 ? "down" : "" }, v.toFixed(2) + "%")) },
        { k: "sh", label: "Sharpe*", num: true, sort: (r) => r.m && r.m.sharpe, render: (r) => na(r.m && r.m.sharpe, (v) => v.toFixed(2)) },
        { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) },
        { k: "mix", label: "Decisions", num: true, sortable: false, render: (r) => {
            const mx = decMix[r.bot];
            if (!mx) return h("span", { class: "faint", title: "No loaded decision rows for this bot" }, "—");
            return h("span", { class: "failbar", title: `${mx.okShare.toFixed(0)}% ok/hold of ${mx.n} loaded decisions` },
              h("span", { class: "bar " + (mx.okShare >= 50 ? "good" : "bad") }, h("i", { style: { width: Math.round(mx.okShare) + "%" } })),
              h("span", { class: "pct" }, mx.okShare.toFixed(0) + "%"));
          } },
        { k: "spark", label: "Trend", sortable: false, render: (r) => r.curve && r.curve.length > 1 ? h("div", { style: { width: "84px", height: "24px", marginLeft: "auto" } }, Charts.spark(r.curve.map((p) => p.equity))) : "—" },
        { k: "bs", label: "Buy / Sell", num: true, sort: (r) => (r.buy_fills || 0) + (r.sell_fills || 0), render: (r) => `${F.int(r.buy_fills)} / ${F.int(r.sell_fills)}` }] }).el);
      const nDec = Object.values(decMix).reduce((a, m) => a + m.n, 0);
      sampleNote.textContent = nDec ? `decision health from ${nDec} loaded rows` : "decision health needs loaded decision rows";
    }
    ctx.watch(["summary", "equity", "decisions"], (R) => {
      R_ = R;
      /* honest per-bot mix: ONLY from the decision rows this browser has loaded */
      decMix = {};
      const by = {};
      for (const r of ((R.decisions || {}).rows || [])) (by[r.bot] || (by[r.bot] = [])).push(r.status);
      for (const b of Object.keys(by)) {
        const st = by[b], n = st.length;
        const good = st.filter((s) => s === "ok" || s === "hold").length;
        decMix[b] = { n, okShare: n ? (good / n) * 100 : 0 };
      }
      paint();
    });
    el.append(h("p", { class: "tiny faint mt" }, "* Sharpe is per-step (not annualised) and shows N/A until at least 8 equity steps exist. Decision health is computed only from the decision rows loaded in this browser window — it is not a database-wide statistic."));
  },
});
