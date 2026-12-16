App.page({
  id: "overview", path: "overview", title: "Overview", group: "Trading", icon: "grid", nav: true,
  mount(ctx) {
    const el = ctx.el;
    let pct = LS.get("ov.pct", false);          // default Equity $ — never dramatise noise
    let grouped = LS.get("ov.grouped", true);   // decision clustering on by default
    const verdict = h("div", { class: "verdict", id: "ov-verdict" });
    const stripHost = h("div", { class: "panel", id: "ov-decstrip" });
    const kpis = h("div", { class: "grid cols-4", id: "ov-kpis" });
    const eqBox = chartBox("tall"), eqLegend = h("div", { class: "legend" });
    const lbHost = h("div"), decHost = h("div"), nowHost = h("div"), noteHost = h("div", { class: "stack" });
    const quotaHost = h("div");   /* Provider & Quota Monitor (LLM-PROVIDERS.md §7) */
    const eqSeg = U.seg([{ v: false, l: "Equity $" }, { v: true, l: "Return %" }], pct, (v) => { pct = v; LS.set("ov.pct", v); last && paintEq(last); });
    const decSeg = U.seg([{ v: true, l: "Grouped" }, { v: false, l: "Raw" }], grouped, (v) => { grouped = v; LS.set("ov.grouped", v); last && paintDec(last); });
    el.append(
      U.pageHead("Overview", "Benchmark equity, market price, ranking and the latest LLM activity in one place."),
      noteHost,
      verdict,
      stripHost,
      kpis,
      h("div", { class: "grid split-8-4 mt" },
        U.panel("Equity curves", { icon: "activity", tools: [eqSeg, U.fresh(["equity", "summary"])], body: [eqLegend, eqBox], sub: "all bots" }),
        h("div", { class: "stack" },
          U.panel("Now", { icon: "pulse", sub: "live context", body: nowHost, flush: true }),
          U.panel("Top 5 ranking", { icon: "trophy", tools: h("a", { class: "pill-link", href: "#/leaderboard" }, "Full ranking →"), body: lbHost, flush: true }))),
      h("div", { class: "mt" },
        U.panel("Latest LLM decisions", { icon: "message", tools: [decSeg, h("a", { class: "pill-link", href: "#/decisions" }, "Decision log →")], body: decHost, flush: true })),
      h("div", { class: "mt" },
        U.panel("Provider & Quota", {
          icon: "key", sub: "key pools · failover · quota states (live journal)",
          body: quotaHost,
        })));
    let eq, px, last = null, lb;

    /* ---- verdict strip (GitHub-status pattern: one glance, then drill) ---- */
    function paintVerdict(D_) {
      const m = D_.market || {}, on = !!m.connected, halted = !!(m.health && m.health.halted);
      const sum = D_.summary || {}, mod = D_.models || {}, settings = D_.settings || {};
      const active = (mod.active || []).length;
      const recAge = sum.recorded_at ? Date.parse(sum.recorded_at) / 1000 : null;
      const freshS = Store.S.market, freshAge = freshS && freshS.at && !freshS.err ? Math.round((Date.now() - freshS.at) / 1000) : null;
      const seg = (cls, ic, k, v, s, href, title) => h("a", { class: "vseg " + cls, href, title: title || "" },
        h("span", { class: "ico" }, icon(ic)),
        h("span", { class: "tx" }, h("span", { class: "k" }, k), h("span", { class: "v" }, v), h("span", { class: "s" }, s || " ")),
        h("span", { class: "go" }, icon("chevron")));
      const eng = on
        ? (halted ? seg("bad", "power", "Engine", "HALTED", "kill switch engaged — orders rejected", "#/risk", "Open Risk Management to resume")
                  : seg("ok", "pulse", "Engine", "Online", (m.session && m.session.is_open ? "session open" : "session closed") + (m.time_ns ? " · sim " + F.simTime(m.time_ns) : ""), "#/risk", "Open Risk Management"))
        : seg("bad", "power", "Engine", "Offline", "gateway unreachable — live controls disabled", "#/health", "Open System Health");
      const bench = settings.benchmark_paused === false
        ? seg("warn", "cpu", "Benchmark", "Running", "LLM calls active", "#/bots", "Open LLM Bots")
        : seg("crim", "cpu", "Benchmark", "PAUSED", active ? `${active} model${active > 1 ? "s" : ""} enabled · start from CLI` : "no models enabled · start from CLI", "#/bots", "Open LLM Bots");
      let dataSeg;
      if (on && freshAge !== null) {
        dataSeg = seg("ok", "activity", "Data", freshAge < 5 ? "Live" : "Live · " + freshAge + "s",
          recAge ? `recorded run ${F.ago(recAge)}` : "no recorded run yet", "#/health", "Open System Health");
      } else if (recAge) {
        dataSeg = seg("warn", "file", "Data", "Recorded", `last run ${F.ago(recAge)} · engine offline`, "#/health", "Open System Health");
      } else {
        dataSeg = seg("bad", "warn", "Data", "No data", "no gateway and no recorded run", "#/health", "Open System Health");
      }
      verdict.replaceChildren(eng, bench, dataSeg);
    }

    /* ---- decision-health strip: last100 as ticks, grouped counts as chips ---- */
    function paintStrip(D_) {
      const rows = ((D_.decisions || {}).rows || []).slice(0, 100);
      if (!rows.length) {
        stripHost.replaceChildren(h("div", { class: "panel-b" }, U.empty("message", "No decisions logged", "The strip fills in once the benchmark records LLM decisions.")));
        return;
      }
      const newest = rows[0];
      const ticks = rows.slice().reverse().map((r) => h("button", {
        class: "tk " + (r.status || ""), type: "button",
        title: `#${r.id} · ${r.bot} · ${r.status} · ${F.isoTime(r.wall)}`,
        "aria-label": `Decision ${r.id}, ${r.bot}, ${r.status}`,
        onclick: () => ctx.go("decisions?status=" + encodeURIComponent(r.status || "")),
      }));
      const counts = {};
      for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1;
      const sev = ["error", "invalid", "rate_limited", "risk_rejected", "hold", "ok"];
      const chips = sev.filter((s) => counts[s]).map((s) =>
        h("span", { class: "chip " + ({ ok: "ok", error: "bad", invalid: "warn", rate_limited: "warn", risk_rejected: "warn" }[s] || ""), style: { cursor: "pointer" },
          onclick: () => ctx.go("decisions?status=" + encodeURIComponent(s)) }, s + " " + counts[s]));
      stripHost.replaceChildren(h("div", { class: "panel-b decstrip" },
        h("div", { class: "row", style: { justifyContent: "space-between" } },
          h("b", { class: "small" }, "Decision health · last " + rows.length),
          h("span", { class: "tiny faint" }, "newest " + F.isoTime(newest.wall) + " · click a tick to filter the log")),
        h("div", { class: "ticks" }, ticks),
        h("div", { class: "legendrow" }, chips, h("span", { class: "tiny faint" }, "window of the most recent decisions loaded in this browser"))));
    }

    /* ---- Now panel: real records only, each row deep-links ---- */
    function paintNow(D_) {
      const m = D_.market || {}, on = !!m.connected, ss = m.session;
      const fills = ((D_.fills || {}).fills) || [];
      const f0 = fills[0];
      const d0 = ((D_.decisions || {}).rows || [])[0];
      const sim = D_.sim || {};
      const row = (ic, k, v, agoEl, href, cls) => h("a", { class: "nowrow", href },
        h("span", { class: "ico" }, icon(ic)),
        h("span", { class: "tx" }, h("span", { class: "k" }, k), h("span", { class: "v " + (cls || "") }, v)),
        agoEl || null,
        h("span", { class: "go" }, icon("chevron")));
      const mk = m.market || {}, rec = D.prices(m), prices = rec.map((p) => p[1]);
      const lastP = on && mk.mid_cents ? mk.mid_cents / 100 : prices.length ? prices[prices.length - 1] : null;
      const open = !!(ss && ss.is_open);
      const rows = [
        row("clock", "Sim clock",
          on && m.time_ns ? h("span", { class: "mono" }, F.simTime(m.time_ns) + (ss ? ` · day ${(ss.day_index ?? 0) + 1}/${ss.days_total ?? "—"}` : "")) : "—",
          on && ss ? h("span", { class: "ago " + (open ? "up" : "warn") }, open ? "OPEN" : "CLOSED") : h("span", { class: "ago faint" }, "—"),
          "#/markets"),
        row("zap", "ABM price",
          lastP !== null ? h("span", { class: "mono" }, F.usd(lastP)) : "—",
          h("span", { class: "ago" }, on ? h("span", { class: "up" }, "live · " + F.cents(mk.spread_cents)) : "recorded"),
          "#/terminal"),
        f0 ? row("list", "Last fill",
          h("span", null, U.sideChip(f0.side), " ", h("span", { class: "mono" }, `${F.int(f0.quantity)} @ ${F.cents(f0.price_cents)}`), h("span", { class: "muted" }, " · " + f0.account)),
          h("span", { class: "ago" }, F.simTime(f0.time_ns)), "#/orders")
          : row("list", "Last fill", h("span", { class: "faint" }, on ? "none yet" : "engine offline"), h("span", { class: "ago faint" }, "—"), "#/orders"),
        d0 ? row("message", "Last decision",
          h("span", null, h("b", null, d0.bot), " ", h("span", { class: "muted" }, (d0.action || "—") + (d0.quantity ? " × " + d0.quantity : "")), " ", U.statusChip(d0.status)),
          h("span", { class: "ago" }, F.isoTime(d0.wall)), "#/decisions?id=" + d0.id)
          : row("message", "Last decision", h("span", { class: "faint" }, "none logged"), h("span", { class: "ago faint" }, "—"), "#/decisions"),
        sim.running
          ? row("sim", "Auto-runner", h("span", { class: "runner-badge up" }, `RUNNING +${sim.step_seconds}s / ${(sim.every_ms / 1000).toFixed(2)}s`), h("span", { class: "ago" }, sim.last && sim.last.at ? F.ago(sim.last.at) : "starting"), "#/simulator")
          : row("sim", "Auto-runner", h("span", { class: "warn" }, "Paused"), h("span", { class: "ago faint" }, sim.gateway && sim.gateway.connected ? "engine up" : "—"), "#/simulator"),
      ];
      nowHost.replaceChildren(h("div", { class: "nowrows" }, rows));
    }

    /* ---- equity: $ by default, baseline at start, noise floor ---- */
    const paintEq = (D_) => {
      const curves = D.curves(D_.equity);
      const ser = D.eqSeries(curves, pct);
      const rows = D.bots(D_.summary || {});
      const start = rows.reduce((a, r) => a + (r.start_equity || 0), 0);
      const cfg = {
        series: ser, yFmt: pct ? (v, st) => F.pct(v, F.dp(st || 1)) : (v, st) => (st < 1 ? F.usd(v, F.dp(st)) : st < 1000 ? F.usd(v, 0) : F.compact(v)),
        tipFmt: pct ? (v) => F.pct(v, 2) : (v) => F.usd(v),
        xFmt: (v) => "Step " + Math.round(v), xInt: true,
        baseline: pct ? 0 : (start || undefined), zero: false,
        /* ≥2% of starting capital: ±0.016% noise must never render as a cliff */
        minSpan: start ? (pct ? 2 : start * 0.02) : (pct ? 2 : undefined),
      };
      if (!eq) { eq = Charts.lines(eqBox, cfg); eq.legend(eqLegend); } else eq.update(cfg);
      if (!ser.length) { eqBox.replaceChildren(U.empty("activity", "No equity curve recorded", "Run the benchmark (python -u lumibot_side/run_benchmark.py --mode shared) to record bot equity over time.")); eq = null; }
    };

    /* ---- grouped decision feed (Sentry-style clustering of repeats) ---- */
    const SEV = { error: 0, invalid: 1, rate_limited: 1, risk_rejected: 1, hold: 2, ok: 3 };
    const openSet = new Set(); /* survives repaints — expansion must not collapse on refresh */
    function paintDec(D_) {
      const all = ((D_.decisions || {}).rows || []);
      if (!all.length) { decHost.replaceChildren(U.empty("message", "No decisions logged", "LLM decisions will be listed here once the benchmark is started.")); return; }
      if (!grouped) {
        decHost.replaceChildren(h("div", { class: "list" }, all.slice(0, 6).map((r) => h("div", { class: "item click", onclick: () => ctx.go("decisions?id=" + r.id) },
          U.statusChip(r.status),
          h("div", { style: { minWidth: 0, flex: 1 } }, h("b", null, r.bot), " ", h("span", { class: "muted" }, (r.action || "—") + (r.quantity ? " × " + r.quantity : "")),
            h("div", { class: "tiny faint", style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, r.reasoning || r.error || "")),
          h("span", { class: "tiny faint" }, F.isoTime(r.wall))))));
        return;
      }
      const win = all.slice(0, 100);
      const groups = [];
      for (const r of win) {
        const g = groups[groups.length - 1];
        if (g && g.bot === r.bot && g.status === r.status) { g.rows.push(r); }
        else groups.push({ bot: r.bot, status: r.status, rows: [r] });
      }
      groups.forEach((g, i) => { g.i = i; g.lastT = g.rows[0].wall; g.sev = SEV[g.status] ?? 4; });
      groups.sort((a, b) => (a.sev - b.sev) || (String(b.lastT).localeCompare(String(a.lastT))));
      const shown = groups.slice(0, 6);
      const host = h("div", { class: "list" });
      const render = () => {
        host.replaceChildren(...shown.map((g) => {
          const key = g.bot + "|" + g.status;
          const open = openSet.has(key);
          const head = h("div", { class: "group-head" + (open ? " open" : ""), role: "button", tabindex: "0",
            onclick: () => { open ? openSet.delete(key) : openSet.add(key); render(); },
            onkeydown: (e) => { if (e.key === "Enter") { open ? openSet.delete(key) : openSet.add(key); render(); } } },
            U.statusChip(g.status), h("b", null, g.bot), h("span", { class: "cnt" }, "×" + g.rows.length),
            h("span", { class: "tiny faint" }, g.status === "ok" || g.status === "hold" ? "last " + F.isoTime(g.lastT) : "needs attention · last " + F.isoTime(g.lastT)),
            h("span", { class: "exp" }, icon("chevron")));
          const kids = open
            ? g.rows.slice(0, 12).map((r) => h("div", { class: "item click", style: { paddingLeft: "34px" }, onclick: () => ctx.go("decisions?id=" + r.id) },
                h("span", { class: "tiny faint mono", style: { width: "64px", flex: "none" } }, F.isoTime(r.wall)),
                h("div", { style: { minWidth: 0, flex: 1 } }, h("span", { class: "muted" }, (r.action || "—") + (r.quantity ? " × " + r.quantity : " "), "· ", h("span", { class: "faint" }, (r.reasoning || r.error || "").slice(0, 90)))),
                h("span", { class: "tiny faint" }, "#" + r.id)))
            : [];
          const link = h("div", { class: "item", style: { paddingLeft: "34px", paddingTop: "7px", paddingBottom: "7px" } },
            h("a", { class: "pill-link crim", href: "#/decisions?bot=" + encodeURIComponent(g.bot) + "&status=" + encodeURIComponent(g.status) }, "Open in decision log →"));
          return [head, ...kids, ...(g.rows.length && open ? [link] : [])];
        }).flat());
      };
      render();
      decHost.replaceChildren(host, h("div", { class: "panel-f" }, `${groups.length} pattern${groups.length === 1 ? "" : "s"} in the last ${win.length} decisions · repeats collapse until expanded`));
    }

    /* ---- Provider & Quota Monitor: real /api/llm/quota journal data ---- */
    const paintQuota = async () => {
      let j = null;
      try {
        const r = await fetch("/api/llm/quota", { cache: "no-store" });
        if (r.ok) j = await r.json();
      } catch (e) { /* dashboard offline — keep last paint */ }
      const pools = (j && j.pools) || {};
      const lastE = (j && j.last_events) || {};
      const ids = Object.keys(pools).sort();
      if (!ids.length) {
        quotaHost.replaceChildren(U.empty(
          "key", "No key pools reporting",
          "Snapshots appear once the engine runs with the live LLM registry (qwen + gpt)."));
        return;
      }
      const stateChip = (st) => h("span", {
        class: "chip " + (st === "available" ? "ok"
          : st === "cooldown" || st === "daily_exhausted" ? "warn" : "bad"),
      }, st.replace("_", " "));
      quotaHost.replaceChildren(h("div", { class: "list" }, ids.map((id) => {
        const s = pools[id].payload || {};
        const ev = lastE[id];
        const tag = id.startsWith("llm_") ? id.slice(4) : id;
        const keys = Array.isArray(s.keys) ? s.keys : [];
        const evTxt = ev
          ? `${ev.event_type.replace("llm.", "")} · ${String((ev.payload && (ev.payload.reason || ev.payload.pool)) || ev.status || "").slice(0, 46)}`
          : "all keys available";
        return h("div", { class: "item" },
          h("span", { class: "ico" }, icon("key")),
          h("span", { class: "tx" },
            h("span", { class: "k" }, h("b", null, tag), " ",
              h("span", { class: "muted tiny" }, s.model || "")),
            h("span", { class: "s tiny faint" },
              `${s.available ?? "?"}/${s.total ?? "?"} available`,
              s.cooldown ? ` · ${s.cooldown} cooling` : "",
              s.daily ? ` · ${s.daily} daily exhausted` : "",
              s.invalid ? ` · ${s.invalid} invalid` : "",
              " — ", evTxt)),
          h("span", { class: "go" }, h("span", { class: "tiny" },
            ...keys.map((k) => stateChip(k.state)))));
      })));
    };

    ctx.watch(["summary", "equity", "market", "models", "decisions", "alerts", "settings", "fills", "sim", "health"], (D_) => {
      last = D_;
      const sum = D_.summary || {}, rows = D.bots(sum), m = D_.market || {};
      const dec = D_.decisions || {}, ds = (dec.summary) || {}, mod = D_.models || {};
      const tot = rows.reduce((a, r) => a + (r.equity || 0), 0), start = rows.reduce((a, r) => a + (r.start_equity || 0), 0);
      const best = rows.slice().sort((a, b) => (D.retPct(b) ?? -1e9) - (D.retPct(a) ?? -1e9))[0];
      const okRate = ds.total ? ((ds.by_status.ok || 0) + (ds.by_status.hold || 0)) / ds.total * 100 : null;
      /* honest banners ONLY when the system is actually down (operator:
         never shown while the engine is live) */
      const liveOk = D.live(m);
      setKids(noteHost, liveOk ? null : D.recordedNote(sum),
              liveOk ? null : U.offline("Terminal and live order controls are disabled. Everything below is recorded data."));
      paintVerdict(D_);
      paintStrip(D_);
      paintNow(D_);
      setKids(kpis,
        U.kpi({ label: "Total equity", value: rows.length ? F.usd(tot, 0) : "—", sub: rows.length ? `${rows.length} bots · start ${F.usd(start, 0)}` : "no recorded bots", cls: "" }),
        U.kpi({ label: "Best return", value: best && D.retPct(best) !== null ? F.pct(D.retPct(best), 2) : "—", cls: F.cls(D.retPct(best || {})), sub: best ? best.bot : "no data" }),
        U.kpi({ label: "LLM decisions", value: ds.total !== undefined ? F.int(ds.total) : "—", sub: okRate !== null ? `${okRate.toFixed(0)}% ok/hold` : "none logged", bad: okRate !== null && okRate < 50 }),
        U.kpi({ label: "Active models", value: mod.models ? `${(mod.active || []).length} / ${mod.models.length}` : "—", sub: "paused until START" }));
      paintEq(D_);
      paintDec(D_);
      paintQuota();
      lbHost.replaceChildren(U.table({ rows: rows.slice(0, 5), sortable: false, compact: true, onRow: (r) => ctx.go("bots/" + encodeURIComponent(r.bot)), empty: U.empty("trophy", "No ranking yet", "Bots appear here after a benchmark run."),
        cols: [{ k: "n", label: "#", render: (r) => h("span", { class: "rank r" + (rows.indexOf(r) + 1) }, String(rows.indexOf(r) + 1)) },
               { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) },
               { k: "equity", label: "Equity", num: true, render: (r) => F.usd(r.equity, 0) },
               { k: "ret", label: "Return", num: true, render: (r) => h("span", { class: F.cls(D.retPct(r)) }, F.pct(D.retPct(r))) },
               { k: "spark", label: "Trend", sortable: false, render: (r) => r.curve && r.curve.length > 1 ? h("div", { style: { width: "74px", height: "24px", marginLeft: "auto" } }, Charts.spark(r.curve.map((p) => p.equity))) : "—" }] }).el);
    });
  },
});
