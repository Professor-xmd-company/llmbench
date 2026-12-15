App.page({
  id: "bots", path: "bots", title: "LLM Bots", group: "Benchmark", icon: "cpu", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), roster = h("div"), baseHost = h("div");
    el.append(U.pageHead("LLM Bots", "The model roster and every bot that has been benchmarked. The benchmark stays paused until you start it yourself."), notes,
      U.panel("LLM roster", { icon: "cpu", sub: "config/models.yaml", body: roster, flush: true }),
      h("div", { class: "mt" }, U.panel("Benchmarked bots", { icon: "trophy", body: baseHost, flush: true })));
    async function toggle(m, on, sw) {
      sw.disabled = true;
      const r = await api("/api/models", { method: "POST", body: { name: m.name, enabled: on } });
      if (r.ok && r.data && r.data.ok) { Toast.show(`${m.name} ${on ? "enabled" : "disabled"} — benchmark is still paused`, "ok"); Store.refresh("models", "alerts"); }
      else { Toast.show("Could not change model: " + ((r.data && r.data.error) || r.error), "bad"); sw.checked = !on; }
      sw.disabled = false;
    }
    ctx.watch(["models", "summary", "equity", "settings"], (R) => {
      if (roster.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
      const md = R.models || {}, models = md.models || [];
      setKids(notes, md.error ? U.note("bad", h("b", null, "Registry unavailable. "), md.error, md.hint ? " — " + md.hint : "") : null, U.note("crim", h("b", null, "Benchmark paused. "), "No LLM calls are made from this dashboard. Enabling a model only adds it to the next run you start from the command line."));
      roster.replaceChildren(models.length ? U.table({ rows: models, sortable: false, cols: [{ k: "name", label: "Model name", render: (r) => h("b", null, r.name) }, { k: "type", label: "Provider type" }, { k: "model", label: "Model id", cls: "mono" }, { k: "key", label: "API key", render: (r) => r.type === "mock" ? U.chip("not needed", "") : U.chip(r.key_env_present ? "found in .env" : "missing", r.key_env_present ? "ok" : "warn") }, { k: "temperature", label: "Temp", num: true }, { k: "max_tokens", label: "Max tokens", num: true }, { k: "enabled", label: "Enabled", render: (r) => { const sw = U.sw(r.enabled, (v, e) => toggle(r, v, e.target), { label: "Enable " + r.name }); return sw; } }] }).el
        : U.empty("cpu", "No LLM models registered", "The roster ships empty on purpose. Add one with the command below, put its key in .env, then enable it here.", h("div", { style: { width: "100%", maxWidth: "620px", textAlign: "left" } }, U.copyBlock("python scripts/add_model.py --name my-model --type openai_compat \\\n    --model <model-id> --key-env MY_API_KEY", "Command"), h("p", { class: "tiny faint", style: { marginTop: "8px", textAlign: "center" } }, "The key itself never goes in the registry — only the name of the environment variable."))));
      const rows = D.botRows(R.summary, R.equity);
      baseHost.replaceChildren(U.table({ rows, sortKey: "rank", sortDir: 1, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No benchmarked bots", "Run the benchmark to record baseline bots."), cols: [{ k: "rank", label: "#", render: (r) => h("span", { class: "rank r" + r.rank }, String(r.rank)) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "type", label: "Type" }, { k: "mode", label: "Mode" }, { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) }, { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) }, { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) }, { k: "go", label: "", sortable: false, render: () => icon("chevron") }] }).el);
    });
  },
});

App.page({
  id: "bot", path: "bots/:name", parent: "bots", navId: "bots", title: (p) => p.name, crumb: "LLM Bots · detail",
  mount(ctx) {
    const name = ctx.params.name, el = ctx.el, notes = h("div", { class: "stack" }), kp = h("div", { class: "grid cols-4" }), eqBox = chartBox("tall"), decHost = h("div"), cfgHost = h("div");
    el.append(h("div", { class: "page-head" }, h("div", null, h("button", { class: "btn btn-sm", type: "button", id: "bot-back", onclick: () => App.back() }, icon("back"), "All bots"), h("h2", { style: { marginTop: "10px" } }, name), h("p", { id: "bot-sub" }, "")), h("div", { class: "page-actions row" }, h("a", { class: "btn", href: "#/decisions" }, "Decision log"))), notes, kp,
      h("div", { class: "grid split-8-4 mt" }, U.panel("Equity curve", { icon: "activity", body: eqBox }), U.panel("Configuration", { icon: "gear", body: cfgHost })),
      h("div", { class: "mt" }, U.panel("Latest decisions", { icon: "message", body: decHost, flush: true })));
    let ch = null, decRows = null;
    const loadDec = async () => { const r = await api("/api/decisions?limit=15&bot=" + encodeURIComponent(name)); decRows = r.ok ? r.data : { rows: [], summary: { total: 0 } }; paintDec(); };
    function paintDec() {
      if (!decRows) return;
      decHost.replaceChildren(U.table({ rows: decRows.rows || [], sortable: false, compact: true, empty: U.empty("message", "No decisions logged for this bot", "Baseline bots do not call an LLM, so they have no decision log."), cols: [{ k: "wall", label: "Time", render: (r) => F.isoDT(r.wall) }, { k: "iteration", label: "Step", num: true }, { k: "status", label: "Status", render: (r) => U.statusChip(r.status) }, { k: "action", label: "Action", render: (r) => (r.action || "—") + (r.quantity ? " × " + r.quantity : "") }, { k: "confidence", label: "Conf.", num: true, render: (r) => r.confidence == null ? "—" : (+r.confidence).toFixed(2) }, { k: "latency_ms", label: "Latency", num: true, render: (r) => F.ms(r.latency_ms) }, { k: "reasoning", label: "Reasoning", cls: "wrap", render: (r) => h("span", { class: "muted small" }, (r.reasoning || r.error || "").slice(0, 140)) }] }).el);
    }
    loadDec(); ctx.every(10000, loadDec);
    ctx.watch(["summary", "equity", "models"], (R) => {
      const r = D.botRows(R.summary, R.equity).find((x) => x.bot === name), mod = ((R.models || {}).models || []).find((x) => x.name === name);
      if (!r && !mod) { setKids(notes, U.note("warn", h("b", null, "Unknown bot. "), `“${name}” is not in the recorded results or the model registry.`)); kp.replaceChildren(); eqBox.replaceChildren(U.empty("cpu", "Nothing recorded for this bot")); cfgHost.replaceChildren(); return; }
      notes.replaceChildren();
      $("#bot-sub").textContent = r ? `${r.type || "bot"} · ${r.mode || ""} mode · rank ${r.rank} of ${D.bots(R.summary).length}` : "Registered model — not benchmarked yet";
      const m = r && r.m;
      setKids(kp, U.kpi({ label: "Equity", value: r ? F.usd(r.equity, 0) : "—", sub: r ? "start " + F.usd(r.start_equity, 0) : "not run yet" }), U.kpi({ label: "Return", value: r ? F.pct(r.ret) : "—", cls: r ? F.cls(r.ret) : "", sub: m ? m.n + " steps" : "" }), U.kpi({ label: "Max drawdown", value: m && m.maxDD !== null ? m.maxDD.toFixed(2) + "%" : "N/A", sub: m && m.curDD !== null ? "now " + m.curDD.toFixed(2) + "%" : "" }), U.kpi({ label: "Fills", value: r ? F.int(r.fills) : "—", sub: r ? `${F.int(r.buy_fills)} buy / ${F.int(r.sell_fills)} sell` : "" }));
      const cfg = { series: r && r.curve.length ? [{ name: name, color: D.color(name), points: r.curve.map((p) => [p.i, p.equity]) }] : [], area: true, yFmt: (v, st) => (st < 1 ? F.usd(v, F.dp(st)) : st < 1000 ? F.usd(v, 0) : F.compact(v)), tipFmt: F.usd, xFmt: (v) => "Step " + Math.round(v), xInt: true };
      if (!cfg.series.length) { eqBox.replaceChildren(U.empty("activity", "No equity curve", "Nothing recorded for this bot yet.")); ch = null; } else if (!ch || !eqBox.querySelector("canvas")) ch = Charts.lines(eqBox, cfg); else ch.update(cfg);
      cfgHost.replaceChildren(U.kv([["Type", (mod && mod.type) || (r && r.type) || "—"], ["Model id", mod ? mod.model : "—"], ["Enabled", mod ? (mod.enabled ? "yes" : "no") : "—"], ["API key", mod ? (mod.type === "mock" ? "not needed" : mod.key_env_present ? "found in .env" : "missing") : "—"], ["Temperature", mod ? mod.temperature : "—"], ["Max tokens", mod ? F.int(mod.max_tokens) : "—"], ["Timeout", mod ? mod.timeout_s + " s" : "—"], ["Cash", r ? F.usd(r.cash, 0) : "—"], ["Shares held", r ? F.int(r.position_qty) : "—"]]));
    });
  },
});
