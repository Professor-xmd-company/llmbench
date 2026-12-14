/* 13 — Market Simulator (real /advance runner; SIMULATED vs historical clearly labeled) */
App.page("13-simulator", {
  title: "Market Simulator",
  kicker: "sim clock control",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Market Simulator</div>
          <div class="ph-desc">Control the ABIDES simulation clock. The runner below makes real
            <span class="mono">POST /advance</span> calls to the gateway — the same engine the
            benchmark trades on. Scenarios are <b>repeatable</b>: the same seed and step size
            replay the same synthetic order flow.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-demo">SYNTHETIC AGENTS</span>
          <span class="badge badge-neutral">HISTORICAL DATE REPLAY</span>
        </div>
      </div>

      <div class="grid-4 mb16" id="sim-stats"></div>

      <div class="split-2-1 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Simulation runner</span>
            <span class="panel-sub" id="sim-state">—</span></div>
          <div class="panel-body col">
            <div class="grid-3">
              <label class="field">Step size (sim seconds)
                <input type="number" id="sim-step" value="300" min="1" max="86400" class="mono">
              </label>
              <label class="field">Every (ms)
                <input type="number" id="sim-every" value="1000" min="200" max="60000" class="mono">
              </label>
              <label class="field">Quick steps
                <select id="sim-quick">
                  <option value="60">1 minute</option>
                  <option value="300" selected>5 minutes</option>
                  <option value="1800">30 minutes</option>
                  <option value="3600">1 hour</option>
                  <option value="14400">4 hours</option>
                  <option value="28800">8 hours (to close)</option>
                </select>
              </label>
            </div>
            <div class="row wrap">
              <button class="btn btn-primary" id="sim-start">▶ Start auto-advance</button>
              <button class="btn" id="sim-pause" style="display:none">⏸ Pause</button>
              <button class="btn" id="sim-step-once">⏭ Advance once</button>
              <button class="btn" id="sim-step-quick">⏭ Advance selected step</button>
            </div>
            <div class="note warn"><span>ℹ</span><span><b>Data labels:</b>
              price history = <b>historical</b> replay (ABIDES JPMC config date);
              order flow = <b>synthetic</b> agents with a fixed seed. Repeatable:
              same seed + same steps ⇒ same tape.</span></div>
            <div id="sim-log" class="small faint" style="font-family:var(--mono)"></div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><span class="panel-title">Session clock</span></div>
          <div class="panel-body" id="sim-clock">${App.skeletonRows(5)}</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">Last runner result</span>
          <span class="panel-sub">raw gateway response</span></div>
        <div class="panel-body"><pre class="code" id="sim-last">null</pre></div>
      </div>`;

    const F = App.fmt;
    const log = m => {
      const el = view.querySelector("#sim-log");
      const line = `[${new Date().toLocaleTimeString("en-GB", { hour12: false })}] ${m}`;
      el.innerHTML = (line + "<br>" + el.innerHTML).split("<br>").slice(0, 8).join("<br>");
    };

    view.querySelector("#sim-quick").addEventListener("change", e =>
      view.querySelector("#sim-step").value = e.target.value);

    view.querySelector("#sim-start").addEventListener("click", async () => {
      const step = +view.querySelector("#sim-step").value;
      const every = +view.querySelector("#sim-every").value;
      if (!(step > 0)) return App.toast("Invalid step", "seconds must be > 0", "err");
      try {
        const r = await App.api("/api/sim", {
          method: "POST", body: { action: "start", step_seconds: step, every_ms: every } });
        App.toast("Runner started", `+${step}s every ${every}ms`, "ok");
        log(`start step=${step}s every=${every}ms`);
        refresh();
      } catch (e) { App.toast("Start failed", e.message, "err"); }
    });

    view.querySelector("#sim-pause").addEventListener("click", async () => {
      try {
        await App.api("/api/sim", { method: "POST", body: { action: "pause" } });
        App.toast("Runner paused", "simulation clock stopped", "warn");
        log("paused");
        refresh();
      } catch (e) { App.toast("Pause failed", e.message, "err"); }
    });

    async function advanceOnce(seconds) {
      const btn = event && event.currentTarget;
      if (btn) { btn.disabled = true; }
      try {
        const r = await App.api("/api/market-advance", { method: "POST",
          body: { seconds }, timeout: 15000 });
        App.toast("Advanced", `+${seconds}s → ${F.time(r.time_ns)}`, "ok");
        log(`advance +${seconds}s`);
        refresh();
      } catch (e) {
        App.toast("Advance failed", e.message, "err");
        log("advance error: " + e.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    }
    // single-step: direct gateway advance via a dedicated proxy call
    view.querySelector("#sim-step-once").addEventListener("click", e => {
      e.preventDefault();
      advanceOnce(+view.querySelector("#sim-step").value || 60);
    });
    view.querySelector("#sim-step-quick").addEventListener("click", e => {
      e.preventDefault();
      advanceOnce(+view.querySelector("#sim-quick").value || 300);
    });

    async function refresh() {
      let s;
      try { s = await App.api("/api/sim"); }
      catch (e) {
        view.querySelector("#sim-state").textContent = "unavailable";
        return;
      }
      const running = s.running;
      view.querySelector("#sim-state").textContent = running
        ? "RUNNING · +" + s.step_seconds + "s / " + s.every_ms + "ms"
        : (s.stopped_reason ? "STOPPED · " + s.stopped_reason : "PAUSED");
      view.querySelector("#sim-state").className = "panel-sub " +
        (running ? "pos" : s.stopped_reason && s.stopped_reason !== "paused" ? "neg" : "");
      view.querySelector("#sim-start").style.display = running ? "none" : "";
      view.querySelector("#sim-pause").style.display = running ? "" : "none";

      view.querySelector("#sim-last").textContent =
        JSON.stringify(s.last, null, 2);

      const gw = s.gateway || {};
      const health = gw.health || {};
      const m = gw.market || {};
      const sess = gw.session || {};
      view.querySelector("#sim-clock").innerHTML = `
        <div class="kv mb8"><span class="k">Sim time</span>
          <span class="v">${gw.time_ns ? F.date8(gw.time_ns) + " " + F.time(gw.time_ns) : "—"}</span></div>
        <div class="kv mb8"><span class="k">Day</span>
          <span class="v">${sess.day_date || "—"} (${(sess.day_index ?? 0) + 1}/${sess.days_total || "?"})</span></div>
        <div class="kv mb8"><span class="k">Market</span>
          <span class="v ${sess.is_open ? "pos" : "warn-text"}">${sess.is_open ? "OPEN" : "CLOSED"}</span></div>
        <div class="kv mb8"><span class="k">Engine</span>
          <span class="v ${gw.connected ? "pos" : "neg"}">${gw.connected ? "connected" : "offline"}</span></div>
        <div class="kv mb8"><span class="k">Bars / tape</span>
          <span class="v">${(gw.bars || []).length} / ${(gw.tape || []).length}</span></div>
        <div class="kv"><span class="k">Runner started</span>
          <span class="v">${s.started_at ? F.ago(new Date(s.started_at * 1000).toISOString()) : "—"}</span></div>`;

      view.querySelector("#sim-stats").innerHTML = [
        ["Runner", running ? "RUNNING" : "STOPPED", running ? "auto-advance on" : (s.stopped_reason || "manual")],
        ["Sim clock", gw.time_ns ? F.time(gw.time_ns) : "—", gw.time_ns ? F.date8(gw.time_ns) : "engine offline"],
        ["Session", sess.is_open ? "OPEN" : "CLOSED", "day " + ((sess.day_index ?? 0) + 1)],
        ["Steps executed", s.last && s.last.result ? "≥1" : "0", "since page load"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div>
        <div class="stat-value" style="font-size:17px
          ${v === "RUNNING" ? "pos" : v === "STOPPED" ? "" : ""}">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");
    }

    refresh();
    App.poll(refresh, 2500);
  },
});
