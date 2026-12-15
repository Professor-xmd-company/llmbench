App.page({
  id: "terminal", path: "terminal", title: "Trade Terminal", group: "Trading", icon: "candles", nav: true,
  mount(ctx) {
    const el = ctx.el;
    const S = { interval: LS.get("term.iv", 60), ma9: LS.get("term.ma9", true), ma21: LS.get("term.ma21", true), side: "buy", type: "market", acct: LS.get("term.acct", ""), tab: "positions", mineOnly: true, busy: false, last: null };
    Store.setParam("state", "bar_interval", S.interval);
    Store.setParam("state", "bar_length", 400);
    Store.setParam("state", "tape_limit", 60);

    const strip = h("div", { class: "tstrip" });
    const chartBox_ = chartBox("tall");
    chartBox_.dataset.agentAnchor = "market.candles";   /* spider target (spec §8) */
    const offlineHost = h("div", { class: "stack", style: { marginBottom: "12px" } });
    /* TradingView-style inline OHLC legend + countdown to the next bar close */
    const legendRow = h("div", { class: "row tiny mono", id: "term-legend", style: { gap: "14px", margin: "0 0 6px", color: "var(--ink-2)" } });
    const ivSeg = U.seg([{ v: 60, l: "1m" }, { v: 300, l: "5m" }, { v: 900, l: "15m" }], S.interval, (v) => { S.interval = v; LS.set("term.iv", v); Store.setParam("state", "bar_interval", v); Store.refresh("state"); });
    const cb = (key, label) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: S[key], onchange: (e) => { S[key] = e.target.checked; LS.set("term." + key, S[key]); paint(); } }), label);
    const tools = h("div", { class: "chart-tools" }, ivSeg, cb("ma9", "MA 9"), cb("ma21", "MA 21"),
      h("button", { class: "btn btn-icon btn-sm", type: "button", "aria-label": "Zoom in", onclick: () => candles && candles.zoom(0.8) }, icon("plus")),
      h("button", { class: "btn btn-icon btn-sm", type: "button", "aria-label": "Zoom out", onclick: () => candles && candles.zoom(1.25) }, icon("minus")),
      h("button", { class: "btn btn-icon btn-sm", type: "button", "aria-label": "Fit chart", onclick: () => candles && candles.fit() }, icon("fit")));
    const chartPanel = U.panel(null, { cls: "t-chart", flush: true, body: [strip, h("div", { style: { padding: "10px 12px 4px" } }, h("div", { class: "toolbar", style: { justifyContent: "space-between", marginBottom: "6px" } }, h("b", { class: "small" }, "ABM · candles + volume"), tools), legendRow, offlineHost, chartBox_)] });

    /* ---- order form */
    const acctSel = h("select", { class: "select", "aria-label": "Account", onchange: (e) => { S.acct = e.target.value; LS.set("term.acct", S.acct); paint(); } });
    const sideSeg = U.seg([{ v: "buy", l: "Buy", cls: "buy" }, { v: "sell", l: "Sell", cls: "sell" }], "buy", (v) => { S.side = v; paint(); }, "buy-sell block");
    const typeSeg = U.seg([{ v: "market", l: "Market" }, { v: "limit", l: "Limit" }], "market", (v) => { S.type = v; limitField.classList.toggle("hide", v !== "limit"); paint(); }, "block");
    const qty = h("input", { class: "input", type: "number", inputmode: "numeric", min: "1", step: "1", placeholder: "0", value: "10", "aria-label": "Quantity", oninput: () => paint() });
    const lim = h("input", { class: "input", type: "number", inputmode: "decimal", min: "0", step: "0.01", placeholder: "0.00", "aria-label": "Limit price", oninput: () => paint() });
    const limitField = U.field("Limit price (USD)", lim); limitField.classList.add("hide");
    const sumBox = h("div", { class: "sum" }), riskEcho = h("div", { class: "tiny faint", id: "term-risk" }), why = h("div", { class: "tiny", style: { color: "var(--warn)" } });
    const pcts = h("div", { class: "pcts" }, [25, 50, 75, 100].map((p) => h("button", { type: "button", onclick: () => { const mx = maxQty(); if (mx > 0) { qty.value = Math.max(1, Math.floor(mx * p / 100)); paint(); } } }, p + "%")));
    const submit = h("button", { class: "btn btn-lg btn-block", type: "button", onclick: () => review() }, "Place order");
    const newAcct = h("button", { class: "btn btn-sm", type: "button", onclick: () => createAccount() }, icon("plus"), "New account");
    const form = U.panel("Order ticket", { icon: "zap", cls: "t-form", tools: newAcct, body: h("div", { class: "oform" }, U.field("Account", acctSel), sideSeg, typeSeg, h("div", { class: "two" }, U.field("Quantity (shares)", qty), limitField), pcts, sumBox, riskEcho, why, submit) });
    form.dataset.agentAnchor = "orders.ticket";   /* spider target (spec §8) */

    /* ---- book, tape, depth */
    const bookHost = h("div", { class: "book" }), tapeHost = h("div"), depthBox = chartBox("short");
    const pinBtn = h("button", { class: "btn btn-icon btn-sm", type: "button", id: "term-star", onclick: () => {
      const w = D.watchGet(), i = w.indexOf("sym:ABM");
      if (i >= 0) { w.splice(i, 1); D.watchSet(w); Toast.show("Removed ABM from watchlist", "info", 1800); }
      else { w.push("sym:ABM"); D.watchSet(w); Toast.show("ABM pinned to watchlist", "ok", 1800); }
      paintPin();
    } }, icon("star"));
    function paintPin() {
      const on = D.watchGet().includes("sym:ABM");
      pinBtn.classList.toggle("on", on);
      pinBtn.title = on ? "Pinned to your Watchlist — click to unpin" : "Pin ABM to your Watchlist (saved in this browser)";
      pinBtn.setAttribute("aria-pressed", String(on));
    }
    paintPin();
    const bookP = U.panel("Order book", { icon: "list", cls: "t-book", flush: true, body: bookHost, sub: "L2 · click price to use it", tools: pinBtn });
    const tapeP = U.panel("Recent trades", { icon: "activity", cls: "t-tape", flush: true, body: h("div", { class: "tbl-scroll-y", style: { maxHeight: "300px" } }, tapeHost) });
    const depthP = U.panel("Market depth", { icon: "bars", cls: "t-depth", body: depthBox });

    /* ---- tabs */
    const tabsEl = U.tabs([{ v: "positions", l: "Positions", n: 0 }, { v: "open", l: "Open orders", n: 0 }, { v: "history", l: "Order history", n: 0 }, { v: "trades", l: "Trade history", n: 0 }, { v: "balances", l: "Balances", n: 0 }], "positions", (v) => { S.tab = v; paintTabs(); });
    const mine = h("label", { class: "check" }, h("input", { type: "checkbox", checked: true, onchange: (e) => { S.mineOnly = e.target.checked; paintTabs(); } }), "Selected account only");
    const tabHost = h("div");
    const tabsP = h("section", { class: "panel t-tabs" }, h("div", { class: "panel-h", style: { paddingBottom: 0 } }, h("div", { style: { flex: 1, minWidth: 0 } }, tabsEl), mine), tabHost);

    el.append(U.pageHead("Trade Terminal", "Paper trading on the simulated ABM market. Orders go through the real ABIDES order book — no real money."),
      h("div", { class: "term-grid" }, chartPanel, tabsP, h("div", { class: "t-side" }, form, bookP, tapeP, depthP)));

    let candles = null, depth = null, accts = [];
    const sym = () => (S.last && S.last.market && S.last.market.symbol) || "ABM";
    const acc = () => accts.find((a) => a.name === S.acct);
    const price = () => { const mk = S.last && S.last.market; if (!mk) return null; return S.type === "limit" && +lim.value > 0 ? +lim.value : (S.side === "buy" ? (mk.ask_cents || mk.mid_cents) : (mk.bid_cents || mk.mid_cents)) / (S.type === "limit" && +lim.value > 0 ? 1 : 100); };
    const px = () => { const mk = S.last && S.last.market; if (!mk) return null; if (S.type === "limit" && +lim.value > 0) return +lim.value; const c = S.side === "buy" ? (mk.ask_cents ?? mk.mid_cents) : (mk.bid_cents ?? mk.mid_cents); return c == null ? null : c / 100; };
    function maxQty() { const a = acc(), p = px(); if (!a || !p) return 0; if (S.side === "buy") return Math.floor(Math.max(0, a.cash - a.reserved) / p); return a.short ? Math.floor(Math.max(0, a.cash) / p) : Math.max(0, a.qty); }
    function problem() {
      const D_ = S.last; if (!D_ || !D_.live) return "Trading engine is offline — orders are disabled.";
      if (D_.halted) return "Kill switch is engaged — new orders are rejected.";
      if (!accts.length) return "No trading account yet. Create one to start.";
      if (!acc()) return "Choose an account.";
      const q = +qty.value; if (!(q >= 1) || !Number.isInteger(q)) return "Enter a whole quantity of at least 1.";
      if (S.type === "limit" && !(+lim.value > 0)) return "Enter a limit price.";
      if (px() === null) return "No market price yet.";
      const a = acc(); if (S.side === "buy" && q * px() > a.cash - a.reserved + 1e-6) return "Not enough available cash for this order.";
      if (S.side === "sell" && !a.short && q > a.qty) return `You hold ${F.int(a.qty)} shares — short selling is disabled for this account.`;
      return "";
    }
    function paintForm() {
      const a = acc(), p = px(), q = +qty.value || 0, pr = problem();
      sumBox.replaceChildren(
        h("div", null, h("span", { class: "muted" }, "Est. price"), h("b", { class: "mono" }, p == null ? "—" : F.usd(p))),
        h("div", null, h("span", { class: "muted" }, "Est. value"), h("b", { class: "mono" }, p == null ? "—" : F.usd(p * q))),
        h("div", null, h("span", { class: "muted" }, "Available cash"), h("span", { class: "mono" }, a ? F.usd(a.cash - a.reserved) : "—")),
        h("div", null, h("span", { class: "muted" }, "Position"), h("span", { class: "mono" }, a ? F.int(a.qty) + " sh" : "—")));
      /* risk echo at the point of action — read-only view of llm_side/risk.py rules */
      const rules = S.rules;
      if (rules && a && p != null && q > 0) {
        const notional = p * q;
        const posAfter = a.qty + (S.side === "buy" ? q : -q);
        const line = (label, val, limit, fmt) => {
          if (limit === undefined || limit === null || typeof limit !== "number") return null;
          const over = val > limit + 1e-9;
          return h("div", { class: "row", style: { justifyContent: "space-between", gap: "8px" } },
            h("span", { class: "faint" }, label),
            h("span", { class: over ? "down" : "up", style: { fontFamily: "var(--mono)" } }, `${fmt(val)} ≤ ${fmt(limit)} ${over ? "✗" : "✓"}`));
        };
        const echoes = [
          line("Order qty", q, rules.max_order_quantity, (v) => F.int(v)),
          line("Order value", notional, rules.max_order_notional_usd, (v) => F.usd(v, 0)),
          line("Position after", Math.abs(posAfter), rules.max_position_quantity, (v) => F.int(v)),
        ].filter(Boolean);
        riskEcho.replaceChildren(h("div", { class: "lab", style: { marginBottom: "4px" } }, "Risk rules (echo)"), ...echoes,
          h("div", { class: "faint", style: { marginTop: "3px" } }, "Enforced by the risk engine, not this form."));
      } else riskEcho.replaceChildren();
      why.textContent = pr;
      submit.disabled = !!pr;
      submit.className = "btn btn-lg btn-block " + (S.side === "buy" ? "btn-buy solid" : "btn-sell solid");
      submit.textContent = (S.side === "buy" ? "Buy " : "Sell ") + sym() + (S.type === "limit" ? " (limit)" : " (market)");
      $$(".oform .pcts button", el).forEach((b) => { b.disabled = maxQty() <= 0; });
    }
    async function review() {
      const pr = problem(); if (pr) { Toast.show(pr, "warn"); return; }
      const q = +qty.value, a = acc(), p = px();
      const ok = await confirmDialog({ title: "Confirm order", ok: (S.side === "buy" ? "Buy " : "Sell ") + q + " " + sym(), body: U.kv([["Account", a.name], ["Side", S.side.toUpperCase(), S.side === "buy" ? "up" : "down"], ["Type", S.type], ["Quantity", F.int(q)], ["Price", S.type === "limit" ? F.usd(+lim.value) : "≈ " + F.usd(p) + " (market)"], ["Est. value", F.usd(p * q)]]) });
      if (!ok) return;
      submit.disabled = true;
      const body = { account: a.name, side: S.side, quantity: q, order_type: S.type }; if (S.type === "limit") body.limit_price = +lim.value;
      const r = await api("/api/order", { method: "POST", body });
      const d = r.data || {};
      if (r.ok && d.ok) { Toast.show(`Order #${d.order_id} accepted`, "ok"); Store.refresh("state", "fills", "market"); }
      else Toast.show("Order rejected: " + (d.error || r.error || "unknown error"), "bad", 6000);
      paintForm();
    }
    function createAccount() {
      const name = h("input", { class: "input", value: "paper-" + (accts.length + 1), "aria-label": "Account name" });
      const cash = h("input", { class: "input", type: "number", inputmode: "decimal", value: "100000", min: "1", "aria-label": "Starting cash" });
      const short = h("input", { type: "checkbox" });
      const live = S.last && S.last.live;
      const c = Overlay.open({ title: "New paper account", render: () => h("div", { class: "stack" }, live ? null : U.offline("Account creation needs the engine."), U.field("Name", name), U.field("Starting cash (USD)", cash), h("label", { class: "check" }, short, "Allow short selling")),
        footer: [h("button", { class: "btn", onclick: () => c.close() }, "Cancel"), h("button", { class: "btn btn-primary", disabled: !live, id: "acct-create", onclick: async () => {
          const nm = name.value.trim(), cs = +cash.value;
          if (!nm || !(cs > 0)) { Toast.show("Enter a name and starting cash", "warn"); return; }
          const r = await api("/api/account", { method: "POST", body: { name: nm, cash_cents: Math.round(cs * 100), short_enabled: short.checked } });
          if (r.ok && r.data && r.data.ok !== false && !r.data.error) { S.acct = nm; LS.set("term.acct", nm); Toast.show("Account created", "ok"); c.close(); Store.refresh("state", "market"); }
          else Toast.show("Could not create account: " + ((r.data && r.data.error) || r.error), "bad");
        } }, "Create")] });
    }
    async function cancel(o) {
      const r = await api("/api/cancel", { method: "POST", body: { account: o.account, order_id: o.order_id } });
      if (r.ok && r.data && r.data.ok !== false) { Toast.show("Cancel requested for #" + o.order_id, "ok"); Store.refresh("state"); } else Toast.show("Cancel failed: " + ((r.data && r.data.error) || r.error), "bad");
    }

    function paintBook(mk) {
      if (!mk) { bookHost.replaceChildren(U.empty("list", "No order book", "Start the engine to see live depth.")); return; }
      const asks = (mk.asks || []).slice(0, 8), bids = (mk.bids || []).slice(0, 8);
      const mx = Math.max(1, ...asks.map((r) => r[1]), ...bids.map((r) => r[1]));
      const row = (cls, r) => h("div", { class: "brow " + cls, role: "button", tabindex: "0", title: "Use this price for a limit order", onclick: () => pick(r[0]), onkeydown: (e) => { if (e.key === "Enter") pick(r[0]); } }, h("span", { class: cls === "ask" ? "down" : "up" }, F.num(r[0] / 100, 2)), h("span", null, F.int(r[1])), h("span", { class: "muted" }, F.compact(r[0] * r[1] / 100)), h("i", { style: { width: (r[1] / mx) * 100 + "%" } }));
      bookHost.replaceChildren(h("div", { class: "bhead" }, h("span", null, "Price"), h("span", null, "Size"), h("span", null, "Total $")),
        ...asks.slice().reverse().map((r) => row("ask", r)),
        h("div", { class: "bmid" }, h("span", null, F.cents(mk.last_trade_cents ?? mk.mid_cents)), h("span", { class: "tiny muted" }, "spread " + F.cents(mk.spread_cents))),
        ...bids.map((r) => row("bid", r)));
    }
    function pick(c) { S.type = "limit"; typeSeg.set("limit"); limitField.classList.remove("hide"); lim.value = (c / 100).toFixed(2); paintForm(); }

    function paintTabs() {
      const D_ = S.last || {}, st = D_.state || {};
      const sel = S.mineOnly && S.acct ? S.acct : null;
      const fl = (D_.fills || []).filter((f) => !sel || f.account === sel);
      const orders = (st.orders || []).filter((o) => !sel || o.account === sel);
      const list = accts.filter((a) => !sel || a.name === sel);
      tabsEl.setCounts({ positions: list.filter((a) => a.qty !== 0).length, open: orders.length, history: fl.length, trades: fl.length, balances: list.length });
      const offline = !D_.live;
      const emp = (t, x) => U.empty("inbox", t, x);
      let t;
      if (S.tab === "positions") t = U.table({ rows: list.filter((a) => a.qty !== 0), compact: true, empty: emp(offline ? "Engine offline" : "No open positions", offline ? "Live positions need the engine." : "Positions appear after a fill."), cols: [{ k: "name", label: "Account", render: (r) => h("b", null, r.name) }, { k: "symbol", label: "Symbol" }, { k: "qty", label: "Qty", num: true, render: (r) => F.int(r.qty) }, { k: "mid", label: "Mark", num: true, render: (r) => F.usd(r.mid) }, { k: "value", label: "Value", num: true, render: (r) => F.usd(r.value) }, { k: "pnl", label: "Acct P&L", num: true, render: (r) => h("span", { class: F.cls(r.pnl) }, F.susd(r.pnl)) }] });
      else if (S.tab === "open") t = U.table({ rows: orders, compact: true, empty: emp("No open orders", offline ? "Engine offline." : "Limit orders resting on the book will show here."), cols: [{ k: "order_id", label: "#", render: (r) => "#" + r.order_id }, { k: "account", label: "Account" }, { k: "side", label: "Side", render: (r) => U.sideChip(r.side) }, { k: "type", label: "Type" }, { k: "quantity", label: "Qty", num: true, render: (r) => `${F.int(r.filled)} / ${F.int(r.quantity)}` }, { k: "limit_price_cents", label: "Limit", num: true, render: (r) => F.cents(r.limit_price_cents) }, { k: "status", label: "Status", render: (r) => U.statusChip(r.status) }, { k: "x", label: "", sortable: false, render: (r) => h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: () => cancel(r) }, "Cancel") }] });
      else if (S.tab === "history") t = U.table({ rows: fl, compact: true, empty: emp("No filled orders", "Order history is built from the fills the engine reports."), cols: [{ k: "time_ns", label: "Time", render: (r) => F.simDT(r.time_ns), sort: (r) => r.time_ns }, { k: "order_id", label: "Order", render: (r) => "#" + r.order_id }, { k: "account", label: "Account" }, { k: "side", label: "Side", render: (r) => U.sideChip(r.side) }, { k: "quantity", label: "Qty", num: true, render: (r) => F.int(r.quantity) }, { k: "price_cents", label: "Avg price", num: true, render: (r) => F.cents(r.price_cents) }, { k: "st", label: "Status", sortable: false, render: () => U.statusChip("filled") }] });
      else if (S.tab === "trades") t = U.table({ rows: fl, compact: true, sortKey: "time_ns", empty: emp("No trades yet", offline ? "Engine offline." : "Your fills will be listed here."), cols: [{ k: "time_ns", label: "Time", render: (r) => F.simDT(r.time_ns) }, { k: "fill_id", label: "Fill", render: (r) => "#" + r.fill_id }, { k: "account", label: "Account" }, { k: "side", label: "Side", render: (r) => U.sideChip(r.side) }, { k: "quantity", label: "Qty", num: true, render: (r) => F.int(r.quantity) }, { k: "price_cents", label: "Price", num: true, render: (r) => F.cents(r.price_cents) }, { k: "val", label: "Value", num: true, sort: (r) => r.quantity * r.price_cents, render: (r) => F.usd(r.quantity * r.price_cents / 100) }, { k: "fee_cents", label: "Fee", num: true, render: (r) => F.cents(r.fee_cents) }] });
      else t = U.table({ rows: list, compact: true, empty: emp(offline ? "Engine offline" : "No accounts", "Create a paper account from the order ticket."), cols: [{ k: "name", label: "Account", render: (r) => h("b", null, r.name) }, { k: "cash", label: "Cash", num: true, render: (r) => F.usd(r.cash) }, { k: "reserved", label: "Reserved", num: true, render: (r) => F.usd(r.reserved) }, { k: "value", label: "Position value", num: true, render: (r) => F.usd(r.value) }, { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity) }, { k: "start", label: "Start", num: true, render: (r) => F.usd(r.start) }] });
      tabHost.replaceChildren(t.el);
    }

    function paint() {
      const D_ = S.last; if (!D_) return;
      const st = D_.state, mk = D_.market;
      // header strip
      const bars = D_.live && st ? (st.bars || []).map((b) => ({ t: b.time_ns, o: b.open / 100, h: b.high / 100, l: b.low / 100, c: b.close / 100, v: b.volume })) : [];
      const open0 = bars.length ? bars[0].o : null, lastP = mk ? (mk.last_trade_cents ?? mk.mid_cents) / 100 : null;
      const chg = open0 && lastP !== null ? (lastP / open0 - 1) * 100 : null;
      const cell = (l, v, c, big) => h("div", { class: "s" }, h("div", { class: "l" }, l), h("div", { class: "v " + (c || "") + (big ? " big" : "") }, v));
      strip.replaceChildren(cell(sym(), lastP !== null ? F.usd(lastP) : "—", F.cls(chg), true), cell("Change (chart)", chg !== null ? F.pct(chg) : "—", F.cls(chg)), cell("Bid", mk ? F.cents(mk.bid_cents) : "—", "up"), cell("Ask", mk ? F.cents(mk.ask_cents) : "—", "down"), cell("Spread", mk ? F.cents(mk.spread_cents) : "—"), cell("Volume today", mk ? F.int(mk.volume_today) : "—"), cell("Sim time", D_.live && st ? F.simTime(st.time_ns) : "—"), cell("Session", D_.live && st && st.session ? (st.session.is_open ? "OPEN" : "CLOSED") : "—", D_.live && st && st.session && st.session.is_open ? "up" : "warn"));
      /* inline OHLC legend + countdown to the next bar close (live candles only) */
      if (D_.live && bars.length) {
        const b = bars[bars.length - 1];
        const bchg = b.o ? ((b.c - b.o) / b.o) * 100 : null;
        const iv = Math.max(1, S.interval || 60);
        const rem = st && st.time_ns ? Math.max(0, iv - Math.floor((st.time_ns / 1e9) % iv)) : null;
        const cd = rem === null ? "—" : String(Math.floor(rem / 60)).padStart(2, "0") + ":" + String(rem % 60).padStart(2, "0");
        const kv = (k, v, cls) => h("span", null, h("span", { class: "faint" }, k + " "), h("span", { class: cls || "" }, v));
        legendRow.replaceChildren(
          kv("O", F.num(b.o, 2)), kv("H", F.num(b.h, 2)), kv("L", F.num(b.l, 2)), kv("C", F.num(b.c, 2)),
          kv("Δ", bchg === null ? "—" : F.pct(bchg, 2), F.cls(bchg)),
          h("span", { class: "faint" }, "vol "), h("span", null, F.int(b.v)),
          h("span", { class: "chip " + (rem !== null && rem < 10 ? "warn" : ""), title: "Time left in the current " + iv + "s bar (sim clock)" }, "⚡ bar closes " + cd));
      } else {
        legendRow.replaceChildren(h("span", { class: "faint" }, D_.live ? "Waiting for the first bars…" : "Candle legend (O/H/L/C, bar countdown) needs the engine."));
      }
      // chart
      const lines = ((st && st.orders) || []).filter((o) => o.limit_price_cents && (!S.acct || o.account === S.acct)).map((o) => ({ price: o.limit_price_cents / 100, color: o.side === "buy" ? C.up : C.down, label: (o.side === "buy" ? "BUY " : "SELL ") + (o.quantity - o.filled) }));
      if (D_.live) {
        offlineHost.replaceChildren();
        const cfg = { bars, ma: { 9: S.ma9, 21: S.ma21 }, lines, tFmt: (t) => (S.interval >= 900 ? F.simTime(t).slice(0, 5) : F.simTime(t).slice(0, 5)), emptyText: "Waiting for the first bars of the session" };
        if (!candles) candles = Charts.candles(chartBox_, cfg); else candles.update(cfg);
      } else {
        const rec = D.prices(D_.marketRaw);
        offlineHost.replaceChildren(U.offline("Live candles, order book and orders need the engine. Showing the recorded 1-minute mid price instead."));
        candles = null;
        const cfg = { series: [{ name: "ABM mid (recorded)", color: C.crim, points: rec }], area: true, yFmt: (v) => F.num(v, 2), tipFmt: F.usd, xFmt: (v) => "Step " + Math.round(v), xInt: true };
        if (!chartBox_._line) chartBox_._line = Charts.lines(chartBox_, cfg); else chartBox_._line.update(cfg);
        if (!rec.length) chartBox_.replaceChildren(U.empty("candles", "No price data", "Start the engine or run the benchmark to record prices."));
      }
      if (D_.live && chartBox_._line) { chartBox_._line.destroy(); chartBox_._line = null; chartBox_.replaceChildren(); candles = Charts.candles(chartBox_, { bars, ma: { 9: S.ma9, 21: S.ma21 }, lines, tFmt: (t) => F.simTime(t).slice(0, 5) }); }
      // accounts + selector
      accts = D_.live ? D.accounts(D_.marketRaw, st) : [];
      const names = accts.map((a) => a.name);
      if (!names.includes(S.acct)) S.acct = names[0] || "";
      const want = names.join("|");
      if (acctSel._names !== want) { acctSel.replaceChildren(...(names.length ? names : ["No accounts"]).map((n) => h("option", { value: names.length ? n : "" }, n))); acctSel._names = want; }
      acctSel.value = S.acct; acctSel.disabled = !names.length;
      paintBook(D_.live ? mk : null);
      const tape = D_.live && st ? (st.tape || []).slice(-30).reverse() : [];
      tapeHost.replaceChildren(U.table({ rows: tape.map((r, i, arr) => ({ t: r[0], p: r[1], q: r[2], prev: arr[i + 1] ? arr[i + 1][1] : r[1] })), sortable: false, compact: true, cards: false, empty: U.empty("activity", "No trades yet", D_.live ? "The tape fills as the market trades." : "Engine offline."), cols: [{ k: "t", label: "Time", render: (r) => F.simTime(r.t) }, { k: "p", label: "Price", num: true, render: (r) => h("span", { class: r.p >= r.prev ? "up" : "down" }, F.cents(r.p)) }, { k: "q", label: "Qty", num: true, render: (r) => F.int(r.q) }] }).el);
      const dcfg = { bids: mk ? mk.bids.map((r) => [r[0] / 100, r[1]]) : [], asks: mk ? mk.asks.map((r) => [r[0] / 100, r[1]]) : [], mid: mk ? mk.mid_cents / 100 : null };
      if (!D_.live) { depthBox.replaceChildren(U.empty("bars", "No depth data", "Engine offline.")); depth = null; }
      else { if (!depth) depth = Charts.depth(depthBox, dcfg); else depth.update(dcfg); }
      paintForm(); paintTabs();
    }
    /* ---- fill toasts: real executions only; agent attribution only when the
       backend could attach a decision reference (never inferred) ---- */
    let fillSeen = null;
    function toastNewFills(fills) {
      const ids = fills.map((f) => f.fill_id || 0);
      const mx = ids.length ? Math.max(...ids) : 0;
      if (fillSeen === null) { fillSeen = mx; return; }
      const fresh = fills.filter((f) => (f.fill_id || 0) > fillSeen).slice(0, 3);
      fillSeen = Math.max(fillSeen, mx);
      for (const f of fresh) {
        const attr = f.decision_id
          ? ` · ${f.decision_delta_s != null ? Math.abs(f.decision_delta_s).toFixed(1) + "s " + (f.decision_delta_s >= 0 ? "after" : "before") + " " : ""}decision #${f.decision_id}${f.decision_bot ? " (" + f.decision_bot + ")" : ""}`
          : "";
        Toast.show(`Filled ${F.int(f.quantity)} ${sym()} @ ${F.cents(f.price_cents)} · ${f.account}${attr}`, "ok", 5200);
      }
    }

    ctx.watch(["state", "market", "fills", "settings"], (R) => {
      const m = R.market || {}, live = !!m.connected && !!(R.state && R.state.connected);
      S.rules = (R.settings || {}).risk_rules || null;
      S.last = { live, halted: !!(m.health && m.health.halted), state: live ? R.state : null, market: live ? R.state.market : null, marketRaw: m, fills: ((R.fills || {}).fills) || [] };
      paint();
      if (live) toastNewFills(S.last.fills);
      else fillSeen = null;
    });
  },
});
