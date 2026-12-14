"""JSON HTTP API exposing the MarketController to the Lumibot side.

Stdlib-only (http.server).  All handlers take the controller lock, so kernel
steps, order submission and snapshots are strictly serialized: the kernel is
only ever touched while paused.
"""

from __future__ import annotations

import json
import logging
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional
from urllib.parse import parse_qs, urlparse

logger = logging.getLogger("llmbench.api")


def _json(code: int, obj: Any) -> bytes:
    return json.dumps(obj, default=str).encode()


class _Handler(BaseHTTPRequestHandler):
    controller = None  # set by serve()

    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:  # quiet
        logger.debug(fmt, *args)

    # ---------------- helpers ----------------
    def _send(self, code: int, obj: Any) -> None:
        body = _json(code, obj)
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode() or "{}")
        except Exception:
            return {}

    # ---------------- GET ----------------
    def do_GET(self) -> None:  # noqa: N802
        try:
            url = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            c = self.controller

            if url.path == "/health":
                return self._send(200, {"ok": True, "time_ns": c.time_ns,
                                        "day": c.day_index,
                                        "halted": bool(getattr(c, "halted", False))})

            if url.path == "/session":
                return self._send(200, c.session_info())

            if url.path == "/state":
                return self._send(
                    200,
                    c.state(
                        tape_limit=int(q.get("tape_limit", 500)),
                        bar_interval_s=int(q.get("bar_interval", 60)),
                        bar_length=int(q.get("bar_length", 400)),
                    ),
                )

            if url.path == "/bars":
                return self._send(
                    200,
                    {
                        "bars": c.bars(
                            interval_s=int(q.get("interval_s", 60)),
                            length=int(q.get("length", 300)),
                        )
                    },
                )

            if url.path == "/fills":
                return self._send(200, {"fills": c.fills_since(int(q.get("since", 0)))})

            if url.path == "/all_fills":
                return self._send(200, {"fills": c.all_fills()})

            if url.path == "/debug":
                gw = c.gateway
                k = c.kernel
                queued = []
                if k is not None:
                    for t, (_s, _r, m) in list(k.messages.queue):
                        o = getattr(m, "order", None)
                        if o is not None and int(getattr(o, "order_id", 0) or 0) >= 900_000_000:
                            queued.append({"time_ns": int(t), "type": m.type(),
                                           "order_id": int(o.order_id)})
                return self._send(200, {
                    "now_ns": c.time_ns,
                    "day_done": bool(getattr(k, "day_done", False)) if k else None,
                    "order_meta": getattr(gw, "order_meta", {}),
                    "gateway_open_orders": list(getattr(gw, "orders", {}).keys()),
                    "queued_bot_orders": queued,
                    "fills_total": len(getattr(gw, "fills", [])),
                    "messages_processed": int(getattr(k, "ttl_messages", 0)) if k else 0,
                })

            return self._send(404, {"error": f"unknown path {url.path}"})
        except Exception as e:
            logger.exception("GET %s failed", self.path)
            return self._send(500, {"error": str(e)})

    # ---------------- POST ----------------
    def do_POST(self) -> None:  # noqa: N802
        try:
            url = urlparse(self.path)
            body = self._body()
            c = self.controller

            if url.path == "/account":
                return self._send(
                    200,
                    c.create_account(
                        name=body["name"],
                        cash_cents=int(body["cash_cents"]),
                        short_enabled=bool(body.get("short_enabled", False)),
                    ),
                )

            if url.path == "/order":
                return self._send(200, c.submit_order(**body))

            if url.path == "/cancel":
                return self._send(
                    200, c.cancel_order(account=body["account"], order_id=int(body["order_id"]))
                )

            if url.path == "/halt":
                with c.lock:
                    c.halted = True
                return self._send(200, {"ok": True, "halted": True,
                                        "effect": "new orders rejected; "
                                                  "pending orders stay open "
                                                  "unless cancel_orders is set"})

            if url.path == "/resume":
                with c.lock:
                    c.halted = False
                return self._send(200, {"ok": True, "halted": False})

            if url.path == "/cancel_all":
                acct = body.get("account")
                return self._send(200, c.cancel_all_orders(acct))

            if url.path == "/advance":
                if "to_ns" in body and body["to_ns"] is not None:
                    target = int(body["to_ns"])
                elif "seconds" in body and body["seconds"] is not None:
                    target = c.time_ns + int(float(body["seconds"]) * 1_000_000_000)
                elif "to_next_open" in body and body["to_next_open"]:
                    info = c.session_info()
                    nxt = info.get("next_open_ns")
                    if nxt is None:
                        return self._send(200, {"days_exhausted": True, "time_ns": c.time_ns})
                    target = int(nxt)
                else:
                    return self._send(400, {"error": "advance needs to_ns|seconds|to_next_open"})
                result = c.advance_to(target)
                result["time_ns"] = c.time_ns
                result["session"] = c.session_info()
                return self._send(200, result)

            return self._send(404, {"error": f"unknown path {url.path}"})
        except KeyError as e:
            return self._send(400, {"error": f"missing field {e}"})
        except Exception as e:
            logger.exception("POST %s failed", self.path)
            return self._send(500, {"error": str(e)})


def serve(controller: Any, host: str = "0.0.0.0", port: int = 8711) -> ThreadingHTTPServer:
    _Handler.controller = controller
    httpd = ThreadingHTTPServer((host, port), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, name="abides-api", daemon=True)
    thread.start()
    logger.info("ABIDES gateway API listening on %s:%s", host, port)
    return httpd
