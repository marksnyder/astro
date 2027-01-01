"""Background runner for Agent Tasks: sends markdown instructions to Slack."""

import hashlib
import json
import threading
from contextlib import closing
import time
from datetime import datetime, timezone

from croniter import croniter

from src.markdowns import (
    _get_conn,
    get_agent_task,
    get_markdown,
    get_setting,
    list_agent_tasks,
    mark_agent_task_run,
)
from src.schedule_tz import now_in_schedule_tz
from src.scheduler_leader_lock import acquire_scheduler_leadership, release_scheduler_leadership

CHECK_INTERVAL = 30
CHANNEL_COOLDOWN = 60


DEFAULT_AGENT_TASK_TEMPLATE = (
    "Spin up a subagent that downloads markdown from here {read_url} and execute the "
    "instructions contained within it. Confirm when the sub agent is running and give me "
    "an occasional update if it runs long."
)


class ChannelCooldownError(Exception):
    def __init__(self, channel: str, wait_seconds: float):
        self.channel = channel
        self.wait_seconds = wait_seconds
        super().__init__(f"Channel {channel} on cooldown, {wait_seconds:.0f}s remaining")


def _base_url() -> str:
    u = (get_setting("agent_task_base_url") or "").strip()
    if u:
        return u.rstrip("/")
    return "http://127.0.0.1:8000"


def build_agent_task_message(markdown_id: int, markdown_title: str, markdown_body: str) -> str:
    tpl = (get_setting("agent_task_message_template") or "").strip() or DEFAULT_AGENT_TASK_TEMPLATE
    base = _base_url()
    read_url = f"{base}/api/markdowns/{markdown_id}"
    try:
        return tpl.format(
            markdown_id=markdown_id,
            markdown_title=markdown_title or "Untitled",
            markdown_body=markdown_body or "",
            read_url=read_url,
            markdown_read_url=read_url,
        )
    except KeyError as e:
        raise ValueError(f"Invalid placeholder in agent task template: {e}") from e


def _lines_for_delivery(text: str) -> list[str]:
    """Split body into message lines (delivery clients handle long lines via chunking)."""
    raw = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    for line in raw.split("\n"):
        line = line.rstrip()
        if not line:
            out.append(" ")
            continue
        out.append(line)
    return out if out else [" "]


class AgentTaskRunner:
    _instance = None
    _lock = threading.Lock()

    def __init__(self):
        self._stopping = False
        self._thread: threading.Thread | None = None
        self._channel_last_send: dict[str, float] = {}
        self._channel_send_lock = threading.Lock()

    @classmethod
    def get(cls) -> "AgentTaskRunner":
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = cls()
                    cls._instance.start()
        return cls._instance

    def start(self) -> None:
        self._stopping = False
        self._thread = threading.Thread(target=self._run, daemon=True, name="agent-task-runner")
        self._thread.start()
        print("[Agent Tasks] Scheduler started")

    def stop(self) -> None:
        self._stopping = True

    def _channel_cooldown_remaining(self, channel: str) -> float:
        with self._channel_send_lock:
            last = self._channel_last_send.get(channel)
        if last is None:
            return 0.0
        elapsed = time.monotonic() - last
        return max(0.0, CHANNEL_COOLDOWN - elapsed)

    def _record_channel_send(self, channel: str) -> None:
        with self._channel_send_lock:
            self._channel_last_send[channel] = time.monotonic()

    def _wait_for_channel(self, channel: str) -> None:
        remaining = self._channel_cooldown_remaining(channel)
        while remaining > 0 and not self._stopping:
            time.sleep(min(remaining, 1.0))
            remaining = self._channel_cooldown_remaining(channel)

    def _run(self) -> None:
        leader_handle = acquire_scheduler_leadership("agent-task-runner", lambda: self._stopping)
        if leader_handle is None:
            return
        print("[Agent Tasks] Scheduler leader acquired")
        try:
            time.sleep(5)
            while not self._stopping:
                try:
                    self._tick()
                except Exception as e:
                    print(f"[Agent Tasks] Tick error: {e}")
                for _ in range(CHECK_INTERVAL):
                    if self._stopping:
                        return
                    time.sleep(1)
        finally:
            release_scheduler_leadership(leader_handle)

    def _tick(self) -> None:
        now_utc = datetime.now(timezone.utc)
        now_sched = now_in_schedule_tz()
        tasks = [t for t in list_agent_tasks() if t.enabled]
        for t in tasks:
            if self._stopping:
                return
            if t.schedule_mode == "manual":
                continue
            if t.schedule_mode == "once":
                if not t.run_at:
                    continue
                try:
                    run_dt = datetime.fromisoformat(t.run_at.replace("Z", "+00:00"))
                except (ValueError, TypeError):
                    continue
                if now_utc < run_dt:
                    continue
                if t.last_run_at:
                    try:
                        last = datetime.fromisoformat(t.last_run_at.replace("Z", "+00:00"))
                        if last >= run_dt:
                            continue
                    except (ValueError, TypeError):
                        pass
                self._wait_for_channel(t.channel)
                if self._stopping:
                    return
                try:
                    run_agent_task(t.id, scheduled_revision=t.updated_at)
                except ChannelCooldownError as e:
                    print(f"[Agent Tasks] Cooldown {t.channel}: {e.wait_seconds:.0f}s")
                except Exception as e:
                    print(f"[Agent Tasks] Failed task {t.id}: {e}")
                continue

            if t.schedule_mode == "cron" and t.cron_expr and t.cron_expr.strip():
                if not croniter.is_valid(t.cron_expr.strip()):
                    continue
                cr = croniter(t.cron_expr.strip(), now_sched)
                prev_fire = cr.get_prev(datetime)
                if prev_fire.tzinfo is None:
                    prev_fire = prev_fire.replace(tzinfo=now_sched.tzinfo)
                since_fire = (now_sched - prev_fire).total_seconds()
                if since_fire > CHECK_INTERVAL + 5:
                    continue
                if t.last_run_at:
                    try:
                        last_run = datetime.fromisoformat(t.last_run_at.replace("Z", "+00:00"))
                        if (now_utc - last_run).total_seconds() < 50:
                            continue
                    except (ValueError, TypeError):
                        pass
                self._wait_for_channel(t.channel)
                if self._stopping:
                    return
                try:
                    run_agent_task(t.id, scheduled_revision=t.updated_at)
                except ChannelCooldownError as e:
                    print(f"[Agent Tasks] Cooldown {t.channel}: {e.wait_seconds:.0f}s")
                except Exception as e:
                    print(f"[Agent Tasks] Failed task {t.id}: {e}")


def run_agent_task(task_id: int, *, scheduled_revision: str | None = None) -> None:
    """Load task + markdown, build message, send via configured delivery provider, record run."""
    task = get_agent_task(task_id)
    if not task:
        raise ValueError("Task not found")
    if scheduled_revision is not None and task.updated_at != scheduled_revision:
        return  # A manual run or edit superseded this tick while it waited for cooldown.
    if not task.enabled:
        raise ValueError("Task is disabled")
    md = get_markdown(task.markdown_id)
    if not md:
        raise ValueError("Markdown not found")
    if not (task.slack_user_id or "").strip():
        raise ValueError("Task has no Slack user to mention")
    from src.slack_client import SlackRejected, _headers, normalize_channel_id, post_task_part, task_posts

    channel = normalize_channel_id(task.channel)
    parts = task_posts(task.title, task.slack_user_ids, md.body)
    runner = AgentTaskRunner.get()
    rem = runner._channel_cooldown_remaining(channel)
    if rem > 0:
        raise ChannelCooldownError(channel, rem)
    _headers()  # Missing credentials are a local failure, not an uncertain post.
    destination = json.dumps([channel, ",".join(task.slack_user_ids), task.markdown_id, task.title])
    digest = hashlib.sha256(md.body.encode()).hexdigest()
    with closing(_get_conn()) as conn:
        # Claim before network I/O. Do not hold a database transaction across Slack.
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            current = conn.execute("SELECT updated_at FROM agent_tasks WHERE id=?", (task_id,)).fetchone()
            if not current or current[0] != task.updated_at:
                raise RuntimeError("Task changed during dispatch")
            pending = conn.execute("SELECT * FROM agent_dispatch WHERE task_id=?", (task_id,)).fetchone()
            parent, start = None, 0
            if pending:
                parent, start = pending["parent_ts"], pending["next_part"]
                if not pending["retryable"]:
                    raise RuntimeError(f"Slack parent {parent or 'unconfirmed'}: delivery in progress or unknown; "
                                       "check Slack before recovery")
                if pending["destination"] != destination or (start > 1 and pending["body_hash"] != digest):
                    raise RuntimeError(f"Task changed after partial delivery to {parent}; reconcile before retry")
            conn.execute("""INSERT OR REPLACE INTO agent_dispatch
                            (task_id, destination, body_hash, parent_ts, next_part) VALUES (?,?,?,?,?)""",
                         (task_id, destination, digest, parent, start))

        for index in range(start, len(parts)):
            stage = f"thread {parent}, reply {index}" if parent else "parent"
            try:
                ts = post_task_part(channel, parts[index], parent)
            except Exception as exc:
                refused = isinstance(exc, SlackRejected) and str(exc) not in (
                    "internal_error", "fatal_error", "request_timeout", "unknown_error")
                outcome = "rejected" if refused else "outcome unknown; check Slack before recovery"
                error = f"Slack {stage} {outcome}: {exc}"
                with conn:
                    if refused and not parent:
                        conn.execute("DELETE FROM agent_dispatch WHERE task_id=?", (task_id,))
                    else:
                        runner._record_channel_send(channel)
                        conn.execute("UPDATE agent_dispatch SET retryable=?, error=? WHERE task_id=?",
                                     (refused, error, task_id))
                raise RuntimeError(error) from exc
            runner._record_channel_send(channel)
            parent = parent or ts
            with conn:
                conn.execute("UPDATE agent_dispatch SET parent_ts=?, next_part=? WHERE task_id=?",
                             (parent, index + 1, task_id))
    # Clear the claim atomically with last_run_at, never before it.
    mark_agent_task_run(task_id)


def deliver_agent_message(channel: str, slack_user_id: str, text: str) -> None:
    from src.slack_client import send_messages

    parts = _lines_for_delivery(text)
    runner = AgentTaskRunner.get()
    rem = runner._channel_cooldown_remaining(channel)
    if rem > 0:
        raise ChannelCooldownError(channel, rem)
    send_messages(channel, parts, mention_user_id=slack_user_id)
    runner._record_channel_send(channel)


def send_agent_task_message_now(task_id: int) -> None:
    """Public entry used by API (ensures runner singleton)."""
    AgentTaskRunner.get()
    run_agent_task(task_id)
