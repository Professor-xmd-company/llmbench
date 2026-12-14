/* 07 — Orders & Fills */
App.page("07-orders", {
  title: "Orders & Fills",
  kicker: "engine truth",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Orders &amp; Fills</div>
          <div class="ph-desc">Every order the gateway knows about and every fill it executed.
            Status changes come from the engine itself — cancelled, rejected and expired
            orders stay visible.</div>
        </div>
        <div class="ph-actions">
          <button class="btn btn-danger" id="of-cancel-all">Cancel all open</button>
        </div>
      </div>

      <div class="grid-4 mb16" id="of-stats"></div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Open orders</span>
          <div class="panel-actions row">
            <select id="of-f-side" style="width:110px">
              <option value="">both sides</option><option value="buy">buy</option>
              <option value="sell">sell</option></select>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="of-open"><thead><tr>
            <th>ID</th><th>Account</th><th>Side</th><th class="num">Qty</th>
            <th>Type</th><th class="num">Limit</th><th>Status</th><th></th>
          </tr></thead><tbody>${App.emptyTable(8, "Loading…")}</tbody></table>
        </div></div>
      </div>

      <div class="grid-2 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Order history</span>
            <span class="panel-sub">all statuses</span></div>
          <div class="panel-body flush"><div class="table-wrap" style="max-height:340px">
            <table class="tbl" id="of-hist"><thead><tr>
              <th>ID</th><th>Side</th><th class="num">Qty</th><th>Type</th>
              <th>Status</th><th>Updated</th>
            </tr></thead><tbody>${App.emptyTable(6, "Loading…")}</tbody></table>
          </div></div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Fills</span>
            <div class="panel-actions row">
              <select id="of-f-acct" style="width:150px"><option value="">all accounts</option></select>
            </div>
          </div>
          <div class="panel-body flush"><div class="table-wrap" style="max-height:340px">
            <table class="tbl" id="of-fills"><thead><tr>
              <th>Time</th><th>Account</th><th>Side</th><th class="num">Qty</th>
              <th class="num">Price</th><th class="num">Value</th>
            </tr></thead><tbody>${App.emptyTable(6, "Loading…")}</tbody></table>
          </div></div>
        </div>
      </div>`;

    const F = App.fmt;
    const OPEN_ST = ["open", "accepted", "partially_filled", "cancel_requested"];

    view.querySelector("#of-cancel-all").addEventListener("click", () => {
      App.confirmDialog({
        title: "Cancel ALL open orders?",
        bodyHTML: `<div class="note danger"><span>⚠</span><span>Real engine call
          <span class="mono">POST /api/cancel_all</span> — every pending simulated order,
          all accounts, will be cancelled.</span></div>`,
        confirmLabel: "Cancel everything",
        async onConfirm(veil, close) {
          const r = await App.api("/api/cancel_all", { method: "POST", body: {} });
          App.toast("Cancel all",
            `${r.cancelled || 0} order(s) cancelled`,
            (r.errors || []).length ? "warn" : "ok");
          close(); refresh();
        },
      });
    });

    async function refresh() {
      let st;
      try { st = await App.api("/api/market"); }
      catch (e) {
        view.querySelector("#of-open tbody").innerHTML =
          App.emptyTable(8, "Engine offline: " + e.message);
        return;
      }
      const orders = st.orders || [];
      const open = orders.filter(o => OPEN_ST.includes(String(o.status).toLowerCase()));
      const fillsAll = st.fills || [];

      // stats
      const filled = orders.filter(o => /fill/.test(String(o.status))).length;
      const cancelled = orders.filter(o => /cancel/.test(String(o.status))).length;
      const rejected = orders.filter(o => /reject|expire/.test(String(o.status))).length;
      view.querySelector("#of-stats").innerHTML = [
        ["Open", String(open.length), "working orders"],
        ["Filled", String(filled), "completed"],
        ["Cancelled", String(cancelled), "withdrawn"],
        ["Rejected / expired", String(rejected), "engine rejections"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div>
        <div class="stat-value">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      // open
      const fside = view.querySelector("#of-f-side").value;
      const openF = open.filter(o => !fside || o.side === fside);
      view.querySelector("#of-open tbody").innerHTML = openF.length ? openF.map(o => `
        <tr><td class="num">${o.order_id}</td>
        <td class="mono small">${o.account || "—"}</td>
        <td class="${o.side === "buy" ? "pos" : "neg"}"><b>${o.side}</b></td>
        <td class="num">${F.int(o.quantity)}</td><td>${o.order_type}</td>
        <td class="num">${o.limit_price ? F.px(o.limit_price / 100) : "mkt"}</td>
        <td><span class="badge badge-warn">${o.status}</span></td>
        <td class="right"><button class="btn btn-sm btn-danger" data-c="${o.order_id}" data-a="${o.account || ""}">✕ cancel</button></td></tr>`).join("")
        : App.emptyTable(8, "No open orders.");
      view.querySelectorAll("#of-open [data-c]").forEach(b =>
        b.addEventListener("click", async () => {
          try {
            const r = await App.api("/api/cancel", { method: "POST",
              body: { account: b.dataset.a, order_id: +b.dataset.c } });
            if (r.error) App.toast("Cancel failed", r.error, "err");
            else App.toast("Cancelled", "order " + b.dataset.c, "ok");
            refresh();
          } catch (e) { App.toast("Cancel failed", e.message, "err"); }
        }));

      // history
      view.querySelector("#of-hist tbody").innerHTML = orders.length ?
        orders.slice().reverse().map(o => `
        <tr><td class="num">${o.order_id}</td>
        <td class="${o.side === "buy" ? "pos" : "neg"}">${o.side}</td>
        <td class="num">${F.int(o.quantity)}</td><td>${o.order_type}</td>
        <td><span class="badge ${/fill/.test(o.status) ? "badge-ok" :
            /cancel/.test(o.status) ? "badge-neutral" :
            /reject|expire/.test(o.status) ? "badge-err" : "badge-warn"}">${o.status}</span></td>
        <td class="num faint">${o.update_ts ? F.time(o.update_ts) : "—"}</td></tr>`).join("")
        : App.emptyTable(6, "No orders this session.");

      // fills
      const acctSel = view.querySelector("#of-f-acct");
      const accounts = [...new Set(fillsAll.map(f => f.account).filter(Boolean))];
      const keep = acctSel.value;
      acctSel.innerHTML = `<option value="">all accounts</option>` +
        accounts.map(a => `<option>${a}</option>`).join("");
      if (accounts.includes(keep)) acctSel.value = keep;
      const ff = fillsAll.filter(f => !acctSel.value || f.account === acctSel.value);
      view.querySelector("#of-fills tbody").innerHTML = ff.length ?
        ff.slice().reverse().slice(0, 60).map(x => `
        <tr><td class="num faint">${F.time(x.time_ns)}</td>
        <td class="mono small">${x.account || "—"}</td>
        <td class="${x.side === "buy" ? "pos" : "neg"}"><b>${x.side}</b></td>
        <td class="num">${F.int(x.quantity)}</td>
        <td class="num">${F.px((x.price_cents || 0) / 100)}</td>
        <td class="num">${F.money(x.quantity * (x.price_cents || 0) / 100)}</td></tr>`).join("")
        : App.emptyTable(6, "No fills this session.");
    }

    view.querySelector("#of-f-side").addEventListener("change", refresh);
    view.querySelector("#of-f-acct").addEventListener("change", refresh);
    refresh();
    App.poll(refresh, 3000);
  },
});
