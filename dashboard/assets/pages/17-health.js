App.page({
  id: "health", path: "health", title: "System Health", group: "Monitor", icon: "pulse", nav: true,
  mount(ctx) {
    const el = ctx.el, cards = h("div", { class: "grid cols-4" }), apiHost = h("div"), procHost = h("div"), resHost = h("div");
    el.append(U.pageHead("System Health", "Is each part of the stack up, and how fast does it answer?"), cards,
      h("div", { class: "grid split-7-5 mt" }, U.panel("Dashboard API endpoints", { icon: "activity", sub: "measured in your browser", body: apiHost, flush: true }), h("div", { class: "stack" }, U.panel("Recorded results", { icon: "file", body: resHost }), U.panel("Processes", { icon: "cpu", body: procHost }))));
    ctx.watch(["health", "market", "summary", "equity", "decisions", "models", "sim", "alerts", "settings", "state"], (R) => {
      const hd = R.health || {}, gw = hd.gateway || {}, db = hd.decision_db || {}, sim = hd.sim || {};
      const card = (t, ok, v, sub) => U.kpi({ label: t, value: v, cls: ok === true ? "up" : ok === false ? "down" : "", sub, bad: ok === false, chip: h("span", { class: "dot " + (ok === true ? "ok" : ok === false ? "bad" : "warn") }) });
      setKids(cards, card("Dashboard", !!(hd.dashboard && hd.dashboard.ok), hd.dashboard ? "Online" : "Unknown", "port " + ((hd.dashboard || {}).port ?? "—") + " · " + F.ms(Store.get("health").ms)), card("Engine gateway", !!gw.ok, gw.ok ? "Online" : "Offline", gw.url || ""), card("Decision database", !!db.ok, db.ok ? F.int(db.rows) + " rows" : "Missing", db.path ? "SQLite" : ""), card("Auto-runner", sim.running ? true : null, sim.running ? "Running" : "Paused", "step " + (sim.step_seconds ?? "—") + " s"));
      const names = ["summary", "equity", "market", "state", "fills", "decisions", "models", "sim", "settings", "health", "alerts"];
      apiHost.replaceChildren(U.table({ rows: names.map((n) => { const s = Store.get(n); return { n, path: "/api/" + n, st: s.status, ms: s.ms, at: s.at, err: s.err, subs: s.subs.size }; }), sortable: false, compact: true, cols: [{ k: "path", label: "Endpoint", cls: "mono" }, { k: "st", label: "Status", render: (r) => !r.at ? h("span", { class: "faint" }, "not polled yet") : U.chip(r.st === 200 ? "200 OK" : r.err || String(r.st), r.st === 200 ? "ok" : "bad") }, { k: "ms", label: "Latency", num: true, render: (r) => r.ms == null ? "—" : F.ms(r.ms) }, { k: "at", label: "Last check", render: (r) => r.at ? F.ago(r.at / 1000) : "—" }] }).el);
      const rs = hd.results || {};
      resHost.replaceChildren(Object.keys(rs).length ? U.kv(Object.keys(rs).map((k) => [k, rs[k] ? "present" : "missing", rs[k] ? "up" : "warn"])) : U.empty("file", "No info"));
      procHost.replaceChildren((hd.processes || []).length ? h("div", { class: "stack" }, hd.processes.map((p) => h("code", { class: "code", style: { display: "block", overflowWrap: "anywhere", fontSize: "11.5px" } }, p))) : h("p", { class: "muted small" }, "No related processes visible from this host (they may run in other containers)."));
    });
  },
});
