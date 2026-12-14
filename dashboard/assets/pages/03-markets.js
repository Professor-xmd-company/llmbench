/* 03 — Markets */
App.page("03-markets", {
  title: "Markets",
  kicker: "ABM instrument",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Markets</div>
          <div class="ph-desc">The benchmark trades a single simulated instrument (ABM equity)
            inside the ABIDES agent-based market. Bars, tape and L2 depth below are read live
            from the engine — this environment has <b>no external market-data feed</b>.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-neutral">SOURCE · SIM ENGINE</span>
        </div>
      </div>

      <div class="grid-4 mb16" id="mk-stats"></div>

      <div class="grid-2 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Instrument</span></div>
          <div class="panel-body" id="mk-instr">${App.skeletonRows(5)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Session</span>
            <span class="panel-sub">trading day clock</span></div>
          <div class="panel-body" id="mk-session">${App.skeletonRows(5)}</div>
        </div>
      </div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Recent candles (1m)</span>
          <div class="panel-actions small faint" id="mk-bars-sub">—</div></div>
        <div class="panel-body flush"><div class="table-wrap" style="max-height:340px">
          <table class="tbl" id="mk-bars"><thead><tr>
            <th>Time</th><th class="num">Open</th><th class="num">High</th>
            <th class="num">Low</th><th class="num">Close</th><th class="num">Volume</th>
          </tr></thead><tbody>${App.emptyTable(6, "No bars yet")}</tbody></table>
        </div></div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Top of book</span></div>
          <div class="panel-body flush"><div class="table-wrap">
            <table class="tbl" id="mk-tob"><thead><tr>
              <th class="num">Bid</th><th class="num">Bid qty</th>
              <th class="num">Spread</th><th class="num">Ask qty</th><th class="num">Ask</th>
            </tr></thead><tbody>${App.emptyTable(5, "—")}</tbody></table>
          </div></div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Trade tape</span>
            <div class="panel-actions small faint" id="mk-tape-sub">—</div></div>
          <div class="panel-body flush"><div class="table-wrap" style="max-height:260px">
            <table class="tbl" id="mk-tape"><thead><tr>
              <th>Time</th><th class="num">Price</th><th class="num">Qty</th>
            </tr></thead><tbody>${App.emptyTable(3, "No trades yet")}</tbody></table>
          </div></div>
        </div>
      </div>`;

    const F = App.fmt;

    async function refresh() {
      let st;
      try { st = await App.api("/api/market"); }
      catch (e) {
        view.querySelector("#mk-stats").innerHTML =
          `<div class="stat" style="grid-column:1/-1"><div class="stat-label">Engine</div>
           <div class="stat-value neg">OFFLINE</div>
           <div class="stat-sub">${e.message}</div></div>`;
        return;
      }
      const m = st.market || {}, s = st.session || {};

      const stats = [
        ["Symbol", m.symbol || "—", "ABM simulated equity"],
        ["Bid / Ask", m.bid_cents ? F.px(m.bid_cents / 100) + " / " + F.px(m.ask_cents / 100) : "—",
          "spread " + (m.spread_cents != null ? m.spread_cents + "¢" : "—")],
        ["Last", m.last_trade_cents ? F.px(m.last_trade_cents / 100) : "—",
          "mid " + (m.mid_cents ? F.px(m.mid_cents / 100) : "—")],
        ["Volume today", F.int(m.volume_today || 0), "shares (simulated)"],
      ];
      view.querySelector("#mk-stats").innerHTML = stats.map(([l, v, sub]) => `
        <div class="stat"><div class="stat-label">${l}</div>
        <div class="stat-value" style="font-size:17px">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      view.querySelector("#mk-instr").innerHTML = `
        <div class="kv mb8"><span class="k">Symbol</span><span class="v">${m.symbol || "—"}</span></div>
        <div class="kv mb8"><span class="k">Venue</span><span class="v">ABIDES ABM (agent-based, simulated)</span></div>
        <div class="kv mb8"><span class="k">Data</span><span class="v">historical date replay — no live feed</span></div>
        <div class="kv mb8"><span class="k">Tick size</span><span class="v">1¢ (engine price collar applies)</span></div>
        <div class="kv"><span class="k">L2 depth</span><span class="v">${(m.bids || []).length} × ${(m.asks || []).length} levels</span></div>`;

      view.querySelector("#mk-session").innerHTML = `
        <div class="kv mb8"><span class="k">Trading day</span><span class="v">${s.day_date || "—"} (day ${(s.day_index ?? 0) + 1}/${s.days_total || "?"})</span></div>
        <div class="kv mb8"><span class="k">Status</span>
          <span class="v ${s.is_open ? "pos" : "warn-text"}">${s.is_open ? "MARKET OPEN" : "MARKET CLOSED"}</span></div>
        <div class="kv mb8"><span class="k">Open</span><span class="v">${s.open_ns ? F.date8(s.open_ns) + " " + F.time(s.open_ns) : "—"}</span></div>
        <div class="kv mb8"><span class="k">Close</span><span class="v">${s.close_ns ? F.date8(s.close_ns) + " " + F.time(s.close_ns) : "—"}</span></div>
        <div class="kv"><span class="k">Sim clock</span><span class="v">${st.time_ns ? F.date8(st.time_ns) + " " + F.time(st.time_ns) : "—"}</span></div>`;

      // bars table
      const bars = (st.bars || []).slice(-40).reverse();
      view.querySelector("#mk-bars-sub").textContent =
        (st.bars || []).length + " bars total";
      view.querySelector("#mk-bars tbody").innerHTML = bars.length ? bars.map(b => `
        <tr><td class="num faint">${F.time(b.time_ns)}</td>
        <td class="num">${(b.open / 100).toFixed(2)}</td>
        <td class="num pos">${(b.high / 100).toFixed(2)}</td>
        <td class="num neg">${(b.low / 100).toFixed(2)}</td>
        <td class="num">${(b.close / 100).toFixed(2)}</td>
        <td class="num">${F.int(b.volume)}</td></tr>`).join("")
        : App.emptyTable(6, s.is_open ? "Building first bars…" : "Market closed — no bars yet");

      // top of book
      const b0 = (m.bids || [])[0], a0 = (m.asks || [])[0];
      view.querySelector("#mk-tob tbody").innerHTML = (b0 && a0) ? `
        <tr><td class="num pos">${F.px(b0[0] / 100)}</td>
        <td class="num">${F.int(b0[1])}</td>
        <td class="num warn-text">${F.num((a0[0] - b0[0]) / 100, 2)}</td>
        <td class="num">${F.int(a0[1])}</td>
        <td class="num neg">${F.px(a0[0] / 100)}</td></tr>`
        : App.emptyTable(5, "Book empty");

      // tape
      const tape = (st.tape || []).slice(-25).reverse();
      view.querySelector("#mk-tape-sub").textContent =
        (m.tape_len || (st.tape || []).length) + " trades";
      view.querySelector("#mk-tape tbody").innerHTML = tape.length ? tape.map(t => `
        <tr><td class="num faint">${F.time(t[0])}</td>
        <td class="num">${F.px(t[1] / 100)}</td>
        <td class="num">${F.int(t[2])}</td></tr>`).join("")
        : App.emptyTable(3, "Tape empty");
    }

    refresh();
    App.poll(refresh, 3000);
  },
});
