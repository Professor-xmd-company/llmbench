"""LLM providers: thin HTTP/fixture clients behind one interface.

Phase 4 (models.yaml registry) maps configuration entries onto these classes;
adding a model must never require code changes.
"""

from __future__ import annotations

import hashlib
import json
import os
import random
import time
from abc import ABC, abstractmethod
from typing import Any, Dict, Optional


class LLMError(Exception):
    """Provider-level failure (timeout, HTTP error, malformed reply)."""


class LLMProvider(ABC):
    """A completion endpoint.  Implementations must be synchronous."""

    def __init__(self, name: str, model: str):
        self.name = name
        self.model = model

    @abstractmethod
    def complete(
        self,
        prompt: str,
        *,
        max_tokens: int = 512,
        temperature: float = 0.0,
        timeout: float = 30.0,
    ) -> str:
        """Return the raw text completion.  Raise LLMError on failure."""


# --------------------------------------------------------------------------
# Test fixtures
# --------------------------------------------------------------------------
class MockLLMProvider(LLMProvider):
    """Deterministic provider emitting *valid* strict-JSON decisions.

    Cycles through a fixed scenario (buy → hold → sell → hold …) so a test
    run reliably exercises order submission, fills, and the risk engine.
    Confidence is high on trading actions and low on some holds; a small
    fraction of calls intentionally dips below the confidence floor so the
    gate is exercised too.
    """

    SCENARIO = [
        ("buy", 5, 0.85),
        ("hold", 0, 0.60),
        ("sell", 5, 0.85),
        ("hold", 0, 0.40),      # below min_confidence if it were a trade
        ("buy", 10, 0.90),
        ("hold", 0, 0.70),
        ("sell", 10, 0.90),
        ("buy", 3, 0.30),       # confidence gate must drop this to hold
    ]

    def __init__(self, name: str = "mock", model: str = "mock-json-v1", seed: int = 7,
                 latency_s: float = 0.02):
        super().__init__(name, model)
        self.rng = random.Random(seed)
        self.latency_s = latency_s
        self.calls = 0

    def complete(self, prompt: str, *, max_tokens: int = 512,
                 temperature: float = 0.0, timeout: float = 30.0) -> str:
        self.calls += 1
        if self.latency_s:
            time.sleep(self.latency_s)
        action, qty, confidence = self.SCENARIO[(self.calls - 1) % len(self.SCENARIO)]
        reasoning = f"mock decision #{self.calls}: {action}"
        return json.dumps(
            {"action": action, "quantity": qty, "reasoning": reasoning,
             "confidence": confidence}
        )


class BrokenLLMProvider(LLMProvider):
    """Fixture that fails on purpose: garbage / invalid JSON / empty / timeout.

    `mode` cycles through failure modes on each call when set to "cycle".
    """

    MODES = ("garbage", "invalid_json", "empty", "timeout")

    def __init__(self, name: str = "broken", model: str = "broken-v1",
                 mode: str = "cycle"):
        super().__init__(name, model)
        self.mode = mode
        self.calls = 0

    def complete(self, prompt: str, *, max_tokens: int = 512,
                 temperature: float = 0.0, timeout: float = 30.0) -> str:
        self.calls += 1
        mode = self.MODES[(self.calls - 1) % len(self.MODES)] if self.mode == "cycle" else self.mode
        if mode == "timeout":
            time.sleep(min(timeout + 0.5, 5.0))
            raise LLMError("simulated timeout")
        if mode == "empty":
            raise LLMError("empty response")
        if mode == "garbage":
            return "I think you should buy more stonks!!! ??? ###"
        if mode == "invalid_json":
            return '{"action": "buy", "quantity": 10, "reasoning": "truncated'
        raise LLMError(f"unknown mode {mode}")


# --------------------------------------------------------------------------
# Real HTTP providers (keys come from environment / .env only)
# --------------------------------------------------------------------------
class OpenAICompatProvider(LLMProvider):
    """OpenAI-compatible chat-completions API (also works with vLLM, Ollama,
    LiteLLM proxies, etc.).  Reads OPENAI_API_KEY / OPENAI_BASE_URL."""

    def __init__(self, name: str, model: str, api_key: Optional[str] = None,
                 base_url: str = "https://api.openai.com/v1"):
        super().__init__(name, model)
        self.api_key = api_key or os.environ.get("OPENAI_API_KEY", "")
        self.base_url = (os.environ.get("OPENAI_BASE_URL") or base_url).rstrip("/")

    def complete(self, prompt: str, *, max_tokens: int = 512,
                 temperature: float = 0.0, timeout: float = 30.0) -> str:
        import requests  # deferred: only needed for real calls

        if not self.api_key:
            raise LLMError("OPENAI_API_KEY not set")
        try:
            r = requests.post(
                f"{self.base_url}/chat/completions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={
                    "model": self.model,
                    "messages": [{"role": "user", "content": prompt}],
                    "max_tokens": max_tokens,
                    "temperature": temperature,
                },
                timeout=timeout,
            )
        except Exception as e:  # noqa: BLE001 - transport errors become LLMError
            raise LLMError(f"request failed: {e}") from e
        if r.status_code != 200:
            raise LLMError(f"HTTP {r.status_code}: {r.text[:300]}")
        try:
            return r.json()["choices"][0]["message"]["content"]
        except Exception as e:  # noqa: BLE001
            raise LLMError(f"bad response shape: {e}") from e


class AnthropicProvider(LLMProvider):
    """Anthropic Messages API.  Reads ANTHROPIC_API_KEY."""

    def __init__(self, name: str, model: str, api_key: Optional[str] = None):
        super().__init__(name, model)
        self.api_key = api_key or os.environ.get("ANTHROPIC_API_KEY", "")

    def complete(self, prompt: str, *, max_tokens: int = 512,
                 temperature: float = 0.0, timeout: float = 30.0) -> str:
        import requests

        if not self.api_key:
            raise LLMError("ANTHROPIC_API_KEY not set")
        try:
            r = requests.post(
                "https://api.anthropic.com/v1/messages",
                headers={"x-api-key": self.api_key,
                         "anthropic-version": "2023-06-01",
                         "content-type": "application/json"},
                json={
                    "model": self.model,
                    "max_tokens": max_tokens,
                    "temperature": temperature,
                    "messages": [{"role": "user", "content": prompt}],
                },
                timeout=timeout,
            )
        except Exception as e:  # noqa: BLE001
            raise LLMError(f"request failed: {e}") from e
        if r.status_code != 200:
            raise LLMError(f"HTTP {r.status_code}: {r.text[:300]}")
        try:
            content = r.json()["content"]
            return "".join(b.get("text", "") for b in content)
        except Exception as e:  # noqa: BLE001
            raise LLMError(f"bad response shape: {e}") from e
