#!/usr/bin/env node
/* Unit tests: Agents client store event→view-state mapping (spec §16/§19).
 * Standalone: node tests/test_agent_client.js   (no browser, no network) */
"use strict";
const fs = require("fs");
const path = require("path");

let pass = 0, fail = 0;
const ok = (name, cond, info) => {
  if (cond) { pass++; console.log("PASS " + name, info || ""); }
  else { fail++; console.log("FAIL " + name, info || ""); }
};

/* minimal browser-ish globals before loading the store */
global.window = global;
global.EventSource = undefined;      // connect() must tolerate its absence
global.fetch = () => Promise.reject(new Error("no network in unit test"));
const src = fs.readFileSync(
  path.join(__dirname, "..", "dashboard", "assets", "js", "agents.js"), "utf8");
/* strict-mode eval keeps `const Agents` inside the eval scope — export it */
eval(src + "\n;globalThis.Agents = Agents;");

let seq = 0;
const ev = (agent_id, event_type, status, extra) =>
  Object.assign({
    event_id: ++seq, run_id: "unit-run", agent_id, agent_seq: seq,
    event_type, status, occurred_at: "2026-01-01T00:00:00Z",
    ts: Date.now() / 1000, iteration: 1, attempt: null,
    correlation_id: null, target_key: "bots.agent-card:" + agent_id,
    payload: null,
  }, extra || {});

const A = "mock_bot";

Agents._apply(ev(A, "agent.started", "started"), true);
ok("agent.started → online + observe",
   Agents.get(A).online && Agents.viewOf(Agents.get(A)) === "observe");

Agents._apply(ev(A, "llm.request.started", "started",
  { target_key: "llm.streaming:" + A + ":1:1" }), true);
ok("llm.request.started → THINKING (only source of think)",
   Agents.viewOf(Agents.get(A)) === "think");

Agents._apply(ev(A, "llm.request.completed", "completed"), true);
ok("llm.request.completed → back to observe",
   Agents.viewOf(Agents.get(A)) === "observe");

Agents._apply(ev(A, "risk.evaluated", "rejected", { target_key: "risk-meter" }), true);
ok("risk rejected → risk state", Agents.viewOf(Agents.get(A)) === "risk");

Agents._apply(ev(A, "risk.evaluated", "approved", { target_key: "risk-meter" }), true);
ok("risk approved → observe", Agents.viewOf(Agents.get(A)) === "observe");

Agents._apply(ev(A, "order.submit.started", "started",
  { target_key: "orders.ticket", payload: { side: "buy", quantity: 5 } }), true);
ok("order.submit.started buy → BUY",
   Agents.viewOf(Agents.get(A)) === "buy" &&
   Agents.get(A).viewNote.includes("buy 5"), Agents.get(A).viewNote);

Agents._apply(ev(A, "order.accepted", "accepted",
  { payload: { order_id: "1" } }), true);
ok("order.accepted keeps BUY (not a new state)",
   Agents.viewOf(Agents.get(A)) === "buy");

Agents._apply(ev(A, "order.filled", "filled",
  { target_key: "orders.fills", payload: { quantity: 5, total: 5 } }), true);
ok("order.filled → fill state", Agents.viewOf(Agents.get(A)) === "fill");

Agents._apply(ev(A, "order.submit.started", "started",
  { payload: { side: "sell", quantity: 3 } }), true);
Agents._apply(ev(A, "order.rejected", "rejected",
  { payload: { error: "kill switch active" } }), true);
ok("order.rejected → error (≠ success fill)",
   Agents.viewOf(Agents.get(A)) === "error" &&
   Agents.get(A).viewNote.includes("kill switch"),
   Agents.get(A).viewNote);

Agents._apply(ev(A, "decision.invalid", "invalid",
  { payload: { error: "no JSON object found" },
    target_key: "decisions.decision-row:9" }), true);
ok("decision.invalid → error", Agents.viewOf(Agents.get(A)) === "error");

Agents._apply(ev(A, "iteration.started", "started"), true);
ok("iteration.started → observe (error cleared by real event)",
   Agents.viewOf(Agents.get(A)) === "observe");

Agents._apply(ev(A, "portfolio.synced", "synced",
  { target_key: "portfolio.equity:" + A, payload: { equity: 100000 } }), true);
ok("portfolio.synced → observe (no fake action)",
   Agents.viewOf(Agents.get(A)) === "observe");

Agents._apply(ev(A, "agent.stopped", "stopped"), true);
ok("agent.stopped → OFFLINE",
   Agents.viewOf(Agents.get(A)) === "offline" && !Agents.get(A).online);

/* reconnect safety: replaying an old event must not change anything */
const before = Agents.state.lastEventId;
const replay = { event_id: 1, agent_id: A, event_type: "llm.request.started",
  status: "started", ts: Date.now() / 1000, payload: null,
  target_key: "x", iteration: 1 };
Agents._apply(replay, true);
ok("stale event_id replay is ignored (no dup apply)",
   Agents.state.lastEventId === before && Agents.viewOf(Agents.get(A)) === "offline",
   `cursor ${Agents.state.lastEventId}`);

/* partial vs full fill notes differ (spec §19) */
const B = "bot_b";
Agents._apply(ev(B, "agent.started", "started"), true);
Agents._apply(ev(B, "order.partial_fill", "partial",
  { payload: { quantity: 4, total: 10 } }), true);
const partialNote = Agents.get(B).viewNote;
Agents._apply(ev(B, "order.filled", "filled",
  { payload: { quantity: 6, total: 10 } }), true);
const fullNote = Agents.get(B).viewNote;
ok("partial fill ≠ full fill (distinct notes)",
   partialNote.includes("4/10") && fullNote.includes("6") &&
   !fullNote.includes("/"), `${partialNote} vs ${fullNote}`);

console.log(`\nAGENT CLIENT UNIT: ${fail ? "FAIL" : "PASS"} (${pass}/${pass + fail})`);
process.exit(fail ? 1 : 0);
