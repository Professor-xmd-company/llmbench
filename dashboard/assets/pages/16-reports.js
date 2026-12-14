/* 16 — Reports (CSV export of ACTUAL records only) */
App.page("16-reports", {
  title: "Reports",
  kicker: "auditable exports",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Reports</div>
          <div class="ph-desc">Download exactly what the system recorded — equity, prices,
            decisions, fills and the leaderboard as CSV. Files are generated from live
            endpoints on click; nothing is summarised or re-derived.</div>
        </div>
        <div class="ph-actions"><span class="badge badge-neutral">CSV · REAL ROWS</span></div>
      </div>

      <div class="grid-3 mb16" id="rp-cards"></div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Report contents preview</span>
            <div class="panel-actions">
              <select id="rp-which" style="width:170px">
                <option value="leaderboard">leaderboard</option>
                <option value="equity">equity</option>
                <option value="prices">prices</option>
                <option value="decisions">decisions</option>
                <option value="fills">fills</option>
              </select>
              <button class="btn btn-sm btn-primary" id="rp-dl">⇩ Download</button>
            </div>
          </div>
          <div class="panel-body flush"><div class="table-wrap" style="max-height:360px">
            <table class="tbl" id="rp-preview"><thead><tr></tr></thead>
            <tbody>${App.emptyTable(1, "Loading…")}</tbody></table>
          </div></div>
        </div>

        <div class="panel">
          <div class="panel-head"><span class="panel-title">Run summary</span>
            <span class="badge badge-neutral">RECORDED</span></div>
          <div class="panel-body" id="rp-summary">${App.skeletonRows(5)}</div>
        </div>
      </div>`;

    const F = App.fmt;
    const EXPORTS = [
      ["leaderboard", "Leaderboard", "ranked agents + fairness columns"],
      ["equity", "Equity curves", "per-bot equity over iterations"],
      ["prices", "Price history", "simulated market prices"],
      ["decisions", "Decision log", "every LLM decision as recorded"],
      ["fills", "Fills", "engine-executed trades"],
    ];

    view.querySelector("#rp-cards").innerHTML = EXPORTS.map(([k, t, d]) => `
      <div class="stat">
        <div class="stat-label">${t}</div>
        <div class="stat-value" style="font-size:15px">CSV</div>
        <div class="stat-sub">${d}</div>
        <button class="btn btn-sm mt8" data-dl="${k}">⇩ Download ${t}</button>
      </div>`).join("");
    view.querySelectorAll("[data-dl]").forEach(b =>
      b.addEventListener("click", () => window.open("/api/export/" + b.dataset.dl, "_blank")));
    view.querySelector("#rp-dl").addEventListener("click", () =>
      window.open("/api/export/" + view.querySelector("#rp-which").value, "_blank"));
    view.querySelector("#rp-which").addEventListener("change", preview);

    async function preview() {
      const which = view.querySelector("#rp-which").value;
      const tbl = view.querySelector("#rp-preview");
      try {
        const res = await fetch("/api/export/" + which);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const text = await res.text();
        const lines = text.trim().split(/\r?\n/);
        if (lines.length <= 1 || !lines[0]) {
          tbl.querySelector("thead tr").innerHTML = "";
          tbl.querySelector("tbody").innerHTML =
            App.emptyTable(1, "This export is empty — no recorded rows yet.");
          return;
        }
        const cols = lines[0].split(",");
        tbl.querySelector("thead tr").innerHTML =
          cols.map(c => `<th>${c.replace(/"/g, "")}</th>`).join("");
        tbl.querySelector("tbody").innerHTML = lines.slice(1, 30).map(l => {
          const cells = l.split(",");
          return `<tr>${cols.map((_, i) =>
            `<td class="small">${(cells[i] || "").replace(/"/g, "").slice(0, 60)}</td>`).join("")}</tr>`;
        }).join("") + (lines.length > 31
          ? `<tr><td colspan="${cols.length}" class="tbl-empty">… ${lines.length - 31} more rows in the file</td></tr>`
          : "");
      } catch (e) {
        tbl.querySelector("tbody").innerHTML =
          App.emptyTable(1, "Preview failed: " + e.message);
      }
    }

    async function summary() {
      try {
        const lb = await App.api("/api/summary");
        const d = await App.api("/api/decisions?limit=1");
        const rows = lb.leaderboard || [];
        const start = (lb.config && lb.config.starting_cash_usd) || 100000;
        view.querySelector("#rp-summary").innerHTML = `
          <div class="row-between mb8"><span class="muted">Agents in report</span>
            <b class="num">${rows.length}</b></div>
          <div class="row-between mb8"><span class="muted">Decisions in report</span>
            <b class="num">${F.int((d.summary && d.summary.total) || 0)}</b></div>
          <div class="row-between mb8"><span class="muted">Evaluation period</span>
            <b class="num small">${(lb.config && lb.config.start_date) || "n/a"} →
              ${(lb.config && lb.config.end_date) || "n/a"}</b></div>
          <div class="row-between mb8"><span class="muted">Starting capital</span>
            <b class="num">${F.money(start)}</b></div>
          <div class="row-between mb8"><span class="muted">Results recorded</span>
            <b class="num small">${lb.recorded_at ? F.dateTime(lb.recorded_at) : "—"}</b></div>
          <div class="row-between mb8"><span class="muted">Data source</span>
            <span class="badge badge-neutral">${lb.data_source || "recorded"}</span></div>
          <div class="note mt12"><span>⚖</span><span>Reports reflect
            <b>actual recorded rows only</b> — if a section is empty, the file is empty too.</span></div>`;
      } catch (e) {
        view.querySelector("#rp-summary").innerHTML =
          `<div class="tbl-empty">${e.message}</div>`;
      }
    }

    preview(); summary();
    App.poll(() => { preview(); summary(); }, 15000);
  },
});
