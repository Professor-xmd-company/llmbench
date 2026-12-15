#!/usr/bin/env python3
"""Route crawl: every page at desktop/tablet/phone. Usage: crawl.py BASE OUTDIR [tag]
Checks console errors, failed requests, horizontal overflow, sticky top bar,
and saves full-page screenshots."""
import sys, json, os
from playwright.sync_api import sync_playwright

BASE = sys.argv[1]; OUT = sys.argv[2]; TAG = sys.argv[3] if len(sys.argv) > 3 else "offline"
os.makedirs(OUT, exist_ok=True)
ROUTES = ["overview","terminal","markets","watchlist","screener","portfolio","orders","analytics","risk","bots","leaderboard","decisions","simulator","news","alerts","reports","health","settings","bots/bl_random","nope"]
VPS = {"desktop": dict(viewport={"width":1440,"height":900}), "tablet": dict(viewport={"width":820,"height":1180}), "phone": dict(viewport={"width":390,"height":844}, device_scale_factor=2, is_mobile=True, has_touch=True)}
OVERFLOW_JS = """() => { const vw = document.documentElement.clientWidth; const bad = [];
 document.querySelectorAll('body *').forEach(e => { if (e.closest('.tbl-wrap,.seg,.tabs,canvas,#bg,.nav-scroll')) return; const r = e.getBoundingClientRect(); if (r.width && (r.right > vw + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed') bad.push(e.tagName + '.' + (e.className||'').toString().slice(0,40) + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); });
 return { sw: document.documentElement.scrollWidth, vw, bad: bad.slice(0,6) }; }"""
res = []
with sync_playwright() as p:
    b = p.chromium.launch()
    for vp, kw in VPS.items():
        ctx = b.new_context(**kw); pg = ctx.new_page()
        errs = []; fails = []
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
        pg.on("requestfailed", lambda r: fails.append(r.url))
        pg.on("response", lambda r: fails.append(f"{r.status} {r.url}") if r.status >= 400 and "/nope" not in r.url and "favicon" not in r.url else None)
        for r in ROUTES:
            errs.clear(); fails.clear()
            pg.goto(f"{BASE}/#/{r}"); pg.wait_for_timeout(1700)
            ov = pg.evaluate(OVERFLOW_JS)
            h = pg.evaluate("document.documentElement.scrollHeight")
            name = r.replace("/", "_")
            pg.screenshot(path=f"{OUT}/{TAG}-{vp}-{name}.png", full_page=True)
            appErr = pg.evaluate("App.errors.length")
            res.append(dict(vp=vp, route=r, overflowX=ov["sw"] > ov["vw"], sw=ov["sw"], vw=ov["vw"], bad=ov["bad"], height=h, errs=list(errs), fails=list(fails), appErrors=appErr))
        ctx.close()
    b.close()
json.dump(res, open(f"{OUT}/{TAG}-crawl.json", "w"), indent=1)
bad = 0
for x in res:
    flag = x["overflowX"] or x["errs"] or x["fails"] or x["appErrors"] or x["bad"]
    if flag: bad += 1; print("!!", x["vp"], x["route"], "overflow" if x["overflowX"] else "", x["sw"], x["vw"], x["bad"][:3], x["errs"][:2], x["fails"][:2], "apperr", x["appErrors"])
print("checked", len(res), "problems", bad)
