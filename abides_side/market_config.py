"""Market settings -> ABIDES configuration (Phase 1).

Wraps the ABIDES-Gym reference config ``rmsc04`` and applies the benchmark's
configurable market settings (symbol, starting price, agent population,
latency, fees, seed, logging).

This module is executed with the ABIDES virtualenv (Python 3.9).
"""

from __future__ import annotations

import copy
import os
from datetime import datetime, timedelta
from typing import Any, Dict, Optional

import numpy as np
import yaml

# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------

# repo root = abides_side/.. — must work on any host (Render mounts the
# repo at /opt/render/project/src, dev boxes at /home/user/llmbench)
_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SETTINGS_PATH = os.path.join(_REPO_ROOT, "config", "market.yaml")


def load_settings(path: Optional[str] = None) -> Dict[str, Any]:
    with open(path or DEFAULT_SETTINGS_PATH, "r") as fh:
        settings = yaml.safe_load(fh)
    _validate(settings)
    return settings


def _validate(s: Dict[str, Any]) -> None:
    assert s.get("symbol"), "symbol is required"
    assert s.get("start_price", 0) > 0, "start_price must be > 0"
    assert s.get("seed") is not None, "seed is required"
    assert s.get("seed_mode") in ("increment", "fixed"), "seed_mode must be increment|fixed"
    lat = s.get("latency", {})
    assert lat.get("type") in ("deterministic", "no_latency"), "bad latency.type"
    assert lat.get("scale", 1.0) > 0, "latency.scale must be > 0"


def day_seed(settings: Dict[str, Any], day_index: int) -> int:
    base = int(settings["seed"])
    if settings.get("seed_mode", "increment") == "increment":
        return (base + day_index) % (2**32 - 1)
    return base


def day_date(settings: Dict[str, Any], day_index: int) -> str:
    start = datetime.strptime(str(settings["start_date"]), "%Y%m%d")
    return (start + timedelta(days=day_index)).strftime("%Y%m%d")


# ---------------------------------------------------------------------------
# Config builder
# ---------------------------------------------------------------------------

def build_market_config(
    settings: Dict[str, Any],
    day_index: int = 0,
    end_time: Optional[str] = None,
) -> Dict[str, Any]:
    """Build an ABIDES kernel config for one simulated session.

    Returns the config dict understood by ``abides_core.abides.run`` / our
    ``runner.run_kernel`` (keys: start_time, stop_time, agents,
    agent_latency_model, default_computation_delay, custom_properties,
    random_state_kernel, stdout_log_level).
    """
    # Imported lazily so settings-only helpers work anywhere.
    from abides_markets.configs import rmsc04

    seed = day_seed(settings, day_index)
    date = day_date(settings, day_index)
    ag = settings.get("agents", {})
    log = settings.get("logging", {})

    config = rmsc04.build_config(
        seed=seed,
        date=date,
        end_time=end_time or settings.get("end_time", "16:00:00"),
        ticker=settings["symbol"],
        starting_cash=int(settings.get("starting_cash", 10_000_000)),
        num_noise_agents=int(ag.get("noise", 1000)),
        num_value_agents=int(ag.get("value", 102)),
        num_momentum_agents=int(ag.get("momentum", 12)),
        r_bar=int(round(float(settings["start_price"]) * 100)),  # dollars -> cents
        book_logging=bool(log.get("book_logging", True)),
        book_log_depth=int(log.get("book_log_depth", 10)),
        exchange_log_orders=bool(log.get("exchange_log_orders", True)),
        log_orders=True,
        stdout_log_level="WARNING",
    )

    # --- latency override (deterministic, seeded independently of the market RNG)
    lat = settings.get("latency", {})
    n_agents = len(config["agents"])
    from abides_markets.utils import generate_latency_model

    np.random.seed(seed ^ 0x5EED)  # make generate_latency_model deterministic
    latency_model = generate_latency_model(n_agents, latency_type=lat.get("type", "deterministic"))
    scale = float(lat.get("scale", 1.0))
    if scale != 1.0 and hasattr(latency_model, "min_latency"):
        latency_model.min_latency = np.maximum(
            1, np.round(np.asarray(latency_model.min_latency, dtype=float) * scale)
        ).astype(int)
    config["agent_latency_model"] = latency_model

    # --- benchmark-specific settings carried inside the kernel config
    config["custom_properties"]["fees"] = dict(settings.get("fees", {}))
    config["custom_properties"]["market_settings"] = _plain(settings)
    config["custom_properties"]["day_index"] = int(day_index)
    config["custom_properties"]["day_seed"] = int(seed)
    config["custom_properties"]["day_date"] = date
    return config


def _plain(obj: Any) -> Any:
    """Make a settings dict JSON-safe."""
    if isinstance(obj, dict):
        return {str(k): _plain(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_plain(v) for v in obj]
    if isinstance(obj, (str, int, float, bool)) or obj is None:
        return obj
    return str(obj)


def summary(config: Dict[str, Any]) -> Dict[str, Any]:
    """Small human-readable description of a built config."""
    cp = config["custom_properties"]
    return {
        "day_index": cp.get("day_index"),
        "day_date": cp.get("day_date"),
        "day_seed": cp.get("day_seed"),
        "symbol": cp["market_settings"]["symbol"],
        "start_price": cp["market_settings"]["start_price"],
        "agents": len(config["agents"]),
        "start_time": str(config["start_time"]),
        "stop_time": str(config["stop_time"]),
    }
