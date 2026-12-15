App.page({
  id: "alerts", path: "alerts", title: "Alerts", group: "Monitor", icon: "bell", nav: true,
  mount(ctx) {
    const el = ctx.el, host = h("div"), sub = h("span", { class: "muted small" });
    let lvl = "all", R_ = null;
    const seg = U.seg([{ v: "all", l: "All" }, { v: "unread", l: "Unread" }, { v: "critical", l: "Critical" }, { v: "warning", l: "Warning" }, { v: "info", l: "Info" }], "all", (v) => { lvl = v; paint(); });
    const markAll = h("button", { class: "btn btn-sm", type: "button", id: "alerts-markall", onclick: () => { const ids = (((R_ || {}).alerts || {}).alerts || []).map((a) => a.id); LS.set("alerts.read", Array.from(new Set([...LS.get("alerts.read", []), ...ids]))); Store.refresh("alerts"); paint(); } }, icon("check"), "Mark all read");
    el.append(U.pageHead("Alerts", "Problems and notices derived from live engine state, the model registry and recorded results.", [markAll]), U.panel("Active alerts", { icon: "bell", tools: [sub, seg], body: host, flush: true }));
    function paint() {
      if (!R_) return;
      const all = (R_.alerts || {}).alerts || [], read = App.readSet();
      const rows = all.filter((a) => lvl === "all" || (lvl === "unread" ? !read.has(a.id) : a.level === lvl));
      const unread = all.filter((a) => !read.has(a.id)).length;
      sub.textContent = `${unread} unread · checked ${F.ago(Date.parse((R_.alerts || {}).checked_at) / 1000)}`;
      markAll.disabled = !unread;
      host.replaceChildren(rows.length ? h("div", { class: "list" }, rows.map((a) => h("div", { class: "item", style: { alignItems: "flex-start", opacity: read.has(a.id) ? .62 : 1 } }, h("span", { class: "dot " + (a.level === "critical" ? "bad" : a.level === "warning" ? "warn" : ""), style: { marginTop: "6px" } }), h("div", { style: { minWidth: 0, flex: 1 } }, h("div", { class: "row" }, h("b", null, a.title), U.chip(a.level, a.level === "critical" ? "bad" : a.level === "warning" ? "warn" : ""), h("span", { class: "tiny faint" }, a.source)), h("div", { class: "small muted", style: { marginTop: "3px", overflowWrap: "anywhere" } }, a.detail)), read.has(a.id) ? h("span", { class: "tiny faint" }, "read") : h("button", { class: "btn btn-sm", type: "button", onclick: () => { LS.set("alerts.read", [...LS.get("alerts.read", []), a.id]); Store.refresh("alerts"); paint(); } }, "Mark read")))) : U.empty("check", "No alerts", lvl === "all" ? "Everything looks healthy." : "Nothing matches this filter."));
    }
    ctx.watch(["alerts"], (R) => { R_ = R; paint(); });
  },
});
