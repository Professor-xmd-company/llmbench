/* 11 — Leaderboard (fairness + evaluation period always visible) */
App.page("11-leaderboard", {
  title: "Leaderboard",
  kicker: "ranked · fair rules",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Leaderboard</div>
          <div class="ph-desc">Agents ranked on <b>recorded benchmark results</b> under identical
            rules: same starting capital, fees, slippage, execution model and evaluation
            period for everyone. The period actually used is printed above the table.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-neutral" id="lb-source">RECORDED</span>
          <button class="btn btn-sm" id="lb-csv">⇩ CSV</button>
        </div>
      </div>

      <div class="grid-4 mb16" id="lb-stats"></div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Fairness &amp; evaluation period</span></div>
        <div class="panel-body" id="lb-fair">${App.skeletonRows(4)}</div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">Ranking</span>
          <div class="panel-actions row">
            <select id="lb-sort" style="width:170px">
              <option value="equity">sort: equity</option>
              <option value="return">sort: return %</option>
              <option value="fills">sort: fills</option>
            </select>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="lb-tbl"><thead><tr>
            <th>Rank</th><th>Agent</th><th>Type</th><th class="num">Fills</th>
            <th class="num">Cash</th><th class="num">Equity</th>
            <th class="num">Return</th><th class="num">P&amp;L</th>
          </tr></thead><tbody>${App.emptyTable(8, "Loading…")}</tbody></table>
        </div></div>
        <div class="panel-body small faint" id="lb-foot"></div>
      </div>`;

    const F = App.fmt;
    view.querySelector("#lb-csv").addEventListener("click", () =>
      window.open("/api/export/leaderboard", "_blank"));

    view.querySelector("#lb-sort").addEventListener("change", refresh);

    async function refresh() {
      let lb;
      try { lb = await App.api("/api/summary"); }
      catch (e) {
        view.querySelector("#lb-tbl tbody").innerHTML =
          App.emptyTable(8, "Leaderboard unavailable: " + e.message);
        return;
      }
      const start = (lb.config && lb.config.starting_cash_usd) || 100000;
      const rows = (lb.leaderboard || []).slice();
      const sort = view.querySelector("#lb-sort").value;
      rows.sort((a, b) => {
        if (sort === "fills") return (+b.fills) - (+a.fills);
        if (sort === "return") return (+b.equity - start) - (+a.equity - start);
        return (+b.equity) - (+a.equity);
      });

      // stats
      const best = rows.length ? rows[0] : null;
      const spread = rows.length > 1
        ? Math.abs((+rows[0].equity) - (+rows[rows.length - 1].equity)) : 0;
      view.querySelector("#lb-stats").innerHTML = [
        ["Agents ranked", String(rows.length), "recorded results"],
        ["Leader", best ? best.bot : "—", best ? F.money(best.equity) : "no data"],
        ["Field spread", rows.length > 1 ? F.money(spread) : "—", "1st − last"],
        ["Starting capital", F.money(start), "identical for every agent"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div>
        <div class="stat-value" style="font-size:17px">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      // fairness panel — from real config where available
      try {
        const s = await App.getSettings();
        const b = s.benchmark || {};
        const recordedAt = lb.recorded_at ? F.dateTime(lb.recorded_at) : "unknown";
        view.querySelector("#lb-fair").innerHTML = `
          <div class="grid-3">
            <div class="kv"><span class="k">Starting cash</span>
              <span class="v">${F.money(b.starting_cash_usd || start)}</span></div>
            <div class="kv"><span class="k">Period</span>
              <span class="v">${b.start_date || "n/a"} → ${b.end_date || "n/a"}</span></div>
            <div class="kv"><span class="k">Config source</span>
              <span class="v">${b.source || "config/benchmark.yaml"}</span></div>
            <div class="kv"><span class="k">Fees</span>
              <span class="v">${b.fees ?? "identical per agent (engine-level)"}</span></div>
            <div class="kv"><span class="k">Slippage</span>
              <span class="v">${b.slippage ?? "identical per agent (engine-level)"}</span></div>
            <div class="kv"><span class="k">Results recorded</span>
              <span class="v">${recordedAt}</span></div>
          </div>
          <div class="note mt12"><span>⚖</span><span>Every agent trades the same simulated
            book with the same rules — rankings compare skill, not configuration.
            Data source: <b>${lb.data_source || "recorded"}</b>.</span></div>`;
      } catch {
        view.querySelector("#lb-fair").innerHTML =
          `<div class="tbl-empty">Fairness config unavailable.</div>`;
      }

      // table
      const tb = view.querySelector("#lb-tbl tbody");
      tb.innerHTML = rows.length ? rows.map((r, i) => {
        const ret = ((+r.equity - start) / start) * 100;
        const pnl = (+r.equity) - start;
        return `<tr>
          <td class="rank-${i + 1}" style="font-size:14px">${i + 1}</td>
          <td><b>${r.bot}</b><span class="sub">mode: ${r.mode}</span></td>
          <td class="small muted">${r.type}</td>
          <td class="num">${F.int(r.fills)}</td>
          <td class="num">${F.money(r.cash)}</td>
          <td class="num"><b>${F.money(r.equity)}</b></td>
          <td class="num ${F.signClass(ret)}">${F.pct(ret)}</td>
          <td class="num ${F.signClass(pnl)}">${F.money(pnl)}</td></tr>`;
      }).join("") : App.emptyTable(8,
        "No recorded results — run the benchmark to populate this ranking.");

      view.querySelector("#lb-foot").textContent =
        `Recorded period: ${(lb.config && (lb.config.start_date + " → " + lb.config.end_date)) ||
        "see config/benchmark.yaml"} · evaluated on shared simulated market data · ` +
        `export as CSV for auditing.`;
    }

    refresh();
    App.poll(refresh, 8000);
  },
});
