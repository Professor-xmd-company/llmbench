"""Model registry — loads config/models.yaml and builds providers.

Design rules (Phase 4):
  * the shipped registry has ZERO active models;
  * adding a model = yaml entry + .env key, never a code change;
  * API keys are read from the environment variable named by `key_env`.
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

import yaml

from llm_side.provider import (
    AnthropicProvider,
    BrokenLLMProvider,
    LLMProvider,
    MockLLMProvider,
    OpenAICompatProvider,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_REGISTRY = os.path.join(ROOT, "config", "models.yaml")
ENV_FILE = os.path.join(ROOT, ".env")

SUPPORTED_TYPES = {"openai_compat", "anthropic", "mock", "broken"}


def load_env_file(path: str = ENV_FILE) -> None:
    """Minimal .env loader (no dependency): KEY=VALUE lines into os.environ,
    without overriding variables already set."""
    if not os.path.exists(path):
        return
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def registry_path() -> str:
    return os.environ.get("LLMBENCH_MODELS_YAML", DEFAULT_REGISTRY)


def load_registry(path: Optional[str] = None) -> Dict[str, Any]:
    """Return {"models": [entry, ...]} (active + inactive, verbatim)."""
    p = path or registry_path()
    if not os.path.exists(p):
        return {"models": []}
    with open(p, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    if not isinstance(data, dict) or "models" not in data:
        return {"models": []}
    if data["models"] is None:
        data["models"] = []
    if not isinstance(data["models"], list):
        raise ValueError(f"{p}: 'models' must be a list")
    return data


def active_models(path: Optional[str] = None) -> List[Dict[str, Any]]:
    out = []
    for e in load_registry(path).get("models", []):
        if not isinstance(e, dict):
            raise ValueError(f"model entry must be a mapping: {e!r}")
        if str(e.get("enabled", True)).lower() in ("true", "1", "yes") \
                and e.get("name"):
            out.append(e)
    return out


def get_entry(name: str, path: Optional[str] = None) -> Dict[str, Any]:
    for e in load_registry(path).get("models", []):
        if e.get("name") == name:
            return e
    raise KeyError(f"model {name!r} not found in registry "
                   f"({path or registry_path()})")


def build_provider(name: str, path: Optional[str] = None) -> LLMProvider:
    """Instantiate a provider from its registry entry.  No code changes."""
    load_env_file()
    e = get_entry(name, path)
    typ = str(e.get("type", "")).lower()
    if typ not in SUPPORTED_TYPES:
        raise ValueError(f"unsupported type {typ!r} for model {name!r} "
                         f"(supported: {sorted(SUPPORTED_TYPES)})")
    model = str(e.get("model", name))
    if typ == "openai_compat":
        return OpenAICompatProvider(
            name=name, model=model,
            base_url=str(e.get("base_url", "https://api.openai.com/v1")),
            api_key=os.environ.get(str(e.get("key_env", "OPENAI_API_KEY")), ""),
        )
    if typ == "anthropic":
        return AnthropicProvider(
            name=name, model=model,
            api_key=os.environ.get(str(e.get("key_env", "ANTHROPIC_API_KEY")), ""),
        )
    if typ == "mock":
        return MockLLMProvider(
            name=name, model=model, seed=int(e.get("seed", 7)),
            latency_s=float(e.get("latency_s", 0.02)),
        )
    if typ == "broken":
        return BrokenLLMProvider(
            name=name, model=model, mode=str(e.get("mode", "cycle")),
        )
    raise AssertionError("unreachable")  # pragma: no cover
