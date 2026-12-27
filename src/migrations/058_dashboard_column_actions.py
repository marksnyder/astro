"""Optional per-universe dashboard column actions."""
import sqlite3


def up(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS dashboard_column_actions (
        universe_id INTEGER NOT NULL REFERENCES universes(id) ON DELETE CASCADE,
        column_index INTEGER NOT NULL CHECK(column_index BETWEEN 0 AND 3),
        label TEXT NOT NULL, color TEXT NOT NULL, channel TEXT NOT NULL,
        slack_user_id TEXT NOT NULL, prefix TEXT NOT NULL, revision TEXT NOT NULL,
        PRIMARY KEY (universe_id, column_index)
    )""")
