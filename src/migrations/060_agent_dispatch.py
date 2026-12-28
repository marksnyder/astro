"""One pending Slack delivery per task. Never persist instruction content."""
import sqlite3


def up(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_dispatch (
        task_id INTEGER PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
        destination TEXT NOT NULL,
        body_hash TEXT NOT NULL,
        parent_ts TEXT,
        next_part INTEGER NOT NULL DEFAULT 0,
        retryable INTEGER NOT NULL DEFAULT 0,
        error TEXT
    )""")
