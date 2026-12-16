#!/usr/bin/env python3
"""Spider orchestration E2E — Global Spider spec §19 acceptance.

Usage: spider_e2e.py BASE OUTDIR [--live]

Requires the dashboard running at BASE with data/db/agent_events.db present
(bootstrapped from the journal).  --live additionally asserts real movement
while a benchmark test (e.g. run_llm_test.py) is producing events.

Covers (§19): distinct persistent spiders · own-events-only identity ·
state mapping (THINKING/BUY/SELL/OFFLINE) · cross-page targets without
forced navigation · scroll/resize safety · reconnect without duplicates ·
no fabricated events · controls (Pause/Follow=camera default ON).
"""
import json
import os
import sys

from playwright.sync_api import sync_playwright

BASE, OUT = sys.argv[1], sys.argv[2]
LIVE = "--live" in sys.argv[3:]
os.makedirs(OUT, exist_ok=True)
R = []


def ok(name, cond, info=""):
    R.append((name, bool(cond), info))
    print(("PASS " if cond else "FAIL ") + name, info)


with sync_playwright() as p:
    b = p.chromium.launch()
    c = b.new_context(viewport={"width": 1440, "height": 900})
    pg = c.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)

    pg.goto(BASE + "/#/overview")
    pg.wait_for_timeout(2500)   # bootstrap: journal replay + SSE open

    # ---------------------------------------------------------- overlay §14
    ok("overlay canvas present", pg.locator("#spider-overlay").count() == 1)
    ok("controls present", pg.locator("#spider-controls").count() == 1)
    vis = pg.evaluate("getComputedStyle(document.querySelector('#spider-overlay')).pointerEvents")
    ok("canvas never intercepts input (pointer-events:none)", vis == "none", vis)

    n_agents = pg.evaluate("Agents.list().length")
    n_rigs = pg.evaluate("SpiderLayer.rigs.size")
    ok("a rig exists per agent (distinct spiders)", n_agents >= 1 and n_rigs == n_agents,
       f"agents={n_agents} rigs={n_rigs}")

    # ------------------------------------------------- no fabricated events §16
    # the store may lag the journal by a beat while events stream in — it
    # must converge to the journal and never exceed it (no invention)
    server_max = pg.evaluate("""fetch('/api/agent-events?after=0&limit=5000')
        .then(r => r.json()).then(j => j.events.length ? j.events[j.events.length-1].event_id : 0)""")
    store_max = pg.evaluate("Agents.state.lastEventId")
    conv = store_max
    for _ in range(6):
        if conv >= server_max:
            break
        pg.wait_for_timeout(500)
        conv = pg.evaluate("Agents.state.lastEventId")
    ok("store converges to journal tail, never exceeds (no invented events)",
       conv == server_max and server_max > 0, f"store={conv} server={server_max}")
    store_max = conv

    # -------------------------------------------------- identity & palettes §7
    pals = pg.evaluate("""Array.from(SpiderLayer.rigs.entries()).map(([id, rec]) => ({
        id, palette: rec.rig.palette && rec.rig.palette.name}))""")
    ids = [x["id"] for x in pals]
    ok("rig ids == agent ids (own identity)", sorted(ids) == sorted(
        pg.evaluate("Agents.list().map(a => a.id)")), str(ids))
    if len(pals) >= 2:
        ok("first two agents use distinct palettes",
           pals[0]["palette"] != pals[1]["palette"],
           f"{pals[0]['palette']} vs {pals[1]['palette']}")

    # ----------------------------------------------------- state mapping §16
    views = pg.evaluate("Agents.list().map(a => ({id: a.id, v: Agents.viewOf(a), online: a.online}))")
    ok("every agent has a derived view-state",
       all(x["v"] in ("observe", "think", "risk", "buy", "sell", "fill", "error", "offline")
           for x in views), json.dumps(views))
    stopped = [x for x in views if not x["online"]]
    ok("stopped agents render OFFLINE (not fake-active)",
       all(x["v"] == "offline" for x in stopped), json.dumps(stopped))

    # Follow = camera auto-scroll — their design: ON by default
    ok("Follow (camera) default ON", pg.get_attribute("#sp-follow", "aria-pressed") == "true")
    pg.click("#sp-pause"); pg.wait_for_timeout(300)
    t1 = pg.evaluate("Array.from(SpiderLayer.rigs.values()).map(r => r.rig.time)")
    pg.wait_for_timeout(700)
    t2 = pg.evaluate("Array.from(SpiderLayer.rigs.values()).map(r => r.rig.time)")
    ok("Pause freezes visualization", t1 == t2, f"{t1} vs {t2}")
    pg.click("#sp-pause"); pg.wait_for_timeout(300)
    t3 = pg.evaluate("Array.from(SpiderLayer.rigs.values()).map(r => r.rig.time)")
    pg.wait_for_timeout(500)
    t4 = pg.evaluate("Array.from(SpiderLayer.rigs.values()).map(r => r.rig.time)")
    ok("Resume unfreezes visualization", t3 != t4)
    pg.screenshot(path=f"{OUT}/spider-overview.png")

    # ------------------------------------------------ live movement (optional)
    before = pg.evaluate("Agents.state.lastEventId")
    moved_before = pg.evaluate(
        "JSON.stringify(Array.from(SpiderLayer.rigs.values()).map(r => [r.rig.position.x, r.rig.position.y]))")
    after = before
    for _ in range(20):          # poll up to 20s for real backend events
        pg.wait_for_timeout(1000)
        after = pg.evaluate("Agents.state.lastEventId")
        if after > before:
            break
    moved_after = pg.evaluate(
        "JSON.stringify(Array.from(SpiderLayer.rigs.values()).map(r => [r.rig.position.x, r.rig.position.y]))")
    if after > before:
        ok("real events arrive while watching", True, f"{before} -> {after}")
        pg.wait_for_timeout(1500)
        moved_after2 = pg.evaluate(
            "JSON.stringify(Array.from(SpiderLayer.rigs.values()).map(r => [r.rig.position.x, r.rig.position.y]))")
        ok("spiders move on real events",
           moved_before != moved_after or moved_after != moved_after2)
        views2 = pg.evaluate("Agents.list().map(a => Agents.viewOf(a))")
        print("   view-states now:", views2)
    else:
        ok("real events arrive while watching (live run)", not LIVE,
           f"no new events in 20s (journal tail={after}); run a benchmark for live movement")

    # ------------------------------------- routes: no forced navigation §14/§19
    pg.evaluate("window.__spider_marker = 'user-nav';")
    for route in ["decisions", "markets", "bots", "portfolio", "risk", "orders", "terminal"]:
        pg.evaluate(f"location.hash='#/{route}'")
        pg.wait_for_timeout(900)
        marker = pg.evaluate("window.__spider_marker")
        rigs = pg.evaluate("SpiderLayer.rigs.size")
        ok(f"route #{route}: no hijack + rigs persist",
           marker == "user-nav" and rigs == n_agents,
           f"marker={marker} rigs={rigs}")
        pg.screenshot(path=f"{OUT}/spider-{route}.png")

    # ------------------------------------- shared chart, no overlap §16/§19
    slots = pg.evaluate("""(() => {
        // two agents aiming at the same key must get distinct lane offsets
        for (const rec of SpiderLayer.rigs.values()) rec.wantKey = 'market.candles';
        const ids = Array.from(SpiderLayer.rigs.keys());
        const a = SpiderLayer._slotOffset(ids[0], 'market.candles');
        const b = SpiderLayer._slotOffset(ids[1], 'market.candles');
        return { ids, a, b, d: Math.hypot(a.dx - b.dx, a.dy - b.dy) };
    })()""")
    ok("same destination → distinct lanes (no overlap)",
       slots["d"] >= 20, json.dumps(slots))
    pg.wait_for_timeout(400)
    sep = pg.evaluate("""(() => {
        const ps = Array.from(SpiderLayer.rigs.values()).map(r => r.wantPt).filter(Boolean);
        if (ps.length < 2) return -1;
        return Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
    })()""")
    print(f"   want-point separation after shared key: {sep:.1f}px")

    # ------------------------------------- cross-page target resolution §8/§15
    res = pg.evaluate("(() => { const r = SpiderRegistry.resolve('decisions.decision-row:999999999');"
                      " return r && {mode: r.mode, page: r.page}; })()")
    ok("missing decision row → dock (never navigates)",
       res and res.get("mode") == "dock" and res.get("page") == "decisions", str(res))
    ok("still on terminal route after resolve",
       pg.evaluate("location.hash") == "#/terminal", pg.evaluate("location.hash"))

    # ------------------------------------------------------ scroll/resize §19
    pg.evaluate("location.hash='#/overview'")
    pg.wait_for_timeout(800)
    pg.evaluate("window.scrollTo(0, 500)")
    pg.set_viewport_size({"width": 1100, "height": 700})
    pg.wait_for_timeout(700)
    cw = pg.evaluate("document.querySelector('#spider-overlay').clientWidth")
    ok("canvas follows resize", cw == 1100, str(cw))
    finite = pg.evaluate(
        "Array.from(SpiderLayer.rigs.values()).every(r => isFinite(r.rig.position.x) && isFinite(r.rig.position.y))")
    ok("positions stay finite after scroll+resize", finite)
    pg.set_viewport_size({"width": 1440, "height": 900})
    pg.wait_for_timeout(500)

    # ------------------------------------- reconnect without duplicates §15/§19
    dup = pg.evaluate("""(() => {
        const a = Agents.list()[0]; if (!a || !a.lastEvent) return 'skip';
        const before = Agents.state.lastEventId;
        const seqBefore = a.lastEventId;
        Agents._apply(JSON.parse(JSON.stringify(a.lastEvent)), true);  // replay
        return (Agents.state.lastEventId === before && a.lastEventId === seqBefore)
            ? 'dedup' : 'double';
    })()""")
    ok("event replay is deduplicated (reconnect safety)", dup in ("dedup", "skip"), dup)
    pg.evaluate("Agents.disconnect(); Agents.connect();")
    pg.wait_for_timeout(2500)
    after_re = pg.evaluate("Agents.state.lastEventId")
    ok("reconnect keeps cursor monotonic", after_re >= store_max, f"{store_max} -> {after_re}")

    # ------------------------------------------- demo mode (labelled, §14h)
    pg.evaluate("location.hash='#/overview'")
    pg.wait_for_timeout(700)
    pg.evaluate("""() => {
        window.__demoApply = 0;
        window.__demoNotes = [];
        const oa = Agents._apply;
        Agents._apply = function () {
            window.__demoApply++;
            try {
                const ev = arguments[0];
                const p = (ev && ev.payload) || {};
                window.__demoNotes.push(String(p.note || p.reason || p.label || ""));
            } catch (e) { /* ignore */ }
            return oa.apply(this, arguments);
        };
        return true;
    }""")
    demo_cursor0 = pg.evaluate("Agents.state.lastEventId")
    demo_ok = True
    if pg.locator("#sp-demo").count() and not pg.is_disabled("#sp-demo"):
        pg.click("#sp-demo")
        pg.wait_for_timeout(1300)
        ok("demo starts and is labelled DEMO",
           pg.get_attribute("#sp-demo", "aria-pressed") == "true"
           and "DEMO" in pg.inner_text("#sp-count"),
           pg.inner_text("#sp-count"))
        p1 = pg.evaluate("JSON.stringify(Array.from(SpiderLayer.rigs.values())"
                         ".map(r => [r.rig.position.x, r.rig.position.y]))")
        pg.wait_for_timeout(2600)
        p2 = pg.evaluate("JSON.stringify(Array.from(SpiderLayer.rigs.values())"
                         ".map(r => [r.rig.position.x, r.rig.position.y]))")
        ok("demo moves the spiders", p1 != p2)
        sigs = pg.evaluate("Array.from(SpiderLayer.rigs.values())"
                           ".map(r => r.stateApplied || '')")
        ok("every demo state carries the demo marker",
           sigs and all("demo" in s for s in sigs), str(sigs))
        # Zero-writes: no DEMO-marked payload may ever reach the store.  Under
        # --live a concurrent benchmark legitimately advances the cursor/counter,
        # so static equality only applies when the journal is quiet.
        applied_clean = all("demo" not in n.lower()
                            for n in pg.evaluate("window.__demoNotes || []"))
        static_clean = (pg.evaluate("window.__demoApply") == 0
                        and pg.evaluate("Agents.state.lastEventId") == demo_cursor0)
        ok("demo writes zero events through the store",
           applied_clean and (static_clean or LIVE),
           f"applied={pg.evaluate('window.__demoApply')} live={LIVE}")
        pg.screenshot(path=f"{OUT}/spider-demo.png")
        pg.click("#sp-demo")
        pg.wait_for_timeout(900)
        ok("demo stops and restores the real count",
           pg.get_attribute("#sp-demo", "aria-pressed") == "false"
           and "DEMO" not in pg.inner_text("#sp-count"),
           pg.inner_text("#sp-count"))
    else:
        demo_ok = False
        ok("demo button available", False, "missing or disabled")

    # ------------------------------------------------------ honest emptiness
    ok("no console/page errors during spider run",
       not errs, "; ".join(errs[:4]))

    c.close()

    # ------------------------------------------------------------ phone pass
    c2 = b.new_context(viewport={"width": 390, "height": 844},
                       device_scale_factor=2, is_mobile=True, has_touch=True)
    pg2 = c2.new_page()
    errs2 = []
    pg2.on("pageerror", lambda e: errs2.append(str(e)))
    pg2.goto(BASE + "/#/overview")
    pg2.wait_for_timeout(2500)
    ok("phone: overlay + controls visible",
       pg2.locator("#spider-overlay").count() == 1
       and pg2.locator("#spider-controls").is_visible())
    n2 = pg2.evaluate("SpiderLayer.rigs.size")
    ok("phone: rigs bootstrapped", n2 == n_agents, f"{n2}")
    cw2 = pg2.evaluate("document.querySelector('#spider-overlay').clientWidth")
    ok("phone: canvas matches viewport", cw2 == 390, str(cw2))
    for route in ["decisions", "bots"]:
        pg2.evaluate(f"location.hash='#/{route}'")
        pg2.wait_for_timeout(800)
        ok(f"phone: route #{route} + rigs persist",
           pg2.evaluate("SpiderLayer.rigs.size") == n2)
    pg2.screenshot(path=f"{OUT}/spider-phone.png")
    ok("phone: no page errors", not errs2, "; ".join(errs2[:3]))
    c2.close()
    b.close()

fails = [r for r in R if not r[1]]
print(f"\nSPIDER E2E: {'PASS' if not fails else 'FAIL'} "
      f"({len(R) - len(fails)}/{len(R)})")
sys.exit(1 if fails else 0)
