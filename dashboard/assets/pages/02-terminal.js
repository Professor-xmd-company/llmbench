/* 02 — Trade Terminal: 10 functional panels, all wired to real endpoints.
   chart · depth · order book · recent trades · order entry ·
   open positions · open orders · order history · trade history · balances */
App.page("02-terminal", {
  title: "Trade Terminal",
  kicker: "ABM · paper orders",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Trade Terminal</div>
          <div class="ph-desc">Orders route to the real ABIDES matching engine through the
            gateway. <b>Paper trading only</b> — no real money, no external venue.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-neutral" id="term-src">ENGINE</span>
          <span class="kv"><span class="k">Clock</span><span class="v" id="term-clock">—</span></span>
          <span class="kv"><span class="k">State</span><span class="v" id="term-open">—</span></span>
        </div>
      </div>

      <div class="split-2-1">
        <div class="col">
          <!-- 1 · candle chart -->
          <div class="panel">
            <div class="panel-head">
              <span class="panel-title">Price chart</span>
              <span class="panel-sub" id="chart-sym">—</span>
              <div class="panel-actions">
                <span class="kv"><span class="k">Last</span><span class="v" id="chart-last">—</span></span>
                <span class="kv"><span class="k">Vol</span><span class="v" id="chart-vol">—</span></span>
              </div>
            </div>
            <div class="panel-body" style="padding:8px 10px 4px">
              <canvas id="ohlc" style="width:100%;height:260px;display:block"></canvas>
            </div>
          </div>

          <div class="grid-2">
            <!-- 3 · order book -->
            <div class="panel">
              <div class="panel-head"><span class="panel-title">Order book</span>
                <span class="panel-sub">L2 top 10</span></div>
              <div class="panel-body flush"><div class="table-wrap" style="max-height:250px">
                <table class="tbl" id="book"><thead><tr>
                  <th class="num">Bid qty</th><th class="num">Bid</th>
                  <th class="num">Ask</th><th class="num">Ask qty</th>
                </tr></thead><tbody>${App.emptyTable(4, "Waiting for book…")}</tbody></table>
              </div></div>
            </div>

            <!-- 2 · depth ladder -->
            <div class="panel">
              <div class="panel-head"><span class="panel-title">Depth</span>
                <span class="panel-sub">cumulative</span></div>
              <div class="panel-body" id="depth">${App.skeletonRows(5)}</div>
            </div>
          </div>

          <div class="grid-2">
            <!-- 8 · open orders -->
            <div class="panel">
              <div class="panel-head"><span class="panel-title">Open orders</span>
                <div class="panel-actions">
                  <button class="btn btn-sm btn-danger" id="cancel-all">Cancel all</button>
                </div></div>
              <div class="panel-body flush"><div class="table-wrap" style="max-height:220px">
                <table class="tbl" id="open-orders"><thead><tr>
                  <th>ID</th><th>Side</th><th class="num">Qty</th><th>Type</th>
                  <th class="num">Price</th><th>Status</th><th></th>
                </tr></thead><tbody>${App.emptyTable(7, "No open orders")}</tbody></table>
              </div></div>
            </div>

            <!-- 9 · trade history -->
            <div class="panel">
              <div class="panel-head"><span class="panel-title">Trade history</span>
                <span class="panel-sub">engine fills</span></div>
              <div class="panel-body flush"><div class="table-wrap" style="max-height:220px">
                <table class="tbl" id="trade-hist"><thead><tr>
                  <th>Time</th><th>Side</th><th class="num">Qty</th>
                  <th class="num">Price</th><th class="num">Value</th>
                </tr></thead><tbody>${App.emptyTable(5, "No fills yet")}</tbody></table>
              </div></div>
            </div>
          </div>

          <!-- 10 · order history -->
          <div class="panel">
            <div class="panel-head"><span class="panel-title">Order history</span>
              <span class="panel-sub">every submitted order + status</span></div>
            <div class="panel-body flush"><div class="table-wrap" style="max-height:240px">
              <table class="tbl" id="order-hist"><thead><tr>
                <th>ID</th><th>Account</th><th>Side</th><th class="num">Qty</th>
                <th>Type</th><th class="num">Price</th><th>Status</th><th>Updated</th>
              </tr></thead><tbody>${App.emptyTable(8, "No orders submitted this session")}</tbody></table>
            </div></div>
          </div>
        </div>

        <!-- right rail -->
        <div class="col">
          <!-- 5 · order entry -->
          <div class="panel">
            <div class="panel-head"><span class="panel-title">Order entry</span>
              <span class="badge badge-sim">PAPER</span></div>
            <div class="panel-body col" id="entry">
              <div class="row" style="justify-content:space-between">
                <div class="seg" id="side-seg">
                  <button data-side="buy" class="on">BUY</button>
                  <button data-side="sell">SELL</button>
                </div>
                <div class="seg" id="type-seg">
                  <button data-type="market" class="on">MARKET</button>
                  <button data-type="limit">LIMIT</button>
                </div>
              </div>
              <div class="grid-2">
                <label class="field">Quantity
                  <input type="number" id="qty" min="1" step="1" value="1" class="mono">
                </label>
                <label class="field" id="limit-field" style="display:none">Limit price
                  <input type="number" id="lprice" min="0.01" step="0.01" class="mono" placeholder="0.00">
                </label>
              </div>
              <label class="field">Account
                <select id="acct" class="mono"><option value="">— select —</option></select>
              </label>
              <div class="row-between small">
                <span class="muted">Est. value</span><span class="v num" id="est">—</span>
              </div>
              <div class="err-text" id="entry-err" style="display:none"></div>
              <button class="btn btn-primary btn-block btn-lg" id="submit-order">Place order</button>
              <div class="hint center">Routes to <span class="mono">POST /api/order</span> → gateway
                <span class="mono">/order</span>. Market closes are price-collared by the engine.</div>
            </div>
          </div>

          <!-- 6 · open positions -->
          <div class="panel">
            <div class="panel-head"><span class="panel-title">Open positions</span></div>
            <div class="panel-body flush"><div class="table-wrap">
              <table class="tbl" id="positions"><thead><tr>
                <th>Symbol</th><th class="num">Qty</th><th class="num">Mark</th>
                <th class="num">Value</th><th class="num">uP&amp;L</th>
              </tr></thead><tbody>${App.emptyTable(5, "No positions")}</tbody></table>
            </div></div>
          </div>

          <!-- 4 · recent trades -->
          <div class="panel">
            <div class="panel-head"><span class="panel-title">Recent trades</span>
              <span class="panel-sub">tape</span></div>
            <div class="panel-body flush"><div class="table-wrap" style="max-height:240px">
              <table class="tbl" id="tape"><thead><tr>
                <th>Time</th><th class="num">Price</th><th class="num">Qty</th>
              </tr></thead><tbody>${App.emptyTable(3, "Tape empty")}</tbody></table>
            </div></div>
          </div>

          <!-- 7 · balances -->
          <div class="panel">
            <div class="panel-head"><span class="panel-title">Balances</span></div>
            <div class="panel-body" id="balances">${App.skeletonRows(4)}</div>
          </div>
        </div>
      </div>`;

    const F = App.fmt;
    let side = "buy", otype = "market";

    /* ---- entry controls ---- */
    const segBind = (id, attr, cb) => view.querySelectorAll(`#${id} button`)
      .forEach(b => b.addEventListener("click", () => {
        view.querySelectorAll(`#${id} button`).forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        cb(b.dataset[attr]);
      }));
    segBind("side-seg", "side", v => { side = v; paintSide(); });
    segBind("type-seg", "type", v => {
      otype = v;
      view.querySelector("#limit-field").style.display = v === "limit" ? "" : "none";
      updateEst();
    });
    function paintSide() {
      const b = view.querySelector("#submit-order");
      b.textContent = (side === "buy" ? "Buy" : "Sell") + " " +
        (otype === "market" ? "market" : "limit");
      b.classList.toggle("btn-success", false);
      b.style.background = "";
    }
    view.querySelector("#qty").addEventListener("input", updateEst);
    view.querySelector("#lprice").addEventListener("input", updateEst);

    let midCents = 0;
    function updateEst() {
      const q = +view.querySelector("#qty").value;
      const p = otype === "limit"
        ? (+view.querySelector("#lprice").value || 0) * 100
        : midCents;
      const est = view.querySelector("#est");
      est.textContent = (q > 0 && p > 0) ? F.money((q * p) / 100) : "—";
    }

    function showErr(msg) {
      const el = view.querySelector("#entry-err");
      if (!msg) { el.style.display = "none"; el.textContent = ""; return; }
      el.style.display = "";
      el.textContent = msg;
    }

    view.querySelector("#submit-order").addEventListener("click", async () => {
      showErr("");
      const acct = view.querySelector("#acct").value;
      const q = Math.floor(+view.querySelector("#qty").value);
      const lp = +view.querySelector("#lprice").value;
      if (!acct) return showErr("Select an account first.");
      if (!(q > 0)) return showErr("Quantity must be a positive integer.");
      if (otype === "limit" && !(lp > 0)) return showErr("Limit price must be > 0.");
      const body = { account: acct, side, quantity: q, order_type: otype };
      if (otype === "limit") body.limit_price = lp;
      const btn = view.querySelector("#submit-order");
      btn.disabled = true;
      const label = btn.textContent;
      btn.innerHTML = `<span class="spin"></span> Sending to engine…`;
      try {
        const r = await App.api("/api/order", { method: "POST", body });
        if (r.ok === false || r.error) {
          showErr(r.error || "Engine rejected the order.");
          App.toast("Order rejected", r.error || "unknown", "err");
        } else {
          App.toast("Order accepted",
            `order_id ${r.order_id} · ${side.toUpperCase()} ${q} ${otype}`, "ok");
          refresh();
        }
      } catch (e) {
        showErr(e.message);
        App.toast("Order failed", e.message, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = label;
        paintSide();
      }
    });

    view.querySelector("#cancel-all").addEventListener("click", () => {
      App.confirmDialog({
        title: "Cancel all open orders?",
        bodyHTML: `<div class="note danger"><span>⚠</span><span>This sends
          <span class="mono">POST /api/cancel_all</span> to the gateway and cancels
          <b>every</b> pending simulated order for all accounts.</span></div>`,
        confirmLabel: "Cancel all orders",
        async onConfirm(veil, close) {
          const r = await App.api("/api/cancel_all", { method: "POST", body: {} });
          App.toast("Cancel all",
            `${r.cancelled || 0} cancelled` + (r.errors && r.errors.length
              ? `, ${r.errors.length} errors` : ""),
            (r.errors && r.errors.length) ? "warn" : "ok");
          close();
          refresh();
        },
      });
    });

    /* ---- chart ---- */
    function drawChart(bars, lastCents) {
      const cv = view.querySelector("#ohlc");
      if (!cv) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = cv.clientWidth || 600, H = cv.clientHeight || 260;
      cv.width = W * dpr; cv.height = H * dpr;
      const ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (!bars.length) {
        ctx.fillStyle = "#5C5C66";
        ctx.font = "12px sans-serif";
        ctx.fillText("No bars yet — the session clock must reach market open.", 14, H / 2);
        return;
      }
      const padR = 64, padB = 20, padT = 8;
      const plotW = W - padR, plotH = H - padB - padT;
      const show = bars.slice(-80);
      let hi = -Infinity, lo = Infinity;
      show.forEach(b => { hi = Math.max(hi, b.high); lo = Math.min(lo, b.low); });
      const span = Math.max(1, hi - lo);
      hi += span * 0.06; lo -= span * 0.06;
      const y = p => padT + (hi - p) / (hi - lo) * plotH;
      const cw = plotW / show.length;
      const bw = Math.max(2, Math.min(14, cw * 0.62));

      // grid
      ctx.strokeStyle = "rgba(41,37,44,.6)";
      ctx.fillStyle = "#5C5C66";
      ctx.font = "10px ui-monospace, monospace";
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const p = lo + (hi - lo) * i / 4;
        const yy = Math.round(y(p)) + .5;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.fillText((p / 100).toFixed(2), plotW + 6, yy + 3);
      }
      // candles
      show.forEach((b, i) => {
        const x = i * cw + cw / 2;
        const up = b.close >= b.open;
        ctx.strokeStyle = ctx.fillStyle = up ? "#26C281" : "#F04452";
        ctx.beginPath(); ctx.moveTo(x, y(b.high)); ctx.lineTo(x, y(b.low)); ctx.stroke();
        const top = y(Math.max(b.open, b.close));
        const hgt = Math.max(1, Math.abs(y(b.open) - y(b.close)));
        ctx.fillRect(x - bw / 2, top, bw, hgt);
        // volume
        const vmax = Math.max(...show.map(s => s.volume || 0)) || 1;
        const vh = (b.volume || 0) / vmax * (padB - 6);
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x - bw / 2, H - padB - vh + 4, bw, vh);
        ctx.globalAlpha = 1;
      });
      // last price line
      if (lastCents) {
        ctx.strokeStyle = "rgba(200,16,46,.85)";
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y(lastCents)); ctx.lineTo(plotW, y(lastCents)); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#C8102E";
        ctx.fillRect(plotW, y(lastCents) - 8, padR, 16);
        ctx.fillStyle = "#fff";
        ctx.font = "10px ui-monospace, monospace";
        ctx.fillText((lastCents / 100).toFixed(2), plotW + 6, y(lastCents) + 3);
      }
    }

    /* ---- refresh loop ---- */
    async function refresh() {
      // engine state
      let st;
      try {
        st = await App.api("/api/market");
      } catch (e) {
        view.querySelector("#term-open").textContent = "OFFLINE";
        view.querySelector("#term-open").className = "v neg";
        return;
      }
      const m = st.market || {}, s = st.session || {};
      view.querySelector("#term-clock").textContent =
        st.time_ns ? F.date8(st.time_ns) + " " + F.time(st.time_ns) : "—";
      view.querySelector("#term-open").textContent =
        st.connected === false ? "OFFLINE" : (s.is_open ? "OPEN" : "CLOSED");
      view.querySelector("#term-open").className = "v " +
        (st.connected === false ? "neg" : s.is_open ? "pos" : "warn-text");
      view.querySelector("#chart-sym").textContent =
        (m.symbol || "—") + " · 1m candles";
      midCents = m.mid_cents || 0;
      const last = (st.tape && st.tape.length)
        ? st.tape[st.tape.length - 1][1] : m.last_trade_cents;
      view.querySelector("#chart-last").textContent = last ? F.px(last / 100) : "—";
      view.querySelector("#chart-vol").textContent = F.int(m.volume_today || 0);
      drawChart(st.bars || [], last);
      updateEst();

      // order book (2 · L2)
      const bids = (m.bids || []).slice(0, 10), asks = (m.asks || []).slice(0, 10);
      const bookBody = view.querySelector("#book tbody");
      if (!bids.length && !asks.length) {
        bookBody.innerHTML = App.emptyTable(4,
          s.is_open ? "Book empty" : "Market closed — book builds after open");
      } else {
        let cumB = 0, cumA = 0;
        const rows = [];
        for (let i = 0; i < Math.max(bids.length, asks.length); i++) {
          const b = bids[i], a = asks[i];
          if (b) cumB += b[1];
          if (a) cumA += a[1];
          rows.push(`<tr>
            <td class="num pos">${b ? F.int(b[1]) : ""}</td>
            <td class="num pos">${b ? F.px(b[0] / 100) : ""}</td>
            <td class="num neg">${a ? F.px(a[0] / 100) : ""}</td>
            <td class="num neg">${a ? F.int(a[1]) : ""}</td></tr>`);
        }
        bookBody.innerHTML = rows.join("");
      }

      // depth (2 · cumulative bars)
      const depthEl = view.querySelector("#depth");
      if (!bids.length && !asks.length) {
        depthEl.innerHTML = `<div class="tbl-empty">Depth unavailable until market open.</div>`;
      } else {
        const all = [...bids.map(b => ({ p: b[0], q: b[1], side: "b" })),
                     ...asks.map(a => ({ p: a[0], q: a[1], side: "a" }))];
        const maxQ = Math.max(...all.map(x => x.q), 1);
        let cB = 0, cA = 0;
        depthEl.innerHTML = all.map(x => {
          if (x.side === "b") cB += x.q; else cA += x.q;
          const cum = x.side === "b" ? cB : cA;
          const w = (cum / Math.max(cB, cA)) * 100;
          return `<div class="row" style="gap:8px;margin-bottom:4px">
            <span class="num ${x.side === "b" ? "pos" : "neg"}" style="width:74px;font-size:11.5px">${F.px(x.p / 100)}</span>
            <div class="grow" style="height:14px;background:#0C0C10;border-radius:3px;overflow:hidden">
              <div style="height:100%;width:${w.toFixed(1)}%;background:${x.side === "b" ? "rgba(38,194,129,.35)" : "rgba(240,68,82,.35)"}"></div>
            </div>
            <span class="num faint" style="width:58px;text-align:right;font-size:11px">${F.int(cum)}</span>
          </div>`;
        }).join("");
      }

      // tape (4 · recent trades)
      const tape = (st.tape || []).slice(-14).reverse();
      const tapeBody = view.querySelector("#tape tbody");
      tapeBody.innerHTML = tape.length ? tape.map(t => `
        <tr><td class="num faint">${F.time(t[0])}</td>
        <td class="num">${F.px(t[1] / 100)}</td>
        <td class="num">${F.int(t[2])}</td></tr>`).join("")
        : App.emptyTable(3, s.is_open ? "Tape empty" : "Market closed");

      // accounts: positions (6) + balances (7) + entry account list (5)
      const accts = st.accounts || {};
      const names = Object.keys(accts);
      const sel = view.querySelector("#acct");
      const keep = sel.value;
      sel.innerHTML = `<option value="">— select —</option>` +
        names.map(n => `<option value="${n}">${n}</option>`).join("");
      if (names.includes(keep)) sel.value = keep;

      const posRows = [], balRows = [];
      names.forEach(n => {
        const a = accts[n];
        const cash = (a.cash_cents || 0) / 100;
        const pos = a.positions || {};
        const syms = Object.keys(pos);
        if (!syms.length) {
          posRows.push(`<tr><td colspan="5"><div class="tbl-empty">${n}: flat (no positions)</div></td></tr>`);
        }
        let posVal = 0;
        syms.forEach(sym => {
          const q = pos[sym];
          const mark = (sym === (m.symbol || sym)) ? (m.mid_cents || 0) : 0;
          const val = q * mark / 100;
          posVal += val;
          // honest uP&L: engine does not expose cost basis → show mark value only
          posRows.push(`<tr>
            <td><b>${sym}</b><span class="sub">${n}</span></td>
            <td class="num">${F.int(q)}</td>
            <td class="num">${mark ? F.px(mark / 100) : "—"}</td>
            <td class="num">${F.money(val)}</td>
            <td class="num faint" title="Cost basis not exposed by the engine">n/a</td>
          </tr>`);
        });
        const equity = cash + posVal;
        const start = (a.starting_cash_cents || 0) / 100;
        const pnl = start ? equity - start : 0;
        balRows.push(`<div class="list-row">
          <b class="mono">${n}</b>
          <span class="grow"></span>
          <span class="kv"><span class="k">cash</span><span class="v">${F.money(cash)}</span></span>
          <span class="kv"><span class="k">equity</span><span class="v">${F.money(equity)}</span></span>
          <span class="kv"><span class="k">P&L</span>
            <span class="v ${F.signClass(pnl)}">${start ? F.money(pnl) : "—"}</span></span>
        </div>`);
      });
      view.querySelector("#positions tbody").innerHTML =
        posRows.length ? posRows.join("") : App.emptyTable(5, "No accounts yet — create one below");
      view.querySelector("#balances").innerHTML =
        balRows.length ? balRows.join("") :
        `<div class="state"><div class="state-icon">◎</div>
         <div class="state-title">No accounts</div>
         <div class="state-detail">Create a paper account with equal starting capital
         ($100,000) to trade.</div>
         <button class="btn btn-primary mt8" id="mk-acct">Create paper account</button></div>`;
      const mk = view.querySelector("#mk-acct");
      if (mk) mk.addEventListener("click", async () => {
        try {
          const r = await App.api("/api/account", {
            method: "POST",
            body: { name: "terminal" + Math.floor(Math.random() * 900 + 100),
                    cash_cents: 10000000 },
          });
          if (r.error) App.toast("Account rejected", r.error, "err");
          else App.toast("Paper account created", r.name + " · $100,000.00", "ok");
          refresh();
        } catch (e) { App.toast("Account failed", e.message, "err"); }
      });

      // orders: open (8) + history (10)
      const orders = st.orders || [];
      const open = orders.filter(o => ["open", "accepted", "partially_filled",
        "cancel_requested"].includes(String(o.status).toLowerCase()));
      const openBody = view.querySelector("#open-orders tbody");
      openBody.innerHTML = open.length ? open.map(o => `
        <tr><td class="num">${o.order_id}</td>
        <td class="${o.side === "buy" ? "pos" : "neg"}"><b>${String(o.side).toUpperCase()}</b></td>
        <td class="num">${F.int(o.quantity)}</td>
        <td>${o.order_type}</td>
        <td class="num">${o.limit_price ? F.px(o.limit_price / 100) : "mkt"}</td>
        <td><span class="badge badge-warn">${o.status}</span></td>
        <td><button class="btn btn-sm btn-danger" data-cancel="${o.order_id}">✕</button></td></tr>`).join("")
        : App.emptyTable(7, "No open orders");
      openBody.querySelectorAll("[data-cancel]").forEach(btn =>
        btn.addEventListener("click", async () => {
          const acctSel = view.querySelector("#acct").value ||
            (orders.find(o => o.order_id == btn.dataset.cancel) || {}).account || "";
          try {
            const r = await App.api("/api/cancel", {
              method: "POST",
              body: { account: acctSel, order_id: +btn.dataset.cancel },
            });
            if (r.error) App.toast("Cancel failed", r.error, "err");
            else App.toast("Cancel requested", "order " + btn.dataset.cancel, "ok");
            refresh();
          } catch (e) { App.toast("Cancel failed", e.message, "err"); }
        }));

      const histBody = view.querySelector("#order-hist tbody");
      histBody.innerHTML = orders.length ? orders.slice().reverse().map(o => `
        <tr><td class="num">${o.order_id}</td><td class="mono small">${o.account || "—"}</td>
        <td class="${o.side === "buy" ? "pos" : "neg"}">${o.side}</td>
        <td class="num">${F.int(o.quantity)}</td><td>${o.order_type}</td>
        <td class="num">${o.limit_price ? F.px(o.limit_price / 100) : "mkt"}</td>
        <td><span class="badge ${/fill/.test(o.status) ? "badge-ok" : /cancel/.test(o.status) ? "badge-neutral" : "badge-warn"}">${o.status}</span></td>
        <td class="num faint">${o.update_ts ? F.time(o.update_ts) : "—"}</td></tr>`).join("")
        : App.emptyTable(8, "No orders submitted this session");

      // fills (9)
      try {
        const f = await App.api("/api/fills");
        const fills = (f.fills || []).slice().reverse();
        const fb = view.querySelector("#trade-hist tbody");
        fb.innerHTML = fills.length ? fills.slice(0, 30).map(x => `
          <tr><td class="num faint">${F.time(x.time_ns)}</td>
          <td class="${x.side === "buy" ? "pos" : "neg"}"><b>${x.side}</b></td>
          <td class="num">${F.int(x.quantity)}</td>
          <td class="num">${F.px((x.price_cents || 0) / 100)}</td>
          <td class="num">${F.money(x.quantity * (x.price_cents || 0) / 100)}</td></tr>`).join("")
          : App.emptyTable(5, "No fills yet this session");
      } catch { /* keep previous */ }
    }

    refresh();
    App.poll(refresh, 2500);
  },
});
