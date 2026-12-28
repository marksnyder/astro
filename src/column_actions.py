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


def list_actions(universe_id: int) -> dict[int, list[dict]]:
    groups = {}
    with closing(_get_conn()) as conn:
        for row in conn.execute("SELECT * FROM dashboard_column_actions WHERE universe_id=? "
                                "ORDER BY column_index, sort_order, action_id", (universe_id,)):
            groups.setdefault(row['column_index'], []).append(dict(row))
    return groups


def for_column(universe_id: int, column_index: int) -> list[dict]:
    return list_actions(universe_id).get(_normalize_column(column_index), [])


def _targets(conn, scope, action_id, append=False):
    # Serialize legacy single-button checks with writes, including concurrent adds.
    conn.execute('BEGIN IMMEDIATE')
    ids = [r[0] for r in conn.execute('SELECT action_id FROM dashboard_column_actions '
                                      'WHERE universe_id=? AND column_index=? ORDER BY sort_order, action_id', scope)]
    if action_id is not None:
        if append or action_id not in ids:
            raise ValueError('Invalid action ID for this column or operation')
    elif not append and ids:
        if len(ids) > 1:
            raise ValueError('Multiple actions: specify action_id')
        action_id = ids[0]
    return ids, action_id


def _order(conn, ids):
    conn.executemany('UPDATE dashboard_column_actions SET sort_order=? WHERE action_id=?', enumerate(ids))


def set_action(universe_id: int, column_index: int, action: ColumnAction, action_id: int | None = None,
               append: bool = False, position: int | None = None) -> dict:
    scope = universe_id, _normalize_column(column_index)
    if not action.label.strip() or action.channel.strip().startswith('#'):
        raise ValueError('Provide a button label and a Slack channel ID')
    values = (action.label.strip(), action.color, normalize_channel_id(action.channel),
              normalize_user_id(action.slack_user_id), action.prefix, uuid4().hex)
    with closing(_get_conn()) as conn, conn:
        ids, target = _targets(conn, scope, action_id, append)
        if not conn.execute('SELECT 1 FROM universes WHERE id=?', (universe_id,)).fetchone():
            raise ValueError('Universe not found')
        if target is None:
            target = conn.execute("""INSERT INTO dashboard_column_actions
                (universe_id, column_index, label, color, channel, slack_user_id, prefix, revision)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)""", (*scope, *values)).lastrowid
            ids.append(target)
        else:
            conn.execute("""UPDATE dashboard_column_actions SET label=?, color=?, channel=?,
                slack_user_id=?, prefix=?, revision=? WHERE action_id=?""", (*values, target))
        if position is not None:
            if not 0 <= position < len(ids):
                raise ValueError('Invalid action position')
            ids.remove(target)
            ids.insert(position, target)
        _order(conn, ids)
        return dict(conn.execute('SELECT * FROM dashboard_column_actions WHERE action_id=?', (target,)).fetchone())


def clear_action(universe_id: int, column_index: int, action_id: int | None = None) -> dict:
    with closing(_get_conn()) as conn, conn:
        ids, target = _targets(conn, (universe_id, _normalize_column(column_index)), action_id)
        if target is not None:
            conn.execute('DELETE FROM dashboard_column_actions WHERE action_id=?', (target,))
            ids.remove(target)
            _order(conn, ids)
        return {'cleared': target is not None}


def resolve_message(universe_id: int, column_index: int, link_id: int, revision: str, action_id: int | None = None):
    # One snapshot: never redirect a stale button to a changed target or a moved note.
    with closing(_get_conn()) as conn:
        row = conn.execute("""
            SELECT a.action_id, a.channel, a.slack_user_id, a.prefix, m.id, m.title, m.body
            FROM dashboard_column_actions a
            JOIN dashboard_markdown_links l USING (universe_id, column_index)
            JOIN markdowns m ON m.id=l.markdown_id AND m.universe_id=l.universe_id
            WHERE a.universe_id=? AND a.column_index=? AND l.id=? AND a.revision=?
        """, (universe_id, column_index, link_id, revision)).fetchone()
    if not row or (action_id is not None and row['action_id'] != action_id):
        return None
    source = (f"Astro: universe_id={universe_id}, column_index={column_index}, "
              f"link_id={link_id}, markdown_id={row['id']}, action_id={row['action_id']}")
    text = "\n\n".join(filter(None, (row['prefix'], source, row['title'], row['body'])))
    return row['channel'], row['slack_user_id'], text
