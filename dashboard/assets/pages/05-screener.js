App.page({
  id: "screener", path: "screener", title: "Screener", group: "Trading", icon: "filter", nav: true,
  mount(ctx) {
    const el = ctx.el, host = h("div"), count = h("span", { class: "muted small" });
    const F_ = { q: "", dir: "all", type: "all", minfills: 0 };
    let R_ = null;
    const q = h("input", { class: "input grow", placeholder: "Search bots…", "aria-label": "Search bots", oninput: (e) => { F_.q = e.target.value.toLowerCase(); paint(); } });
    const dir = h("select", { class: "select", "aria-label": "Return filter", onchange: (e) => { F_.dir = e.target.value; paint(); } }, [["all", "Any return"], ["pos", "Positive only"], ["neg", "Negative only"]].map(([v, l]) => h("option", { value: v }, l)));
    const type = h("select", { class: "select", "aria-label": "Bot type", onchange: (e) => { F_.type = e.target.value; paint(); } }, h("option", { value: "all" }, "All types"));
    const fills = h("select", { class: "select", "aria-label": "Minimum fills", onchange: (e) => { F_.minfills = +e.target.value; paint(); } }, [[0, "Any activity"], [1, "≥ 1 fill"], [10, "≥ 10 fills"], [50, "≥ 50 fills"]].map(([v, l]) => h("option", { value: v }, l)));
    el.append(U.pageHead("Screener", "Filter and sort every bot by return, drawdown, risk-adjusted score and activity."), U.panel("Bots", { icon: "filter", tools: count, body: [h("div", { class: "toolbar", style: { marginBottom: "12px" } }, q, dir, type, fills), host] }));
    function paint() {
      if (!R_) return;
      let rows = D.botRows(R_.summary, R_.equity);
      const types = Array.from(new Set(rows.map((r) => r.type).filter(Boolean)));
      if (type.options.length !== types.length + 1) type.replaceChildren(h("option", { value: "all" }, "All types"), ...types.map((t) => h("option", { value: t }, t)));
      type.value = F_.type;
      rows = rows.filter((r) => (!F_.q || r.bot.toLowerCase().includes(F_.q)) && (F_.dir === "all" || (F_.dir === "pos" ? (r.ret ?? 0) > 0 : (r.ret ?? 0) < 0)) && (F_.type === "all" || r.type === F_.type) && (r.fills || 0) >= F_.minfills);
      count.textContent = rows.length + " result" + (rows.length === 1 ? "" : "s");
      const na = (v, f) => v === null || v === undefined ? h("span", { class: "faint", title: "Not enough data" }, "N/A") : f(v);
      host.replaceChildren(U.table({ rows, sortKey: "ret", empty: U.empty("filter", "No bots match these filters", "Clear a filter or run the benchmark to record more bots."), onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), cols: [
        { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "type", label: "Type" },
        { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) },
        { k: "dd", label: "Max DD", num: true, sort: (r) => r.m && r.m.maxDD, render: (r) => na(r.m && r.m.maxDD, (v) => h("span", { class: v > 5 ? "down" : "" }, v.toFixed(2) + "%")) },
        { k: "sh", label: "Sharpe*", num: true, sort: (r) => r.m && r.m.sharpe, render: (r) => na(r.m && r.m.sharpe, (v) => v.toFixed(2)) },
        { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) },
        { k: "bs", label: "Buy / Sell", num: true, sort: (r) => (r.buy_fills || 0) + (r.sell_fills || 0), render: (r) => `${F.int(r.buy_fills)} / ${F.int(r.sell_fills)}` }] }).el);
    }
    ctx.watch(["summary", "equity"], (R) => { R_ = R; paint(); });
    el.append(h("p", { class: "tiny faint mt" }, "* Sharpe is per-step (not annualised) and shows N/A until at least 8 equity steps exist."));
  },
});
