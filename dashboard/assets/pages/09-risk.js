App.page({
  id: "risk", path: "risk", title: "Risk Management", group: "Account", icon: "shield", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), ks = h("div"), rulesHost = h("div"), ddHost = h("div"), expHost = h("div");
    el.append(U.pageHead("Risk Management", "Kill switch, enforced risk rules and live exposure. Rules are enforced in code, never by the LLM prompt."), notes,
      h("div", { class: "grid split-7-5" }, U.panel("Kill switch", { icon: "power", body: ks }), U.panel("Risk rules", { icon: "shield", sub: "llm_side/risk.py", body: rulesHost, flush: true })),
      h("div", { class: "grid cols-2 mt" }, U.panel("Drawdown vs 10% alert line", { icon: "activity", body: ddHost }), U.panel("Exposure by account", { icon: "wallet", body: expHost, flush: true })));
    async function act(action, cancelOrders) {
      const r = await api("/api/kill-switch", { method: "POST", body: { action, cancel_orders: !!cancelOrders } });
      if (r.ok && r.data && r.data.ok) { Toast.show(action === "halt" ? "Kill switch engaged — new orders are rejected" : "Trading resumed", action === "halt" ? "warn" : "ok"); Store.refresh("market", "alerts", "state"); }
      else Toast.show("Failed: " + ((r.data && r.data.error) || r.error), "bad", 6000);
    }
    function haltDialog() {
      const cb = h("input", { type: "checkbox", checked: true });
      confirmDialog({ title: "Engage kill switch?", danger: true, ok: "Halt trading", body: h("div", { class: "stack" }, h("p", { class: "muted" }, "The engine will reject every new order from every account until you resume."), h("label", { class: "check" }, cb, "Also cancel all open orders")) }).then((ok) => { if (ok) act("halt", cb.checked); });
    }
    ctx.watch(["market", "state", "settings", "summary", "equity"], (R) => {
      const m = R.market || {}, live = D.live(m), halted = !!(m.health && m.health.halted);
      setKids(notes, live ? null : U.offline("The kill switch needs a reachable engine."));
      setKids(ks, h("div", { class: "row", style: { alignItems: "center", gap: "14px" } }, h("div", { class: "kpi-big" }, U.chip(!live ? "Unknown" : halted ? "HALTED" : "Trading enabled", !live ? "" : halted ? "bad" : "ok", live)),
        h("div", { class: "muted small", style: { flex: 1, minWidth: "200px" } }, !live ? "Cannot read engine state." : halted ? "The engine is rejecting all new orders." : "Orders are accepted normally.")),
        h("div", { class: "row mt" }, h("button", { class: "btn btn-danger btn-lg", type: "button", id: "btn-halt", disabled: !live || halted, onclick: haltDialog }, icon("power"), "Engage kill switch"), h("button", { class: "btn btn-lg", type: "button", id: "btn-resume", disabled: !live || !halted, onclick: () => act("resume") }, icon("play"), "Resume trading")),
        h("p", { class: "tiny faint mt" }, "Halting rejects new orders. Tick “also cancel open orders” in the dialog to clear the book of your accounts as well."));
      const rr = (R.settings || {}).risk_rules;
      const labels = { max_order_quantity: ["Max order size", "shares"], max_order_notional_usd: ["Max order value", "USD"], min_confidence: ["Min LLM confidence", ""], max_position_quantity: ["Max position", "shares"], max_position_notional_usd: ["Max position value", "USD"], max_orders_per_day: ["Max orders / day", ""], max_daily_loss_usd: ["Max daily loss", "USD"], allow_short: ["Short selling", ""], flatten_before_close: ["Flatten before close", ""], min_llm_interval_s: ["Min seconds between LLM calls", "s"], max_llm_calls_per_day: ["Max LLM calls / day", ""] };
      rulesHost.replaceChildren(rr ? h("div", { style: { padding: "4px 16px 14px" } }, U.kv(Object.keys(rr).map((k) => { const l = labels[k] || [k, ""], v = rr[k]; return [l[0], typeof v === "boolean" ? (v ? "Allowed" : "Off") : (typeof v === "number" && l[1] === "USD" ? F.usd(v, 0) : F.num(v, Number.isInteger(v) ? 0 : 1)) + (l[1] && l[1] !== "USD" ? " " + l[1] : "")]; }))) : U.empty("shield", "Rules unavailable", "Could not read llm_side/risk.py defaults."));
      const rows = D.botRows(R.summary, R.equity).filter((r) => r.m && r.m.maxDD !== null);
      ddHost.replaceChildren(rows.length ? h("div", { class: "stack" }, rows.map((r) => h("div", null, h("div", { class: "row", style: { justifyContent: "space-between", marginBottom: "6px" } }, h("b", null, r.bot), h("span", { class: "mono " + (r.m.maxDD >= 10 ? "down" : "") }, r.m.maxDD.toFixed(2) + "%")), h("div", { class: "bar " + (r.m.maxDD >= 10 ? "bad" : r.m.maxDD >= 5 ? "warn" : "good") }, h("i", { style: { width: Math.min(100, r.m.maxDD * 10) + "%" } }))))) : U.empty("activity", "No equity data", "Drawdown needs recorded equity curves."));
      const acc = live && R.state && R.state.connected ? D.accounts(m, R.state) : [];
      expHost.replaceChildren(U.table({ rows: acc.map((a) => Object.assign({ expo: a.equity ? Math.abs(a.value) / a.equity * 100 : 0 }, a)), compact: true, empty: U.empty("wallet", live ? "No accounts" : "Engine offline", live ? "Create an account in the terminal." : "Live exposure needs the engine."), cols: [{ k: "name", label: "Account", render: (r) => h("b", null, r.name) }, { k: "qty", label: "Shares", num: true, render: (r) => F.int(r.qty) }, { k: "value", label: "Position value", num: true, render: (r) => F.usd(r.value, 0) }, { k: "expo", label: "Exposure", num: true, render: (r) => r.expo.toFixed(1) + "%" }, { k: "short", label: "Short", render: (r) => r.short ? "yes" : "no" }] }).el);
    });
  },
});
