"""Cross-process leader election for background schedulers.

Only the process holding the lock should execute a given scheduler loop.
This prevents duplicate cron-slot execution when multiple Astro processes
share the same database and each starts its own in-process runner.
"""

from __future__ import annotations

import fcntl
import time
from pathlib import Path
from typing import Callable, TextIO

LOCK_DIR = Path(__file__).resolve().parent.parent / "data"
RETRY_SECONDS = 5.0


def acquire_scheduler_leadership(name: str, should_stop: Callable[[], bool]) -> TextIO | None:
    """Block until this process becomes leader for the named scheduler.

    Returns the open lock file handle on success. The caller must pass it to
    ``release_scheduler_leadership``. Returns ``None`` if ``should_stop``
    became true before leadership was acquired.
    """
    LOCK_DIR.mkdir(parents=True, exist_ok=True)
    lock_path = LOCK_DIR / f"{name}.lock"

    while not should_stop():
        handle = lock_path.open("a+")
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            handle.seek(0)
            handle.truncate()
            handle.write(str(__import__("os").getpid()))
            handle.flush()
            return handle
        except BlockingIOError:
            handle.close()
            time.sleep(RETRY_SECONDS)
    return None


def release_scheduler_leadership(handle: TextIO | None) -> None:
    if handle is None:
        return
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    finally:
        handle.close()
