App.page({
  id: "orders", path: "orders", title: "Orders & Fills", group: "Account", icon: "list", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), kp = h("div", { class: "grid cols-4" }), host = h("div");
    const S = { tab: "open", acct: "all", side: "all" };
    const tabs = U.tabs([{ v: "open", l: "Open orders", n: 0 }, { v: "fills", l: "Fills", n: 0 }], "open", (v) => { S.tab = v; paint(); });
    const acct = h("select", { class: "select", "aria-label": "Account filter", onchange: (e) => { S.acct = e.target.value; paint(); } }, h("option", { value: "all" }, "All accounts"));
    const side = h("select", { class: "select", "aria-label": "Side filter", onchange: (e) => { S.side = e.target.value; paint(); } }, [["all", "Buy & sell"], ["buy", "Buy only"], ["sell", "Sell only"]].map(([v, l]) => h("option", { value: v }, l)));
    const cancelAll = h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: doCancelAll }, "Cancel all open");
    el.append(U.pageHead("Orders & Fills", "Every order resting on the book and every execution reported by the engine.", [U.csvBtn("fills", "Export fills CSV")]), notes, kp,
      h("div", { class: "mt" }, h("section", { class: "panel" }, h("div", { class: "panel-h", style: { paddingBottom: 0 } }, h("div", { style: { flex: 1, minWidth: 0 } }, tabs), h("div", { class: "tools" }, acct, side, cancelAll)), host)));
    let R_ = null;
    async function cancel(o) { const r = await api("/api/cancel", { method: "POST", body: { account: o.account, order_id: o.order_id } }); if (r.ok && r.data && r.data.ok !== false) { Toast.show("Cancel requested for #" + o.order_id, "ok"); Store.refresh("state"); } else Toast.show("Cancel failed: " + ((r.data && r.data.error) || r.error), "bad"); }
    async function doCancelAll() {
      const ok = await confirmDialog({ title: "Cancel all open orders?", danger: true, ok: "Cancel all", body: S.acct === "all" ? "Every open order on every account will be cancelled." : "Every open order on account " + S.acct + " will be cancelled." });
      if (!ok) return;
      const list = ((R_ && R_.state && R_.state.orders) || []).filter((o) => S.acct === "all" || o.account === S.acct);
      let okN = 0;
      for (const o of list) { const r = await api("/api/cancel", { method: "POST", body: { account: o.account, order_id: o.order_id } }); if (r.ok && r.data && r.data.ok !== false) okN++; }
      Toast.show(`Cancelled ${okN} of ${list.length} orders`, okN === list.length ? "ok" : "warn"); Store.refresh("state");
    }
    function paint() {
      if (!R_) return;
      const live = D.live(R_.market) && R_.state && R_.state.connected;
      const orders = live ? (R_.state.orders || []) : [], fills = ((R_.fills || {}).fills) || [];
      const names = Array.from(new Set([...orders.map((o) => o.account), ...fills.map((f) => f.account)])).sort();
      if (acct._n !== names.join("|")) { acct.replaceChildren(h("option", { value: "all" }, "All accounts"), ...names.map((n) => h("option", { value: n }, n))); acct._n = names.join("|"); }
      acct.value = names.includes(S.acct) ? S.acct : "all"; if (acct.value === "all") S.acct = "all";
      const ok = (r) => (S.acct === "all" || r.account === S.acct) && (S.side === "all" || r.side === S.side);
      const O = orders.filter(ok), Fl = fills.filter(ok);
      tabs.setCounts({ open: O.length, fills: Fl.length });
      cancelAll.disabled = !live || !O.length;
      const vol = Fl.reduce((a, f) => a + f.quantity * f.price_cents / 100, 0), fees = Fl.reduce((a, f) => a + (f.fee_cents || 0) / 100, 0);
      setKids(notes, live ? null : U.offline("Orders and fills are read from the engine, so none are available right now."));
      setKids(kp, U.kpi({ label: "Open orders", value: live ? F.int(O.length) : "—", sub: "resting on the book" }), U.kpi({ label: "Fills", value: live ? F.int(Fl.length) : "—", sub: "latest 50 reported" }), U.kpi({ label: "Traded value", value: live ? F.usd(vol, 0) : "—", sub: "of listed fills" }), U.kpi({ label: "Fees paid", value: live ? F.usd(fees) : "—", sub: "per-share fee model" }));
      if (S.tab === "open") host.replaceChildren(U.table({ rows: O, compact: true, empty: U.empty("list", "No open orders", live ? "Limit orders waiting to fill will appear here." : "Engine offline."), cols: [{ k: "order_id", label: "Order", render: (r) => "#" + r.order_id }, { k: "time_ns", label: "Placed", render: (r) => F.simDT(r.time_ns) }, { k: "account", label: "Account" }, { k: "side", label: "Side", render: (r) => U.sideChip(r.side) }, { k: "type", label: "Type" }, { k: "quantity", label: "Filled / Qty", num: true, render: (r) => `${F.int(r.filled)} / ${F.int(r.quantity)}` }, { k: "limit_price_cents", label: "Limit", num: true, render: (r) => F.cents(r.limit_price_cents) }, { k: "status", label: "Status", render: (r) => U.statusChip(r.status) }, { k: "x", label: "", sortable: false, render: (r) => h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: () => cancel(r) }, "Cancel") }] }).el);
      else host.replaceChildren(U.table({ rows: Fl, compact: true, sortKey: "time_ns", empty: U.empty("list", "No fills", live ? "Executions will be listed here." : "Engine offline."), cols: [{ k: "time_ns", label: "Time", render: (r) => F.simDT(r.time_ns) }, { k: "fill_id", label: "Fill", render: (r) => "#" + r.fill_id }, { k: "order_id", label: "Order", render: (r) => "#" + r.order_id }, { k: "account", label: "Account" }, { k: "side", label: "Side", render: (r) => U.sideChip(r.side) }, { k: "quantity", label: "Qty", num: true, render: (r) => F.int(r.quantity) }, { k: "price_cents", label: "Price", num: true, render: (r) => F.cents(r.price_cents) }, { k: "val", label: "Value", num: true, sort: (r) => r.quantity * r.price_cents, render: (r) => F.usd(r.quantity * r.price_cents / 100) }, { k: "fee_cents", label: "Fee", num: true, render: (r) => F.cents(r.fee_cents) }] }).el);
    }
    ctx.watch(["state", "market", "fills"], (R) => { R_ = R; paint(); });
  },
});
