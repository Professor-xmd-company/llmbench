/* 04 — Watchlist (client-local; labeled honestly — single-instrument engine) */
App.page("04-watchlist", {
  title: "Watchlist",
  kicker: "browser-local",
  async render(view) {
    const KEY = "crimson.watchlist";
    const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; }
                        catch { return []; } };
    const save = v => localStorage.setItem(KEY, JSON.stringify(v));

    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Watchlist</div>
          <div class="ph-desc">Track instruments you care about. Entries are stored
            <b>locally in this browser only</b> (never sent to a server). The benchmark engine
            currently simulates <b>one instrument</b> — symbols without a live engine feed are
            labeled explicitly and never show invented prices.</div>
        </div>
        <div class="ph-actions">
          <div class="row">
            <input type="search" id="wl-sym" placeholder="e.g. AAPL" style="width:130px"
              class="mono" maxlength="12">
            <button class="btn btn-primary" id="wl-add">+ Add</button>
          </div>
        </div>
      </div>

      <div class="note warn mb16"><span>⚠</span><span>
        <b>Single-instrument environment.</b> Only the ABM symbol served by the gateway gets a
        real price. Everything else is listed without quotes — a blank price is honest; a fake
        one never will be.</span></div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">My symbols</span>
          <span class="panel-sub" id="wl-count">0</span></div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="wl"><thead><tr>
            <th>Symbol</th><th class="num">Last</th><th class="num">Chg</th>
            <th>Feed</th><th>Status</th><th></th>
          </tr></thead><tbody></tbody></table>
        </div></div>
      </div>`;

    const F = App.fmt;

    async function refresh() {
      let engineSym = null, engineLast = null, enginePrev = null;
      try {
        const st = await App.api("/api/market");
        engineSym = (st.market || {}).symbol || null;
        engineLast = (st.market || {}).last_trade_cents;
        const bars = st.bars || [];
        if (bars.length > 1) enginePrev = bars[bars.length - 2].close;
      } catch { /* engine offline → all rows show NO FEED */ }

      const list = load();
      const tb = view.querySelector("#wl tbody");
      view.querySelector("#wl-count").textContent = list.length + " symbol" +
        (list.length === 1 ? "" : "s");

      if (!list.length) {
        tb.innerHTML = `<tr><td colspan="6"><div class="state">
          <div class="state-icon">☆</div>
          <div class="state-title">Watchlist empty</div>
          <div class="state-detail">Add a symbol above. The engine symbol
            ${engineSym ? `<b>${engineSym}</b> is available` : "will appear when the gateway connects"}.</div>
          ${engineSym ? `<button class="btn btn-primary mt8" id="wl-add-engine">Add ${engineSym}</button>` : ""}
        </div></td></tr>`;
        const ae = view.querySelector("#wl-add-engine");
        if (ae) ae.addEventListener("click", () => {
          if (!load().some(x => x.sym === engineSym)) {
            save([...load(), { sym: engineSym }]);
            refresh();
          }
        });
        return;
      }

      tb.innerHTML = list.map(item => {
        const isEngine = engineSym && item.sym.toUpperCase() === engineSym.toUpperCase();
        const last = isEngine && engineLast ? engineLast / 100 : null;
        const chg = isEngine && enginePrev && engineLast
          ? ((engineLast - enginePrev) / enginePrev) * 100 : null;
        return `<tr>
          <td><b class="mono">${item.sym}</b></td>
          <td class="num">${last != null ? F.px(last) : '<span class="faint">—</span>'}</td>
          <td class="num ${chg != null ? F.signClass(chg) : "faint"}">${chg != null ? F.pct(chg) : "—"}</td>
          <td>${isEngine ? '<span class="badge badge-ok">ENGINE</span>'
                         : '<span class="badge badge-neutral">NO FEED</span>'}</td>
          <td class="small muted">${isEngine ? "live price from gateway" :
            "no market data source in this environment"}</td>
          <td class="right"><button class="btn btn-sm btn-ghost" data-rm="${item.sym}">✕</button></td>
        </tr>`;
      }).join("");

      tb.querySelectorAll("[data-rm]").forEach(b =>
        b.addEventListener("click", () => {
          save(load().filter(x => x.sym !== b.dataset.rm));
          refresh();
        }));
    }

    view.querySelector("#wl-add").addEventListener("click", () => {
      const inp = view.querySelector("#wl-sym");
      const sym = inp.value.trim().toUpperCase();
      if (!sym) return App.toast("Enter a symbol", "type a ticker first", "warn");
      if (!/^[A-Z0-9.\-]{1,12}$/.test(sym))
        return App.toast("Invalid symbol", "letters, digits, dot and dash only", "err");
      const list = load();
      if (list.some(x => x.sym === sym))
        return App.toast("Already listed", sym, "warn");
      save([...list, { sym }]);
      inp.value = "";
      refresh();
    });
    view.querySelector("#wl-sym").addEventListener("keydown", e => {
      if (e.key === "Enter") view.querySelector("#wl-add").click();
    });

    refresh();
    App.poll(refresh, 4000);
  },
});
