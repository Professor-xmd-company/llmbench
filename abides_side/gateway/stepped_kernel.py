"""SteppedKernel: an ABIDES Kernel that can be paused at an arbitrary time.

`Kernel.runner()` runs until the queue is empty or ``stop_time`` is passed
(processing exactly one event beyond it).  For the benchmark we need the
kernel to stop *exactly* at a requested target time so an external strategy
can read state, decide, and submit orders at that simulated instant.

``run_until(target)`` therefore copies the (small) dispatch loop of
``Kernel.runner`` with a peek-before-pop check:

* events with timestamp <= target are processed normally;
* the queue is left untouched when the next event is beyond target;
* simulated time is then parked exactly at ``target`` (no event is skipped —
  anything scheduled beyond target stays queued for the next step);
* ABIDES day-end semantics are preserved: the first event beyond
  ``stop_time`` is processed, then the kernel reports ``day_done``.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Dict, Optional, Tuple

from abides_core.kernel import Kernel
from abides_core.message import MessageBatch, WakeupMsg
from abides_core.utils import fmt_ts

logger = logging.getLogger("llmbench.stepped_kernel")


class SteppedKernel(Kernel):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.day_done: bool = False
        self.event_queue_wall_clock_start = datetime.now()

    # ------------------------------------------------------------------
    def run_until(self, target_time: int) -> Dict[str, Any]:
        """Process events with t <= target_time, then park at target_time."""
        if self.day_done:
            return {"day_done": True}

        if self.current_time is None:
            self.current_time = self.start_time

        # allow parking *before* any event: never before kernel start
        park_at = max(int(target_time), int(self.start_time))

        processed = 0
        while not self.messages.empty():
            # peek: (time, (sender, recipient, message))
            next_t = self.messages.queue[0][0]

            # ABIDES day-end rule: process the first event beyond stop_time,
            # then declare the session finished.
            if next_t > self.stop_time:
                self.current_time, event = self.messages.get()
                self._dispatch(event, past_stop=True)
                self.day_done = True
                break

            if next_t > park_at:
                break  # park here, leave the rest queued

            self.current_time, event = self.messages.get()
            self._dispatch(event, past_stop=False)
            processed += 1
            if processed > 20_000_000:
                raise RuntimeError(
                    f"run_until: {processed} messages without reaching target "
                    f"(now={self.current_time}, target={park_at}) - message storm?"
                )

        if not self.day_done and int(self.current_time) < park_at:
            # nothing to process up to the target: park the clock there
            self.current_time = park_at
        elif self.day_done and int(self.current_time) < park_at:
            # day ended before target: clock sits at the post-stop event time
            pass

        if self.messages.empty() and not self.day_done:
            self.day_done = True

        return {"day_done": self.day_done}

    # ------------------------------------------------------------------
    def _dispatch(self, event: Tuple[Any, Any, Any], past_stop: bool) -> None:
        sender_id, recipient_id, message = event
        assert self.current_time is not None

        if self.ttl_messages % 100000 == 0 and self.ttl_messages > 0:
            logger.info(
                "--- Simulation time: %s, messages processed: %s, wallclock elapsed: %.2fs ---",
                fmt_ts(self.current_time),
                f"{self.ttl_messages:,}",
                (datetime.now() - self.event_queue_wall_clock_start).total_seconds(),
            )

        self.ttl_messages += 1
        self.current_agent_additional_delay = 0

        if isinstance(message, WakeupMsg):
            if self.agent_current_times[recipient_id] > self.current_time:
                self.messages.put(
                    (self.agent_current_times[recipient_id], (sender_id, recipient_id, message))
                )
                return
            self.agent_current_times[recipient_id] = self.current_time
            wakeup_result = self.agents[recipient_id].wakeup(self.current_time)
            self.agent_current_times[recipient_id] += (
                self.agent_computation_delays[recipient_id] + self.current_agent_additional_delay
            )
            if wakeup_result is not None:
                # gym-agent interruption signal (not used by this benchmark)
                logger.debug("wakeup interruption signal received: %r", wakeup_result)
        else:
            if self.agent_current_times[recipient_id] > self.current_time:
                self.messages.put(
                    (self.agent_current_times[recipient_id], (sender_id, recipient_id, message))
                )
                return
            self.agent_current_times[recipient_id] = self.current_time

            messages = message.messages if isinstance(message, MessageBatch) else [message]
            for m in messages:
                self.agent_current_times[recipient_id] += (
                    self.agent_computation_delays[recipient_id] + self.current_agent_additional_delay
                )
                self.agents[recipient_id].receive_message(self.current_time, sender_id, m)
