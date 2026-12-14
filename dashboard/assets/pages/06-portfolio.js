/* 06 — Portfolio */
App.page("06-portfolio", {
  title: "Portfolio",
  kicker: "accounts · equity",
  async render(view) {
    view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="ph-title">Portfolio</div>
          <div class="ph-desc">Live engine accounts (cash, positions, equity) plus the recorded
            benchmark equity curves. All values are computed from gateway state and
            <span class="mono">data/results</span> — nothing is estimated.</div>
        </div>
        <div class="ph-actions"><span class="badge badge-neutral">ENGINE + RECORDED</span></div>
      </div>

      <div class="grid-4 mb16" id="pf-stats"></div>

      <div class="panel mb16">
        <div class="panel-head"><span class="panel-title">Engine accounts</span>
          <span class="paper badge badge-sim">PAPER</span>
          <div class="panel-actions">
            <button class="btn btn-sm" id="pf-create">+ Paper account ($100k)</button>
          </div>
        </div>
        <div class="panel-body flush"><div class="table-wrap">
          <table class="tbl" id="pf-accts"><thead><tr>
            <th>Account</th><th class="num">Cash</th><th class="num">Positions</th>
            <th class="num">Position value</th><th class="num">Equity</th>
            <th class="num">Start</th><th class="num">Total P&amp;L</th>
          </tr></thead><tbody>${App.emptyTable(7, "Loading…")}</tbody></table>
        </div></div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Recorded equity curves</span>
            <span class="badge badge-neutral">RECORDED</span></div>
          <div class="panel-body" style="padding:8px 10px">
            <canvas id="pf-chart" style="width:100%;height:250px;display:block"></canvas>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">Equity table (latest)</span></div>
          <div class="panel-body flush"><div class="table-wrap" style="max-height:280px">
            <table class="tbl" id="pf-eq"><thead><tr>
              <th>Bot</th><th class="num">Cash</th><th class="num">Position</th>
              <th class="num">Equity</th><th class="num">Return</th>
            </tr></thead><tbody>${App.emptyTable(5, "Loading…")}</tbody></table>
          </div></div>
        </div>
      </div>`;

    const F = App.fmt;

    function drawCurves(series) {
      const cv = view.querySelector("#pf-chart");
      if (!cv) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = cv.clientWidth || 500, H = cv.clientHeight || 250;
      cv.width = W * dpr; cv.height = H * dpr;
      const ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (!series.length) {
        ctx.fillStyle = "#5C5C66"; ctx.font = "12px sans-serif";
        ctx.fillText("No recorded equity data.", 14, H / 2); return;
      }
      const pad = { l: 8, r: 66, t: 8, b: 18 };
      const pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
      let hi = -Infinity, lo = Infinity, maxLen = 0;
      series.forEach(s => {
        s.pts.forEach(p => { hi = Math.max(hi, p); lo = Math.min(lo, p); });
        maxLen = Math.max(maxLen, s.pts.length);
      });
      if (hi === lo) { hi += 1; lo -= 1; }
      const X = i => pad.l + (maxLen <= 1 ? 0 : i / (maxLen - 1)) * pw;
      const Y = v => pad.t + (hi - v) / (hi - lo) * ph;

      ctx.strokeStyle = "rgba(41,37,44,.7)";
      ctx.fillStyle = "#5C5C66";
      ctx.font = "10px ui-monospace, monospace";
      for (let i = 0; i <= 4; i++) {
        const v = lo + (hi - lo) * i / 4;
        const y = Math.round(Y(v)) + .5;
        ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
        ctx.fillText("$" + Math.round(v).toLocaleString(), W - pad.r + 5, y + 3);
      }
      const palette = ["#C8102E", "#26C281", "#E8A33D", "#92929D", "#FF7A93",
                       "#5CD6C0", "#D0D3DB", "#B48CD9".replace("B48CD9", "C9A227")];
      series.forEach((s, si) => {
        ctx.strokeStyle = palette[si % palette.length];
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        s.pts.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
        ctx.stroke();
        ctx.fillStyle = palette[si % palette.length];
        ctx.fillText(s.name.slice(0, 12), W - pad.r + 5,
          Y(s.pts[s.pts.length - 1]) + 3);
      });
      ctx.lineWidth = 1;
    }

    async function refresh() {
      // engine accounts
      let st = null;
      try { st = await App.api("/api/market"); } catch { /* offline */ }
      const accts = (st && st.accounts) || {};
      const names = Object.keys(accts);
      const mid = ((st && st.market) || {}).mid_cents || 0;
      const tb = view.querySelector("#pf-accts tbody");

      let totalEq = 0, totalStart = 0, anyPos = 0;
      if (!names.length) {
        tb.innerHTML = App.emptyTable(7,
          st && st.connected ? "No accounts yet — create a paper account to start."
                             : "Engine offline — accounts unavailable.");
      } else {
        tb.innerHTML = names.map(n => {
          const a = accts[n];
          const cash = (a.cash_cents || 0) / 100;
          const pos = a.positions || {};
          const syms = Object.keys(pos);
          let pval = 0;
          syms.forEach(sym => { pval += (pos[sym] || 0) * (sym === ((st.market || {}).symbol) ? mid : 0) / 100; });
          const eq = cash + pval;
          const start = (a.starting_cash_cents || 0) / 100;
          const pnl = eq - start;
          totalEq += eq; totalStart += start; anyPos += syms.length;
          return `<tr>
            <td><b class="mono">${n}</b></td>
            <td class="num">${F.money(cash)}</td>
            <td class="num">${syms.length ? syms.map(s => `${s}:${pos[s]}`).join(", ") : "flat"}</td>
            <td class="num">${F.money(pval)}</td>
            <td class="num"><b>${F.money(eq)}</b></td>
            <td class="num faint">${F.money(start)}</td>
            <td class="num ${F.signClass(pnl)}">${F.money(pnl)}</td></tr>`;
        }).join("");
      }

      // stats
      let lb = null;
      try { lb = await App.api("/api/summary"); } catch { /* */ }
      const recCount = lb ? (lb.leaderboard || []).length : 0;
      const stats = [
        ["Engine equity", names.length ? F.money(totalEq) : "—",
          names.length ? `${names.length} account(s)` : "no accounts"],
        ["Engine P&L", names.length && totalStart ? F.money(totalEq - totalStart) : "—",
          "vs equal starting cash"],
        ["Open positions", String(anyPos), "across engine accounts"],
        ["Recorded agents", String(recCount), "in data/results"],
      ];
      view.querySelector("#pf-stats").innerHTML = stats.map(([l, v, sub]) => `
        <div class="stat"><div class="stat-label">${l}</div>
        <div class="stat-value" style="font-size:19px">${v}</div>
        <div class="stat-sub">${sub}</div></div>`).join("");

      // recorded equity
      try {
        const eq = await App.api("/api/equity");
        const byBot = {};
        (eq.equity || []).forEach(r => {
          (byBot[r.bot] = byBot[r.bot] || []).push(+r.equity);
        });
        const series = Object.entries(byBot).map(([name, pts]) => ({ name, pts }));
        drawCurves(series);

        const latest = {};
        (eq.equity || []).forEach(r => { latest[r.bot] = r; });
        const start = (lb && lb.config && lb.config.starting_cash_usd) || 100000;
        const rows = Object.values(latest);
        view.querySelector("#pf-eq tbody").innerHTML = rows.length ? rows.map(r => {
          const ret = ((+r.equity - start) / start) * 100;
          return `<tr><td><b>${r.bot}</b></td>
            <td class="num">${F.money(r.cash)}</td>
            <td class="num">${F.money((+r.equity) - (+r.cash))}</td>
            <td class="num">${F.money(r.equity)}</td>
            <td class="num ${F.signClass(ret)}">${F.pct(ret)}</td></tr>`;
        }).join("") : App.emptyTable(5, "No recorded equity rows.");
      } catch (e) {
        view.querySelector("#pf-eq tbody").innerHTML =
          App.emptyTable(5, "Equity unavailable: " + e.message);
        drawCurves([]);
      }
    }

    view.querySelector("#pf-create").addEventListener("click", async () => {
      try {
        const r = await App.api("/api/account", {
          method: "POST",
          body: { name: "pf" + Math.floor(Math.random() * 900 + 100), cash_cents: 10000000 },
        });
        if (r.error) App.toast("Rejected", r.error, "err");
        else App.toast("Account created", r.name + " · $100,000.00", "ok");
        refresh();
      } catch (e) { App.toast("Failed", e.message, "err"); }
    });

    refresh();
    App.poll(refresh, 4000);
  },
});
