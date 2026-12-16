"""Model registry — loads config/models.yaml and builds providers.

Design rules (Phase 4):
  * the shipped registry has ZERO active models;
  * adding a model = yaml entry + .env key, never a code change;
  * API keys are read from the environment variable named by `key_env`.
"""

from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

import yaml

from llm_side.keypool import KeyPoolProvider, keys_from_env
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


def set_enabled(name: str, enabled: bool,
                path: Optional[str] = None) -> bool:
    """Toggle an entry's ``enabled`` flag in place.

    Text-based edit (same style as scripts/add_model.py) so comments and
    formatting in config/models.yaml are preserved.  Returns False when the
    entry does not exist.
    """
    p = path or registry_path()
    with open(p, "r", encoding="utf-8") as f:
        text = f.read()
    block_pat = re.compile(
        rf"(?ms)(^[ \t]*-[ \t]*name:[ \t]*[\"']?{re.escape(name)}"
        r"[\"']?[ \t]*\n(?:(?!^[ \t]*-[ \t]*name:).*(?:\n|$))*)")
    m = block_pat.search(text)
    if not m:
        return False
    block = m.group(1)
    val = "true" if enabled else "false"
    if re.search(r"(?m)^[ \t]*enabled:[ \t]*(?:true|false)", block):
        new_block = re.sub(r"(?m)^([ \t]*enabled:[ \t]*)(?:true|false)",
                           rf"\g<1>{val}", block, count=1)
    else:
        new_block = block.rstrip("\n") + f"\n    enabled: {val}\n"
    text = text[: m.start(1)] + new_block + text[m.end(1):]
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    return True


def describe_models(path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Masked registry listing for the UI.

    Exposes whether a key env var is present — never its value.
    """
    load_env_file()
    out: List[Dict[str, Any]] = []
    for e in load_registry(path).get("models", []):
        if not isinstance(e, dict):
            continue
        key_env = e.get("key_env")
        key_envs = e.get("key_envs") or []
        if isinstance(key_envs, list) and key_envs:
            present = sum(1 for x in key_envs
                          if os.environ.get(str(x), "").strip())
            key_env = str(key_envs[0])
            key_env_present = present > 0
            key_pool = f"{present}/{len(key_envs)}"
        else:
            key_env_present = bool(key_env and os.environ.get(str(key_env)))
            key_pool = "1/1" if key_env_present else "0/1"
        out.append({
            "name": e.get("name"),
            "type": e.get("type"),
            "model": e.get("model"),
            "base_url": e.get("base_url"),
            "key_env": key_env,
            "key_env_present": key_env_present,
            "key_pool": key_pool,
            "enabled": str(e.get("enabled", True)).lower()
            in ("true", "1", "yes"),
            "temperature": e.get("temperature"),
            "max_tokens": e.get("max_tokens"),
            "timeout_s": e.get("timeout_s"),
        })
    return out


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
        base_url = str(e.get("base_url", "https://api.openai.com/v1"))
        # Quota-aware key pool: `key_envs` lists every env var holding one
        # key of the pool (rotation + failover — see llm_side/keypool.py).
        key_envs = e.get("key_envs")
        if isinstance(key_envs, list) and key_envs:
            pairs = keys_from_env([str(x) for x in key_envs])
            if not pairs:
                raise ValueError(
                    f"model {name!r}: none of the key_envs are set "
                    f"({', '.join(str(x) for x in key_envs)})")
            return KeyPoolProvider(
                name=name, model=model, base_url=base_url, keys=pairs,
                max_rpm=e.get("max_rpm"), max_tpm=e.get("max_tpm"),
                max_tokens=e.get("max_tokens"),
                temperature=e.get("temperature"),
            )
        return OpenAICompatProvider(
            name=name, model=model,
            base_url=base_url,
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
