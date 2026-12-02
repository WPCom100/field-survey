"""A heavy stage of the plans job in a process of its own (T230).

The text pass and the raster of a large composite each take hundreds of megabytes that Python
does not hand back to the system when the stage is done: the Level 01 composite of IAH left the
worker holding 1.5 GB after its text pass, and the raster on top of that ran it out of its 2 GB
(the kernel killed the worker, twice, with the batch `running`). `run` therefore calls a pure
function over the PDF's bytes in a **child process** — its memory goes back when it ends, and a
stage that still runs out of memory takes the child with it, not the worker: the batch fails
with a reason (`StageDied`) and the loop goes on.

A PDF under `ISOLATE_MIN_BYTES` is read in the worker itself: it cannot hold enough to matter,
and a process start costs more than the stage.
"""

from __future__ import annotations

import multiprocessing
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from typing import Any

ISOLATE_MIN_BYTES = 1_000_000
"""PDF bytes from which a stage gets its own process (the 06M composite is 1.8 MB)."""


class StageDied(RuntimeError):
    """The child process ended without an answer: out of memory, or killed."""


def run[T](fn: Callable[..., T], data: bytes, *args: Any, **kwargs: Any) -> T:
    """`fn(data, *args, **kwargs)`, in a child process when `data` is large. `fn` must be a
    module-level function and everything passed and returned picklable; an exception `fn`
    raises is raised here."""
    if len(data) < ISOLATE_MIN_BYTES:
        return fn(data, *args, **kwargs)
    # spawn, not fork: the child must not inherit the worker's database connections
    context = multiprocessing.get_context("spawn")
    with ProcessPoolExecutor(max_workers=1, mp_context=context) as pool:
        try:
            return pool.submit(fn, data, *args, **kwargs).result()
        except BrokenProcessPool as e:
            raise StageDied(getattr(fn, "__name__", "stage")) from e
