"""Rename links.pinned to links.synced (Pin concept becomes Sync for links only)."""

import sqlite3


def up(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(links)").fetchall()}
    if "synced" in cols:
        return
    if "pinned" not in cols:
        conn.execute(
            "ALTER TABLE links ADD COLUMN synced INTEGER NOT NULL DEFAULT 0"
        )
        return
    conn.execute("ALTER TABLE links RENAME COLUMN pinned TO synced")
