App.page({
  id: "settings", path: "settings", title: "Settings", group: "Monitor", icon: "gear", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), prov = h("div"), conn = h("div"), cfgB = h("div"), cfgM = h("div"), pref = h("div"), kbd = h("div");
    kbd.replaceChildren(h("div", { class: "list", style: { margin: 0 } },
      [["⌘K / Ctrl+K", "Command palette — navigate, act, jump to recent pages"], ["/", "Focus the page search box"], ["Esc", "Close drawer, modal or palette"], ["?", "Show this shortcut list"]].map(([k, d]) =>
        h("div", { class: "item" }, h("kbd", { class: "kbd", style: { minWidth: "96px" } }, k), h("span", { class: "muted small" }, d)))));
    el.append(U.pageHead("Settings", "Read-only configuration plus display preferences for this browser. Secret values are never sent to the browser."), notes,
      U.panel("Keyboard shortcuts", { icon: "info", body: kbd, flush: true }),
      h("div", { class: "grid cols-2 mt" }, U.panel("Display", { icon: "gear", body: pref }), U.panel("Connection", { icon: "pulse", body: conn })),
      h("div", { class: "grid cols-2 mt" }, U.panel("API providers", { icon: "key", sub: "presence only", body: prov }), U.panel("Benchmark config", { icon: "cpu", sub: "config/benchmark.yaml", body: cfgB })),
      h("div", { class: "mt" }, U.panel("Market config", { icon: "bars", sub: "config/market.yaml", body: cfgM })));
    const P = LS.get("prefs", {});
    const save = (k, v) => { P[k] = v; LS.set("prefs", P); App.applyPrefs(P); };
    const row = (label, ctl, hint) => h("div", { class: "item", style: { padding: "10px 0", alignItems: "flex-start" } }, h("div", { style: { flex: 1, minWidth: 0 } }, h("b", null, label), hint ? h("div", { class: "tiny faint" }, hint) : null), ctl);
    pref.append(
      row("Density", U.seg([{ v: "comfortable", l: "Comfortable" }, { v: "compact", l: "Compact" }], P.density || "comfortable", (v) => save("density", v))),
      row("Animated background", U.sw(P.bg !== "off", (v) => save("bg", v ? "on" : "off"), { label: "Animated background" }), "The crimson halftone wave behind the panels."),
      row("Motion", U.sw(P.motion !== "off", (v) => save("motion", v ? "on" : "off"), { label: "Motion" }), "Turn off pulses and transitions."),
      row("Saved data", h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: async () => { if (await confirmDialog({ title: "Clear saved browser data?", danger: true, ok: "Clear", body: "Watchlist, read-alert marks and display preferences saved in this browser will be removed." })) { try { Object.keys(localStorage).filter((k) => k.startsWith("crimson.")).forEach((k) => localStorage.removeItem(k)); } catch (e) { /* ignore */ } App.applyPrefs({}); Toast.show("Cleared", "ok"); setTimeout(() => location.reload(), 400); } } }, "Clear"), "Watchlist, read alerts, preferences."));
    const cfgView = (o) => o ? h("pre", { class: "code", style: { maxHeight: "320px", overflow: "auto", margin: 0 } }, JSON.stringify(o, null, 2)) : U.empty("gear", "Unavailable", "Could not read this config file.");
    ctx.watch(["settings", "models"], (R) => {
      const s = R.settings || {};
      setKids(notes, s.config_error ? U.note("warn", "Config read problem: " + s.config_error) : null, U.note("crim", h("b", null, "Benchmark paused. "), "Nothing here starts LLM trading; secrets stay in .env on the server."));
      conn.replaceChildren(U.kv([["Gateway URL", s.gateway_url], ["Dashboard port", s.dashboard_port], ["Benchmark", s.benchmark_paused === false ? "running" : "paused", "warn"], ["Trading mode", "paper / simulated"]]));
      const sec = s.secret_env_present || {}, ms = (R.models || {}).models || [];
      prov.replaceChildren(U.kv([...Object.keys(sec).map((k) => [k, sec[k] ? "set in .env" : "not set", sec[k] ? "up" : "faint"]), ...ms.filter((m) => m.key_env && !(m.key_env in sec)).map((m) => [m.key_env + " (" + m.name + ")", m.key_env_present ? "set in .env" : "not set", m.key_env_present ? "up" : "faint"])]), h("p", { class: "tiny faint", style: { marginTop: "10px" } }, "Only whether a key exists is shown — never the key itself."));
      cfgB.replaceChildren(cfgView(s.benchmark)); cfgM.replaceChildren(cfgView(s.market));
    });
  },
});
