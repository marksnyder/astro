"""Universe-scoped Canvas state, independent of dashboard widgets."""

import json
from contextlib import closing
from typing import Literal

from pydantic import BaseModel, Field

from src import markdowns as db

BUILTINS = {'views': 'Recently viewed', 'changes': 'Recently modified'}


class Request(BaseModel, extra='forbid', strict=True):
    pass


CanvasColor = Literal['default', 'slate', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink',
                      'graphite', 'coral', 'amber', 'lime', 'emerald', 'cyan', 'indigo', 'violet', 'rose']


class Upsert(Request):
    bg_color: CanvasColor | None = None
    create_only: bool = False
    action: Literal['upsert']
    tag: str = Field(pattern=r'^[a-zA-Z0-9][a-zA-Z0-9_-]*$')
    title: str | None = None
    body: str | None = None
    visible: bool | None = None


class Visibility(Request):
    action: Literal['visibility']
    tag: str
    visible: bool


class Point(Request):
    x: float
    y: float


class Move(Point):
    action: Literal['move']
    tag: str


class Remove(Request):
    action: Literal['remove']
    tag: str


class Reset(Request):
    action: Literal['reset']


class ImportPositions(Request):
    action: Literal['import']
    positions: dict[str, Point]


CanvasAction = Upsert | Visibility | Move | Remove | Reset | ImportPositions


def _check_key(tag: str, widgets: dict) -> None:
    if tag in BUILTINS or tag in widgets or tag == 'uncategorized' or (tag.isascii() and tag.isdigit()):
        return
    raise ValueError('Unknown Canvas position key')


def _apply(state: dict, change: CanvasAction) -> None:
    widgets = state['widgets']
    if isinstance(change, Reset):
        state.update(positions={}, initialized=True)
        return
    if isinstance(change, ImportPositions):
        if not state['initialized']:
            for key in change.positions:
                _check_key(key, widgets)
            state.update(positions=change.model_dump()['positions'], initialized=True)
        return
    tag = change.tag
    if isinstance(change, Upsert):
        if tag in BUILTINS or tag in ('stars', 'uncategorized') or tag.isdigit():
            raise ValueError('Reserved Canvas tag')
        if change.create_only and tag in widgets:
            raise ValueError('Canvas tag already in use')
        widget = widgets.setdefault(tag, dict(title='', body='', visible=True))
        widget.update(change.model_dump(exclude={'action', 'tag', 'create_only'}, exclude_none=True))
        if change.bg_color == 'default':
            widget.pop('bg_color', None)
    elif isinstance(change, Move):
        _check_key(tag, widgets)
        state['positions'][tag] = dict(x=change.x, y=change.y)
        state['initialized'] = True
    elif isinstance(change, Remove):
        if tag not in widgets or tag in BUILTINS:
            raise ValueError('Expected a custom widget')
        del widgets[tag]
        state['positions'].pop(tag, None)
    elif tag in BUILTINS or tag in widgets:
        widgets.setdefault(tag, {})['visible'] = change.visible
    else:
        raise ValueError('Unknown widget')


def canvas_state(universe_id: int, change: CanvasAction | None = None) -> dict:
    with closing(db._get_conn()) as conn, conn:
        # Lock before reading so simultaneous edits cannot overwrite each other.
        if change is not None:
            conn.execute('BEGIN IMMEDIATE')
        row = conn.execute('''SELECT state FROM universes u LEFT JOIN canvas c ON c.universe_id=u.id
                              WHERE u.id=?''', (universe_id,)).fetchone()
        if row is None:
            raise LookupError('Universe not found')
        state: dict = json.loads(row[0]) if row[0] else dict(widgets={}, positions={}, initialized=False)
        # Retired activity card: ignore stale settings without losing custom widgets.
        state['widgets'].pop('stars', None)
        state['positions'].pop('stars', None)
        if isinstance(change, ImportPositions):
            change.positions.pop('stars', None)
        if change is not None:
            _apply(state, change)
            conn.execute('''INSERT INTO canvas(universe_id, state) VALUES (?, ?)
                            ON CONFLICT(universe_id) DO UPDATE SET state=excluded.state''',
                         (universe_id, json.dumps(state, allow_nan=False)))
    saved = state['widgets']
    widgets = [dict(tag=tag, title=title, visible=saved.get(tag, {}).get('visible', True), body='', builtin=True)
               for tag, title in BUILTINS.items()]
    widgets.extend(dict(tag=tag, builtin=False, **data) for tag, data in saved.items() if tag not in BUILTINS)
    return {**state, 'widgets': widgets}
