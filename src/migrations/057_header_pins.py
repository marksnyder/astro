"""Keep Astro header pins independent of browser bookmark Sync."""
import sqlite3


def up(conn: sqlite3.Connection) -> None:
    if 'pinned' not in {r[1] for r in conn.execute('PRAGMA table_info(links)')}:
        conn.execute('ALTER TABLE links ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
