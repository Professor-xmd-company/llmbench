"""Thin HTTP client for the ABIDES gateway API (Lumibot side)."""

from __future__ import annotations

import time
from typing import Any, Dict, Optional

import requests


class GatewayError(RuntimeError):
    pass


class GatewayClient:
    def __init__(self, base_url: str = "http://127.0.0.1:8711", timeout: float = 120.0,
                 retries: int = 3, backoff: float = 0.5):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.retries = retries
        self.backoff = backoff

    # ------------------------------------------------------------------
    def _request(self, method: str, path: str, json_body: Optional[dict] = None,
                 params: Optional[dict] = None) -> Any:
        last_err: Optional[Exception] = None
        for attempt in range(self.retries):
            try:
                resp = requests.request(
                    method, self.base_url + path, json=json_body,
                    params=params, timeout=self.timeout,
                )
                resp.raise_for_status()
                return resp.json()
            except Exception as e:  # noqa: BLE001 - retry any transport/API failure
                last_err = e
                time.sleep(self.backoff * (2 ** attempt))
        raise GatewayError(f"{method} {path} failed after {self.retries} retries: {last_err}")

    # ------------------------------------------------------------------
    def health(self) -> Dict[str, Any]:
        return self._request("GET", "/health")

    def state(self, tape_limit: int = 500, bar_interval: int = 60,
              bar_length: int = 400) -> Dict[str, Any]:
        return self._request(
            "GET", "/state",
            params={"tape_limit": tape_limit, "bar_interval": bar_interval,
                    "bar_length": bar_length},
        )

    def session(self) -> Dict[str, Any]:
        return self._request("GET", "/session")

    def bars(self, interval_s: int = 60, length: int = 300) -> Dict[str, Any]:
        return self._request("GET", "/bars", params={"interval_s": interval_s, "length": length})

    def fills_since(self, index: int) -> Dict[str, Any]:
        return self._request("GET", "/fills", params={"since": index})

    def create_account(self, name: str, cash_cents: int, short_enabled: bool = False) -> Dict[str, Any]:
        return self._request("POST", "/account", json_body={
            "name": name, "cash_cents": cash_cents, "short_enabled": short_enabled,
        })

    def submit_order(self, account: str, side: str, quantity: int,
                     order_type: str = "market",
                     limit_price: Optional[float] = None,
                     decision_iteration: Optional[int] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {
            "account": account, "side": side, "quantity": quantity,
            "order_type": order_type,
        }
        if limit_price is not None:
            body["limit_price"] = limit_price
        if decision_iteration is not None:
            body["decision_iteration"] = int(decision_iteration)
        return self._request("POST", "/order", json_body=body)

    def cancel_order(self, account: str, order_id: int) -> Dict[str, Any]:
        return self._request("POST", "/cancel", json_body={
            "account": account, "order_id": order_id,
        })

    def advance(self, to_ns: Optional[int] = None, seconds: Optional[float] = None,
                to_next_open: bool = False) -> Dict[str, Any]:
        body: Dict[str, Any] = {}
        if to_ns is not None:
            body["to_ns"] = int(to_ns)
        elif seconds is not None:
            body["seconds"] = float(seconds)
        elif to_next_open:
            body["to_next_open"] = True
        else:
            raise ValueError("advance needs to_ns, seconds or to_next_open")
        return self._request("POST", "/advance", json_body=body)
