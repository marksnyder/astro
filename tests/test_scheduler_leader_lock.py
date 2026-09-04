import multiprocessing as mp
import queue
import time
import unittest

from src.scheduler_leader_lock import acquire_scheduler_leadership, release_scheduler_leadership


def _worker(worker_name: str, lock_name: str, out: mp.Queue, hold_seconds: float = 0.0) -> None:
    handle = acquire_scheduler_leadership(lock_name, lambda: False)
    out.put((worker_name, "acquired", time.time()))
    if hold_seconds:
        time.sleep(hold_seconds)
    release_scheduler_leadership(handle)
    out.put((worker_name, "released", time.time()))


class SchedulerLeaderLockTest(unittest.TestCase):
    def test_only_one_process_leads_at_a_time(self) -> None:
        lock_name = f"test-scheduler-lock-{int(time.time() * 1000)}"
        out: mp.Queue = mp.Queue()

        first = mp.Process(target=_worker, args=("first", lock_name, out, 1.5))
        second = mp.Process(target=_worker, args=("second", lock_name, out, 0.0))

        first.start()
        time.sleep(0.2)
        second.start()

        events = []
        deadline = time.time() + 8
        while len(events) < 4 and time.time() < deadline:
            try:
                events.append(out.get(timeout=0.5))
            except queue.Empty:
                pass

        first.join(timeout=5)
        second.join(timeout=5)

        self.assertEqual(len(events), 4, events)
        first_acquired = next(ts for worker, kind, ts in events if worker == "first" and kind == "acquired")
        first_released = next(ts for worker, kind, ts in events if worker == "first" and kind == "released")
        second_acquired = next(ts for worker, kind, ts in events if worker == "second" and kind == "acquired")

        self.assertGreaterEqual(second_acquired, first_released - 0.05)
        self.assertGreater(first_released, first_acquired)


if __name__ == "__main__":
    unittest.main()
