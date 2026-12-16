/* ============================================================================
   VIEW-ONLY guard.  The dashboard is a live showcase of what the agents do.
   People can navigate, scroll, filter, open drawers and export CSV; they can
   NOT place/cancel orders, create accounts, halt/resume trading, drive the
   simulator clock or toggle models.  Agents trade; humans watch.

   Defence in depth: the server refuses the same actions with HTTP 403
   (dashboard/server.py, LLMBENCH_READONLY).  This file only makes the UI honest
   (locked look + a clear message) and stops the click before it is sent.
   ========================================================================== */
"use strict";
(() => {
  window.VIEW_ONLY = true;                       // locked until the server says otherwise
  const LOCK_CSS = [
    '[data-agent-anchor="orders.ticket"] button', '[data-agent-anchor="orders.ticket"] input',
    '[data-agent-anchor="orders.ticket"] select', '[data-agent-anchor="orders.ticket"] label',
    "#btn-halt", "#btn-resume", "#acct-create",
    "#sim-start", "#sim-pause", "#sim-to-close",
    "#simulator button", "#simulator select", "#simulator input",
    "#risk button.btn-danger", "#risk button.btn-primary",
    "#bots .switch", "#bots .switch input",
    "#chip-kill", ".btn-danger",
  ].join(",");
  const LOCK_TEXT = /place order|buy abm|sell abm|new account|create account|cancel all|cancel order|halt trading|resume trading|engage kill|advance market|start auto|pause auto|run to close/i;

  function locked(el) {
    if (!window.VIEW_ONLY || !el || !el.closest) return false;
    if (el.closest("#spider-controls")) return false;            // spider camera controls stay usable
    const t = el.closest("button, input, select, label.switch, [role=button], .btn, a.btn");
    if (!t) return false;
    try { if (t.matches(LOCK_CSS)) return true; } catch (e) { /* ignore */ }
    return LOCK_TEXT.test((t.textContent || t.getAttribute("aria-label") || "").trim());
  }
  let lastToast = 0;
  function deny(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const now = Date.now();
    if (now - lastToast > 2500 && window.Toast) {
      lastToast = now;
      Toast.show("View-only: the agents trade automatically. You can browse, scroll and export.", "warn");
    }
  }
  for (const ev of ["click", "pointerdown", "mousedown", "touchstart", "submit", "change", "input", "focusin"]) {
    document.addEventListener(ev, (e) => { if (locked(e.target)) deny(e); }, true);
  }
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && locked(e.target)) deny(e);
  }, true);

  /* locked look: dim + not-allowed cursor, re-applied after every re-render */
  let raf = 0;
  function paint() {
    raf = 0;
    if (!window.VIEW_ONLY) return;
    const nodes = document.querySelectorAll("#view button, #view input, #view select, #view label.switch, #ov-root button, header button, .top .chip");
    for (const n of nodes) {
      const on = locked(n);
      if (on && !n.hasAttribute("data-vo")) {
        n.setAttribute("data-vo", "1");
        n.setAttribute("aria-disabled", "true");
        n.title = "View-only — agents act automatically";
        if (/INPUT|SELECT/.test(n.tagName)) n.tabIndex = -1;
      }
    }
  }
  const sched = () => { if (!raf) raf = requestAnimationFrame(paint); };
  new MutationObserver(sched).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("hashchange", sched);

  const st = document.createElement("style");
  st.textContent = '[data-vo]{opacity:.42!important;cursor:not-allowed!important;filter:saturate(.5)}';
  document.head.appendChild(st);

  fetch("/api/mode", { cache: "no-store" }).then((r) => r.json()).then((j) => {
    window.VIEW_ONLY = j && j.read_only !== false;
    if (!window.VIEW_ONLY) document.querySelectorAll("[data-vo]").forEach((n) => { n.removeAttribute("data-vo"); n.removeAttribute("aria-disabled"); });
    sched();
  }).catch(() => { /* keep locked */ });
})();
