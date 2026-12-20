"""One independent Canvas document per universe."""

import sqlite3


def up(conn: sqlite3.Connection) -> None:
    conn.execute('''CREATE TABLE canvas (
        universe_id INTEGER PRIMARY KEY REFERENCES universes(id) ON DELETE CASCADE,
        state TEXT NOT NULL
    )''')
