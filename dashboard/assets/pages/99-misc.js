App.page({
  id: "notfound", path: "404", title: "Page not found", crumb: "Unknown route", parent: "overview",
  mount(ctx) {
    ctx.el.append(U.panel(null, { body: U.empty("search", "Page not found", "That address does not exist in this dashboard.", h("a", { class: "btn btn-primary", href: "#/overview" }, "Go to Overview")) }));
  },
});
