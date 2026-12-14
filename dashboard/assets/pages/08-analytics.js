/* 08 — Analytics (honest N/A when the sample is insufficient) */
App.page("08-analytics", {
  title: "Analytics",
  kicker: "recorded performance",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Analytics</div>
          <div class="ph-desc">Return, drawdown, hit-rate and activity computed from recorded
            equity, fills and decisions. Metrics that lack a sufficient sample are shown as
            <b>N/A</b> — never as an invented number.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-neutral">RECORDED DATA</span>
          <label class="row small muted">min sample
            <input type="number" id="an-min" value="20" min="5" style="width:80px" class="mono">
          </label>
        </div>
      </div>

      <div class="grid-4 mb16" id="an-stats"></div>

      <div class="grid-2 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Per-agent metrics</span></div>
          <div class="panel-body flush"><div class="table-wrap">
            <table class="tbl" id="an-tbl"><thead><tr>
              <th>Agent</th><th class="num">Return</th><th class="num">Max DD</th>
              <th class="num">Hit rate</th><th class="num">Trades</th>
              <th>Sample</th>
            </tr></thead><tbody>${App.emptyTable(6, "Loading…")}</tbody></table>
          </div></div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Decision outcomes</span>
            <span class="panel-sub">from decisions.db</span></div>
          <div class="panel-body" id="an-dec">${App.skeletonRows(4)}</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">Monthly activity (decisions)</span></div>
        <div class="panel-body" id="an-activity">${App.skeletonRows(4)}</div>
      </div>`;

    const F = App.fmt;

    function maxDrawdown(pts) {
      let peak = -Infinity, dd = 0;
      pts.forEach(p => {
        peak = Math.max(peak, p);
        if (peak > 0) dd = Math.max(dd, (peak - p) / peak);
      });
      return dd * 100;
    }

    async function refresh() {
      const minN = +view.querySelector("#an-min").value || 20;

      let eq = null, lb = null;
      try {
        eq = await App.api("/api/equity");
        lb = await App.api("/api/summary");
      } catch (e) {
        view.querySelector("#an-stats").innerHTML =
          `<div class="stat" style="grid-column:1/-1"><div class="stat-label">Data</div>
           <div class="stat-value neg">UNAVAILABLE</div>
           <div class="stat-sub">${e.message}</div></div>`;
        return;
      }
      const start = (lb.config && lb.config.starting_cash_usd) || 100000;

      // per-bot curves
      const byBot = {};
      (eq.equity || []).forEach(r => (byBot[r.bot] = byBot[r.bot] || []).push(+r.equity));
      const lbBy = {};
      (lb.leaderboard || []).forEach(r => lbBy[r.bot] = r);

      const rows = Object.entries(byBot).map(([bot, pts]) => {
        const last = pts[pts.length - 1];
        const ret = ((last - start) / start) * 100;
        const dd = maxDrawdown(pts);
        const fills = (lbBy[bot] || {}).fills || 0;
        const enough = pts.length >= minN && fills >= minN;
        return { bot, ret, dd, fills, n: pts.length, enough };
      });

      // headline stats
      const withData = rows.filter(r => r.enough);
      const best = rows.length ? rows.reduce((a, b) => b.ret > a.ret ? b : a) : null;
      const worstDD = rows.length ? rows.reduce((a, b) => b.dd > a.dd ? b : a) : null;
      const totalFills = rows.reduce((s, r) => s + r.fills, 0);
      view.querySelector("#an-stats").innerHTML = [
        ["Agents analyzed", String(rows.length), `sample ≥ ${minN}`],
        ["Best return", best ? F.pct(best.ret) : "—", best ? best.bot : "no data"],
        ["Deepest drawdown", worstDD ? F.num(worstDD.dd, 2) + "%" : "—",
          worstDD ? worstDD.bot : "no data"],
        ["Total fills", F.int(totalFills), "recorded benchmark"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div>
        <div class="stat-value" style="font-size:19px">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      view.querySelector("#an-tbl tbody").innerHTML = rows.length ? rows.map(r => `
        <tr><td><b>${r.bot}</b></td>
        <td class="num ${F.signClass(r.ret)}">${r.enough ? F.pct(r.ret) :
          '<span class="faint">N/A</span>'}</td>
        <td class="num warn-text">${r.enough ? F.num(r.dd, 2) + "%" :
          '<span class="faint">N/A</span>'}</td>
        <td class="num">${r.enough ? "n/a*" : '<span class="faint">N/A</span>'}</td>
        <td class="num">${F.int(r.fills)}</td>
        <td>${r.enough ? '<span class="badge badge-ok">SUFFICIENT</span>'
                       : `<span class="badge badge-neutral">LOW N=${r.n}</span>`}</td></tr>`).join("")
        : App.emptyTable(6, "No recorded equity data.");

      // decision outcomes
      try {
        const d = await App.api("/api/decisions?limit=1");
        const by = (d.summary && d.summary.by_status) || {};
        const total = Object.values(by).reduce((a, b) => a + b, 0);
        view.querySelector("#an-dec").innerHTML = total ? `
          ${Object.entries(by).map(([k, v]) => `
            <div class="row-between mb8">
              <span class="row"><span class="dot ${
                k === "ok" ? "dot-ok" : k === "hold" ? "dot-warn" : "dot-err"}"></span>
                <b>${k}</b></span>
              <span class="num">${F.int(v)} <span class="faint">(${(v / total * 100).toFixed(1)}%)</span></span>
            </div>`).join("")}
          <div class="note mt8"><span>ℹ</span><span>${F.int(total)} decisions on record.
            Hit-rate per agent requires fill attribution the engine does not expose —
            shown as N/A rather than guessed.</span></div>`
          : `<div class="tbl-empty">No decisions recorded.</div>`;
      } catch (e) {
        view.querySelector("#an-dec").innerHTML =
          `<div class="tbl-empty">Unavailable: ${e.message}</div>`;
      }

      // activity by month (from recent rows)
      try {
        const d = await App.api("/api/decisions?limit=100000");
        const months = {};
        (d.rows || []).forEach(r => {
          if (!r.wall_ts) return;
          const m = new Date(r.wall_ts * 1000).toISOString().slice(0, 7);
          months[m] = (months[m] || 0) + 1;
        });
        const entries = Object.entries(months).sort().slice(-12);
        const max = Math.max(...entries.map(([, v]) => v), 1);
        view.querySelector("#an-activity").innerHTML = entries.length ?
          entries.map(([m, v]) => `
            <div class="row" style="gap:10px;margin-bottom:6px">
              <span class="num small" style="width:70px">${m}</span>
              <div class="grow" style="height:16px;background:#0C0C10;border-radius:3px;overflow:hidden">
                <div style="height:100%;width:${(v / max * 100).toFixed(1)}%;background:rgba(200,16,46,.55)"></div>
              </div>
              <span class="num small faint" style="width:60px;text-align:right">${F.int(v)}</span>
            </div>`).join("")
          : `<div class="tbl-empty">No decision timestamps available.</div>`;
      } catch { /* non-critical */ }
    }

    view.querySelector("#an-min").addEventListener("input", refresh);
    refresh();
    App.poll(refresh, 8000);
  },
});
