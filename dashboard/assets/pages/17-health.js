App.page({
  id: "health", path: "health", title: "System Health", group: "Monitor", icon: "pulse", nav: true,
  mount(ctx) {
    const el = ctx.el, cards = h("div", { class: "grid cols-4" }), apiHost = h("div"), procHost = h("div"), resHost = h("div"),
      upHost = h("div"), upNote = h("span", { class: "tiny faint" });
    el.append(U.pageHead("System Health", "Is each part of the stack up, and how fast does it answer?", [U.fresh(["health", "summary", "equity"])]), cards,
      h("div", { class: "mt" }, U.panel("Uptime", { icon: "pulse", tools: upNote, sub: "per service · this dashboard's own checks", body: upHost, flush: true })),
      h("div", { class: "grid split-7-5 mt" }, U.panel("Dashboard API endpoints", { icon: "activity", sub: "measured in your browser", body: apiHost, flush: true }), h("div", { class: "stack" }, U.panel("Recorded results", { icon: "file", body: resHost }), U.panel("Processes", { icon: "cpu", body: procHost }))));
    ctx.watch(["health", "market", "summary", "equity", "decisions", "models", "sim", "alerts", "settings", "state"], (R) => {
      const hd = R.health || {}, gw = hd.gateway || {}, db = hd.decision_db || {}, sim = hd.sim || {};
      const card = (t, ok, v, sub) => U.kpi({ label: t, value: v, cls: ok === true ? "up" : ok === false ? "down" : "", sub, bad: ok === false, chip: h("span", { class: "dot " + (ok === true ? "ok" : ok === false ? "bad" : "warn") }) });
      setKids(cards, card("Dashboard", !!(hd.dashboard && hd.dashboard.ok), hd.dashboard ? "Online" : "Unknown", "port " + ((hd.dashboard || {}).port ?? "—") + " · " + F.ms(Store.get("health").ms)), card("Engine gateway", !!gw.ok, gw.ok ? "Online" : "Offline", gw.url || ""), card("Decision database", !!db.ok, db.ok ? F.int(db.rows) + " rows" : "Missing", db.path ? "SQLite" : ""), card("Auto-runner", sim.running ? true : null, sim.running ? "Running" : "Paused", "step " + (sim.step_seconds ?? "—") + " s"));
      const names = ["summary", "equity", "market", "state", "fills", "decisions", "models", "sim", "settings", "health", "alerts"];
      apiHost.replaceChildren(U.table({ rows: names.map((n) => { const s = Store.get(n); return { n, path: "/api/" + n, st: s.status, ms: s.ms, at: s.at, err: s.err, subs: s.subs.size }; }), sortable: false, compact: true, cols: [{ k: "path", label: "Endpoint", cls: "mono" }, { k: "st", label: "Status", render: (r) => !r.at ? h("span", { class: "faint" }, "not polled yet") : U.chip(r.st === 200 ? "200 OK" : r.err || String(r.st), r.st === 200 ? "ok" : "bad") }, { k: "ms", label: "Latency", num: true, render: (r) => r.ms == null ? "—" : F.ms(r.ms) }, { k: "at", label: "Last check", render: (r) => r.at ? F.ago(r.at / 1000) : "—" }] }).el);
      /* ---- uptime: per-service tick strips from THIS TAB's own health
         samples (App.uptime rings, session-scoped — labelled as such) ---- */
      const up = App.uptime || {};
      const defs = [
        { k: "dash", label: "Dashboard API", note: "the server answering this page", url: null },
        { k: "gw", label: "Engine gateway", note: (hd.gateway && hd.gateway.url) || "", url: null },
        { k: "db", label: "Decision database", note: "decisions.db", url: "#/decisions" },
        { k: "runner", label: "Auto-runner", note: "advance loop (ok = running or paused-by-design)", url: "#/simulator" },
        { k: "res", label: "Recorded results", note: "result files on disk", url: "#/reports" },
      ];
      const rowsUp = defs.map((d) => {
        const arr = up[d.k] || [];
        const n = arr.length, okN = arr.filter((x) => x.ok).length;
        const frac = n ? okN / n : null;
        const state = frac == null ? "" : frac >= 0.9995 ? "good" : frac >= 0.99 ? "warn" : "bad";
        return { d, frac, state, n, arr };
      });
      const anySamples = rowsUp.some((r) => r.n);
      const t0 = (up.at && up.at[0] && up.at[0].t) || null;
      const tN = (up.at && up.at.length && up.at[up.at.length - 1].t) || null;
      upNote.textContent = anySamples ? `session-scoped: this tab's checks${t0 && tN ? " · last " + Math.max(1, Math.round((tN - t0) / 1000)) + "s" : ""}` : "";
      upHost.replaceChildren(anySamples ? h("div", { class: "list", style: { margin: 0 } }, rowsUp.map(({ d, frac, state, n, arr }) => {
        const recent = arr.slice(-40);
        return h("div", { class: "item" },
          h("span", { class: "dot " + state, style: { marginTop: "6px" } }),
          h("div", { style: { flex: 1, minWidth: 0 } }, h("b", null, d.label), h("div", { class: "tiny faint" }, d.note)),
          h("div", { class: "row", style: { flex: "none", gap: "10px" } },
            d.url ? h("a", { class: "btn btn-sm", href: d.url }, "Open") : null,
            h("span", { class: "tickstrip", title: frac == null ? "not sampled yet" : (frac * 100).toFixed(1) + "% up over " + n + " checks in this tab" },
              ...recent.map((x) => h("i", { class: "tick " + (x.ok ? "good" : "bad") }))),
            h("span", { class: "mono small " + (state === "bad" ? "down" : state === "warn" ? "warn" : state === "good" ? "up" : "faint") }, frac == null ? "—" : (frac * 100).toFixed(frac >= 0.9995 ? 2 : 1) + "%")));
      })) : U.empty("pulse", "No uptime samples yet", "This tab samples every service on each health poll (5 s). The strip fills in as checks accumulate — nothing is pre-filled."));
      const rs = hd.results || {};
      const recAt = (R.summary || {}).recorded_at || (R.equity || {}).recorded_at;
      const eqRaw = (R.equity || {}).equity;
      const eqRows = Array.isArray(eqRaw) ? eqRaw.length : (eqRaw && eqRaw.rows ? eqRaw.rows.length : null);
      resHost.replaceChildren(Object.keys(rs).length ? h("div", { class: "stack" },
        U.kv(Object.keys(rs).map((k) => [k, rs[k] ? "present" : "missing", rs[k] ? "up" : "warn"]).concat([
          ["Recorded at", recAt ? F.isoDT(recAt) + " (" + F.ago(Date.parse(recAt) / 1000) + ")" : "—", recAt ? "up" : ""],
          ["Equity rows", eqRows != null ? F.int(eqRows) : "—", ""]]))) : U.empty("file", "No info"));
      procHost.replaceChildren((hd.processes || []).length ? h("div", { class: "stack" }, hd.processes.map((p) => h("div", { class: "row", style: { gap: "8px", alignItems: "flex-start" } },
        h("code", { class: "code", style: { display: "block", overflowWrap: "anywhere", fontSize: "11.5px", flex: 1, minWidth: 0 } }, p),
        h("button", { class: "btn btn-sm", type: "button", title: "Copy this process line (pid + start time)", onclick: async () => { try { await navigator.clipboard.writeText(String(p)); Toast.show("Copied", "ok", 1500); } catch { Toast.show("Clipboard unavailable", "warn"); } } }, "Copy")))) : h("p", { class: "muted small" }, "No related processes visible from this host (they may run in other containers)."));
    });
  },
});
