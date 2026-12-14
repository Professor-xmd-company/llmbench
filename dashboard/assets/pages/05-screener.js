/* 05 — Screener (screen the available instrument + recorded bots honestly) */
App.page("05-screener", {
  title: "Screener",
  kicker: "1 instrument universe",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Screener</div>
          <div class="ph-desc">Scan the instruments this environment can actually quote and the
            recorded agents that traded them. The ABIDES config simulates <b>one equity
            (ABM)</b> — the universe is small because the feed is real, not because the
            screen is mocked.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-neutral">UNIVERSE · 1 SYMBOL</span>
        </div>
      </div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Instruments</span>
          <div class="panel-actions row">
            <input type="search" id="sc-q" placeholder="filter symbol…" style="width:150px" class="mono">
            <select id="sc-feed" style="width:150px">
              <option value="">any feed</option>
              <option value="engine">engine feed only</option>
              <option value="none">no feed</option>
            </select>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="sc-instr"><thead><tr>
            <th>Symbol</th><th>Name</th><th>Venue</th><th class="num">Last</th>
            <th class="num">Spread</th><th class="num">Vol</th><th>Feed</th>
          </tr></thead><tbody>${App.emptyTable(7, "Loading…")}</tbody></table>
        </div></div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">Agent performance screen</span>
          <div class="panel-actions row">
            <input type="number" id="sc-minfills" placeholder="min fills" style="width:110px" min="0">
            <select id="sc-sort" style="width:170px">
              <option value="equity">sort: equity</option>
              <option value="fills">sort: fills</option>
              <option value="return">sort: return %</option>
            </select>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="sc-agents"><thead><tr>
            <th>Agent</th><th>Type</th><th class="num">Fills</th>
            <th class="num">Equity</th><th class="num">Return</th><th class="num">Cash</th>
          </tr></thead><tbody>${App.emptyTable(6, "Loading recorded results…")}</tbody></table>
        </div></div>
        <div class="panel-body small faint" id="sc-note"></div>
      </div>`;

    const F = App.fmt;

    async function refresh() {
      const q = (view.querySelector("#sc-q").value || "").toUpperCase();
      const feed = view.querySelector("#sc-feed").value;

      // instruments
      let rows = [];
      try {
        const st = await App.api("/api/market");
        const m = st.market || {};
        rows = [{
          sym: m.symbol || "ABM",
          name: "ABM simulated equity",
          venue: "ABIDES ABM",
          last: m.last_trade_cents ? m.last_trade_cents / 100 : null,
          spread: m.spread_cents != null ? m.spread_cents : null,
          vol: m.volume_today || 0,
          feed: st.connected ? "engine" : "none",
        }];
      } catch { rows = []; }

      const filtered = rows.filter(r =>
        (!q || r.sym.includes(q)) &&
        (!feed || r.feed === feed));
      const tb = view.querySelector("#sc-instr tbody");
      tb.innerHTML = filtered.length ? filtered.map(r => `
        <tr><td><b class="mono">${r.sym}</b></td><td>${r.name}</td>
        <td class="small muted">${r.venue}</td>
        <td class="num">${r.last != null ? F.px(r.last) : "—"}</td>
        <td class="num">${r.spread != null ? r.spread + "¢" : "—"}</td>
        <td class="num">${F.int(r.vol)}</td>
        <td>${r.feed === "engine" ? '<span class="badge badge-ok">ENGINE</span>'
                                  : '<span class="badge badge-neutral">NO FEED</span>'}</td></tr>`).join("")
        : App.emptyTable(7, "No instruments match this filter.");

      // agents screen
      try {
        const lb = await App.api("/api/summary");
        const start = (lb.config && lb.config.starting_cash_usd) || 100000;
        const minF = +view.querySelector("#sc-minfills").value || 0;
        const sort = view.querySelector("#sc-sort").value;
        let list = (lb.leaderboard || []).filter(r => (+r.fills || 0) >= minF);
        list.sort((a, b) => {
          if (sort === "fills") return (+b.fills) - (+a.fills);
          if (sort === "return") return (+b.equity - start) - (+a.equity - start);
          return (+b.equity) - (+a.equity);
        });
        const ab = view.querySelector("#sc-agents tbody");
        ab.innerHTML = list.length ? list.map(r => {
          const ret = ((+r.equity - start) / start) * 100;
          return `<tr><td><b>${r.bot}</b></td><td class="small muted">${r.type}</td>
            <td class="num">${F.int(r.fills)}</td>
            <td class="num">${F.money(r.equity)}</td>
            <td class="num ${F.signClass(ret)}">${F.pct(ret)}</td>
            <td class="num">${F.money(r.cash)}</td></tr>`;
        }).join("") : App.emptyTable(6, "No agents pass this screen.");
        view.querySelector("#sc-note").textContent =
          `Screening ${(lb.leaderboard || []).length} recorded agent(s) from data/results · ` +
          `equal starting capital ${F.money(start)} · recorded period only.`;
      } catch (e) {
        view.querySelector("#sc-agents tbody").innerHTML =
          App.emptyTable(6, "Recorded results unavailable: " + e.message);
      }
    }

    ["sc-q", "sc-feed", "sc-minfills", "sc-sort"].forEach(id =>
      view.querySelector("#" + id).addEventListener("input", refresh));
    refresh();
    App.poll(refresh, 6000);
  },
});
