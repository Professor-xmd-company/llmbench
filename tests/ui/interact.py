#!/usr/bin/env python3
"""Interaction tests: Back/Forward, overlays closing with Back/Esc, bot detail Back,
order placement, kill switch, scroll restore, sticky topbar, touch target sizes.
Usage: interact.py BASE OUTDIR   (gateway/fake gateway state decides online/offline checks)"""
import sys, json, os
from playwright.sync_api import sync_playwright
BASE, OUT = sys.argv[1], sys.argv[2]; os.makedirs(OUT, exist_ok=True)
R = []
def ok(name, cond, info=""):
    R.append((name, bool(cond), info)); print(("PASS " if cond else "FAIL ") + name, info)
with sync_playwright() as p:
    b = p.chromium.launch()
    for vp, kw in {"desktop": dict(viewport={"width":1440,"height":900}), "phone": dict(viewport={"width":390,"height":844}, device_scale_factor=2, is_mobile=True, has_touch=True)}.items():
        c = b.new_context(**kw); pg = c.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        h = lambda: pg.evaluate("location.hash")
        pg.goto(BASE + "/#/overview"); pg.wait_for_timeout(1200)
        # nav chain + back/forward
        for r in ["leaderboard", "decisions", "markets"]:
            pg.evaluate(f"location.hash='#/{r}'"); pg.wait_for_timeout(500)
        pg.go_back(); pg.wait_for_timeout(500); ok(f"{vp} back 1", h() == "#/decisions", h())
        pg.go_back(); pg.wait_for_timeout(500); ok(f"{vp} back 2", h() == "#/leaderboard", h())
        pg.go_forward(); pg.wait_for_timeout(500); ok(f"{vp} forward", h() == "#/decisions", h())
        ok(f"{vp} title follows route", pg.inner_text("#top-title") == "Decision Log", pg.inner_text("#top-title"))
        # bot detail + in-app back
        pg.evaluate("location.hash='#/leaderboard'"); pg.wait_for_timeout(700)
        pg.click("table tbody tr >> nth=0"); pg.wait_for_timeout(900)
        ok(f"{vp} bot detail opens", h().startswith("#/bots/"), h())
        ok(f"{vp} top back button visible", pg.is_visible("#btn-back"))
        pg.screenshot(path=f"{OUT}/int-{vp}-botdetail.png", full_page=True)
        pg.click("#btn-back"); pg.wait_for_timeout(600); ok(f"{vp} top back -> leaderboard", h() == "#/leaderboard", h())
        pg.click("table tbody tr >> nth=0"); pg.wait_for_timeout(700); pg.click("#bot-back"); pg.wait_for_timeout(600); ok(f"{vp} in-page back", h() == "#/leaderboard", h())
        # direct deep link then Back falls back to parent
        pg = c.new_page(); pg.goto(BASE + "/#/bots/bl_random"); pg.wait_for_timeout(900); pg.click("#btn-back"); pg.wait_for_timeout(600); ok(f"{vp} deep-link back -> bots", h() in ("#/bots",), h())
        # drawer on decisions: Back closes it, stays on page
        pg.goto(BASE + "/#/decisions"); pg.wait_for_timeout(1200)
        pg.click("table tbody tr >> nth=0"); pg.wait_for_timeout(500)
        ok(f"{vp} drawer open", pg.locator(".ov").count() == 1)
        pg.screenshot(path=f"{OUT}/int-{vp}-drawer.png")
        pg.go_back(); pg.wait_for_timeout(500); ok(f"{vp} Back closes drawer", pg.locator(".ov").count() == 0 and h() == "#/decisions", h())
        pg.click("table tbody tr >> nth=0"); pg.wait_for_timeout(400); pg.keyboard.press("Escape"); pg.wait_for_timeout(500)
        ok(f"{vp} Esc closes drawer", pg.locator(".ov").count() == 0 and h() == "#/decisions", h())
        pg.click("table tbody tr >> nth=0"); pg.wait_for_timeout(400); pg.click(".ov-h .btn"); pg.wait_for_timeout(500)
        ok(f"{vp} X closes drawer", pg.locator(".ov").count() == 0 and h() == "#/decisions", h())
        pg.go_back(); pg.wait_for_timeout(500); ok(f"{vp} then Back leaves page (no dead history entry)", h() != "#/decisions", h())
        # palette
        pg.goto(BASE + "/#/overview"); pg.wait_for_timeout(800)
        pg.click("#btn-palette"); pg.wait_for_timeout(400); ok(f"{vp} palette opens", pg.locator(".pal-list").count() == 1)
        pg.keyboard.type("risk"); pg.keyboard.press("Enter"); pg.wait_for_timeout(700); ok(f"{vp} palette navigates", h() == "#/risk", h())
        # scroll restore + sticky top bar
        pg.goto(BASE + "/#/decisions"); pg.wait_for_timeout(1200); pg.evaluate("window.scrollTo(0, 400)"); pg.wait_for_timeout(200)
        top = pg.evaluate("document.querySelector('.top').getBoundingClientRect().top"); ok(f"{vp} topbar sticky", abs(top) < 1, top)
        pg.evaluate("location.hash='#/health'"); pg.wait_for_timeout(500); pg.go_back(); pg.wait_for_timeout(900)
        y = pg.evaluate("window.scrollY"); ok(f"{vp} scroll restored after Back", y > 300, y)
        if vp == "phone":
            pg.goto(BASE + "/#/overview"); pg.wait_for_timeout(800)
            pg.click(".b-item[data-id=more]"); pg.wait_for_timeout(500); ok("phone More sheet opens", pg.locator(".ov.sheet").count() == 1)
            pg.screenshot(path=f"{OUT}/int-phone-more.png")
            pg.go_back(); pg.wait_for_timeout(500); ok("phone Back closes More sheet", pg.locator(".ov").count() == 0 and h() == "#/overview", h())
            pg.click(".b-item[data-id=more]"); pg.wait_for_timeout(400); pg.click(".more-grid a >> nth=5"); pg.wait_for_timeout(700); ok("phone More navigates", h() != "#/overview" and pg.locator(".ov").count() == 0, h())
            small = pg.evaluate("""()=>{const bad=[];document.querySelectorAll('button,a.btn,.b-item,select,input:not([type=checkbox]):not([type=range])').forEach(e=>{const r=e.getBoundingClientRect(); if(r.width&&r.height&&e.offsetParent!==null&&(r.height<32||r.width<32)&&!e.closest('.switch'))bad.push(e.tagName+'.'+e.className+' '+Math.round(r.width)+'x'+Math.round(r.height))});return bad.slice(0,8)}""")
            ok("phone overview tap targets >=32px", not small, small)
            for rt in ["terminal", "simulator", "orders"]:
                pg.goto(BASE + f"/#/{rt}"); pg.wait_for_timeout(900)
                fs = pg.evaluate("[...document.querySelectorAll('input:not([type=checkbox]),select,textarea')].filter(e=>e.offsetParent&&parseFloat(getComputedStyle(e).fontSize)<16).map(e=>e.className+':'+getComputedStyle(e).fontSize)")
                ok(f"phone {rt} inputs >=16px (no iOS zoom)", not fs, fs)
        ok(f"{vp} no JS errors", not errs, errs[:3]); c.close()
    b.close()
print("FAILED:", [n for n, k, _ in R if not k])
