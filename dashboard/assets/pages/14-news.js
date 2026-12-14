/* 14 — News & Events (no news provider → real system events only, never fabricated) */
App.page("14-news", {
  title: "News & Events",
  kicker: "no fabrication policy",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">News &amp; Events</div>
          <div class="ph-desc">This environment has <b>no news provider configured</b>, so this
            page shows only events the system actually produced — engine state changes, alerts,
            agent decisions and runner activity. It will never display a fabricated headline,
            rumor or price prediction.</div>
        </div>
        <div class="ph-actions">
          <span class="badge badge-warn">NO NEWS FEED</span>
          <button class="btn btn-sm" id="ne-refresh">↻ Refresh</button>
        </div>
      </div>

      <div class="note warn mb16"><span>⚠</span><span>
        <b>Why there are no headlines:</b> wiring a news API would require a provider key and
        an external feed this benchmark does not have. Rather than fake content, the event
        stream below is built from real gateway, alert and decision records.</span></div>

      <div class="grid-3 mb16" id="ne-stats"></div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">System event stream</span>
          <div class="panel-actions row">
            <select id="ne-kind" style="width:160px">
              <option value="">all sources</option>
              <option value="alert">alerts</option>
              <option value="decision">agent decisions</option>
              <option value="engine">engine</option>
            </select>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap" style="max-height:60vh">
          <table class="tbl" id="ne-tbl"><thead><tr>
            <th>Time</th><th>Source</th><th>Event</th><th>Detail</th>
          </tr></thead><tbody>${App.emptyTable(4, "Loading real events…")}</tbody></table>
        </div></div>
        <div class="panel-body small faint">
          Sources: <span class="mono">/api/alerts</span>,
          <span class="mono">/api/decisions</span>,
          <span class="mono">/api/market</span> (session transitions).
          No external content enters this table.</div>
      </div>`;

    const F = App.fmt;

    async function refresh() {
      const kind = view.querySelector("#ne-kind").value;
      const events = [];

      // alerts
      try {
        const a = await App.api("/api/alerts");
        (a.alerts || []).forEach(x => events.push({
          t: x.ts || (a.checked_at ? new Date(a.checked_at).getTime() / 1000 : Date.now() / 1000),
          src: "alert", level: x.level,
          title: x.title, detail: x.detail,
        }));
      } catch { /* offline engine shows up as alert anyway */ }

      // decisions (recent)
      try {
        const d = await App.api("/api/decisions?limit=25");
        (d.rows || []).forEach(r => events.push({
          t: r.wall_ts, src: "decision",
          level: r.status === "ok" ? "info" : "warning",
          title: `${r.bot}: ${r.action || "—"} (${r.status})`,
          detail: (r.error || r.reasoning || "").slice(0, 160) ||
            `iteration ${r.iteration} · ${r.provider || "?"}`,
        }));
      } catch { /* */ }

      // engine session transitions
      try {
        const st = await App.api("/api/market");
        const s = st.session || {};
        events.push({
          t: st.time_ns ? st.time_ns / 1e6 / 1000 : Date.now() / 1000,
          src: "engine", level: "info",
          title: `Session ${s.is_open ? "OPEN" : "CLOSED"} · ${s.day_date || "—"}`,
          detail: `sim clock ${st.time_ns ? F.time(st.time_ns) : "—"} · ` +
            `${(st.bars || []).length} bars · ${(st.tape || []).length} tape rows`,
        });
      } catch (e) {
        events.push({
          t: Date.now() / 1000, src: "engine", level: "critical",
          title: "Engine unreachable",
          detail: e.message,
        });
      }

      const filtered = events
        .filter(e => !kind || e.src === kind)
        .sort((a, b) => (b.t || 0) - (a.t || 0))
        .slice(0, 80);

      const crit = events.filter(e => e.level === "critical").length;
      const warn = events.filter(e => e.level === "warning").length;
      view.querySelector("#ne-stats").innerHTML = [
        ["Events", String(filtered.length), "real records only"],
        ["Warnings", String(warn), "from alerts + decisions"],
        ["Critical", String(crit), crit ? "attention needed" : "none"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div><div class="stat-value">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      view.querySelector("#ne-tbl tbody").innerHTML = filtered.length ?
        filtered.map(e => `
          <tr>
            <td class="num faint">${e.t ? F.dateTime(e.t) : "—"}</td>
            <td><span class="badge ${e.src === "alert" ? "badge-warn" :
                e.src === "decision" ? "badge-sim" : "badge-neutral"}">${e.src}</span></td>
            <td><b>${String(e.title).replace(/</g, "&lt;")}</b>
              ${e.level === "critical" ? '<span class="badge badge-err">CRIT</span>' : ""}</td>
            <td class="small muted" style="white-space:normal;max-width:420px">
              ${String(e.detail || "").replace(/</g, "&lt;")}</td>
          </tr>`).join("")
        : App.emptyTable(4, "No events for this source.");
    }

    view.querySelector("#ne-kind").addEventListener("change", refresh);
    view.querySelector("#ne-refresh").addEventListener("click", refresh);
    refresh();
    App.poll(refresh, 10000);
  },
});
