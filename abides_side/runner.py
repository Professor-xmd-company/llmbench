"""Plain full-session kernel runner (Phase 1).

Same as ``abides_core.abides.run`` but with ``skip_log=False`` so agent logs
(order/execution tape, book snapshots, fundamental series) are written to disk.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Dict, Tuple

import coloredlogs
import numpy as np
from abides_core.kernel import Kernel
from abides_core.utils import subdict

logger = logging.getLogger("llmbench.runner")


def run_kernel(
    config: Dict[str, Any],
    log_dir: str,
    stdout_log_level: str = "WARNING",
) -> Tuple[Kernel, Dict[str, Any]]:
    """Run one simulated session to completion. Returns (kernel, end_state)."""
    coloredlogs.install(
        level=stdout_log_level,
        fmt="[%(process)d] %(levelname)s %(name)s %(message)s",
    )

    random_state = config.get("random_state_kernel")
    if random_state is None:
        random_state = np.random.RandomState(seed=0)

    kernel = Kernel(
        random_state=random_state,
        log_dir=log_dir,
        skip_log=False,  # <-- write agent logs to disk (abides.run skips them)
        **subdict(
            config,
            [
                "start_time",
                "stop_time",
                "agents",
                "agent_latency_model",
                "default_computation_delay",
                "custom_properties",
            ],
        ),
    )

    t0 = time.time()
    logger.info("session start: %s -> %s", config["start_time"], config["stop_time"])
    kernel.initialize()
    kernel.runner()
    end_state = kernel.terminate()
    logger.info("session done in %.1fs wall clock", time.time() - t0)
    return kernel, end_state
