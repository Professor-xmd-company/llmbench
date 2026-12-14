/* 17 — System Health */
App.page("17-health", {
  title: "System Health",
  kicker: "services & data",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">System Health</div>
          <div class="ph-desc">Gateway, dashboard, decision database, result files and
            background processes — read straight from
            <span class="mono">/api/health</span> every few seconds.</div>
        </div>
        <div class="ph-actions">
          <span class="small faint" id="sh-checked">—</span>
          <button class="btn btn-sm btn-primary" id="sh-refresh">↻ Refresh</button>
        </div>
      </div>

      <div class="grid-4 mb16" id="sh-stats"></div>

      <div class="grid-2 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Services</span></div>
          <div class="panel-body flush" id="sh-services">${App.skeletonRows(4)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Data integrity</span></div>
          <div class="panel-body flush" id="sh-data">${App.skeletonRows(4)}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Background processes</span>
            <span class="panel-sub">host view</span></div>
          <div class="panel-body flush" id="sh-procs">${App.skeletonRows(3)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Simulator runner</span></div>
          <div class="panel-body flush" id="sh-sim">${App.skeletonRows(3)}</div>
        </div>
      </div>`;

    const F = App.fmt;

    function row(ok, name, detail) {
      return `<div class="list-row">
        <span class="dot ${ok ? "dot-ok" : "dot-err"}"></span>
        <div class="grow"><b>${name}</b>
          <span class="sub faint" style="display:block">${detail}</span></div>
        <span class="badge ${ok ? "badge-ok" : "badge-err"}">${ok ? "UP" : "DOWN"}</span>
      </div>`;
    }

    async function refresh() {
      let h;
      try { h = await App.api("/api/health"); }
      catch (e) {
        view.querySelector("#sh-services").innerHTML =
          `<div class="tbl-empty">Dashboard API unreachable: ${e.message}</div>`;
        return;
      }
      view.querySelector("#sh-checked").textContent = "checked " + F.ago(h.checked_at);

      const gwOk = !!(h.gateway && h.gateway.ok);
      const dbOk = !!(h.decision_db && h.decision_db.ok);
      const resCount = h.results ? Object.values(h.results).filter(Boolean).length : 0;
      const simRun = !!(h.sim && h.sim.running);

      view.querySelector("#sh-stats").innerHTML = [
        ["Gateway", gwOk ? "UP" : "DOWN", h.gateway ? h.gateway.url : ""],
        ["Dashboard", h.dashboard && h.dashboard.ok ? "UP" : "DOWN",
          "port " + (h.dashboard ? h.dashboard.port : "?")],
        ["Decision DB", dbOk ? "OK" : "MISSING",
          dbOk ? F.int(h.decision_db.rows) + " rows" : "data/db/decisions.db"],
        ["Result files", resCount + "/3", "shared results set"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div>
        <div class="stat-value ${v === "DOWN" || v === "MISSING" ? "neg" :
            v === "UP" || v === "OK" ? "pos" : ""}" style="font-size:19px">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      view.querySelector("#sh-services").innerHTML =
        row(gwOk, "ABIDES gateway",
          (h.gateway && h.gateway.url || "") +
          (gwOk && h.gateway.detail && h.gateway.detail.halted
            ? " · HALTED (kill switch)" : "")) +
        row(true, "Crimson dashboard", "0.0.0.0:" + (h.dashboard ? h.dashboard.port : "?")) +
        row(gwOk, "Sim market data", gwOk ? "engine responding" : "no engine connection");

      view.querySelector("#sh-data").innerHTML =
        row(dbOk, "decisions.db",
          dbOk ? F.int(h.decision_db.rows) + " recorded decisions" : "file missing") +
        row(resCount >= 1, "shared_results.json",
          h.results ? String(h.results["shared_results.json"] || "missing") : "?") +
        row(resCount >= 2, "equity / prices CSV",
          h.results ? `${h.results["shared_equity.csv"] ? "equity ✓" : "equity ✗"} · ` +
            `${h.results["shared_prices.csv"] ? "prices ✓" : "prices ✗"}` : "?") +
        `<div class="list-row small faint"><span>path:</span>
          <span class="mono grow" style="word-break:break-all">${(h.decision_db || {}).path || ""}</span></div>`;

      view.querySelector("#sh-procs").innerHTML = (h.processes || []).length ?
        h.processes.map(p => {
          const s = typeof p === "string" ? p : (p.pid + " " + p.cmd);
          const kind = s.includes("run_gateway") ? "gateway"
            : s.includes("xmd/server") ? "xmd" : "dashboard";
          return `<div class="list-row">
            <span class="badge badge-neutral">${kind}</span>
            <span class="mono tiny grow" style="word-break:break-all">${s.replace(/</g, "&lt;")}</span>
          </div>`;
        }).join("")
        : `<div class="tbl-empty">No known processes visible.</div>`;

      const sim = h.sim || {};
      view.querySelector("#sh-sim").innerHTML = `
        <div class="list-row"><div class="grow"><b>Auto-advance runner</b>
          <span class="sub faint" style="display:block">${sim.stopped_reason || (sim.running ? "active" : "idle")}</span></div>
          <span class="badge ${sim.running ? "badge-ok" : "badge-neutral"}">
            ${sim.running ? "RUNNING" : "STOPPED"}</span></div>
        <div class="list-row"><div class="grow"><b>Last step</b>
          <span class="sub faint" style="display:block">${
            sim.last && sim.last.result
              ? "time " + (sim.last.result.time_ns ? F.time(sim.last.result.time_ns) : "?")
              : sim.last && sim.last.error ? "error: " + sim.last.error : "none yet"}</span></div></div>
        <div class="list-row"><div class="grow"><b>Step config</b>
          <span class="sub faint" style="display:block">+${sim.step_seconds || "?"}s every
            ${sim.every_ms || "?"}ms</span></div></div>`;
    }

    view.querySelector("#sh-refresh").addEventListener("click", refresh);
    refresh();
    App.poll(refresh, 5000);
  },
});
