App.page({
  id: "decisions", path: "decisions", title: "Decision Log", group: "Benchmark", icon: "message", nav: true,
  mount(ctx) {
    const el = ctx.el, PAGE = 25;
    const q0 = ctx.query || {};
    const split = (v) => (v ? String(v).split(",").filter(Boolean) : []);
    const S = {
      bot: split(q0.bot), status: split(q0.status), action: split(q0.action), provider: split(q0.provider),
      iteration: q0.iteration || "", q: "", offset: 0, data: null, loading: true,
      grouped: q0.grouped !== undefined ? q0.grouped !== "0" : LS.get("dec.grouped", false),
      openId: q0.id ? +q0.id : null,
    };
    const sumHost = h("div", { class: "row" }), facetsHost = h("div", { class: "stack", style: { gap: "6px" } }),
      chartHost = h("div", { class: "grid cols-2", style: { marginBottom: "12px" } }), host = h("div"),
      pager = h("div", { class: "row", style: { justifyContent: "space-between", padding: "12px 16px" } });
    const mixBox = h("div"), latBox = chartBox("short");
    const q = h("input", { class: "input grow", placeholder: "Search reasoning…", "aria-label": "Search reasoning", oninput: (e) => { S.q = e.target.value.toLowerCase(); paint(); } });
    const groupedSeg = U.seg([{ v: true, l: "Grouped" }, { v: false, l: "Raw" }], S.grouped, (v) => { S.grouped = v; LS.set("dec.grouped", v); App.setQuery({ grouped: v ? null : "0" }); paint(); });
    const clearBtn = h("button", { class: "btn btn-sm", type: "button", onclick: () => { S.bot = []; S.status = []; S.action = []; S.provider = []; S.iteration = ""; S.offset = 0; App.setQuery({ bot: null, status: null, action: null, provider: null, iteration: null, id: null }); load(); paint(); } }, "Clear facets");
    el.append(U.pageHead("Decision Log", "Every decision an LLM bot proposed, what the risk engine did with it, and why.",
        [U.csvBtn("decisions", "Export CSV"), U.fresh(["decisions"])]),
      sumHost, facetsHost,
      h("div", { class: "mt" }, U.panel("Decisions", { icon: "message", tools: [groupedSeg, clearBtn],
        body: [chartHost, h("div", { class: "toolbar", style: { marginBottom: "12px" } }, q), host], flush: false })),
      h("div", null, pager));
    chartHost.append(U.panel("Status mix", { icon: "filter", sub: "loaded window", body: mixBox, cls: "tight" }),
      U.panel("Latency", { icon: "clock", sub: "of loaded rows", body: latBox }));

    /* ---- facet chips (multi-select, URL-synced) ---- */
    const FACETS = [
      { key: "status", label: "Status", opts: () => ["ok", "hold", "invalid", "error", "rate_limited", "risk_rejected"], cls: (v) => ({ ok: "ok", error: "bad", invalid: "warn", rate_limited: "warn", risk_rejected: "warn" }[v] || "") },
      { key: "bot", label: "Bot", opts: () => ((S.data && S.data.summary || {}).bots || []), cls: () => "" },
      { key: "action", label: "Action", opts: () => ((S.data && S.data.summary || {}).actions || []), cls: () => "" },
      { key: "provider", label: "Provider", opts: () => ((S.data && S.data.summary || {}).providers || []), cls: () => "" },
    ];
    function paintFacets() {
      facetsHost.replaceChildren(...FACETS.map((f) => {
        const opts = f.opts();
        const sel = S[f.key];
        if (!opts.length && !sel.length) return null;
        return h("div", { class: "row", style: { gap: "6px" } },
          h("span", { class: "lab", style: { minWidth: "62px" } }, f.label),
          opts.map((o) => {
            const on = sel.includes(o);
            return h("button", { class: "chip " + (on ? "crim" : f.cls(o)) + (on ? "" : ""), type: "button", style: { cursor: "pointer", ...(on ? {} : { opacity: .75 }) },
              "aria-pressed": String(on),
              onclick: () => {
                const i = sel.indexOf(o);
                if (i >= 0) sel.splice(i, 1); else sel.push(o);
                S.offset = 0; S.openId = null;
                App.setQuery({ [f.key]: sel.length ? sel.join(",") : null, id: null });
                load(); paint();
              } }, o);
          }),
          sel.length ? h("span", { class: "tiny faint" }, sel.length + " selected") : null);
      }).filter(Boolean));
      if (S.iteration) facetsHost.appendChild(h("div", { class: "row" }, h("span", { class: "lab", style: { minWidth: "62px" } }, "Step"),
        h("span", { class: "chip crim" }, "iteration " + S.iteration), h("button", { class: "btn btn-sm", type: "button", onclick: () => { S.iteration = ""; App.setQuery({ iteration: null }); load(); } }, "✕")));
    }

    let seq = 0;
    async function load() {
      const my = ++seq; S.loading = true; paint();
      const p = new URLSearchParams({ limit: PAGE, offset: S.offset });
      for (const k of ["bot", "status", "action", "provider"]) if (S[k].length) p.set(k, S[k].join(","));
      if (S.iteration) p.set("iteration", S.iteration);
      if (S.openId) p.set("id", String(S.openId));
      const r = await api("/api/decisions?" + p);
      if (my !== seq) return;
      S.loading = false;
      S.data = r.ok ? r.data : { rows: [], summary: { total: 0 }, error: r.error };
      if (S.openId) {
        const row = (S.data.rows || []).find((x) => x.id === S.openId);
        if (row) { const id = S.openId; S.openId = null; openRow(row, true); if (id) { /* keep URL */ } }
        else { S.openId = null; Toast.show("Decision #" + (p.get("id")) + " is not in this window", "warn"); }
      }
      paint();
    }
    function fillOpts(sel_, vals, cur) { if (sel_._v === vals.join("|")) return; const first = sel_.firstChild; sel_.replaceChildren(first, ...vals.map((o) => h("option", { value: o }, o))); sel_.value = cur; sel_._v = vals.join("|"); }

    /* ---- inspector drawer: fields/raw tabs + prev/next over the loaded page ---- */
    let drawerNav = null;
    function openRow(r, keepOpen) {
      const rows = (S.data && S.data.rows) || [];
      const idx = rows.findIndex((x) => x.id === r.id);
      let tab = "fields", ctl = null;
      const body = () => {
        if (tab === "raw") return h("pre", { class: "code", style: { maxHeight: "60vh", overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, JSON.stringify(r, null, 2));
        return h("div", { class: "stack" },
          U.kv([["Bot", r.bot], ["Time", F.isoDT(r.wall)], ["Step", r.iteration], ["Attempt", r.attempt], ["Provider", r.provider || "—"], ["Model", r.model || "—"], ["Status", r.status], ["Action", (r.action || "—") + (r.quantity ? " × " + r.quantity : "")], ["Confidence", r.confidence == null ? "—" : (+r.confidence).toFixed(2)], ["Latency", F.ms(r.latency_ms)]]),
          h("div", null, h("div", { class: "lab" }, "Reasoning"), h("p", { class: "muted", style: { marginTop: "6px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, r.reasoning || "—")),
          r.risk_note ? h("div", null, h("div", { class: "lab" }, "Risk engine"), h("p", { class: "muted", style: { marginTop: "6px", overflowWrap: "anywhere" } }, r.risk_note)) : null,
          r.error ? U.note("bad", r.error) : null,
          h("div", { class: "row" },
            U.drawerLink("#/bots/" + encodeURIComponent(r.bot), "Bot detail →"),
            h("span", { class: "tiny faint" }, "raw record id #" + r.id)));
      };
      const tabSeg = U.seg([{ v: "fields", l: "Fields" }, { v: "raw", l: "Raw JSON" }], "fields", (v) => { tab = v; if (ctl) ctl.body.replaceChildren(body()); });
      const contentDiv = h("div");
      const paintContent = () => contentDiv.replaceChildren(body());
      const step = (d) => {
        const n = curIdx + d;
        if (n < 0 || n >= rows.length) return;
        if (ctl) { const rr = rows[n]; r = rr; ctl.setTitle(`Decision #${rr.id}`); paintContent(); syncNav(rr); }
      };
      let curIdx = idx;
      const nav = h("div", { class: "row", style: { justifyContent: "space-between" } },
        h("div", { class: "row" },
          h("button", { class: "btn btn-icon btn-sm", type: "button", "aria-label": "Newer decision", disabled: idx <= 0, onclick: () => step(-1) }, "↑"),
          h("button", { class: "btn btn-icon btn-sm", type: "button", "aria-label": "Older decision", disabled: idx < 0 || idx >= rows.length - 1, onclick: () => step(1) }, "↓")),
        h("span", { class: "tiny faint" }, `record ${idx + 1} of ${rows.length} in this view`));
      const syncNav = (rr) => {
        const i = rows.findIndex((x) => x.id === rr.id);
        curIdx = i;
        const b = nav.querySelector(".row").children;
        b[0].disabled = i <= 0; b[1].disabled = i < 0 || i >= rows.length - 1;
        nav.querySelector("span").textContent = `record ${i + 1} of ${rows.length} in this view`;
      };
      ctl = Overlay.open({
        kind: "drawer", title: `Decision #${r.id}`,
        render: () => { paintContent(); return h("div", { class: "stack" }, nav, tabSeg, contentDiv); },
      });
      drawerNav = ctl;
    }

    /* ---- grouping: collapse consecutive same bot+status repeats (Sentry model) ---- */
    const SEV = { error: 0, invalid: 1, rate_limited: 1, risk_rejected: 1, hold: 2, ok: 3 };
    function groupedView(rows) {
      const groups = [];
      for (const r of rows) {
        const g = groups[groups.length - 1];
        if (g && g.bot === r.bot && g.status === r.status) g.rows.push(r);
        else groups.push({ bot: r.bot, status: r.status, rows: [r] });
      }
      groups.forEach((g) => { g.sev = SEV[g.status] ?? 4; g.lastT = g.rows[0].wall; });
      groups.sort((a, b) => (a.sev - b.sev) || String(b.lastT).localeCompare(String(a.lastT)));
      return groups;
    }
    const openGroups = new Set();
    function paintGrouped(rows) {
      const groups = groupedView(rows).slice(0, 30);
      const list = h("div", { class: "list" });
      const render = () => {
        list.replaceChildren(...groups.map((g) => {
          const key = g.bot + "|" + g.status + "|" + g.rows[0].id;
          const open = openGroups.has(key);
          const head = h("div", { class: "group-head" + (open ? " open" : ""), role: "button", tabindex: "0",
            onclick: () => { open ? openGroups.delete(key) : openGroups.add(key); render(); },
            onkeydown: (e) => { if (e.key === "Enter") { open ? openGroups.delete(key) : openGroups.add(key); render(); } } },
            U.statusChip(g.status), h("b", null, g.bot), h("span", { class: "cnt" }, "×" + g.rows.length),
            h("span", { class: "tiny faint" }, F.isoTime(g.rows[g.rows.length - 1].wall) + " → " + F.isoTime(g.lastT)),
            h("span", { class: "exp" }, icon("chevron")));
          const kids = open ? g.rows.map((r) => h("div", { class: "item click", style: { paddingLeft: "34px" }, dataset: { "agent-anchor": "decisions.decision-row:" + r.id }, onclick: () => openRow(r) },
            h("span", { class: "tiny faint mono", style: { width: "64px", flex: "none" } }, "#" + r.id),
            h("span", { class: "tiny faint mono", style: { width: "64px", flex: "none" } }, F.isoTime(r.wall)),
            h("div", { style: { minWidth: 0, flex: 1 } }, h("span", { class: "muted" }, (r.action || "—") + (r.quantity ? " × " + r.quantity : ""), " · ", h("span", { class: "faint" }, (r.reasoning || r.error || "").slice(0, 120)))),
            h("span", { class: "tiny faint" }, F.ms(r.latency_ms)))) : [];
          return [head, ...kids];
        }).flat());
      };
      render();
      return list;
    }

    function paint() {
      const d = S.data;
      if (!d) { host.replaceChildren(U.skeleton(5)); paintFacets(); return; }
      const sm = d.summary || {};
      setKids(sumHost, U.chip(F.int(sm.total || 0) + " decisions", "crim"),
        ...Object.keys(sm.by_status || {}).map((k) => h("span", { class: "chip " + ({ ok: "ok", error: "bad", invalid: "warn" }[k] || "") }, k + " " + sm.by_status[k])),
        h("span", { class: "tiny faint" }, "filters are in the URL — copy it to share this view"));
      paintFacets();
      let rows = d.rows || [];
      if (S.q) rows = rows.filter((r) => ((r.reasoning || "") + (r.error || "") + (r.bot || "")).toLowerCase().includes(S.q));
      /* micro-charts over the loaded window (real rows only) */
      const all = d.rows || [];
      const counts = {}; let lat = [];
      for (const r of all) { counts[r.status] = (counts[r.status] || 0) + 1; if (r.latency_ms != null) lat.push(+r.latency_ms); }
      const total = all.length;
      const sevOrder = ["ok", "hold", "invalid", "rate_limited", "risk_rejected", "error"];
      const segCols = { ok: "var(--profit)", hold: "rgba(255,255,255,.35)", invalid: "var(--warn)", rate_limited: "var(--warn)", risk_rejected: "#d9955a", error: "var(--loss)" };
      mixBox.replaceChildren(total ? h("div", null,
        h("div", { class: "row", style: { justifyContent: "space-between", marginBottom: "6px" } },
          h("span", { class: "tiny faint" }, "n = " + total + " loaded"), h("span", { class: "tiny faint" }, "sample-size is the loaded page window")),
        h("div", { class: "bar", style: { height: "14px" } }, sevOrder.filter((s) => counts[s]).map((s) => h("i", { style: { width: (counts[s] / total * 100).toFixed(1) + "%", background: segCols[s], flex: "none", borderRadius: "0" }, title: s + " " + counts[s] }))),
        h("div", { class: "legendrow", style: { marginTop: "8px", display: "flex", gap: "8px", flexWrap: "wrap" } },
          sevOrder.filter((s) => counts[s]).map((s) => h("span", { class: "tiny", style: { color: segCols[s] } }, `${s} ${counts[s]}`))))
        : U.empty("filter", "No rows loaded"));
      const hist = lat.length >= 4 ? M.hist(lat, 10) : [];
      if (hist.length) {
        const cfg = { name: "Latency", items: hist.map((b) => ({ label: b.x0 >= 1000 ? (b.x0 / 1000).toFixed(1) + "s" : Math.round(b.x0) + "ms", value: b.n, color: C.warn, sub: `${Math.round(b.x0)}–${Math.round(b.x1)} ms` })), yFmt: (v) => String(Math.round(v)), tipFmt: (v) => v + " decisions" };
        if (!latBox._c || !latBox.querySelector("canvas")) latBox._c = Charts.bars(latBox, cfg); else latBox._c.update(cfg);
      } else { latBox.replaceChildren(U.empty("clock", "Not enough samples", "Latency histogram needs ≥ 4 rows with measured latency.")); latBox._c = null; }
      if (d.error) host.replaceChildren(U.note("bad", "Could not load decisions: " + d.error));
      else if (!rows.length) host.replaceChildren(U.empty("message", "No decisions match", (sm.total || 0) || (S.bot.length || S.status.length || S.action.length || S.provider.length) ? "Try clearing a facet." : "No LLM decisions have been logged yet — the benchmark is paused."));
      else if (S.grouped) host.replaceChildren(paintGrouped(rows), h("div", { class: "panel-f" }, "Repeats of the same bot+status collapse together — switch to Raw for the flat log."));
      else host.replaceChildren(U.table({ rows, sortable: false, compact: true, onRow: (r) => openRow(r), empty: U.empty("message", "No decisions match", "Try clearing a filter."), rowAttrs: (r) => ({ dataset: { "agent-anchor": "decisions.decision-row:" + r.id } }), cols: [
        { k: "wall", label: "Time", render: (r) => F.isoDT(r.wall) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "iteration", label: "Step", num: true },
        { k: "status", label: "Status", render: (r) => U.statusChip(r.status) }, { k: "action", label: "Action", render: (r) => (r.action || "—") + (r.quantity ? " × " + r.quantity : "") },
        { k: "confidence", label: "Conf.", num: true, render: (r) => r.confidence == null ? "—" : (+r.confidence).toFixed(2) },
        { k: "latency_ms", label: "Latency", num: true, render: (r) => F.ms(r.latency_ms) },
        { k: "reasoning", label: "Reasoning", cls: "wrap", render: (r) => h("span", { class: "muted small" }, (r.reasoning || r.error || "").slice(0, 110)) }] }).el);
      const tot = sm.total || 0, from = tot ? S.offset + 1 : 0, to = Math.min(tot, S.offset + PAGE);
      setKids(pager, h("span", { class: "muted small" }, `${from}–${to} of ${F.int(tot)}`), h("div", { class: "row" },
        h("button", { class: "btn btn-sm", type: "button", id: "dec-prev", disabled: S.offset <= 0, onclick: () => { S.offset = Math.max(0, S.offset - PAGE); load(); window.scrollTo(0, 0); } }, "Previous"),
        h("button", { class: "btn btn-sm", type: "button", id: "dec-next", disabled: to >= tot, onclick: () => { S.offset += PAGE; load(); window.scrollTo(0, 0); } }, "Next")));
    }
    paint(); load(); ctx.every(15000, () => { if (S.offset === 0 && !Overlay.count()) load(); });
  },
});
