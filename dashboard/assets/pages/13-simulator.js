App.page({
  id: "simulator", path: "simulator", title: "Market Simulator", group: "Benchmark", icon: "sim", nav: true,
  mount(ctx) {
    const el = ctx.el, notes = h("div", { class: "stack" }), ctl = h("div"), stat = h("div"), unsup = h("div"),
      runnerHead = h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } });
    const S = { step: LS.get("sim.step", 60), every: LS.get("sim.every", 1000), busy: false, nextAt: 0, lastAt: 0 };
    async function toClose() {
      const gw = (R_.sim || {}).gateway || {}, ss = gw.session;
      if (!ss || !ss.close_ns || !gw.time_ns) { Toast.show("Session schedule not available (engine offline)", "warn"); return; }
      const delta = Math.max(0, Number(ss.close_ns) - Number(gw.time_ns));
      if (!delta) { Toast.show("Already at session close", "info"); return; }
      const mins = Math.round(delta / 1e9 / 60);
      const ok = await confirmDialog({ title: "Advance to session close?", danger: true, ok: "Advance " + mins + " min", body: `The simulated clock will jump ${mins} minute${mins === 1 ? "" : "s"} forward to ${F.simDT(ss.close_ns)}. The engine will process everything up to the close.` });
      if (ok) post("/api/market-advance", { seconds: Math.floor(delta / 1e9) }, "Advanced to session close");
    }
    el.append(U.pageHead("Market Simulator", "Move simulated time forward. The ABIDES engine only advances when you (or the auto-runner) tell it to."), notes,
      h("div", { class: "grid split-7-5" }, U.panel("Time controls", { icon: "play", body: ctl }), U.panel("Status", { icon: "info", tools: runnerHead, body: stat })),
      h("div", { class: "mt" }, U.panel("Not supported by this engine", { icon: "info", body: unsup })));
    let R_ = null;
    async function post(path, body, okMsg) {
      if (S.busy) return; S.busy = true; paint();
      const r = await api(path, { method: "POST", body, timeout: 30000 });
      S.busy = false;
      const d = r.data || {};
      if (r.ok && d.ok !== false && !d.error) { Toast.show(okMsg || "Done", "ok", 2200); Store.refresh("sim", "market", "state", "fills"); }
      else Toast.show("Failed: " + (d.error || r.error), "bad", 6000);
      paint();
    }
    function paint() {
      if (!R_) return;
      if (ctl.contains(document.activeElement) && /SELECT|INPUT/.test(document.activeElement.tagName)) return;
      const sim = R_.sim || {}, gw = sim.gateway || {}, live = !!gw.connected, run = !!sim.running, busy = S.busy;
      setKids(notes, live ? null : U.offline("The simulator cannot move time without the engine."));
      const dis = !live || busy;
      const stepSel = h("select", { class: "select", "aria-label": "Seconds per tick", onchange: (e) => { S.step = +e.target.value; LS.set("sim.step", S.step); } }, [[10, "10 s"], [60, "1 min"], [300, "5 min"], [900, "15 min"]].map(([v, l]) => h("option", { value: v, selected: v === S.step }, l)));
      const spdSel = h("select", { class: "select", "aria-label": "Real time between ticks", onchange: (e) => { S.every = +e.target.value; LS.set("sim.every", S.every); } }, [[250, "Fast (0.25 s)"], [1000, "Normal (1 s)"], [3000, "Slow (3 s)"]].map(([v, l]) => h("option", { value: v, selected: v === S.every }, l)));
      setKids(ctl,
        h("div", { class: "lab" }, "Auto-run"),
        h("div", { class: "toolbar", style: { margin: "8px 0 16px" } }, U.field("Simulated time per tick", stepSel), U.field("Speed", spdSel), h("div", { class: "field", style: { justifyContent: "flex-end" } }, run ? h("button", { class: "btn btn-lg", type: "button", id: "sim-pause", disabled: busy, onclick: () => post("/api/sim", { action: "pause" }, "Auto-run paused") }, icon("pause"), "Pause") : h("button", { class: "btn btn-lg btn-primary", type: "button", id: "sim-start", disabled: dis, onclick: () => post("/api/sim", { action: "start", step_seconds: S.step, every_ms: S.every }, "Auto-run started") }, icon("play"), "Start"))),
        h("div", { class: "lab" }, "Manual step"),
        h("div", { class: "row", style: { marginTop: "8px" } }, [[60, "+1 min"], [300, "+5 min"], [900, "+15 min"], [3600, "+1 hour"]].map(([s, l]) => h("button", { class: "btn", type: "button", disabled: dis || run, title: run ? "Pause auto-run first" : null, onclick: () => post("/api/market-advance", { seconds: s }, "Advanced " + l.slice(1)) }, l)), h("button", { class: "btn", type: "button", disabled: dis || run, onclick: () => post("/api/market-advance", { to_next_open: true }, "Jumped to next open") }, "Next open"), h("button", { class: "btn", type: "button", id: "sim-to-close", disabled: dis || run, title: run ? "Pause auto-run first" : "Jump to the session close (asks first)", onclick: toClose }, "To close")));
      const ss = gw.session, mk = gw.market, last = sim.last;
      /* runner badge + counters + tick ETA (real state, no fake progress) */
      const lastBatch = sim.last;  /* {at, result, error} from /api/sim */
      if (lastBatch && lastBatch.at) S.lastAt = lastBatch.at;
      setKids(runnerHead,
        U.chip(run ? "RUNNING" : "PAUSED", run ? "ok" : "warn"),
        h("span", { class: "tiny faint", style: { flex: 1, minWidth: 0 } },
          run ? (S.nextAt ? "next tick in " + Math.max(0, Math.ceil((S.nextAt - Date.now()) / 1000)) + "s" : "tick scheduled")
            : S.lastAt ? "last advance " + F.ago(S.lastAt) : "auto-run paused"));
      stat.replaceChildren(U.kv([["Auto-run", run ? "running" : "paused", run ? "up" : "warn"], ["Day / step", last ? `${F.int(last.day)} / ${sim.days || "?"} · step ${F.int(last.step)}` : "—"], ["Tick size", sim.step_seconds + " s sim"], ["Tick every", sim.every_ms + " ms"], ["Sim time", live ? F.simDT(gw.time_ns) : "—"], ["Session", ss ? (ss.is_open ? "open" : "closed") : "—"], ["Sim day", ss ? `${(ss.day_index ?? 0) + 1} / ${ss.days_total ?? "—"}` : "—"], ["Last price", mk ? F.cents(mk.last_trade_cents ?? mk.mid_cents) : "—"], ["Stopped because", sim.stopped_reason || "—"], ["Last advance", last ? JSON.stringify(last).slice(0, 90) : "—"]]));
      const row = (t, why) => h("div", { class: "item", style: { gap: "12px" } }, h("button", { class: "btn btn-sm", type: "button", disabled: true, "aria-disabled": "true" }, t), h("span", { class: "muted small" }, why));
      unsup.replaceChildren(h("div", { class: "list", style: { margin: "-6px -16px" } }, row("Reset market", "The gateway has no reset endpoint — restart the engine to start over."), row("Change volatility", "Market parameters live in config/market.yaml and apply at engine start."), row("Change seed", "Seed is fixed per run (config/market.yaml) so results stay reproducible."), row("Rewind time", "ABIDES is forward-only; time cannot move backwards.")));
    }
    ctx.watch(["sim", "market"], (R) => { R_ = R; paint(); });
    /* next-tick countdown while auto-run is on */
    ctx.every(1000, () => {
      const sim = (R_ && R_.sim) || {};
      if (sim.running) { if (!S.nextAt) S.nextAt = Date.now() + (sim.every_ms || 1000); if (S.nextAt <= Date.now()) S.nextAt = Date.now() + (sim.every_ms || 1000); }
      else S.nextAt = 0;
      if (R_) paint();
    });
  },
});
