"""ABIDES-side entry point: market + gateway API server.

Runs until killed.  The Lumibot side drives simulated time via POST /advance.

    /home/user/.venvs/abides/bin/python run_gateway.py \
        --settings /home/user/llmbench/config/market.yaml --port 8711
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gateway.api_server import serve  # noqa: E402
from gateway.controller import MarketController  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
logging.getLogger("abides_core.kernel").setLevel(logging.WARNING)
logging.getLogger("abides").setLevel(logging.WARNING)


def main() -> int:
    ap = argparse.ArgumentParser()
    # None → market_config.DEFAULT_SETTINGS_PATH (repo-relative, portable)
    ap.add_argument("--settings", default=None)
    ap.add_argument("--port", type=int, default=8711)
    ap.add_argument("--host", default="0.0.0.0")
    args = ap.parse_args()

    controller = MarketController(settings_path=args.settings)
    controller.start()
    httpd = serve(controller, host=args.host, port=args.port)

    print(
        f"ABIDES gateway up: day={controller.day_index} "
        f"time={controller.time_ns} port={args.port}",
        flush=True,
    )

    stop = {"flag": False}

    def _sig(*_a):
        stop["flag"] = True

    signal.signal(signal.SIGTERM, _sig)
    signal.signal(signal.SIGINT, _sig)

    while not stop["flag"]:
        time.sleep(0.5)

    print("shutting down gateway API...", flush=True)
    httpd.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
