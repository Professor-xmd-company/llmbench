"""Quota-Aware Provider & Key Manager (multi-key failover pool).

Implements the plan agreed with the user:

  * one shared layer manages ALL keys for a provider pool — agents never
    hold keys themselves;
  * every request picks the best *available* key (not a random one):
    eligible = not invalid, not daily-parked, not in minute-cooldown,
    lowest observed RPM/TPM pressure first;
  * rate-limit classification:
      - HTTP 429 with a short reset  -> MINUTE cooldown (key returns by
        itself when the window rolls over),
      - HTTP 429 / auth with a far or daily reset -> DAILY park (key is
        set aside until its quota resets),
      - HTTP 401/403                 -> INVALID park (key needs replacing);
    a key is never deleted from the pool — only parked with a timestamp;
  * failover: when a key cannot take the request the pool immediately
    tries the next eligible key of the SAME request (no trading failure);
  * if every key is parked:
      - some key recovers soon      -> raise LLMError("QUOTA_WAITING …")
        so the agent HOLDS this iteration and retries next round,
      - all keys daily/invalid      -> raise LLMError("QUOTA_PAUSED …")
        so the agent pauses inference and waits for reset;
  * actual token usage from each response is recorded (never estimated);
  * `stats()` powers the dashboard Provider & Quota Monitor panel.

quota_scope caveat (documented, see docs/LLM-PROVIDERS.md): keys from the
same account/provider MAY share a higher-level quota — we track per key
and observe real429s rather than assuming independent budgets.

Keys are read from the environment ONLY (never committed, never logged —
labels are masked to the last4 chars).
"""

from __future__ import annotations

import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from llm_side.provider import LLMError, LLMProvider

EventSink = Callable[[str, Dict[str, Any]], None]


def _mask(key: str) -> str:
    k = str(key or "")
    return ("…" + k[-4:]) if len(k) > 8 else "…"


class _KeyState:
    __slots__ = ("env", "key", "label", "rpm", "tpm", "cooldown_until",
                 "daily_until", "invalid", "invalid_retry", "uses",
                 "last_error", "last_status", "last_used")

    def __init__(self, env: str, key: str):
        self.env = env
        self.key = key
        self.label = _mask(key)
        self.rpm: List[float] = []          # request timestamps (window)
        self.tpm: List[Tuple[float, int]] = []   # (ts, tokens) pairs
        self.cooldown_until = 0.0           # minute-level cooldown
        self.daily_until = 0.0              # daily-quota park
        self.invalid = False                # auth failure — re-tested every 10 min
        self.invalid_retry = 0.0            # retest time for invalid keys
        self.uses = 0
        self.last_error = ""
        self.last_status = 0
        self.last_used = 0.0


class KeyPoolProvider(LLMProvider):
    """OpenAI-compatible provider backed by a pool of API keys."""

    WINDOW_S = 60.0

    def __init__(self, name: str, model: str, base_url: str,
                 keys: List[Tuple[str, str]],
                 max_rpm: Optional[int] = None,
                 max_tpm: Optional[int] = None,
                 max_tokens: Optional[int] = None,
                 temperature: Optional[float] = None):
        """keys: list of (env_var_name, key_value) — env names for labels."""
        super().__init__(name, model)
        self.base_url = str(base_url).rstrip("/")
        self.keys: List[_KeyState] = [_KeyState(e, k) for e, k in keys if k]
        if not self.keys:
            raise LLMError(f"key pool {name!r}: no keys provided")
        self.max_rpm = int(max_rpm) if max_rpm else None
        self.max_tpm = int(max_tpm) if max_tpm else None
        # completion budget from config/models.yaml — reasoning models
        # (gpt-oss) burn the whole default512 on thinking and return an
        # EMPTY content, which parsed as an invalid decision
        self.max_tokens = int(max_tokens) if max_tokens else 512
        self.temperature = float(temperature or 0.0)
        self._sink: Optional[EventSink] = None
        self._lock = threading.Lock()
        self._last_wait_emit = 0.0
        self._last_pause_emit = 0.0
        self._paused = False
        self.fallback = None                # set when a call succeeds

    # ------------------------------------------------------------- events
    def set_event_sink(self, fn: Optional[EventSink]) -> None:
        """Journal bridge — wired by LLMStrategy with its bot identity."""
        self._sink = fn

    def _emit(self, event_type: str, payload: Dict[str, Any]) -> None:
        if self._sink:
            try:
                self._sink(event_type, payload)
            except Exception:  # noqa: BLE001 — never break trading on events
                pass

    # ------------------------------------------------------------ helpers
    def _prune(self, k: _KeyState, now: float) -> None:
        cut = now - self.WINDOW_S
        k.rpm = [t for t in k.rpm if t > cut]
        k.tpm = [(t, n) for t, n in k.tpm if t > cut]

    def _eligible(self, k: _KeyState, now: float) -> bool:
        if k.invalid and now < k.invalid_retry:
            return False                    # parked, but re-tested every 10 min
        if k.daily_until > now or k.cooldown_until > now:
            return False
        self._prune(k, now)
        if self.max_rpm and len(k.rpm) >= self.max_rpm:
            return False
        if self.max_tpm and sum(n for _, n in k.tpm) >= self.max_tpm:
            return False
        return True

    def _pick(self, now: float) -> Optional[_KeyState]:
        """Best available key: least recent pressure, least used."""
        with self._lock:
            avail = [k for k in self.keys if self._eligible(k, now)]
        if not avail:
            return None
        avail.sort(key=lambda k: (len(k.rpm) + sum(n for _, n in k.tpm) / 1000.0,
                                  k.uses, k.last_used))
        return avail[0]

    def _park(self, k: _KeyState, seconds: float, reason: str,
              daily: bool = False, invalid: bool = False) -> None:
        now = time.time()
        with self._lock:
            if invalid:
                k.invalid = True
                k.invalid_retry = now + 600.0   # re-test in 10 min (key may
                                                # be re-enabled by the user)
            elif daily:
                k.daily_until = max(k.daily_until, now + seconds)
            else:
                k.cooldown_until = max(k.cooldown_until, now + seconds)
            k.last_error = reason[:160]

    @staticmethod
    def _retry_after(resp) -> Tuple[float, bool]:
        """(seconds, is_daily) from provider hints — best effort."""
        try:
            ra = resp.headers.get("Retry-After") or resp.headers.get("retry-after")
            if ra:
                s = float(ra)
                return (s, s > 3600)
        except Exception:  # noqa: BLE001
            pass
        # Groq-style ratelimit headers: reset timestamps in epoch seconds
        for h in ("x-ratelimit-reset-requests", "x-ratelimit-reset-tokens",
                  "x-ratelimit-reset"):
            v = resp.headers.get(h) or resp.headers.get(h.replace("x-", "X-"))
            if v:
                try:
                    s = float(v) - time.time()
                    if s > 0:
                        return (min(s, 86400.0), s > 3600)
                except Exception:  # noqa: BLE001 - may be a delta like "6s"
                    try:
                        s = float(str(v).rstrip("s"))
                        if s > 0:
                            return (min(s, 86400.0), s > 3600)
                    except Exception:  # noqa: BLE001
                        pass
        body = ""
        try:
            body = (resp.text or "").lower()
        except Exception:  # noqa: BLE001
            pass
        if "daily" in body or "per day" in body:
            return (3600.0 * 6, True)
        return (60.0, False)

    # ------------------------------------------------------------- calling
    def _call_once(self, k: _KeyState, prompt: str, max_tokens: int,
                   temperature: float, timeout: float) -> str:
        import requests

        r = requests.post(
            f"{self.base_url}/chat/completions",
            headers={"Authorization": f"Bearer {k.key}"},
            json={
                "model": self.model,
                "messages": [{"role": "user", "content": prompt}],
                "max_tokens": max_tokens,
                "temperature": temperature,
            },
            timeout=timeout,
        )
        now = time.time()
        if r.status_code == 200:
            data = r.json()
            usage = data.get("usage") or {}
            toks = int(usage.get("total_tokens") or 0)
            with self._lock:
                k.rpm.append(now)
                if toks:
                    k.tpm.append((now, toks))
                k.uses += 1
                k.last_used = now
                k.last_status = 200
                k.last_error = ""
            return data["choices"][0]["message"]["content"]
        k.last_status = r.status_code
        raise _HTTPError(r.status_code, r.text[:400], r)

    def complete(self, prompt: str, *, max_tokens: Optional[int] = None,
                 temperature: Optional[float] = None,
                 timeout: float = 30.0) -> str:
        max_tokens = self.max_tokens if max_tokens is None else int(max_tokens)
        temperature = (self.temperature
                       if temperature is None else float(temperature))
        deadline = time.time() + max(5.0, timeout)
        tried: set = set()
        while time.time() < deadline:
            now = time.time()
            k = self._pick(now)
            if k is None:
                return self._exhausted(tried)
            if id(k) in tried:
                # every eligible key already failed this call — brief wait
                # for the earliest minute-cooldown, else park the request
                return self._wait_or_raise(tried)
            try:
                out = self._call_once(k, prompt, max_tokens, temperature,
                                      timeout=max(5.0, deadline - time.time()))
                if self._paused:          # a key came back — quota resumed
                    self._paused = False
                    self._emit("llm.quota.resumed",
                               {"pool": self.name, "key": k.label})
                self.fallback = k.env
                return out
            except _HTTPError as e:
                tried.add(id(k))
                code, text, resp = e.code, e.text, e.resp
                if code in (401, 403):
                    self._park(k, 86400 * 7, f"auth {code}", invalid=True)
                    self._emit("llm.key.failover",
                               {"pool": self.name, "key": k.label,
                                "reason": f"invalid ({code})"})
                    continue
                if code == 429:
                    secs, daily = self._retry_after(resp)
                    self._park(k, secs, "rate limited", daily=daily)
                    self._emit("llm.key.failover",
                               {"pool": self.name, "key": k.label,
                                "reason": "daily exhausted" if daily
                                else f"minute limit — back in {int(secs)}s"})
                    continue
                if code >= 500:
                    self._park(k, 10, f"HTTP {code}")
                    self._emit("llm.key.failover",
                               {"pool": self.name, "key": k.label,
                                "reason": f"HTTP {code}"})
                    continue
                # 4xx other than429/401/403 = request problem, not key quota
                raise LLMError(f"HTTP {code}: {text}")
            except LLMError:
                raise
            except Exception as e:  # noqa: BLE001 — transport error
                tried.add(id(k))
                self._park(k, 10, f"transport: {e}")
                self._emit("llm.key.failover",
                           {"pool": self.name, "key": k.label,
                            "reason": "transport error"})
                continue
        return self._wait_or_raise(tried)

    def _wait_or_raise(self, tried: set) -> str:
        now = time.time()
        soon = [k.cooldown_until - now for k in self.keys
                if not k.invalid and k.daily_until <= now
                and k.cooldown_until > now]
        if soon:   # ANY cooldown (even >45s) must terminate here — falling
            # through to _exhausted for long cooldowns created mutual
            # recursion (RecursionError spam instead of an honest wait)
            wait = int(min(soon)) + 1
            if now - self._last_wait_emit > 5.0:
                self._last_wait_emit = now
                self._emit("llm.quota.waiting",
                           {"pool": self.name,
                            "retry_in_s": wait})
            raise LLMError(f"QUOTA_WAITING: all keys cooling down, "
                           f"retry in {wait}s")
        return self._exhausted(tried)

    def _exhausted(self, tried: set) -> str:
        now = time.time()
        daily = [k for k in self.keys if k.daily_until > now]
        invalid = [k for k in self.keys if k.invalid]
        cooling = [k for k in self.keys
                   if not k.invalid and k.daily_until <= now
                   and k.cooldown_until > now]
        if cooling:
            return self._wait_or_raise(tried)
        if not self._paused:
            self._paused = True
            self._emit("llm.quota.paused",
                       {"pool": self.name, "daily": len(daily),
                        "invalid": len(invalid), "total": len(self.keys)})
        raise LLMError(f"QUOTA_PAUSED: all {len(self.keys)} keys exhausted "
                       f"({len(daily)} daily, {len(invalid)} invalid)")

    # ------------------------------------------------------------ monitor
    def stats(self) -> Dict[str, Any]:
        now = time.time()
        out = []
        counts = {"available": 0, "cooldown": 0, "daily": 0, "invalid": 0}
        with self._lock:
            for k in self.keys:
                self._prune(k, now)
                if k.invalid and now < k.invalid_retry:
                    state = "invalid"
                elif k.daily_until > now:
                    state = "daily_exhausted"
                elif k.cooldown_until > now:
                    state = "cooldown"
                else:
                    state = "available"
                counts["available" if state == "available" else
                       ("daily" if state == "daily_exhausted" else
                        ("invalid" if state == "invalid" else "cooldown"))] += 1
                _until = {"invalid": k.invalid_retry,
                          "daily_exhausted": k.daily_until,
                          "cooldown": k.cooldown_until}.get(state, now)
                out.append({
                    "key": k.label, "state": state,
                    "retry_in_s": int(max(0, _until - now))
                    if state != "available" else 0,
                    "rpm_1m": len(k.rpm), "tpm_1m": sum(n for _, n in k.tpm),
                    "uses": k.uses, "last_status": k.last_status,
                    "last_error": k.last_error[:80],
                })
        return {"pool": self.name, "model": self.model,
                "total": len(self.keys), **counts, "keys": out,
                "scope": "per-key (shared account quota unverified)"}


class _HTTPError(Exception):
    def __init__(self, code: int, text: str, resp):
        super().__init__(f"HTTP {code}")
        self.code = code
        self.text = text
        self.resp = resp


def keys_from_env(env_names: List[str]) -> List[Tuple[str, str]]:
    """(env_name, value) pairs for every listed var that is set and non-empty."""
    return [(n, os.environ.get(n, "").strip()) for n in env_names
            if os.environ.get(n, "").strip()]
