/* 01 — Overview */
App.page("01-overview", {
  title: "Overview",
  kicker: "benchmark command",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Benchmark Overview</div>
          <div class="ph-desc">One glance at the engine, the recorded benchmark and the LLM agents.
            This terminal is <b>paper trading only</b> — every number below comes from a real
            endpoint, never from placeholders.</div>
        </div>
        <div class="ph-actions">
          <button class="btn" id="ov-refresh">↻ Refresh</button>
        </div>
      </div>

      <div class="grid-4 mb16" id="ov-stats"></div>

      <div class="split-2-1">
        <div class="col">
          <div class="panel">
            <div class="panel-head">
              <span class="panel-title">Engine session</span>
              <span class="badge badge-neutral" id="ov-src">ENGINE</span>
              <div class="panel-actions small faint" id="ov-session-sub">—</div>
            </div>
            <div class="panel-body" id="ov-session">${App.skeletonRows(4)}</div>
          </div>

          <div class="panel">
            <div class="panel-head">
              <span class="panel-title">Recorded leaderboard — top 5</span>
              <span class="badge badge-neutral">RECORDED</span>
              <div class="panel-actions">
                <button class="btn btn-sm" id="ov-full-lb">Full leaderboard</button>
              </div>
            </div>
            <div class="panel-body flush"><div class="table-wrap">
              <table class="tbl" id="ov-lb"><thead><tr>
                <th>#</th><th>Bot</th><th class="num">Fills</th>
                <th class="num">Equity</th><th class="num">Return</th>
              </tr></thead><tbody>${App.emptyTable(5, "Loading recorded results…")}</tbody></table>
            </div></div>
          </div>
        </div>

        <div class="col">
          <div class="panel">
            <div class="panel-head"><span class="panel-title">Open alerts</span>
              <div class="panel-actions"><button class="btn btn-sm btn-ghost" id="ov-all-alerts">All →</button></div>
            </div>
            <div class="panel-body flush" id="ov-alerts">${App.skeletonRows(3)}</div>
          </div>

          <div class="panel">
            <div class="panel-head"><span class="panel-title">Quick actions</span></div>
            <div class="panel-body col">
              <button class="btn btn-block" data-go="02-terminal">⌁ Open Trade Terminal</button>
              <button class="btn btn-block" data-go="09-risk">⚠ Risk &amp; Kill Switch</button>
              <button class="btn btn-block" data-go="11-leaderboard">🥇 Leaderboard</button>
              <button class="btn btn-block" data-go="12-decision-log">☰ Decision Log</button>
              <div class="note mt8"><span>ℹ</span><span>Benchmark is <b>paused</b> until you explicitly
                press START — no LLM orders are sent before that.</span></div>
            </div>
          </div>
        </div>
      </div>`;

    view.querySelectorAll("[data-go]").forEach(b =>
      b.addEventListener("click", () => location.hash = "#/" + b.dataset.go));
    view.querySelector("#ov-full-lb").addEventListener("click", () =>
      location.hash = "#/11-leaderboard");
    view.querySelector("#ov-all-alerts").addEventListener("click", () =>
      location.hash = "#/15-alerts");
    view.querySelector("#ov-refresh").addEventListener("click", () => refresh());

    const F = App.fmt;

    function statCard(id) { return `<div class="stat"><div class="stat-label"></div>
      <div class="stat-value">—</div><div class="stat-sub"></div></div>`; }

    async function refresh() {
      // --- stats row
      const cards = [
        ["Engine", "", "gateway"],
        ["Sim clock", "", "session"],
        ["Active agents", "", "registry"],
        ["Decisions logged", "", "db"],
      ];
      const wrap = view.querySelector("#ov-stats");
      if (!wrap.dataset.built) {
        wrap.innerHTML = cards.map(([l, , k]) =>
          `<div class="stat" data-k="${k}"><div class="stat-label">${l}</div>
           <div class="stat-value">…</div><div class="stat-sub">—</div></div>`).join("");
        wrap.dataset.built = "1";
      }

      // engine + session
      try {
        const m = await App.api("/api/market");
        const h = m.health || {};
        const s = m.session || {};
        const eng = wrap.querySelector('[data-k="gateway"] .stat-value');
        const engSub = wrap.querySelector('[data-k="gateway"] .stat-sub');
        eng.textContent = m.connected ? "ONLINE" : "OFFLINE";
        eng.className = "stat-value " + (m.connected ? "pos" : "neg");
        engSub.textContent = m.connected
          ? (h.detail && h.detail.halted ? "halted — kill switch engaged" : "paper engine accepting orders")
          : (m.error || "no connection");
        const clk = wrap.querySelector('[data-k="session"] .stat-value');
        clk.textContent = (m.connected && s.day_date)
          ? F.date8(m.time_ns) + " " + F.time(m.time_ns) : "—";
        wrap.querySelector('[data-k="session"] .stat-sub').textContent =
          !m.connected ? "engine offline — no session"
          : s.is_open ? `market OPEN · day ${(s.day_index ?? 0) + 1}/${s.days_total ?? "?"}`
          : `market CLOSED · day ${(s.day_index ?? 0) + 1}/${s.days_total ?? "?"}`;
        view.querySelector("#ov-session-sub").textContent =
          (m.connected ? "ABM · " + ((m.market || {}).symbol || "—") : "disconnected");

        view.querySelector("#ov-session").innerHTML = `
          <div class="grid-3">
            <div class="kv"><span class="k">Symbol</span><span class="v">${(m.market || {}).symbol || "—"}</span></div>
            <div class="kv"><span class="k">Bid</span><span class="v ${m.connected ? "pos" : "faint"}">${m.connected && m.market && m.market.bid_cents ? F.px(m.market.bid_cents / 100) : "—"}</span></div>
            <div class="kv"><span class="k">Ask</span><span class="v ${m.connected ? "neg" : "faint"}">${m.connected && m.market && m.market.ask_cents ? F.px(m.market.ask_cents / 100) : "—"}</span></div>
            <div class="kv"><span class="k">Bars</span><span class="v">${F.int((m.bars || []).length)}</span></div>
            <div class="kv"><span class="k">Tape trades</span><span class="v">${F.int((m.tape || []).length)}</span></div>
            <div class="kv"><span class="k">Session</span><span class="v">${m.connected ? (s.is_open ? "OPEN" : "CLOSED") : "—"}</span></div>
          </div>
          <div class="note mt12"><span>ℹ</span><span>Data source: <b>ABIDES simulated market</b>
          (historical date replay, synthetic agents) — not a live exchange feed.</span></div>`;
      } catch (e) {
        wrap.querySelector('[data-k="gateway"] .stat-value').textContent = "ERROR";
        wrap.querySelector('[data-k="gateway"] .stat-value').className = "stat-value neg";
        wrap.querySelector('[data-k="gateway"] .stat-sub').textContent = e.message;
      }

      // registry
      try {
        const md = await App.api("/api/models");
        const act = (md.active || []).length;
        const el = wrap.querySelector('[data-k="registry"] .stat-value');
        el.textContent = String(act);
        el.className = "stat-value " + (act ? "pos" : "muted");
        wrap.querySelector('[data-k="registry"] .stat-sub').textContent =
          act ? act + " enabled in registry" : "0 enabled — benchmark paused";
      } catch (e) {
        wrap.querySelector('[data-k="registry"] .stat-sub').textContent = e.message;
      }

      // decisions
      try {
        const d = await App.api("/api/decisions?limit=1");
        const by = (d.summary && d.summary.by_status) || {};
        wrap.querySelector('[data-k="db"] .stat-value').textContent =
          F.int(d.summary ? d.summary.total : 0);
        const bad = (by.error || 0) + (by.invalid || 0);
        const tot = Object.values(by).reduce((a, b) => a + b, 0) || 1;
        wrap.querySelector('[data-k="db"] .stat-sub').textContent =
          `${by.ok || 0} ok · ${by.hold || 0} hold · ${bad} failed`;
      } catch (e) {
        wrap.querySelector('[data-k="db"] .stat-sub').textContent = e.message;
      }

      // leaderboard top-5
      try {
        const lb = await App.api("/api/summary");
        const rows = (lb.leaderboard || []).slice(0, 5);
        const tb = view.querySelector("#ov-lb tbody");
        if (!rows.length) {
          tb.innerHTML = App.emptyTable(5, "No recorded results yet — data/results is empty.");
        } else {
          const start = (lb.config && lb.config.starting_cash_usd) || 100000;
          tb.innerHTML = rows.map((r, i) => {
            const ret = ((+r.equity - start) / start) * 100;
            return `<tr>
              <td class="rank-${i + 1}">${i + 1}</td>
              <td><b>${r.bot}</b><span class="sub">${r.type} · ${r.mode}</span></td>
              <td class="num">${F.int(r.fills)}</td>
              <td class="num">${F.money(r.equity)}</td>
              <td class="num ${F.signClass(ret)}">${F.pct(ret)}</td>
            </tr>`;
          }).join("");
        }
      } catch (e) {
        view.querySelector("#ov-lb tbody").innerHTML =
          App.emptyTable(5, "Leaderboard unavailable: " + e.message);
      }

      // alerts
      try {
        const a = await App.api("/api/alerts");
        const list = (a.alerts || []);
        const box = view.querySelector("#ov-alerts");
        box.innerHTML = list.length ? list.slice(0, 6).map(al => `
          <div class="list-row">
            <span class="dot ${al.level === "critical" ? "dot-err" : al.level === "warning" ? "dot-warn" : "dot-off"}"></span>
            <div class="grow"><b>${al.title}</b>
              <span class="sub faint" style="display:block">${al.detail}</span></div>
            <span class="badge ${al.level === "critical" ? "badge-err" : al.level === "warning" ? "badge-warn" : "badge-neutral"}">${al.level}</span>
          </div>`).join("")
          : `<div class="state"><div class="state-icon">✓</div>
             <div class="state-title">No open alerts</div>
             <div class="state-detail">Engine, registry and results all look healthy.</div></div>`;
      } catch (e) {
        view.querySelector("#ov-alerts").innerHTML =
          `<div class="tbl-empty">Alerts unavailable: ${e.message}</div>`;
      }
    }

    refresh();
    App.poll(refresh, 5000);
  },
});
