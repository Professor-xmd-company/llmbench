/* 10 — LLM Bots (registry controls = real config/models.yaml edits) */
App.page("10-llm-bots", {
  title: "LLM Bots",
  kicker: "registry control",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">LLM Bots</div>
          <div class="ph-desc">Enable or disable benchmark agents in
            <span class="mono">config/models.yaml</span>. Toggles perform a real, comment-preserving
            file edit on the server — the same mechanism <span class="mono">scripts/add_model.py</span>
            uses. <b>API keys never enter this page</b>; they live in the server-side
            <span class="mono">.env</span> only.</div>
        </div>
        <div class="ph-actions">
          <button class="btn" id="llm-refresh">↻ Refresh</button>
          <button class="btn btn-danger" id="llm-pause-all">Pause all agents</button>
        </div>
      </div>

      <div class="grid-4 mb16" id="llm-stats"></div>

      <div class="note crimson mb16"><span>🔒</span><span>
        <b>Keys stay server-side.</b> This UI only shows whether a key environment variable
        is <i>present</i> — never its value, and there is no field to paste one into.
        Add models with <span class="mono">python scripts/add_model.py</span> on the host,
        then set <span class="mono">KEY=…</span> in <span class="mono">.env</span>.</span></div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Agent registry</span>
          <span class="panel-sub" id="llm-path">—</span></div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="llm-tbl"><thead><tr>
            <th>Agent</th><th>Type</th><th>Model</th><th>Endpoint</th>
            <th>Key</th><th>Enabled</th><th>Params</th>
          </tr></thead><tbody>${App.emptyTable(7, "Loading registry…")}</tbody></table>
        </div></div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Benchmark run status</span></div>
          <div class="panel-body" id="llm-run">${App.skeletonRows(4)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Recent agent decisions</span>
            <div class="panel-actions"><button class="btn btn-sm btn-ghost"
              onclick="location.hash='#/12-decision-log'">full log →</button></div></div>
          <div class="panel-body flush"><div class="table-wrap" style="max-height:280px">
            <table class="tbl" id="llm-dec"><thead><tr>
              <th>Bot</th><th>Action</th><th>Status</th><th>Time</th>
            </tr></thead><tbody>${App.emptyTable(4, "…")}</tbody></table>
          </div></div>
        </div>
      </div>`;

    const F = App.fmt;

    async function loadModels() {
      try {
        const md = await App.api("/api/models");
        view.querySelector("#llm-path").textContent = md.registry_path || "";
        const models = md.models || [];
        const active = (md.active || []).length;

        view.querySelector("#llm-stats").innerHTML = [
          ["Registered", String(models.length), "entries in models.yaml"],
          ["Enabled", String(active), active ? "agents ready" : "benchmark paused"],
          ["Keys present", String(models.filter(m => m.key_env_present).length),
            "server-side .env"],
          ["Missing keys", String(models.filter(m => m.enabled && !m.key_env_present).length),
            "enabled but no key"],
        ].map(([l, v, sub]) => `<div class="stat">
          <div class="stat-label">${l}</div><div class="stat-value">${v}</div>
          <div class="stat-sub">${sub}</div></div>`).join("");

        const tb = view.querySelector("#llm-tbl tbody");
        if (!models.length) {
          tb.innerHTML = `<tr><td colspan="7"><div class="state">
            <div class="state-icon">⬡</div>
            <div class="state-title">No agents registered</div>
            <div class="state-detail">Add one on the host with
              <span class="mono">python scripts/add_model.py --name my-bot --type mock</span>
              — then it appears here with a real enable toggle.</div></div></td></tr>`;
          return;
        }
        tb.innerHTML = models.map(m => {
          const keyBadge = m.key_env_present
            ? '<span class="badge badge-ok">PRESENT</span>'
            : (m.type === "mock" || m.type === "broken"
              ? '<span class="badge badge-neutral">N/A</span>'
              : '<span class="badge badge-warn">MISSING</span>');
          return `<tr>
            <td><b>${m.name}</b></td>
            <td><span class="badge ${m.type === "mock" ? "badge-sim" :
                m.type === "broken" ? "badge-err" : "badge-neutral"}">${m.type}</span></td>
            <td class="mono small">${m.model || "—"}</td>
            <td class="mono tiny faint">${m.base_url || "—"}</td>
            <td>${keyBadge}<span class="sub faint mono">${m.key_env || ""}</span></td>
            <td><label class="check"><input type="checkbox" data-toggle="${m.name}"
                ${m.enabled ? "checked" : ""}></label></td>
            <td class="tiny faint">T=${m.temperature ?? "—"} · max=${m.max_tokens ?? "—"} ·
              ${m.timeout_s ?? "—"}s</td></tr>`;
        }).join("");

        tb.querySelectorAll("[data-toggle]").forEach(cb =>
          cb.addEventListener("change", async () => {
            cb.disabled = true;
            try {
              const r = await App.api("/api/models", {
                method: "POST",
                body: { name: cb.dataset.toggle, enabled: cb.checked },
              });
              if (!r.ok && r.error) throw new Error(r.error);
              App.toast(cb.checked ? "Agent enabled" : "Agent disabled",
                cb.dataset.toggle + " · models.yaml updated", "ok");
              loadModels();
            } catch (e) {
              App.toast("Toggle failed", e.message, "err");
              cb.checked = !cb.checked;
              cb.disabled = false;
            }
          }));
      } catch (e) {
        view.querySelector("#llm-tbl tbody").innerHTML =
          App.emptyTable(7, "Registry unavailable: " + e.message);
      }
    }

    view.querySelector("#llm-pause-all").addEventListener("click", () => {
      App.confirmDialog({
        title: "Pause all agents?",
        bodyHTML: `<div class="note warn"><span>⏸</span><span>Sets
          <span class="mono">enabled: false</span> for every registry entry — a real
          server-side edit. The benchmark stays paused until you re-enable and START.</span></div>`,
        confirmLabel: "Pause all",
        async onConfirm(veil, close) {
          const md = await App.api("/api/models");
          let n = 0;
          for (const m of (md.models || [])) {
            if (!m.enabled) continue;
            const r = await App.api("/api/models", {
              method: "POST", body: { name: m.name, enabled: false } });
            if (r.ok !== false) n++;
          }
          App.toast("Agents paused", n + " registry entr(ies) disabled", "warn");
          close(); loadModels();
        },
      });
    });

    async function loadRun() {
      try {
        const md = await App.api("/api/models");
        const s = await App.api("/api/sim");
        const active = (md.active || []).length;
        view.querySelector("#llm-run").innerHTML = `
          <div class="row-between mb8"><span>Benchmark</span>
            <span class="badge ${active ? "badge-ok" : "badge-warn"}">
              ${active ? "AGENTS READY" : "PAUSED"}</span></div>
          <div class="row-between mb8"><span>LLM orders</span>
            <span class="badge badge-sim">PAPER ONLY</span></div>
          <div class="row-between mb8"><span>Engine</span>
            <span class="badge ${s.gateway && s.gateway.connected ? "badge-ok" : "badge-err"}">
              ${s.gateway && s.gateway.connected ? "CONNECTED" : "OFFLINE"}</span></div>
          <div class="note mt8"><span>▶</span><span>Runs are launched on the host with
            <span class="mono">make bench</span> (or <span class="mono">scripts/bench.py</span>).
            This page never starts a run by itself — pressing START stays your call.</span></div>`;
      } catch (e) {
        view.querySelector("#llm-run").innerHTML =
          `<div class="tbl-empty">${e.message}</div>`;
      }
    }

    async function loadDecisions() {
      try {
        const d = await App.api("/api/decisions?limit=12");
        const rows = d.rows || [];
        view.querySelector("#llm-dec tbody").innerHTML = rows.length ? rows.map(r => `
          <tr><td><b>${r.bot}</b></td>
          <td>${r.action ? r.action.toUpperCase() : "—"}</td>
          <td><span class="badge ${r.status === "ok" ? "badge-ok" :
              r.status === "hold" ? "badge-warn" : "badge-err"}">${r.status}</span></td>
          <td class="num faint">${r.wall || "—"}</td></tr>`).join("")
          : App.emptyTable(4, "No decisions yet.");
      } catch (e) {
        view.querySelector("#llm-dec tbody").innerHTML =
          App.emptyTable(4, e.message);
      }
    }

    async function refresh() {
      await Promise.all([loadModels(), loadRun(), loadDecisions()]);
    }
    view.querySelector("#llm-refresh").addEventListener("click", refresh);
    refresh();
    App.poll(refresh, 7000);
  },
});
