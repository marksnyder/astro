"""Keep existing buttons and revisions while lifting the one-per-column key."""
import sqlite3


def up(conn: sqlite3.Connection) -> None:
    if any(row[1] == 'action_id' for row in conn.execute('PRAGMA table_info(dashboard_column_actions)')):
        return
    conn.execute('ALTER TABLE dashboard_column_actions RENAME TO old_column_actions')
    conn.execute('''CREATE TABLE dashboard_column_actions (
        action_id INTEGER PRIMARY KEY AUTOINCREMENT,
        universe_id INTEGER NOT NULL REFERENCES universes(id) ON DELETE CASCADE,
        column_index INTEGER NOT NULL CHECK(column_index BETWEEN 0 AND 3),
        label TEXT NOT NULL, color TEXT NOT NULL, channel TEXT NOT NULL,
        slack_user_id TEXT NOT NULL, prefix TEXT NOT NULL, revision TEXT NOT NULL UNIQUE,
        sort_order INTEGER NOT NULL DEFAULT 0
    )''')
    conn.execute('''INSERT INTO dashboard_column_actions
        (universe_id, column_index, label, color, channel, slack_user_id, prefix, revision)
        SELECT universe_id, column_index, label, color, channel, slack_user_id, prefix, revision
        FROM old_column_actions''')
    conn.execute('DROP TABLE old_column_actions')
