"""Dashboard column configuration. Only the dashboard POST delivers messages."""
from contextlib import closing
from uuid import uuid4

from pydantic import BaseModel, Field

from src.dashboard import _normalize_column
from src.markdowns import _get_conn
from src.slack_client import normalize_channel_id, normalize_user_id


class ColumnAction(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    channel: str
    slack_user_id: str
    prefix: str = ""


def list_actions(universe_id: int) -> dict:
    with closing(_get_conn()) as conn:
        rows = conn.execute("SELECT * FROM dashboard_column_actions WHERE universe_id=?", (universe_id,))
        return {row["column_index"]: dict(row) for row in rows}


def get_action(universe_id: int, column_index: int) -> dict | None:
    return list_actions(universe_id).get(_normalize_column(column_index))


def set_action(universe_id: int, column_index: int, action: ColumnAction) -> dict:
    col = _normalize_column(column_index)
    if not action.label.strip() or action.channel.strip().startswith("#"):
        raise ValueError("Provide a button label and a Slack channel ID")
    values = (universe_id, col, action.label.strip(), action.color,
              normalize_channel_id(action.channel), normalize_user_id(action.slack_user_id),
              action.prefix, uuid4().hex)
    with closing(_get_conn()) as conn, conn:
        if not conn.execute("SELECT 1 FROM universes WHERE id=?", (universe_id,)).fetchone():
            raise ValueError("Universe not found")
        return dict(conn.execute("""
            INSERT OR REPLACE INTO dashboard_column_actions
            (universe_id, column_index, label, color, channel, slack_user_id, prefix, revision)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
        """, values).fetchone())


def clear_action(universe_id: int, column_index: int) -> dict:
    with closing(_get_conn()) as conn, conn:
        cursor = conn.execute("DELETE FROM dashboard_column_actions WHERE universe_id=? AND column_index=?",
                              (universe_id, _normalize_column(column_index)))
        return {"cleared": bool(cursor.rowcount)}


def resolve_message(universe_id: int, column_index: int, link_id: int, revision: str):
    # One snapshot: never redirect a stale button to a changed target or a moved note.
    with closing(_get_conn()) as conn:
        row = conn.execute("""
            SELECT a.channel, a.slack_user_id, a.prefix, m.id, m.title, m.body
            FROM dashboard_column_actions a
            JOIN dashboard_markdown_links l USING (universe_id, column_index)
            JOIN markdowns m ON m.id=l.markdown_id AND m.universe_id=l.universe_id
            WHERE a.universe_id=? AND a.column_index=? AND l.id=? AND a.revision=?
        """, (universe_id, column_index, link_id, revision)).fetchone()
    if not row:
        return None
    source = (f"Astro: universe_id={universe_id}, column_index={column_index}, "
              f"link_id={link_id}, markdown_id={row['id']}")
    text = "\n\n".join(filter(None, (row['prefix'], source, row['title'], row['body'])))
    return row['channel'], row['slack_user_id'], text
