/* 15 — Alerts (computed from real data; read/unread stored locally) */
App.page("15-alerts", {
  title: "Alerts",
  kicker: "live conditions",
  async render(view) {
    const READ_KEY = "crimson.alertsRead";
    const readSet = () => { try { return new Set(JSON.parse(localStorage.getItem(READ_KEY)) || []); }
                            catch { return new Set(); } };
    const markRead = ids => localStorage.setItem(READ_KEY, JSON.stringify([...ids]));

    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Alerts</div>
          <div class="ph-desc">Conditions evaluated against live endpoints on every refresh:
            engine reachability, kill-switch state, registry health, decision failure rate,
            drawdown and data presence. Each alert carries a stable id — read/unread is stored
            <b>locally in this browser</b>.</div>
        </div>
        <div class="ph-actions">
          <button class="btn btn-sm" id="al-read-all">Mark all read</button>
          <button class="btn btn-sm btn-primary" id="al-refresh">↻ Refresh</button>
        </div>
      </div>

      <div class="grid-4 mb16" id="al-stats"></div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">Current conditions</span>
          <div class="panel-actions row">
            <div class="seg" id="al-filter">
              <button data-f="all" class="on">All</button>
              <button data-f="unread">Unread</button>
              <button data-f="critical">Critical</button>
            </div>
          </div>
        </div>
        <div class="panel-body flush" id="al-list">${App.skeletonRows(4)}</div>
        <div class="panel-body small faint" id="al-foot">—</div>
      </div>`;

    const F = App.fmt;
    let filter = "all";
    let lastAlerts = [];

    view.querySelectorAll("#al-filter button").forEach(b =>
      b.addEventListener("click", () => {
        view.querySelectorAll("#al-filter button").forEach(x => x.classList.remove("on"));
        b.classList.add("on");
        filter = b.dataset.f;
        renderList();
      }));
    view.querySelector("#al-refresh").addEventListener("click", refresh);
    view.querySelector("#al-read-all").addEventListener("click", () => {
      const set = readSet();
      lastAlerts.forEach(a => set.add(a.id));
      markRead(set);
      renderList();
      App.toast("All read", lastAlerts.length + " alert(s) marked read", "ok");
    });

    function renderList() {
      const read = readSet();
      let list = lastAlerts.slice();
      if (filter === "unread") list = list.filter(a => !read.has(a.id));
      if (filter === "critical") list = list.filter(a => a.level === "critical");

      const box = view.querySelector("#al-list");
      if (!lastAlerts.length) {
        box.innerHTML = `<div class="state">
          <div class="state-icon">✓</div>
          <div class="state-title">No alerts</div>
          <div class="state-detail">Engine reachable, registry consistent, no drawdown
            breach, data files present.</div></div>`;
        return;
      }
      if (!list.length) {
        box.innerHTML = `<div class="state">
          <div class="state-icon">◌</div>
          <div class="state-title">Nothing in this filter</div>
          <div class="state-detail">${lastAlerts.length} alert(s) exist in other filters.</div></div>`;
        return;
      }
      box.innerHTML = list.map(a => {
        const isRead = read.has(a.id);
        return `<div class="list-row" style="align-items:flex-start;opacity:${isRead ? 0.55 : 1}">
          <span class="dot ${a.level === "critical" ? "dot-err pulse" :
              a.level === "warning" ? "dot-warn" : "dot-off"}" style="margin-top:5px"></span>
          <div class="grow">
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <b>${a.title}</b>
              <span class="badge ${a.level === "critical" ? "badge-err" :
                  a.level === "warning" ? "badge-warn" : "badge-neutral"}">${a.level}</span>
              <span class="badge badge-neutral">${a.source}</span>
              ${isRead ? '<span class="badge badge-sim">READ</span>' : ""}
            </div>
            <div class="small muted" style="margin-top:3px;white-space:normal">${a.detail}</div>
            <span class="tiny faint mono">${a.id}</span>
          </div>
          <button class="btn btn-sm btn-ghost" data-read="${a.id}">
            ${isRead ? "unread" : "read"}</button>
        </div>`;
      }).join("");
      box.querySelectorAll("[data-read]").forEach(b =>
        b.addEventListener("click", () => {
          const set = readSet();
          const id = b.dataset.read;
          set.has(id) ? set.delete(id) : set.add(id);
          markRead(set);
          renderList();
        }));
    }

    async function refresh() {
      let a;
      try { a = await App.api("/api/alerts"); }
      catch (e) {
        view.querySelector("#al-list").innerHTML =
          App.stateBlock("⚠", "Alert service unavailable", e.message);
        return;
      }
      lastAlerts = a.alerts || [];
      const read = readSet();
      const unread = lastAlerts.filter(x => !read.has(x.id)).length;
      const crit = lastAlerts.filter(x => x.level === "critical").length;
      const warn = lastAlerts.filter(x => x.level === "warning").length;

      view.querySelector("#al-stats").innerHTML = [
        ["Total", String(lastAlerts.length), "active conditions"],
        ["Unread", String(unread), unread ? "needs review" : "all seen"],
        ["Critical", String(crit), crit ? "act now" : "none"],
        ["Warnings", String(warn), "degraded but running"],
      ].map(([l, v, sub]) => `<div class="stat">
        <div class="stat-label">${l}</div>
        <div class="stat-value ${l === "Critical" && crit ? "neg" : ""}">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      view.querySelector("#al-foot").textContent =
        `Evaluated ${F.ago(a.checked_at)} · sources: gateway health, registry, ` +
        `decisions.db, equity curves, data/results presence.`;
      renderList();
    }

    refresh();
    App.poll(refresh, 12000);
  },
});
