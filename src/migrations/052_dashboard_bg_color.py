"""Add optional background color to dashboard widgets and markdown links."""

import sqlite3


def up(conn: sqlite3.Connection) -> None:
    widget_cols = {
        row[1] for row in conn.execute("PRAGMA table_info(dashboard_widgets)").fetchall()
    }
    if "bg_color" not in widget_cols:
        conn.execute(
            "ALTER TABLE dashboard_widgets ADD COLUMN bg_color TEXT DEFAULT NULL"
        )

    link_cols = {
        row[1]
        for row in conn.execute("PRAGMA table_info(dashboard_markdown_links)").fetchall()
    }
    if "bg_color" not in link_cols:
        conn.execute(
            "ALTER TABLE dashboard_markdown_links ADD COLUMN bg_color TEXT DEFAULT NULL"
        )
