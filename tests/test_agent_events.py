#!/usr/bin/env python3
"""Unit tests: agent-event journal + broker fill instrumentation (spec §9/§10/§12/§17).

Standalone (no pytest):  python3 tests/test_agent_events.py
Uses a TEMP journal DB — never touches data/db/agent_events.db.
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "lumibot_side"))   # gateway_client etc.

from llm_side.agent_events import AgentJournal, EVENT_TYPES  # noqa: E402

R = []


def ok(name, cond, info=""):
    R.append((name, bool(cond), info))
    print(("PASS " if cond else "FAIL ") + name, info)


def main() -> int:
    tmp = tempfile.mkdtemp(prefix="agent_events_test_")
    db = os.path.join(tmp, "journal.db")
    j = AgentJournal(db_path=db)

    # ---------------------------------------------------------- record/seq
    e1 = j.record(agent_id="bot_a", event_type="iteration.started",
                  status="started", iteration=1)
    e2 = j.record(agent_id="bot_a", event_type="llm.request.started",
                  status="started", iteration=1, attempt=1,
                  payload={"model": "m", "prompt_chars": 10})
    e3 = j.record(agent_id="bot_b", event_type="iteration.started",
                  status="started", iteration=1)
    ok("record returns event ids", None not in (e1, e2, e3) and e3 > e2 > e1,
       f"{e1},{e2},{e3}")

    tail = j.tail(after_id=0)
    ok("tail ordered ascending with payloads",
       [x["event_type"] for x in tail] ==
       ["iteration.started", "llm.request.started", "iteration.started"]
       and tail[1]["payload"]["model"] == "m",
       str([x["event_type"] for x in tail]))
    seqs = [x["agent_seq"] for x in tail if x["agent_id"] == "bot_a"]
    ok("agent_seq monotonic per agent", seqs == [1, 2], str(seqs))

    # seq continues ACROSS runs (spec §10 UNIQUE(agent_id, agent_seq))
    j.set_run_id("run-B")
    e4 = j.record(agent_id="bot_a", event_type="iteration.completed",
                  status="completed", iteration=1)
    row = [x for x in j.tail(0) if x["event_id"] == e4][0]
    ok("seq continues across runs (no reset collision)",
       row["agent_seq"] == 3 and row["run_id"] == "run-B",
       f"seq={row['agent_seq']} run={row['run_id']}")

    # ------------------------------------------------------- never raises §17
    r_bad = j.record(agent_id="bot_a", event_type="not.a.real.event")
    ok("unknown vocabulary → None, never raises", r_bad is None)
    r_bad2 = j.record(agent_id="", event_type="iteration.started")
    ok("empty agent_id rejected without raising", r_bad2 is None)
    j2 = AgentJournal(db_path=os.path.join(tmp, "nonexistent_dir", "x.db"))
    ok("journal opens lazily, creates dirs",
       j2.record(agent_id="z", event_type="agent.started",
                 status="started") is not None)

    # ------------------------------------------------------------ filters
    only_b = [x for x in j.tail(0, agent_id="bot_b")]
    ok("agent filter", len(only_b) == 1 and only_b[0]["agent_id"] == "bot_b")
    run_b = j.tail(0, run_id="run-B")
    ok("run filter", len(run_b) == 1 and run_b[0]["event_id"] == e4)
    after = j.tail(after_id=e2)
    ok("after filter", all(x["event_id"] > e2 for x in after) and len(after) >= 2)

    # ------------------------------------------------------------- states
    st = j.states(run_id="run-B")
    ok("states: latest run agents", set(st["agents"].keys()) == {"bot_a"},
       str(list(st["agents"].keys())))
    ok("states: engine heartbeat on", st["engine_online"] is True)

    # stopped agent must read offline even with fresh timestamp (§16)
    j3 = AgentJournal(db_path=os.path.join(tmp, "j3.db"))
    j3.record(agent_id="s1", event_type="agent.started", status="started")
    j3.record(agent_id="s1", event_type="agent.stopped", status="stopped")
    st3 = j3.states()
    ok("agent.stopped → online:false (OFFLINE)",
       st3["agents"]["s1"]["online"] is False, str(st3["agents"]["s1"]))

    # ------------------------------------------------------------ threads
    def writer(n):
        for i in range(20):
            j3.record(agent_id=f"t{n}", event_type="iteration.started",
                      status="started", iteration=i)

    ths = [threading.Thread(target=writer, args=(k,)) for k in range(4)]
    [t.start() for t in ths]
    [t.join() for t in ths]
    rows = j3.tail(0, agent_id="t0")
    ok("threaded records keep unique per-agent seqs",
       len(rows) == 20 and len({r["agent_seq"] for r in rows}) == 20,
       f"{len(rows)} rows")

    # ------------------------------------------- broker fills (spec §12)
    try:
        from abides_broker import AbidesBroker          # lumibot_side on path
        import abides_broker as brk
        from lumibot.entities import Asset, Order

        bj = AgentJournal(db_path=os.path.join(tmp, "broker.db"))
        brk.journal = bj          # patch the module-level singleton

        class FakeClient:
            def __init__(self):
                self.next_id = 900

            def submit_order(self, **kw):
                self.next_id += 1
                return {"ok": True, "order_id": self.next_id}

            def state(self, **kw):
                return {"market": {"mid_cents": 10000}, "orders": []}

            def fills_since(self, idx):
                return {"fills": self._fills[idx:]}

            def cancel_order(self, *a, **k):
                return {"ok": True}

        fc = FakeClient()
        broker = AbidesBroker(fc, "acct_x", data_source=object())
        order = Order(strategy="s", asset=Asset(symbol="ABM"),
                      quantity=10, side=Order.OrderSide.BUY,
                      order_type=Order.OrderType.LIMIT, limit_price=10.0)
        order.crimson_agent = "mock_bot"
        order.crimson_decision_iteration = 7
        broker._submit_order(order)
        evs = bj.tail(0)
        ok("submit → started + accepted",
           [e["event_type"] for e in evs] ==
           ["order.submit.started", "order.accepted"]
           and evs[0]["iteration"] == 7 and evs[0]["agent_id"] == "mock_bot",
           str([e["event_type"] for e in evs]))

        # partial fill then full fill (distinct events, §12/§19)
        fc._fills = [
            {"fill_id": 1, "order_id": order.identifier, "account": "acct_x",
             "quantity": 4, "price_usd": 10.0},
            {"fill_id": 2, "order_id": order.identifier, "account": "acct_x",
             "quantity": 6, "price_usd": 10.1},
        ]
        broker.sync_fills()
        evs = bj.tail(0)
        fills = [e for e in evs if e["event_type"].startswith("order.")
                 and e["event_type"] in ("order.partial_fill", "order.filled")]
        ok("partial ≠ full fill (two distinct events)",
           [e["event_type"] for e in fills] ==
           ["order.partial_fill", "order.filled"]
           and fills[0]["payload"]["cumulative"] == 4
           and fills[1]["payload"]["cumulative"] == 10,
           str([(e["event_type"], e["payload"]["cumulative"]) for e in fills]))

        # gateway refusal → order.rejected, never accepted
        class RefuseClient(FakeClient):
            def submit_order(self, **kw):
                return {"ok": False, "error": "kill switch active"}

        bj2 = AgentJournal(db_path=os.path.join(tmp, "broker2.db"))
        brk.journal = bj2
        rb = AbidesBroker(RefuseClient(), "acct_y", data_source=object())
        o2 = Order(strategy="s", asset=Asset(symbol="ABM"), quantity=5,
                   side=Order.OrderSide.SELL,
                   order_type=Order.OrderType.LIMIT, limit_price=9.0)
        o2.crimson_agent = "broken_bot"
        raised = False
        try:
            rb._submit_order(o2)
        except ValueError:
            raised = True
        evs2 = bj2.tail(0)
        ok("refused order → rejected (not accepted)",
           raised and [e["event_type"] for e in evs2] ==
           ["order.submit.started", "order.rejected"]
           and evs2[-1]["status"] == "rejected",
           str([e["event_type"] for e in evs2]))

        # no crimson_agent (baseline orders) → NO events at all
        bj3 = AgentJournal(db_path=os.path.join(tmp, "broker3.db"))
        brk.journal = bj3
        nb = AbidesBroker(FakeClient(), "acct_z", data_source=object())
        o3 = Order(strategy="s", asset=Asset(symbol="ABM"), quantity=5,
                   side=Order.OrderSide.BUY,
                   order_type=Order.OrderType.LIMIT, limit_price=9.0)
        nb._submit_order(o3)
        ok("orders without agent attribution emit nothing (baselines)",
           bj3.tail(0) == [], str(bj3.tail(0)))
    except Exception as e:  # noqa: BLE001
        ok("broker instrumentation suite", False, repr(e))

    fails = [x for x in R if not x[1]]
    print(f"\nAGENT EVENTS UNIT: {'PASS' if not fails else 'FAIL'} "
          f"({len(R) - len(fails)}/{len(R)})")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
