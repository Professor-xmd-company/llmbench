/* 12 — Decision Log (real rows from data/db/decisions.db only — never reconstructed) */
App.page("12-decision-log", {
  title: "Decision Log",
  kicker: "raw engine records",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Decision Log</div>
          <div class="ph-desc">Every LLM decision exactly as the engine recorded it — status,
            action, confidence, latency, reasoning and errors come verbatim from
            <span class="mono">data/db/decisions.db</span>. Rows are never re-generated,
            re-worded or back-filled.</div>
        </div>
        <div class="ph-actions">
          <button class="btn btn-sm" id="dl-csv">⇩ Export CSV</button>
        </div>
      </div>

      <div class="panel mb16">
        <div class="panel-head">
          <span class="panel-title">Filters</span>
          <div class="panel-actions row wrap">
            <input type="search" id="dl-bot" placeholder="bot…" style="width:130px">
            <select id="dl-status" style="width:130px"><option value="">any status</option></select>
            <select id="dl-action" style="width:120px"><option value="">any action</option></select>
            <select id="dl-limit" style="width:110px">
              <option>50</option><option>100</option><option>250</option><option>500</option>
            </select>
            <button class="btn btn-primary btn-sm" id="dl-apply">Apply</button>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap" style="max-height:56vh">
          <table class="tbl" id="dl-tbl"><thead><tr>
            <th>ID</th><th>Time</th><th>Bot</th><th>Iter</th><th>Provider</th>
            <th>Action</th><th class="num">Qty</th><th class="num">Conf</th>
            <th>Status</th><th class="num">ms</th><th></th>
          </tr></thead><tbody>${App.emptyTable(11, "Loading…")}</tbody></table>
        </div></div>
        <div class="panel-body row-between">
          <span class="small faint" id="dl-count">—</span>
          <span class="row">
            <button class="btn btn-sm" id="dl-prev">← Prev</button>
            <span class="small num" id="dl-page">1</span>
            <button class="btn btn-sm" id="dl-next">Next →</button>
          </span>
        </div>
      </div>`;

    const F = App.fmt;
    let offset = 0, bots = [], actions = [];

    view.querySelector("#dl-csv").addEventListener("click", () =>
      window.open("/api/export/decisions", "_blank"));
    view.querySelector("#dl-apply").addEventListener("click", () => { offset = 0; load(); });
    view.querySelector("#dl-prev").addEventListener("click", () => {
      const lim = +view.querySelector("#dl-limit").value;
      offset = Math.max(0, offset - lim); load();
    });
    view.querySelector("#dl-next").addEventListener("click", () => {
      const lim = +view.querySelector("#dl-limit").value;
      offset += lim; load();
    });
    ["dl-bot", "dl-status", "dl-action"].forEach(id =>
      view.querySelector("#" + id).addEventListener("keydown", e => {
        if (e.key === "Enter") { offset = 0; load(); }
      }));

    async function load() {
      const lim = +view.querySelector("#dl-limit").value;
      const q = new URLSearchParams({
        limit: String(lim), offset: String(offset),
        bot: view.querySelector("#dl-bot").value.trim(),
        status: view.querySelector("#dl-status").value,
        action: view.querySelector("#dl-action").value,
      });
      let d;
      try { d = await App.api("/api/decisions?" + q); }
      catch (e) {
        view.querySelector("#dl-tbl tbody").innerHTML =
          App.emptyTable(11, "Log unavailable: " + e.message);
        return;
      }
      const summ = d.summary || {};
      if (bots.length === 0) {
        bots = summ.bots || [];
        actions = summ.actions || [];
        view.querySelector("#dl-status").innerHTML =
          `<option value="">any status</option>` +
          Object.keys(summ.by_status || {}).map(s => `<option>${s}</option>`).join("");
        view.querySelector("#dl-action").innerHTML =
          `<option value="">any action</option>` +
          actions.map(a => `<option>${a}</option>`).join("");
      }

      const rows = d.rows || [];
      const tb = view.querySelector("#dl-tbl tbody");
      tb.innerHTML = rows.length ? rows.map(r => `
        <tr>
          <td class="num faint">${r.id}</td>
          <td class="num small">${r.wall ? r.wall.replace("T", " ").slice(0, 19) : "—"}</td>
          <td><b>${r.bot}</b></td>
          <td class="num">${r.iteration ?? "—"}</td>
          <td class="small">${r.provider || "—"}<span class="sub">${r.model || ""}</span></td>
          <td>${r.action ? `<span class="badge ${r.action === "buy" ? "badge-ok" :
              r.action === "sell" ? "badge-err" : "badge-neutral"}">${r.action}</span>` : "—"}</td>
          <td class="num">${r.quantity != null ? F.int(r.quantity) : "—"}</td>
          <td class="num">${r.confidence != null ? (+r.confidence).toFixed(2) : "—"}</td>
          <td><span class="badge ${r.status === "ok" ? "badge-ok" :
              r.status === "hold" ? "badge-warn" : "badge-err"}">${r.status}</span></td>
          <td class="num faint">${r.latency_ms ?? "—"}</td>
          <td class="right"><button class="btn btn-sm btn-ghost" data-d="${r.id}">{ }</button></td>
        </tr>`).join("")
        : App.emptyTable(11, "No decisions match these filters.");

      view.querySelector("#dl-count").textContent =
        `${F.int(summ.total || 0)} total · showing ${rows.length} · offset ${offset}`;
      view.querySelector("#dl-page").textContent =
        String(Math.floor(offset / lim) + 1);

      tb.querySelectorAll("[data-d]").forEach(b =>
        b.addEventListener("click", () => {
          const r = rows.find(x => String(x.id) === b.dataset.d);
          if (!r) return;
          App.modal({
            title: `Decision #${r.id}`,
            width: 640,
            bodyHTML: `<pre class="code">${JSON.stringify(r, null, 2)
              .replace(/</g, "&lt;")}</pre>
              ${r.reasoning ? `<div class="note"><span>🧠</span><span>${String(r.reasoning)
                .replace(/</g, "&lt;")}</span></div>` : ""}
              ${r.error ? `<div class="note danger"><span>✗</span><span>${String(r.error)
                .replace(/</g, "&lt;")}</span></div>` : ""}
              ${r.risk_note ? `<div class="note warn"><span>⚠</span><span>${String(r.risk_note)
                .replace(/</g, "&lt;")}</span></div>` : ""}`,
            footHTML: `<button class="btn" data-close>Close</button>`,
          });
        }));
    }

    load();
  },
});
