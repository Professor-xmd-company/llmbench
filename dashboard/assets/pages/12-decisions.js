App.page({
  id: "decisions", path: "decisions", title: "Decision Log", group: "Benchmark", icon: "message", nav: true,
  mount(ctx) {
    const el = ctx.el, PAGE = 25;
    const S = { bot: "", status: "", action: "", q: "", offset: 0, data: null, loading: true };
    const sumHost = h("div", { class: "row" }), host = h("div"), pager = h("div", { class: "row", style: { justifyContent: "space-between", padding: "12px 16px" } });
    const sel = (key, label, opts) => h("select", { class: "select", "aria-label": label, onchange: (e) => { S[key] = e.target.value; S.offset = 0; load(); } }, h("option", { value: "" }, label), ...opts.map((o) => h("option", { value: o }, o)));
    const selBot = sel("bot", "All bots", []), selSt = sel("status", "All statuses", ["ok", "hold", "invalid", "error"]), selAc = sel("action", "All actions", []);
    const q = h("input", { class: "input grow", placeholder: "Search reasoning…", "aria-label": "Search reasoning", oninput: (e) => { S.q = e.target.value.toLowerCase(); paint(); } });
    el.append(U.pageHead("Decision Log", "Every decision an LLM bot proposed, what the risk engine did with it, and why.", [U.csvBtn("decisions", "Export CSV")]), sumHost,
      h("div", { class: "mt" }, U.panel("Decisions", { icon: "message", body: [h("div", { class: "toolbar", style: { marginBottom: "12px" } }, selBot, selSt, selAc, q), host], flush: false })), h("div", null, pager));
    let seq = 0;
    async function load() {
      const my = ++seq; S.loading = true; paint();
      const p = new URLSearchParams({ limit: PAGE, offset: S.offset }); for (const k of ["bot", "status", "action"]) if (S[k]) p.set(k, S[k]);
      const r = await api("/api/decisions?" + p);
      if (my !== seq) return;
      S.loading = false; S.data = r.ok ? r.data : { rows: [], summary: { total: 0 }, error: r.error }; paint();
    }
    function fillOpts(sel_, vals, cur) { if (sel_._v === vals.join("|")) return; const first = sel_.firstChild; sel_.replaceChildren(first, ...vals.map((o) => h("option", { value: o }, o))); sel_.value = cur; sel_._v = vals.join("|"); }
    function openRow(r) {
      Overlay.open({ kind: "drawer", title: `Decision #${r.id}`, render: () => h("div", { class: "stack" }, U.kv([["Bot", r.bot], ["Time", F.isoDT(r.wall)], ["Step", r.iteration], ["Attempt", r.attempt], ["Provider", r.provider || "—"], ["Model", r.model || "—"], ["Status", r.status], ["Action", (r.action || "—") + (r.quantity ? " × " + r.quantity : "")], ["Confidence", r.confidence == null ? "—" : (+r.confidence).toFixed(2)], ["Latency", F.ms(r.latency_ms)]]),
        h("div", null, h("div", { class: "lab" }, "Reasoning"), h("p", { class: "muted", style: { marginTop: "6px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, r.reasoning || "—")),
        r.risk_note ? h("div", null, h("div", { class: "lab" }, "Risk engine"), h("p", { class: "muted", style: { marginTop: "6px", overflowWrap: "anywhere" } }, r.risk_note)) : null,
        r.error ? U.note("bad", r.error) : null) });
    }
    function paint() {
      const d = S.data;
      if (!d) { host.replaceChildren(U.skeleton(5)); return; }
      const sm = d.summary || {};
      fillOpts(selBot, sm.bots || [], S.bot); fillOpts(selAc, sm.actions || [], S.action);
      setKids(sumHost, U.chip(F.int(sm.total || 0) + " decisions", "crim"), ...Object.keys(sm.by_status || {}).map((k) => h("span", { class: "chip " + ({ ok: "ok", error: "bad", invalid: "warn" }[k] || "") }, k + " " + sm.by_status[k])));
      let rows = d.rows || [];
      if (S.q) rows = rows.filter((r) => ((r.reasoning || "") + (r.error || "") + (r.bot || "")).toLowerCase().includes(S.q));
      if (d.error) host.replaceChildren(U.note("bad", "Could not load decisions: " + d.error));
      else host.replaceChildren(U.table({ rows, sortable: false, compact: true, onRow: openRow, empty: U.empty("message", "No decisions match", (sm.total || 0) ? "Try clearing a filter." : "No LLM decisions have been logged yet — the benchmark is paused."), cols: [{ k: "wall", label: "Time", render: (r) => F.isoDT(r.wall) }, { k: "bot", label: "Bot", render: (r) => h("b", null, r.bot) }, { k: "iteration", label: "Step", num: true }, { k: "status", label: "Status", render: (r) => U.statusChip(r.status) }, { k: "action", label: "Action", render: (r) => (r.action || "—") + (r.quantity ? " × " + r.quantity : "") }, { k: "confidence", label: "Conf.", num: true, render: (r) => r.confidence == null ? "—" : (+r.confidence).toFixed(2) }, { k: "latency_ms", label: "Latency", num: true, render: (r) => F.ms(r.latency_ms) }, { k: "reasoning", label: "Reasoning", cls: "wrap", render: (r) => h("span", { class: "muted small" }, (r.reasoning || r.error || "").slice(0, 110)) }] }).el);
      const total = sm.total || 0, from = total ? S.offset + 1 : 0, to = Math.min(total, S.offset + PAGE);
      setKids(pager, h("span", { class: "muted small" }, `${from}–${to} of ${F.int(total)}`), h("div", { class: "row" }, h("button", { class: "btn btn-sm", type: "button", id: "dec-prev", disabled: S.offset <= 0, onclick: () => { S.offset = Math.max(0, S.offset - PAGE); load(); window.scrollTo(0, 0); } }, "Previous"), h("button", { class: "btn btn-sm", type: "button", id: "dec-next", disabled: to >= total, onclick: () => { S.offset += PAGE; load(); window.scrollTo(0, 0); } }, "Next")));
    }
    paint(); load(); ctx.every(15000, () => { if (S.offset === 0 && !Overlay.count()) load(); });
  },
});
