App.page({
  id: "watchlist", path: "watchlist", title: "Watchlist", group: "Trading", icon: "star", nav: true,
  mount(ctx) {
    const el = ctx.el, host = h("div"), sel = h("select", { class: "select", "aria-label": "Add to watchlist" });
    let R_ = null;
    const add = () => { if (!sel.value) return; const w = D.watchGet(); if (!w.includes(sel.value)) { w.push(sel.value); D.watchSet(w); Toast.show("Added to watchlist", "ok", 1800); } paint(); };
    el.append(U.pageHead("Watchlist", "Your pinned instruments and bots. Saved in this browser only."), U.panel("Pinned", { icon: "star", tools: h("div", { class: "toolbar" }, sel, h("button", { class: "btn btn-primary", type: "button", onclick: add }, icon("plus"), "Add")), body: host, flush: true }));
    function paint() {
      if (!R_) return;
      const rows = D.botRows(R_.summary, R_.equity), m = R_.market || {}, rec = D.prices(m), live = D.live(m);
      const items = [{ v: "sym:ABM", l: "ABM (market)" }, ...rows.map((r) => ({ v: "bot:" + r.bot, l: "Bot · " + r.bot }))];
      const w = D.watchGet();
      sel.replaceChildren(h("option", { value: "" }, "Choose…"), ...items.filter((i) => !w.includes(i.v)).map((i) => h("option", { value: i.v }, i.l)));
      const mk = live ? m.market : null, lastP = mk ? (mk.last_trade_cents ?? mk.mid_cents) / 100 : rec.length ? rec[rec.length - 1][1] : null;
      const recRet = rec.length > 1 ? (rec[rec.length - 1][1] / rec[0][1] - 1) * 100 : null;
      const data = w.map((k) => {
        if (k === "sym:ABM") return { key: k, name: "ABM", kind: "Market", value: lastP, ret: recRet, live, sub: live ? "live" : "recorded (no feed)", subTitle: live ? "streaming from the engine" : "engine not reachable — prices come from the last recorded run", spark: rec.map((p) => p[1]), href: "#/terminal" };
        const b = rows.find((r) => "bot:" + r.bot === k); if (!b) return { key: k, name: k.slice(4), kind: "Bot", value: null, ret: null, sub: "not in data", subTitle: "this bot is not in the recorded results", spark: [], href: null };
        return { key: k, name: b.bot, kind: "Bot", value: b.equity, ret: b.ret, sub: "equity", subTitle: "recorded equity curve", spark: b.curve.map((p) => p.equity), href: "#/bots/" + encodeURIComponent(b.bot) };
      });
      const t = U.table({ rows: data, sortable: false, empty: U.empty("star", "Your watchlist is empty", "Pick an instrument or bot above and press Add."), cols: [
        { k: "name", label: "Name", render: (r) => r.href ? h("a", { href: r.href, class: "crim", style: { fontWeight: 650 } }, r.name) : h("b", null, r.name) }, { k: "kind", label: "Type" }, { k: "feed", label: "Feed", sortable: false, render: (r) => r.kind === "Market" ? U.chip(r.live ? "live" : "NO FEED", r.live ? "ok" : "warn", false, r.subTitle) : U.chip("recorded", "", false, r.subTitle) },
        { k: "value", label: "Value", num: true, render: (r) => r.value === null ? "—" : r.kind === "Market" ? F.usd(r.value) : F.usd(r.value, 0) },
        { k: "ret", label: "Change", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "spark", label: "Trend", sortable: false, render: (r) => h("div", { style: { width: "96px", height: "26px", marginLeft: "auto" } }, Charts.spark(r.spark)) },
        { k: "x", label: "", sortable: false, render: (r) => h("button", { class: "btn btn-sm btn-ghost", type: "button", "aria-label": "Remove " + r.name, onclick: () => { D.watchSet(D.watchGet().filter((x) => x !== r.key)); paint(); } }, icon("x")) }] });
      host.replaceChildren(t.el);
    }
    ctx.watch(["summary", "equity", "market"], (R) => { R_ = R; paint(); });
  },
});
