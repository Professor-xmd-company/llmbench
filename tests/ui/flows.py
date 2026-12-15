#!/usr/bin/env python3
"""Functional flows against the TEST gateway (tests/ui/fake_gateway.py)."""
import sys
from playwright.sync_api import sync_playwright
BASE, OUT = sys.argv[1], sys.argv[2]
R = []
def ok(n, c, i=""): R.append((n, bool(c))); print(("PASS " if c else "FAIL ") + n, i)
with sync_playwright() as p:
    b = p.chromium.launch(); c = b.new_context(viewport={"width":1440,"height":900}); pg = c.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    pg.goto(BASE + "/#/terminal"); pg.wait_for_timeout(2500)
    ok("engine online chip", "online" in pg.inner_text("#chip-engine").lower())
    # market buy
    pg.fill('input[aria-label="Quantity"]', "5"); pg.click(".oform > button.btn-lg"); pg.wait_for_timeout(400)
    ok("confirm modal shown", pg.locator(".ov.modal").count() == 1); pg.screenshot(path=f"{OUT}/flow-confirm.png")
    pg.click("#confirm-ok"); pg.wait_for_timeout(2500)
    ok("toast accepted", "accepted" in pg.inner_text("#toasts"), pg.inner_text("#toasts")[:60])
    pg.click('.tabs button[data-tab=trades]'); pg.wait_for_timeout(300)
    ok("fill listed in trade history", pg.locator(".t-tabs tbody tr").count() >= 1)
    pg.click('.tabs button[data-tab=positions]'); pg.wait_for_timeout(300); ok("position listed", pg.locator(".t-tabs tbody tr").count() >= 1)
    # sell more than held -> disabled with reason
    pg.click(".seg.buy-sell button >> nth=1"); pg.fill('input[aria-label="Quantity"]', "999"); pg.wait_for_timeout(200)
    ok("oversell disabled with reason", pg.is_disabled(".oform > button.btn-lg") and "short selling" in pg.inner_text(".oform").lower())
    # limit buy far below market -> open order -> cancel
    pg.click(".seg.buy-sell button >> nth=0"); pg.click(".seg >> nth=2 >> button >> nth=1") if False else None
    pg.locator(".oform .seg").nth(1).locator("button").nth(1).click(); pg.fill('input[aria-label="Quantity"]', "3"); pg.fill('input[aria-label="Limit price"]', "950.00"); pg.wait_for_timeout(200)
    pg.click(".oform > button.btn-lg"); pg.click("#confirm-ok"); pg.wait_for_timeout(2500)
    pg.click('.tabs button[data-tab=open]'); pg.wait_for_timeout(300); ok("open order listed", pg.locator(".t-tabs tbody tr").count() == 1)
    pg.screenshot(path=f"{OUT}/flow-open-order.png", full_page=True)
    pg.click(".t-tabs tbody .btn-danger"); pg.wait_for_timeout(2500); pg.click('.tabs button[data-tab=open]'); pg.wait_for_timeout(300)
    ok("order cancelled", pg.locator(".t-tabs tbody tr").count() == 0 or "No open orders" in pg.inner_text(".t-tabs"))
    # click book price -> limit
    pg.locator(".book .brow.bid").first.click(); pg.wait_for_timeout(200); ok("book click fills limit", float(pg.input_value('input[aria-label="Limit price"]') or 0) > 0)
    # timeframe + zoom
    pg.click(".seg button:text('5m')"); pg.wait_for_timeout(2500); pg.click('button[aria-label="Zoom in"]'); pg.click('button[aria-label="Fit chart"]')
    pg.mouse.move(600, 500); pg.wait_for_timeout(300); ok("crosshair tooltip", pg.locator(".chart .tip").first.is_visible()); pg.screenshot(path=f"{OUT}/flow-crosshair.png")
    # new account
    pg.click("button:has-text('New account')"); pg.wait_for_timeout(300); pg.fill('.ov input[aria-label="Account name"]', "bot-x"); pg.click("#acct-create"); pg.wait_for_timeout(2500)
    ok("account created + selectable", "bot-x" in pg.inner_text(".oform select") or pg.input_value(".oform select") == "bot-x")
    # kill switch
    pg.goto(BASE + "/#/risk"); pg.wait_for_timeout(1800); pg.click("#btn-halt"); pg.wait_for_timeout(300); pg.screenshot(path=f"{OUT}/flow-halt-dialog.png"); pg.click("#confirm-ok"); pg.wait_for_timeout(3500)
    ok("kill chip appears", not pg.locator("#chip-kill.hide").count()); ok("resume enabled", pg.is_enabled("#btn-resume"))
    pg.goto(BASE + "/#/terminal"); pg.wait_for_timeout(2500); ok("terminal order disabled while halted", pg.is_disabled(".oform > button.btn-lg") and "kill switch" in pg.inner_text(".oform").lower())
    pg.goto(BASE + "/#/risk"); pg.wait_for_timeout(1500); pg.click("#btn-resume"); pg.wait_for_timeout(3500); ok("resumed", pg.locator("#chip-kill.hide").count() == 1)
    # simulator advance
    pg.goto(BASE + "/#/simulator"); pg.wait_for_timeout(1800); t0 = pg.inner_text(".panel:has-text('Status') dl"); pg.click("button:text('+5 min')"); pg.wait_for_timeout(3800)
    ok("sim advanced time", pg.inner_text(".panel:has-text('Status') dl") != t0)
    # orders & portfolio pages show data
    pg.goto(BASE + "/#/orders"); pg.wait_for_timeout(1800); pg.click('.tabs button[data-tab=fills]'); pg.wait_for_timeout(300); ok("orders fills table", pg.locator("tbody tr").count() >= 1)
    pg.goto(BASE + "/#/portfolio"); pg.wait_for_timeout(2000); ok("portfolio live accounts", "live" in pg.inner_text("main"))
    ok("no js errors", not errs, errs[:3]); b.close()
print("FAILED:", [n for n, k in R if not k])
