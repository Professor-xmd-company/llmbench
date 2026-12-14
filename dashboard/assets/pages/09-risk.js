/* 09 — Risk (kill switch hits the REAL gateway halt endpoint) */
App.page("09-risk", {
  title: "Risk",
  kicker: "kill switch armed",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Risk Management</div>
          <div class="ph-desc">Engine risk state, benchmark risk rules and the master kill
            switch. The switch below performs a <b>real backend action</b>
            (<span class="mono">POST /api/kill-switch → gateway /halt</span>) — confirmed by
            the engine's own health flag, not by a CSS class.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-neutral">GATEWAY RISK STATE</span>
        </div>
      </div>

      <div class="grid-4 mb16" id="rk-stats"></div>

      <div class="split-2-1 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Engine halt state</span>
            <span class="panel-sub" id="rk-checked">—</span></div>
          <div class="panel-body" id="rk-engine">${App.skeletonRows(4)}</div>
        </div>

        <div class="danger-zone" id="rk-kill">
          <div class="dz-title">⬤ Master kill switch</div>
          <p class="small muted" style="margin:8px 0 12px">
            Halts <b>all new orders</b> across every account in the ABIDES gateway.
            Optionally cancels every pending order in the same action.</p>
          <label class="check mb8">
            <input type="checkbox" id="rk-cancel" checked>
            Also cancel all open orders now
          </label>
          <button class="btn btn-danger btn-block btn-lg" id="rk-halt">ENGAGE KILL SWITCH</button>
          <button class="btn btn-success btn-block mt8" id="rk-resume" style="display:none">
            RESUME TRADING</button>
          <div class="hint center mt8">State is read back from
            <span class="mono">/health → halted</span> after every action.</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Benchmark risk rules</span>
            <span class="badge badge-neutral">CONFIG</span></div>
          <div class="panel-body" id="rk-rules">${App.skeletonRows(5)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Drawdown monitor</span>
            <span class="panel-sub">recorded equity</span></div>
          <div class="panel-body" id="rk-dd">${App.skeletonRows(4)}</div>
        </div>
      </div>`;

    const F = App.fmt;

    /* ---- kill switch: REAL action + confirm ---- */
    view.querySelector("#rk-halt").addEventListener("click", () => {
      App.confirmDialog({
        title: "Engage kill switch?",
        bodyHTML: `
          <div class="note danger"><span>⚠</span><span>This sends
            <span class="mono">POST /api/kill-switch {action:"halt"}</span> to the gateway.
            The engine will <b>reject every new order</b> until resumed.</span></div>
          <label class="check"><input type="checkbox" id="ck-cancel" checked>
            Cancel all pending orders too</label>
          <div class="small faint">A confirmation is required — the switch never fires
            from a single click.</div>`,
        confirmLabel: "Halt trading",
        async onConfirm(veil, close) {
          const cancel = veil.querySelector("#ck-cancel").checked;
          const r = await App.api("/api/kill-switch", {
            method: "POST", body: { action: "halt", cancel_orders: cancel },
          });
          if (!r.ok) throw new Error(r.error || "halt failed");
          const n = r.cancel_all ? (r.cancel_all.cancelled || 0) : 0;
          App.toast("Kill switch ENGAGED",
            `engine halted${cancel ? ` · ${n} order(s) cancelled` : ""}`, "err", 6000);
          close();
          refresh();
        },
      });
    });

    view.querySelector("#rk-resume").addEventListener("click", () => {
      App.confirmDialog({
        title: "Resume trading?",
        bodyHTML: `<div class="note warn"><span>▶</span><span>Sends
          <span class="mono">POST /api/kill-switch {action:"resume"}</span>.
          The gateway will accept orders again. LLM agents stay paused until
          START.</span></div>`,
        confirmLabel: "Resume",
        danger: false,
        async onConfirm(veil, close) {
          const r = await App.api("/api/kill-switch", {
            method: "POST", body: { action: "resume" } });
          if (!r.ok) throw new Error(r.error || "resume failed");
          App.toast("Trading resumed", "gateway accepting orders", "ok");
          close(); refresh();
        },
      });
    });

    async function refresh() {
      // engine state
      try {
        const h = await App.api("/api/health");
        const gw = h.gateway || {};
        const halted = !!(gw.detail && gw.detail.halted);
        const ok = !!gw.ok;
        view.querySelector("#rk-checked").textContent =
          "checked " + F.ago(h.checked_at);

        view.querySelector("#rk-engine").innerHTML = `
          <div class="row-between mb12">
            <span class="row"><span class="dot ${ok && !halted ? "dot-ok" : "dot-err"}"></span>
              <b>Gateway ${ok ? "reachable" : "unreachable"}</b></span>
            <span class="badge ${halted ? "badge-err" : "badge-ok"}">
              ${halted ? "HALTED" : "ACCEPTING ORDERS"}</span>
          </div>
          <div class="kv mb8"><span class="k">URL</span><span class="v">${gw.url}</span></div>
          <div class="kv mb8"><span class="k">Sim day</span>
            <span class="v">${(gw.detail && gw.detail.day) ?? "—"}</span></div>
          <div class="kv"><span class="k">Kill switch</span>
            <span class="v ${halted ? "neg" : "pos"}">${halted ? "ENGAGED" : "clear"}</span></div>
          ${halted ? `<div class="note danger mt12"><span>⛔</span><span>Orders are being
            rejected by the engine right now.</span></div>` : ""}`;

        view.querySelector("#rk-halt").style.display = halted ? "none" : "";
        view.querySelector("#rk-resume").style.display = halted ? "" : "none";

        view.querySelector("#rk-stats").innerHTML = [
          ["Engine", ok ? "UP" : "DOWN", gw.url || ""],
          ["Kill switch", halted ? "ENGAGED" : "CLEAR",
            halted ? "all orders rejected" : "orders accepted"],
          ["Decision DB", h.decision_db && h.decision_db.ok
            ? F.int(h.decision_db.rows) + " rows" : "missing", "decisions table"],
          ["Result files", h.results
            ? Object.values(h.results).filter(Boolean).length + "/3" : "—",
            "shared_results · equity · prices"],
        ].map(([l, v, sub]) => `<div class="stat">
          <div class="stat-label">${l}</div>
          <div class="stat-value" style="font-size:17px
            ${v === "DOWN" || v === "ENGAGED" ? "neg" : v === "UP" || v === "CLEAR" ? "pos" : ""}">${v}</div>
          <div class="stat-sub">${sub}</div></div>`).join("");
      } catch (e) {
        view.querySelector("#rk-engine").innerHTML =
          App.stateBlock("⚠", "Cannot read engine state", e.message);
      }

      // risk rules (real config)
      try {
        const s = await App.getSettings();
        const r = s.risk_rules || {};
        const entries = Object.entries(r);
        view.querySelector("#rk-rules").innerHTML = entries.length ? entries.map(([k, v]) => `
          <div class="row-between mb8"><span class="small muted mono">${k}</span>
          <span class="num small"><b>${typeof v === "object" ? JSON.stringify(v) : v}</b></span></div>`).join("")
          + `<div class="note mt8"><span>ℹ</span><span>Live from
            <span class="mono">llm_side/risk.py · RiskRules</span> — identical rules for
            every agent.</span></div>`
          : `<div class="tbl-empty">RiskRules unavailable.</div>`;
      } catch (e) {
        view.querySelector("#rk-rules").innerHTML =
          `<div class="tbl-empty">${e.message}</div>`;
      }

      // drawdown monitor
      try {
        const eq = await App.api("/api/equity");
        const s = await App.getSettings();
        const start = (s.benchmark && s.benchmark.starting_cash_usd) || 100000;
        const byBot = {};
        (eq.equity || []).forEach(r => (byBot[r.bot] = byBot[r.bot] || []).push(+r.equity));
        const rows = Object.entries(byBot).map(([bot, pts]) => {
          let peak = -Infinity, dd = 0;
          pts.forEach(p => { peak = Math.max(peak, p); if (peak > 0) dd = Math.max(dd, (peak - p) / peak); });
          return { bot, dd: dd * 100 };
        }).sort((a, b) => b.dd - a.dd).slice(0, 6);
        view.querySelector("#rk-dd").innerHTML = rows.length ? rows.map(x => `
          <div class="row-between mb8">
            <span class="small">${x.bot}</span>
            <span class="row" style="gap:8px">
              <span class="num small ${x.dd >= 10 ? "neg" : x.dd >= 5 ? "warn-text" : "pos"}">
                ${F.num(x.dd, 2)}%</span>
              <span class="badge ${x.dd >= 10 ? "badge-err" : x.dd >= 5 ? "badge-warn" : "badge-ok"}">
                ${x.dd >= 10 ? "BREACH" : x.dd >= 5 ? "WATCH" : "OK"}</span>
            </span></div>`).join("")
          : `<div class="tbl-empty">No equity data to monitor.</div>
             <div class="hint">Thresholds: watch ≥5%, breach ≥10% vs peak.</div>`;
      } catch (e) {
        view.querySelector("#rk-dd").innerHTML = `<div class="tbl-empty">${e.message}</div>`;
      }
    }

    refresh();
    App.poll(refresh, 5000);
  },
});
