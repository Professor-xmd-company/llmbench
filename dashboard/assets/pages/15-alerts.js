App.page({
  id: "alerts", path: "alerts", title: "Alerts", group: "Monitor", icon: "bell", nav: true,
  mount(ctx) {
    const el = ctx.el, host = h("div"), sub = h("span", { class: "muted small" });
    let lvl = "all", R_ = null;
    const seg = U.seg([{ v: "all", l: "All" }, { v: "unread", l: "Open" }, { v: "read", l: "Acknowledged" }, { v: "critical", l: "Critical" }, { v: "warning", l: "Warning" }, { v: "info", l: "Info" }], "all", (v) => { lvl = v; paint(); });
    const markAll = h("button", { class: "btn btn-sm", type: "button", id: "alerts-markall", onclick: async () => { const ids = (((R_ || {}).alerts || {}).alerts || []).map((a) => a.id).filter((id) => !App.readSet().has(id)); if (!ids.length) return; const okc = await confirmDialog({ title: "Mark all alerts read?", body: "This acknowledges all " + ids.length + " open alerts in this browser. The underlying engine conditions are not cleared.", ok: "Mark all read" }); if (!okc) return; LS.set("alerts.read", Array.from(new Set([...LS.get("alerts.read", []), ...ids]))); Store.refresh("alerts"); paint(); } }, icon("check"), "Mark all read");
    el.append(U.pageHead("Alerts", "Problems and notices derived from live engine state, the model registry and recorded results.", [markAll, U.fresh(["alerts", "state", "health"])]), U.panel("Active alerts", { icon: "bell", tools: [sub, seg], body: host, flush: true }));
    function paint() {
      if (!R_) return;
      const all = (R_.alerts || {}).alerts || [], read = App.readSet();
      const rows = all.filter((a) => lvl === "all" || (lvl === "unread" ? !read.has(a.id) : lvl === "read" ? read.has(a.id) : a.level === lvl));
      const unread = all.filter((a) => !read.has(a.id)).length;
      sub.textContent = `${unread} open · ${all.length - unread} acknowledged · checked ${F.ago(Date.parse((R_.alerts || {}).checked_at) / 1000)}`;
      markAll.disabled = !unread;
      /* severity order first (critical → warning → info), then source groups */
      const SEV = { critical: 0, warning: 1, info: 2 };
      const sorted = rows.slice().sort((a, b) => (SEV[a.level] ?? 3) - (SEV[b.level] ?? 3));
      const SRC_ORDER = ["gateway", "state", "decisions", "registry", "results", "market", "models"];
      const srcLabel = (k) => ({ gateway: "Engine & gateway", state: "Engine state", decisions: "Decision engine", registry: "Model registry", results: "Recorded results", market: "Market & simulator", models: "Models" }[k] || k);
      const srcKey = (a) => String(a.source || "other").toLowerCase();
      const keys = [...new Set(sorted.map(srcKey))].sort((a, b) => {
        const ia = SRC_ORDER.indexOf(a), ib = SRC_ORDER.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      const rowFor = (a) => h("div", { class: "item", style: { alignItems: "flex-start", opacity: read.has(a.id) ? .62 : 1 } },
        h("span", { class: "dot " + (a.level === "critical" ? "bad" : a.level === "warning" ? "warn" : ""), style: { marginTop: "6px" } }),
        h("div", { style: { minWidth: 0, flex: 1 } },
          h("div", { class: "row" }, h("b", null, a.title), U.chip(a.level, a.level === "critical" ? "bad" : a.level === "warning" ? "warn" : ""), h("span", { class: "tiny faint" }, a.source), a.occurrences > 1 ? h("span", { class: "tiny faint" }, "×" + a.occurrences) : null),
          h("div", { class: "small muted", style: { marginTop: "3px", overflowWrap: "anywhere" } }, a.detail),
          a.related_page ? h("a", { class: "pill-link crim", href: "#" + a.related_page, style: { marginTop: "6px", display: "inline-flex" } }, "Open " + a.related_page + " →") : null),
        read.has(a.id) ? h("span", { class: "tiny faint" }, "acknowledged") : h("button", { class: "btn btn-sm", type: "button", onclick: async () => { const okc = await confirmDialog({ title: "Acknowledge this alert?", body: "It moves to the Acknowledged tab in this browser. The underlying condition stays until the engine clears it.", ok: "Acknowledge" }); if (!okc) return; LS.set("alerts.read", [...LS.get("alerts.read", []), a.id]); Store.refresh("alerts"); paint(); } }, "Acknowledge"));
      host.replaceChildren(sorted.length ? h("div", { class: "list" },
        keys.length > 1 ? keys.map((k) => {
          const group = sorted.filter((a) => srcKey(a) === k);
          if (!group.length) return null;
          return h("div", null,
            h("div", { class: "group-head", style: { cursor: "default" } }, h("b", null, srcLabel(k)), h("span", { class: "cnt" }, group.length)),
            group.map(rowFor));
        }).filter(Boolean)
          : sorted.map(rowFor))
        : U.empty("check", "No alerts", lvl === "all" ? "Everything looks healthy." : "Nothing matches this filter."));
    }
    ctx.watch(["alerts"], (R) => { R_ = R; paint(); });
  },
});
