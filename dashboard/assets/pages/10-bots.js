App.page({
  id: "bots", path: "bots", title: "LLM Bots", group: "Benchmark", icon: "cpu", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), roster = h("div"), baseHost = h("div"),
      statusNote = h("span", { class: "tiny faint" });
    el.append(U.pageHead("LLM Bots", "The model roster and every bot that has been benchmarked. The benchmark stays paused until you start it yourself.", [U.fresh(["models", "equity", "decisions", "state"])]), notes,
      U.panel("LLM roster", { icon: "cpu", sub: "config/models.yaml", body: roster, flush: true }),
      h("div", { class: "mt" }, U.panel("Benchmarked bots", { icon: "trophy", tools: statusNote, sub: "status · last decision · health", body: baseHost, flush: true })));
    async function toggle(m, on, sw) {
      sw.disabled = true;
      const r = await api("/api/models", { method: "POST", body: { name: m.name, enabled: on } });
      if (r.ok && r.data && r.data.ok) { Toast.show(`${m.name} ${on ? "enabled" : "disabled"} — benchmark is still paused`, "ok"); Store.refresh("models", "alerts"); }
      else { Toast.show("Could not change model: " + ((r.data && r.data.error) || r.error), "bad"); sw.checked = !on; }
      sw.disabled = false;
    }
    let decStore = null, statusOf = {};
    ctx.watch(["models", "summary", "equity", "settings", "state", "decisions", "market"], (R) => {
      if (roster.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
      const md = R.models || {}, models = md.models || [];
      /* "Benchmark paused" only when the engine is actually down — never
         while live trading is running (operator directive) */
      setKids(notes, md.error ? U.note("bad", h("b", null, "Registry unavailable. "), md.error, md.hint ? " — " + md.hint : "") : null,
        D.live(R.market) ? null : U.note("crim", h("b", null, "Benchmark paused. "), "No LLM calls are made from this dashboard. Enabling a model only adds it to the next run you start from the command line."));
      roster.replaceChildren(models.length ? U.table({ rows: models, sortable: false, cols: [{ k: "name", label: "Model name", render: (r) => h("b", null, r.name) }, { k: "type", label: "Provider type" }, { k: "model", label: "Model id", cls: "mono" }, { k: "key", label: "API key", render: (r) => r.type === "mock" ? U.chip("not needed", "") : U.chip(r.key_env_present ? "found in .env" : "missing", r.key_env_present ? "ok" : "warn") }, { k: "temperature", label: "Temp", num: true }, { k: "max_tokens", label: "Max tokens", num: true }, { k: "enabled", label: "Enabled", render: (r) => { const sw = U.sw(r.enabled, (v, e) => toggle(r, v, e.target), { label: "Enable " + r.name }); return sw; } }] }).el
        : U.empty("cpu", "No LLM models registered", "The roster ships empty on purpose. Add one with the command below, put its key in .env, then enable it here.", h("div", { style: { width: "100%", maxWidth: "620px", textAlign: "left" } }, U.copyBlock("python scripts/add_model.py --name my-model --type openai_compat \\\n    --model <model-id> --key-env MY_API_KEY", "Command"), h("p", { class: "tiny faint", style: { marginTop: "8px", textAlign: "center" } }, "The key itself never goes in the registry — only the name of the environment variable."))));

      /* status + decision health from real state (engine status / loaded rows) */
      decStore = R.decisions || null;
      statusOf = {};
      const st = R.state || {};
      for (const [name, acc] of Object.entries(st.accounts || {})) statusOf[name] = !!(acc.active);
      const decBy = {};
      const drows = (decStore && decStore.rows) || [];
      for (const r of drows) (decBy[r.bot] || (decBy[r.bot] = [])).push(r);
      statusNote.textContent = drows.length ? `decision health from ${drows.length} loaded rows` : "";

      const rows = D.botRows(R.summary, R.equity);
      const statusChip = (r) => {
        const s = statusOf[r.bot];
        if (s === undefined) return h("span", { class: "tiny faint", title: (st.connected ? "Account not in engine state" : "Engine offline — status unknown") }, "unknown");
        return h("span", { class: "chip " + (s ? "ok" : ""), title: s ? "Account active in the engine" : "Account exists but is not active (paused/halted/not started)" }, s ? "Trading" : "Idle");
      };
      baseHost.replaceChildren(U.table({ rows, sortKey: "rank", sortDir: 1, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No benchmarked bots", "Run the benchmark to record baseline bots."), rowAttrs: (r) => ({ dataset: { "agent-anchor": "bots.agent-card:" + r.bot } }), cols: [
        { k: "rank", label: "#", render: (r) => h("span", { class: "rank r" + r.rank }, String(r.rank)) },
        { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) },
        { k: "type", label: "Type" },
        { k: "mode", label: "Mode" },
        { k: "status", label: "Status", sortable: false, render: statusChip },
        { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(r.ret) }, F.pct(r.ret)) },
        { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) },
        { k: "last", label: "Last decision", sortable: false, render: (r) => {
            const mine = decBy[r.bot];
            if (!mine || !mine.length) return h("span", { class: "faint", title: "No decision rows loaded for this bot" }, "—");
            const d = mine[0];
            const cls = ({ error: "bad", invalid: "warn", rate_limited: "warn", risk_rejected: "warn", ok: "ok" }[d.status]) || "";
            return h("a", { class: "pill-link " + cls, href: "#/decisions?bot=" + encodeURIComponent(r.bot), onclick: (e) => e.stopPropagation(), title: d.reasoning || d.error || "" }, `${d.action || "—"} · ${F.isoTime(d.wall)}`);
          } },
        { k: "health", label: "Health", sortable: false, render: (r) => {
            const mine = decBy[r.bot];
            if (!mine || !mine.length) return h("span", { class: "faint", title: "No decision rows loaded" }, "—");
            const good = mine.filter((d) => d.status === "ok" || d.status === "hold").length;
            const share = good / mine.length * 100;
            return h("span", { class: "failbar", title: `${good} ok/hold of ${mine.length} loaded rows` },
              h("span", { class: "bar " + (share >= 50 ? "good" : "bad") }, h("i", { style: { width: Math.round(share) + "%" } })),
              h("span", { class: "pct" }, share.toFixed(0) + "%"));
          } },
        { k: "fills", label: "Fills", num: true, render: (r) => F.int(r.fills) },
        { k: "go", label: "", sortable: false, render: () => icon("chevron") }] }).el);
    });
  },
});

App.page({
  id: "bot", path: "bots/:name", parent: "bots", navId: "bots", title: (p) => p.name, crumb: "LLM Bots · detail",
  mount(ctx) {
    const name = ctx.params.name, el = ctx.el, notes = h("div", { class: "stack" }), kp = h("div", { class: "grid cols-4" }),
      eqBox = chartBox("tall"), decHost = h("div"), cfgHost = h("div"), actHost = h("div");
    let tab = "overview";
    const tabs = U.seg([{ v: "overview", l: "Overview" }, { v: "activity", l: "Activity" }, { v: "decisions", l: "Decisions" }], "overview", (v) => { tab = v; render(); });
    const overviewHost = h("div", null,
      kp,
      h("div", { class: "grid split-8-4 mt" }, U.panel("Equity curve", { icon: "activity", body: eqBox }), U.panel("Configuration", { icon: "gear", body: cfgHost })));
    const activityHost = h("div", null, U.panel("Executed trades (live fills)", { icon: "check", sub: "this account, latest fills", body: actHost, flush: true }));
    const decisionsHost = h("div", null, U.panel("Decision log", { icon: "message", sub: "latest for this bot", body: decHost, flush: true }));
    const bodyHost = h("div");
    function render() { bodyHost.replaceChildren(tab === "overview" ? overviewHost : tab === "activity" ? activityHost : decisionsHost); if (tab === "decisions") paintDec(); if (tab === "activity") paintAct(); }
    el.append(h("div", { class: "page-head" }, h("div", null, h("button", { class: "btn btn-sm", type: "button", id: "bot-back", onclick: () => App.back() }, icon("back"), "All bots"), h("h2", { style: { marginTop: "10px" } }, name), h("p", { id: "bot-sub" }, "")), h("div", { class: "page-actions row" }, h("a", { class: "btn", href: "#/decisions?bot=" + encodeURIComponent(name) }, "Full decision log"))), notes, h("div", { class: "mt" }, tabs), h("div", { class: "mt" }, bodyHost));
    render();
    let ch = null, decRows = null, R_ = null;
    const loadDec = async () => { const r = await api("/api/decisions?limit=25&bot=" + encodeURIComponent(name)); decRows = r.ok ? r.data : { rows: [], summary: { total: 0 } }; paintDec(); };
    function paintDec() {
      if (!decRows || tab !== "decisions") return;
      decHost.replaceChildren(U.table({ rows: decRows.rows || [], sortable: false, compact: true, empty: U.empty("message", "No decisions logged for this bot", "Baseline bots do not call an LLM, so they have no decision log."), cols: [{ k: "wall", label: "Time", render: (r) => F.isoDT(r.wall) }, { k: "iteration", label: "Step", num: true }, { k: "status", label: "Status", render: (r) => U.statusChip(r.status) }, { k: "action", label: "Action", render: (r) => (r.action || "—") + (r.quantity ? " × " + r.quantity : "") }, { k: "confidence", label: "Conf.", num: true, render: (r) => r.confidence == null ? "—" : (+r.confidence).toFixed(2) }, { k: "latency_ms", label: "Latency", num: true, render: (r) => F.ms(r.latency_ms) }, { k: "reasoning", label: "Reasoning", cls: "wrap", render: (r) => h("span", { class: "muted small" }, (r.reasoning || r.error || "").slice(0, 140)) }] }).el);
    }
    function paintAct() {
      if (!R_ || tab !== "activity") return;
      const fills = (((R_.fills || {}).fills) || []).filter((f) => f.account === name);
      actHost.replaceChildren(U.table({ rows: fills, compact: true, sortKey: "time_ns", empty: U.empty("list", "No fills for this bot yet", "Executions will appear here once the engine trades for this account."), cols: [{ k: "time_ns", label: "Time", render: (r) => F.simDT(r.time_ns) }, { k: "order_id", label: "Order", render: (r) => "#" + r.order_id }, ...(fills.some((f) => f.decision_id) ? [{ k: "decision_id", label: "Decision", sortable: false, render: (r) => r.decision_id ? h("a", { class: "crim", style: { fontWeight: 650 }, href: "#/decisions?id=" + r.decision_id }, "#" + r.decision_id) : h("span", { class: "faint" }, "—") }] : []), { k: "side", label: "Side", render: (r) => U.sideChip(r.side) }, { k: "quantity", label: "Qty", num: true, render: (r) => F.int(r.quantity) }, { k: "price_cents", label: "Price", num: true, render: (r) => F.cents(r.price_cents) }, { k: "val", label: "Value", num: true, sort: (r) => r.quantity * r.price_cents, render: (r) => F.usd(r.quantity * r.price_cents / 100) }] }).el);
    }
    loadDec(); ctx.every(10000, loadDec);
    ctx.watch(["summary", "equity", "models", "fills", "state"], (R) => {
      R_ = R;
      const r = D.botRows(R.summary, R.equity).find((x) => x.bot === name), mod = ((R.models || {}).models || []).find((x) => x.name === name);
      if (!r && !mod) { setKids(notes, U.note("warn", h("b", null, "Unknown bot. "), `“${name}” is not in the recorded results or the model registry.`)); kp.replaceChildren(); eqBox.replaceChildren(U.empty("cpu", "Nothing recorded for this bot")); cfgHost.replaceChildren(); return; }
      notes.replaceChildren();
      $("#bot-sub").textContent = r ? `${r.type || "bot"} · ${r.mode || ""} mode · rank ${r.rank} of ${D.bots(R.summary).length}` : "Registered model — not benchmarked yet";
      const m = r && r.m;
      setKids(kp, U.kpi({ label: "Equity", value: r ? F.usd(r.equity, 0) : "—", sub: r ? "start " + F.usd(r.start_equity, 0) : "not run yet" }), U.kpi({ label: "Return", value: r ? F.pct(r.ret) : "—", cls: r ? F.cls(r.ret) : "", sub: m ? m.n + " steps" : "" }), U.kpi({ label: "Max drawdown", value: m && m.maxDD !== null ? m.maxDD.toFixed(2) + "%" : "N/A", sub: m && m.curDD !== null ? "now " + m.curDD.toFixed(2) + "%" : "" }), U.kpi({ label: "Fills", value: r ? F.int(r.fills) : "—", sub: r ? `${F.int(r.buy_fills)} buy / ${F.int(r.sell_fills)} sell` : "" }));
      const cfg = { series: r && r.curve.length ? [{ name: name, color: D.color(name), points: r.curve.map((p) => [p.i, p.equity]) }] : [], area: true, yFmt: (v, st) => (st < 1 ? F.usd(v, F.dp(st)) : st < 1000 ? F.usd(v, 0) : F.compact(v)), tipFmt: F.usd, xFmt: (v) => "Step " + Math.round(v), xInt: true };
      if (!cfg.series.length) { eqBox.replaceChildren(U.empty("activity", "No equity curve", "Nothing recorded for this bot yet.")); ch = null; } else if (!ch || !eqBox.querySelector("canvas")) ch = Charts.lines(eqBox, cfg); else ch.update(cfg);
      const st = R.state || {}, acc = (st.accounts || {})[name];
      cfgHost.replaceChildren(U.kv([
        ["Type", (mod && mod.type) || (r && r.type) || "—"],
        ["Model id", mod ? mod.model : "—"],
        ["Enabled", mod ? (mod.enabled ? "yes" : "no") : "—"],
        ["API key", mod ? (mod.type === "mock" ? "not needed" : mod.key_env_present ? "found in .env" : "missing") : "—"],
        ["Temperature", mod ? mod.temperature : "—"],
        ["Max tokens", mod ? F.int(mod.max_tokens) : "—"],
        ["Timeout", mod ? mod.timeout_s + " s" : "—"],
        ["Cash", r ? F.usd(r.cash, 0) : "—"],
        ["Shares held", r ? F.int(r.position_qty) : "—"],
        ["Engine status", acc ? (acc.active ? "active" : "inactive") : (st.connected ? "not in engine state" : "engine offline")]]));
      paintAct();
    });
  },
});
