#!/usr/bin/env python3
"""TEST-ONLY fake of the ABIDES gateway HTTP API (port 8711 by default).
Random-walk prices, synthetic book. NOT market data - used only to exercise the
dashboard's "engine online" screens. Never ship results from it as real."""
import json, random, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8711
rnd = random.Random(7)
NS = 10**9
OPEN = 1612535400 * NS  # 2021-02-05 14:30 naive
S = dict(t=OPEN + 3600 * NS, mid=100000, halted=False, bars=[], tape=[], fills=[], orders={}, accounts={}, oid=1, fid=1)
S["accounts"]["demo-1"] = dict(name="demo-1", cash_cents=10_000_000, positions={}, reserved_buy_cents=0, short_enabled=False, starting_cash_cents=10_000_000)

def step(sec):
    n = max(1, sec // 10)
    for _ in range(n):
        S["t"] += 10 * NS
        S["mid"] = max(5000, S["mid"] + rnd.choice([-12, -6, -3, 0, 3, 6, 12]) * 1)
        S["tape"].append([S["t"], S["mid"] + rnd.choice([-1, 0, 1]), rnd.randint(1, 60)])
        for o in list(S["orders"].values()):
            px = o["limit_price_cents"]
            if px and ((o["side"] == "buy" and S["mid"] <= px) or (o["side"] == "sell" and S["mid"] >= px)):
                fill(o["account"], o["side"], o["quantity"] - o["filled"], px, o)
    S["tape"] = S["tape"][-3000:]

def fill(acc, side, q, px, o=None):
    a = S["accounts"][acc]; sign = 1 if side == "buy" else -1
    a["cash_cents"] -= sign * q * px + q
    a["positions"]["ABM"] = a["positions"].get("ABM", 0) + sign * q
    S["fills"].append(dict(fill_id=S["fid"], time_ns=S["t"], account=acc, order_id=(o or {}).get("order_id", 0), side=side, quantity=q, price_cents=px, price_usd=px / 100, fee_cents=q, decision_iteration=(o or {}).get("decision_iteration"))); S["fid"] += 1
    if o: o["filled"] = o["quantity"]; o["status"] = "filled"; S["orders"].pop(o["order_id"], None)

def book():
    m = S["mid"]; bids = [[m - 5 - 4 * i, rnd.randint(20, 300)] for i in range(10)]; asks = [[m + 5 + 4 * i, rnd.randint(20, 300)] for i in range(10)]
    return dict(time_ns=S["t"], symbol="ABM", bid_cents=bids[0][0], ask_cents=asks[0][0], mid_cents=m, spread_cents=asks[0][0] - bids[0][0], last_trade_cents=S["tape"][-1][1] if S["tape"] else m, bids=bids, asks=asks, volume_today=sum(t[2] for t in S["tape"]), tape_len=len(S["tape"]))

def bars(iv, n):
    out = {}
    for t, p, q in S["tape"]:
        k = t // (iv * NS) * (iv * NS); b = out.get(k)
        if not b: out[k] = dict(time_ns=k, open=p, high=p, low=p, close=p, volume=q)
        else: b["high"] = max(b["high"], p); b["low"] = min(b["low"], p); b["close"] = p; b["volume"] += q
    return [out[k] for k in sorted(out)][-n:]

def session():
    return dict(open_ns=OPEN, close_ns=OPEN + 6.5 * 3600 * NS if False else int(OPEN + 23400 * NS), stop_ns=int(OPEN + 23460 * NS), next_open_ns=OPEN + 86400 * NS, is_open=OPEN <= S["t"] < OPEN + 23400 * NS, day_index=0, day_date="2021-02-05", days_total=5)

for _ in range(400): step(10)

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, obj, code=200):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == "/health": return self.send(dict(ok=True, halted=S["halted"]))
        if u.path == "/state":
            step(2) if False else None
            return self.send(dict(ready=True, time_ns=S["t"], day_index=0, session=session(), market=book(), bars=bars(int(q.get("bar_interval", [60])[0]), int(q.get("bar_length", [300])[0])), tape=S["tape"][-int(q.get("tape_limit", [100])[0]):], accounts=S["accounts"], orders=list(S["orders"].values()), fills_total=len(S["fills"])))
        if u.path == "/fills": return self.send(dict(fills=S["fills"]))
        if u.path == "/session": return self.send(session())
        self.send(dict(error="nf"), 404)
    def do_POST(self):
        u = urlparse(self.path); n = int(self.headers.get("Content-Length") or 0); b = json.loads(self.rfile.read(n) or b"{}")
        if u.path == "/account":
            S["accounts"][b["name"]] = dict(name=b["name"], cash_cents=int(b["cash_cents"]), positions={}, reserved_buy_cents=0, short_enabled=bool(b.get("short_enabled")), starting_cash_cents=int(b["cash_cents"])); return self.send(dict(ok=True))
        if u.path == "/order":
            if S["halted"]: return self.send(dict(ok=False, error="kill switch engaged: new orders rejected"))
            a = S["accounts"].get(b["account"]); side = b["side"].lower(); q = int(b["quantity"])
            if not a: return self.send(dict(ok=False, error="unknown account"))
            if side == "sell" and not a["short_enabled"] and a["positions"].get("ABM", 0) < q: return self.send(dict(ok=False, error="short selling disabled"))
            px = int(round(float(b["limit_price"]) * 100)) if b.get("limit_price") else None
            o = dict(order_id=S["oid"], account=b["account"], side=side, type=b.get("order_type", "market"), quantity=q, filled=0, limit_price_cents=px, est_reserve_cents=0, status="open", time_ns=S["t"], decision_iteration=b.get("decision_iteration")); S["oid"] += 1
            if b.get("order_type") == "market" or (px and ((side == "buy" and px >= S["mid"] + 5) or (side == "sell" and px <= S["mid"] - 5))): fill(b["account"], side, q, S["mid"] + (5 if side == "buy" else -5), o)
            else: S["orders"][o["order_id"]] = o
            return self.send(dict(ok=True, order_id=o["order_id"]))
        if u.path == "/cancel":
            ok = S["orders"].pop(int(b["order_id"]), None) is not None; return self.send(dict(ok=ok, error=None if ok else "no such order"))
        if u.path == "/cancel_all": c = len(S["orders"]); S["orders"].clear(); return self.send(dict(ok=True, cancelled=c))
        if u.path == "/halt": S["halted"] = True; return self.send(dict(ok=True, halted=True))
        if u.path == "/resume": S["halted"] = False; return self.send(dict(ok=True, halted=False))
        if u.path == "/advance":
            step(int(b.get("seconds") or 60)); return self.send(dict(ok=True, time_ns=S["t"], session=session()))
        self.send(dict(error="nf"), 404)

ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
