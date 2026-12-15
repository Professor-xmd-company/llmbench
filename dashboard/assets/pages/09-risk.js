let CRIMSON_HALTED_SINCE = null;   // when THIS tab first observed the halt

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
    ctx.watch(["market", "state", "settings", "summary", "equity", "fills"], (R) => {
      const m = R.market || {}, live = D.live(m), halted = !!(m.health && m.health.halted);
      setKids(notes, live ? null : U.offline("The kill switch needs a reachable engine."));
      if (halted && !CRIMSON_HALTED_SINCE) CRIMSON_HALTED_SINCE = Date.now();
      if (!halted) CRIMSON_HALTED_SINCE = null;
      const haltFor = halted && CRIMSON_HALTED_SINCE ? Math.round((Date.now() - CRIMSON_HALTED_SINCE) / 1000) : null;
      const haltForTxt = haltFor === null ? "" : haltFor < 90 ? haltFor + "s" : Math.round(haltFor / 60) + "m";
      setKids(ks, h("div", { class: "row", style: { alignItems: "center", gap: "14px" } }, h("div", { class: "kpi-big" }, U.chip(!live ? "Unknown" : halted ? "HALTED" : "Trading enabled", !live ? "" : halted ? "bad" : "ok", live)),
        h("div", { class: "muted small", style: { flex: 1, minWidth: "200px" } }, !live ? "Cannot read engine state." : halted ? "The engine is rejecting all new orders." + (haltFor !== null ? ` · halted for ${haltForTxt} (observed by this tab)` : " · halt began before this tab observed it") : "Orders are accepted normally.")),
        h("div", { class: "row mt" }, h("button", { class: "btn btn-danger btn-lg", type: "button", id: "btn-halt", disabled: !live || halted, onclick: haltDialog }, icon("power"), "Engage kill switch"), h("button", { class: "btn btn-lg", type: "button", id: "btn-resume", disabled: !live || !halted, onclick: () => act("resume") }, icon("play"), "Resume trading")),
        h("p", { class: "tiny faint mt" }, "Halting rejects new orders. Tick “also cancel open orders” in the dialog to clear the book of your accounts as well."));
      const rr = (R.settings || {}).risk_rules;
      const labels = { max_order_quantity: ["Max order size", "shares"], max_order_notional_usd: ["Max order value", "USD"], min_confidence: ["Min LLM confidence", ""], max_position_quantity: ["Max position", "shares"], max_position_notional_usd: ["Max position value", "USD"], max_orders_per_day: ["Max orders / day", ""], max_daily_loss_usd: ["Max daily loss", "USD"], allow_short: ["Short selling", ""], flatten_before_close: ["Flatten before close", ""], min_llm_interval_s: ["Min seconds between LLM calls", "s"], max_llm_calls_per_day: ["Max LLM calls / day", ""] };
      /* ---- rule meters: usage vs limit from REAL state; anything not
         computable says so instead of showing a fake zero ---- */
      const stLive = live && R.state && R.state.connected;
      const st = (R.state || {}), sess = st.session || {};
      const openNs = +sess.open_ns || 0;
      const ordersNow = st.orders || [];
      const fillsNow = ((R.fills || {}).fills) || [];
      const todayIds = new Set();
      for (const o of ordersNow) if (openNs && o.time_ns >= openNs) todayIds.add(o.order_id);
      for (const f of fillsNow) if (openNs && f.time_ns >= openNs) todayIds.add(f.order_id);
      const midC = ((st.market || {}).mid_cents) || 0;
      let maxOrderNotional = 0, maxPosQty = 0, maxPosNotional = 0;
      for (const o of ordersNow) {
        const q = (o.quantity || 0) - (o.filled || 0);
        const px = o.limit_price_cents || midC;
        if (q > 0) maxOrderNotional = Math.max(maxOrderNotional, q * px / 100);
      }
      for (const acc of Object.values(st.accounts || {})) {
        const pos = acc.positions || {};
        for (const sym of Object.keys(pos)) {
          const q = Math.abs(pos[sym] || 0);
          maxPosQty = Math.max(maxPosQty, q);
          if (sym === (st.market || {}).symbol) maxPosNotional = Math.max(maxPosNotional, q * midC / 100);
        }
      }
      const meter = (label, used, limit, fmt, pending) => {
        if (limit === undefined || limit === null || typeof limit !== "number" || limit <= 0)
          return h("div", { class: "item", style: { alignItems: "flex-start" } }, h("div", { style: { flex: 1, minWidth: 0 } }, h("b", null, label), h("div", { class: "tiny faint" }, pending || "no numeric limit configured")));
        const pctv = Math.min(999, (used / limit) * 100);
        const cls = pctv >= 100 ? "bad" : pctv >= 70 ? "warn" : "good";
        return h("div", { class: "item", style: { alignItems: "flex-start", flexDirection: "column", gap: "6px" } },
          h("div", { class: "row", style: { justifyContent: "space-between", width: "100%" } },
            h("b", null, label),
            h("span", { class: "mono " + (cls === "bad" ? "down" : cls === "warn" ? "warn" : "up"), style: { fontSize: "12.5px" } }, `${fmt(used)} / ${fmt(limit)}`)),
          h("div", { class: "bar " + cls, style: { width: "100%" } }, h("i", { style: { width: Math.min(100, pctv).toFixed(1) + "%" } })),
          h("div", { class: "tiny faint" }, stLive ? "computed from live open orders, fills and positions" : "engine offline — showing last known state (zeros mean nothing yet)"));
      };
        const meters = rr ? h("div", { class: "list", style: { margin: "0 -16px" }, dataset: { "agent-anchor": "risk-meter" } },
        meter("Orders placed today", todayIds.size, rr.max_orders_per_day, (v) => F.int(v), "counted from visible open orders + fills since the session opened"),
        meter("Largest open order value", maxOrderNotional, rr.max_order_notional_usd, (v) => F.usd(v, 0), "no open orders"),
        meter("Largest position size", maxPosQty, rr.max_position_quantity, (v) => F.int(v), "no open positions"),
        meter("Largest position value", maxPosNotional, rr.max_position_notional_usd, (v) => F.usd(v, 0), "no open positions"),
        h("div", { class: "item", style: { alignItems: "flex-start" } }, h("div", { style: { flex: 1, minWidth: 0 } }, h("b", null, "Max daily loss"), h("div", { class: "tiny faint" }, "instrumentation pending — a true daily-loss meter needs an intraday equity basis (lot-level day tracking is not exposed by the engine). The10% equity alert on this page is computed from recorded results instead."))),
        h("div", { class: "item", style: { alignItems: "flex-start" } }, h("div", { style: { flex: 1, minWidth: 0 } }, h("b", null, "LLM call limits"), h("div", { class: "tiny faint" }, "config-only: min interval / max calls per day are enforced inside the strategy — the engine does not expose live counters.")))
      ) : U.empty("shield", "Rules unavailable", "Could not read llm_side/risk.py defaults.");
      const restKv = rr ? U.kv(Object.keys(rr).filter((k) => !["max_order_quantity", "max_order_notional_usd", "max_position_quantity", "max_position_notional_usd", "max_orders_per_day", "max_daily_loss_usd", "min_llm_interval_s", "max_llm_calls_per_day"].includes(k)).map((k) => { const l = labels[k] || [k, ""], v = rr[k]; return [l[0], typeof v === "boolean" ? (v ? "Allowed" : "Off") : (typeof v === "number" && l[1] === "USD" ? F.usd(v, 0) : F.num(v, Number.isInteger(v) ? 0 : 1)) + (l[1] && l[1] !== "USD" ? " " + l[1] : "")]; })) : null;
      const kvMore = rr ? h("details", { style: { padding: "10px 16px 14px" } }, h("summary", { class: "lab", style: { cursor: "pointer" } }, "All configured rules"), h("div", { style: { marginTop: "10px" } }, restKv)) : null;
      rulesHost.replaceChildren(h("div", { style: { padding: "4px 16px 4px" } }, h("div", { class: "lab", style: { marginBottom: "4px" } }, "Usage vs limits (live)"), meters), kvMore);
      const rows = D.botRows(R.summary, R.equity).filter((r) => r.m && r.m.maxDD !== null);
      ddHost.replaceChildren(rows.length ? h("div", { class: "stack" }, rows.map((r) => h("div", null, h("div", { class: "row", style: { justifyContent: "space-between", marginBottom: "6px" } },
        h("a", { href: "#/bots/" + encodeURIComponent(r.bot), class: "b", style: { fontWeight: 650 } }, r.bot),
        h("div", { class: "row", style: { gap: "10px" } },
          r.curve && r.curve.length > 1 ? h("div", { style: { width: "90px", height: "22px" }, title: "equity curve" }, Charts.spark(r.curve.map((p) => p.equity))) : null,
          h("span", { class: "mono " + (r.m.maxDD >= 10 ? "down" : "") }, r.m.maxDD.toFixed(2) + "%"))),
        h("div", { class: "bar " + (r.m.maxDD >= 10 ? "bad" : r.m.maxDD >= 5 ? "warn" : "good") }, h("i", { style: { width: Math.min(100, r.m.maxDD * 10) + "%" } }))))) : U.empty("activity", "No equity data", "Drawdown needs recorded equity curves."));
      const acc = live && R.state && R.state.connected ? D.accounts(m, R.state) : [];
      expHost.replaceChildren(U.table({ rows: acc.map((a) => Object.assign({ expo: a.equity ? Math.abs(a.value) / a.equity * 100 : 0 }, a)), compact: true, empty: U.empty("wallet", live ? "No accounts" : "Engine offline", live ? "Create an account in the terminal." : "Live exposure needs the engine."), cols: [{ k: "name", label: "Account", render: (r) => h("b", null, r.name) }, { k: "qty", label: "Shares", num: true, render: (r) => F.int(r.qty) }, { k: "value", label: "Position value", num: true, render: (r) => F.usd(r.value, 0) }, { k: "expo", label: "Exposure", num: true, render: (r) => r.expo.toFixed(1) + "%" }, { k: "short", label: "Short", render: (r) => r.short ? "yes" : "no" }] }).el);
    });
  },
});
