/* 18 — Settings (secrets NEVER rendered: presence booleans only) */
App.page("18-settings", {
  title: "Settings",
  kicker: "masked config",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Settings</div>
          <div class="ph-desc">Server configuration as it actually stands. Secret <b>values are
            never sent to this browser</b> — the API only reports whether each key variable
            exists. Nothing here is editable from client storage; config files live on the
            server and in gitignored <span class="mono">.env</span>.</div>
        </div>
        <div class="ph-actions">
          <button class="btn btn-sm" id="st-refresh">↻ Reload</button>
        </div>
      </div>

      <div class="grid-2 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Connections</span></div>
          <div class="panel-body flush" id="st-conn">${App.skeletonRows(4)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">API keys (presence only)</span>
            <span class="badge badge-ok">MASKED</span></div>
          <div class="panel-body flush" id="st-keys">${App.skeletonRows(3)}</div>
        </div>
      </div>

      <div class="grid-2 mb16">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Risk rules</span>
            <span class="panel-sub">llm_side/risk.py</span></div>
          <div class="panel-body" id="st-risk">${App.skeletonRows(4)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Display preferences</span>
            <span class="panel-sub">this browser only</span></div>
          <div class="panel-body col" id="st-prefs">
            <label class="check"><input type="checkbox" id="st-poll" checked>
              Auto-refresh live panels (recommended)</label>
            <label class="field">Default leaderboard sort
              <select id="st-sort"><option value="equity">equity</option>
                <option value="return">return %</option>
                <option value="fills">fills</option></select></label>
            <div class="hint">Preferences are stored in localStorage on this device —
              never synced, never sent to a server.</div>
            <button class="btn btn-sm" id="st-clear">Clear local preferences</button>
          </div>
        </div>
      </div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Benchmark configuration</span>
          <span class="panel-sub">config/benchmark.yaml · read-only view</span></div>
        <div class="panel-body"><pre class="code" id="st-bench">loading…</pre></div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="panel-title">Market configuration</span>
          <span class="panel-sub">config/market.yaml · read-only view</span></div>
        <div class="panel-body"><pre class="code" id="st-market">loading…</pre></div>
      </div>`;

    const PREF = "crimson.prefs";
    const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREF)) || {}; }
                              catch { return {}; } };
    const prefs = loadPrefs();
    if (prefs.sort) view.querySelector("#st-sort").value = prefs.sort;
    if (prefs.poll === false) view.querySelector("#st-poll").checked = false;

    view.querySelector("#st-sort").addEventListener("change", e => {
      const p = loadPrefs(); p.sort = e.target.value;
      localStorage.setItem(PREF, JSON.stringify(p));
      App.toast("Preference saved", "leaderboard sort: " + e.target.value, "ok");
    });
    view.querySelector("#st-poll").addEventListener("change", e => {
      const p = loadPrefs(); p.poll = e.target.checked;
      localStorage.setItem(PREF, JSON.stringify(p));
      App.toast("Preference saved",
        e.target.checked ? "auto-refresh on" : "auto-refresh off", "ok");
    });
    view.querySelector("#st-clear").addEventListener("click", () => {
      localStorage.removeItem(PREF);
      App.toast("Preferences cleared", "local storage reset", "ok");
    });
    view.querySelector("#st-refresh").addEventListener("click", () => load(true));

    async function load(force) {
      let s;
      try { s = await App.getSettings(force); }
      catch (e) {
        view.querySelector("#st-conn").innerHTML =
          `<div class="tbl-empty">Settings unavailable: ${e.message}</div>`;
        return;
      }

      const rows = [
        ["Dashboard port", String(s.dashboard_port), "0.0.0.0 (Render uses $PORT)"],
        ["Gateway URL", s.gateway_url, "engine HTTP interface"],
        ["Repository root", s.root, "server-side path"],
        ["Benchmark state", "PAUSED until START", "no LLM orders before that"],
      ];
      view.querySelector("#st-conn").innerHTML = rows.map(([k, v, sub]) => `
        <div class="list-row"><div class="grow"><b>${k}</b>
          <span class="sub faint" style="display:block">${sub}</span></div>
          <span class="mono small" style="max-width:55%;text-align:right;word-break:break-all">${v}</span></div>`).join("");

      const secrets = s.secret_env_present || {};
      const keys = Object.entries(secrets);
      view.querySelector("#st-keys").innerHTML = keys.length ? keys.map(([k, present]) => `
        <div class="list-row">
          <span class="mono small grow">${k}</span>
          <span class="badge ${present ? "badge-ok" : "badge-warn"}">
            ${present ? "PRESENT" : "NOT SET"}</span>
          <span class="tiny faint">${present ? "value hidden" : "add in server .env"}</span>
        </div>`).join("") + `
        <div class="list-row small muted" style="white-space:normal">
          Values are read server-side only. They never appear in API responses,
          HTML, JavaScript, or Git.</div>`
        : `<div class="tbl-empty">No key variables configured.</div>`;

      const risk = s.risk_rules || {};
      view.querySelector("#st-risk").innerHTML = Object.entries(risk).map(([k, v]) => `
        <div class="row-between mb8"><span class="small muted mono">${k}</span>
        <span class="num small"><b>${typeof v === "object" ? JSON.stringify(v) : v}</b></span></div>`).join("")
        || `<div class="tbl-empty">RiskRules unavailable.</div>`;

      view.querySelector("#st-bench").textContent =
        s.benchmark ? JSON.stringify(s.benchmark, null, 2)
          : (s.config_error || "config/benchmark.yaml not readable");
      view.querySelector("#st-market").textContent =
        s.market ? JSON.stringify(s.market, null, 2)
          : (s.config_error || "config/market.yaml not readable");
    }

    load(true);
  },
});
