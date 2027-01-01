"""SQLite-backed markdowns, document-metadata, and category storage."""

import json
import sqlite3
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "astro.db"


# ── Data classes ──────────────────────────────────────────────────────────


@dataclass
class Universe:
    id: int
    name: str
    created_at: str
    updated_at: str


@dataclass
class Markdown:
    id: int | None
    title: str
    body: str
    category_id: int | None
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


@dataclass
class Category:
    id: int
    name: str
    parent_id: int | None
    universe_id: int = 1
    emoji: str | None = None
    sort_order: int = 0
    browse_x: float | None = None
    browse_y: float | None = None


@dataclass
class Link:
    id: int | None
    title: str
    url: str
    category_id: int | None
    synced: bool
    created_at: str
    updated_at: str
    universe_id: int = 1
    sort_order: int = 0


@dataclass
class MarkdownImage:
    id: int
    markdown_id: int
    filename: str  # stored filename on disk
    original_name: str
    created_at: str


IMAGES_DIR = Path(__file__).resolve().parent.parent / "data" / "images"


# ── DB connection & schema ────────────────────────────────────────────────

_schema_ready = False


def _get_conn() -> sqlite3.Connection:
    global _schema_ready
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")

    if not _schema_ready:
        from src.migrate import run_migrations

        run_migrations(conn)
        _schema_ready = True

    return conn




def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Universes CRUD ────────────────────────────────────────────────────────


def _row_to_universe(row: sqlite3.Row) -> Universe:
    return Universe(id=row["id"], name=row["name"], created_at=row["created_at"], updated_at=row["updated_at"])


def list_universes() -> list[Universe]:
    conn = _get_conn()
    rows = conn.execute("SELECT * FROM universes ORDER BY id").fetchall()
    conn.close()
    return [_row_to_universe(r) for r in rows]


def get_universe(uid: int) -> Universe | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM universes WHERE id = ?", (uid,)).fetchone()
    conn.close()
    return _row_to_universe(row) if row else None


def create_universe(name: str) -> Universe:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO universes (name, created_at, updated_at) VALUES (?, ?, ?)",
        (name, now, now),
    )
    conn.commit()
    uid = cur.lastrowid
    conn.close()
    return Universe(id=uid, name=name, created_at=now, updated_at=now)


def rename_universe(uid: int, name: str) -> Universe | None:
    now = _now()
    conn = _get_conn()
    cur = conn.execute("UPDATE universes SET name = ?, updated_at = ? WHERE id = ?", (name, now, uid))
    conn.commit()
    if cur.rowcount == 0:
        conn.close()
        return None
    row = conn.execute("SELECT * FROM universes WHERE id = ?", (uid,)).fetchone()
    conn.close()
    return _row_to_universe(row)


def delete_universe(uid: int) -> bool:
    """Delete a universe and all its content. Returns False if it's the last universe."""
    conn = _get_conn()
    count = conn.execute("SELECT COUNT(*) FROM universes").fetchone()[0]
    if count <= 1:
        conn.close()
        return False
    conn.execute("DELETE FROM dashboard_markdown_links WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM dashboard_widgets WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM markdowns WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM links WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM diagrams WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM tables_ WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM scripts WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM python_tasks WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM document_meta WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM categories WHERE universe_id = ?", (uid,))
    conn.execute("DELETE FROM universes WHERE id = ?", (uid,))
    conn.commit()
    conn.close()
    return True


def get_universe_markdown_ids(uid: int) -> list[int]:
    conn = _get_conn()
    rows = conn.execute("SELECT id FROM markdowns WHERE universe_id = ?", (uid,)).fetchall()
    conn.close()
    return [r["id"] for r in rows]


_PIN_TARGETS = {
    'markdown': 'markdowns', 'link': 'links', 'table': 'tables_',
    'diagram': 'diagrams', 'script': 'scripts', 'document': 'document_meta',
}


def set_header_pin(universe_id: int, kind: str, item_id: str, pinned: bool) -> bool:
    table = _PIN_TARGETS.get(kind)
    if not table:
        return False
    key = 'path' if kind == 'document' else 'id'
    conn = _get_conn()
    try:
        with conn:
            return conn.execute(
                f'UPDATE {table} SET pinned = ? WHERE {key} = ? AND universe_id = ?',
                (int(pinned), item_id, universe_id),
            ).rowcount == 1
    finally:
        conn.close()


def list_explorer_items(universe_id: int) -> list[dict]:
    """Project only navigation fields; document paths are their stable IDs."""
    conn = _get_conn()
    try:
        rows = conn.execute("""
            SELECT 'markdown' AS type, id, title, category_id, updated_at, pinned FROM markdowns WHERE universe_id = ?1
            UNION ALL SELECT 'script', id, title, category_id, updated_at, pinned FROM scripts WHERE universe_id = ?1
            UNION ALL SELECT 'diagram', id, title, category_id, updated_at, pinned FROM diagrams WHERE universe_id = ?1
            UNION ALL SELECT 'table', id, title, category_id, updated_at, pinned FROM tables_ WHERE universe_id = ?1
        """, (universe_id,))
        items = [dict(row) for row in rows]
        links = conn.execute(
            "SELECT id, title, category_id, updated_at, url, pinned FROM links WHERE universe_id = ?",
            (universe_id,),
        )
        items.extend(dict(row, type="link") for row in links)

        for path, category_id, pinned in conn.execute(
            "SELECT path, category_id, pinned FROM document_meta WHERE universe_id = ?", (universe_id,)
        ):
            name = Path(path).name
            items.append(dict(type="document", id=path, name=name, title=name,
                              category_id=category_id, updated_at=None, pinned=pinned))
        for item in items:
            item["pinned"] = bool(item["pinned"])
        return items
    finally:
        conn.close()


def get_universe_document_paths(uid: int) -> list[str]:
    conn = _get_conn()
    rows = conn.execute("SELECT path FROM document_meta WHERE universe_id = ?", (uid,)).fetchall()
    conn.close()
    return [r["path"] for r in rows]


def universe_to_dict(u: Universe) -> dict:
    return asdict(u)


# ── Categories CRUD ───────────────────────────────────────────────────────


def _row_browse_coord(row: sqlite3.Row, key: str) -> float | None:
    try:
        value = row[key]
    except (IndexError, KeyError):
        return None
    return float(value) if value is not None else None


def _row_to_category(r: sqlite3.Row) -> Category:
    return Category(
        id=r["id"],
        name=r["name"],
        parent_id=r["parent_id"],
        universe_id=r["universe_id"],
        emoji=r["emoji"],
        sort_order=int(r["sort_order"]),
        browse_x=_row_browse_coord(r, "browse_x"),
        browse_y=_row_browse_coord(r, "browse_y"),
    )


def list_categories(universe_id: int | None = None) -> list[Category]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute(
            "SELECT * FROM categories WHERE universe_id = ? ORDER BY sort_order, name",
            (universe_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM categories ORDER BY universe_id, sort_order, name"
        ).fetchall()
    conn.close()
    return [_row_to_category(r) for r in rows]


def create_category(name: str, parent_id: int | None = None, universe_id: int = 1, emoji: str | None = None) -> Category:
    conn = _get_conn()
    if parent_id is None:
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE universe_id = ? AND parent_id IS NULL",
            (universe_id,),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE universe_id = ? AND parent_id = ?",
            (universe_id, parent_id),
        ).fetchone()
    next_order = int(row["n"] if row else 0)
    cur = conn.execute(
        "INSERT INTO categories (name, parent_id, universe_id, emoji, sort_order) VALUES (?, ?, ?, ?, ?)",
        (name, parent_id, universe_id, emoji, next_order),
    )
    conn.commit()
    cat_id = cur.lastrowid
    row = conn.execute(
        "SELECT * FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    conn.close()
    return _row_to_category(row)


def update_category(cat_id: int, name: str | None = None, emoji: str | None = ...) -> Category | None:
    """Update a category's name and/or emoji. Pass emoji=None to clear it."""
    conn = _get_conn()
    fields = []
    params = []
    if name is not None:
        fields.append("name = ?")
        params.append(name)
    if emoji is not ...:
        fields.append("emoji = ?")
        params.append(emoji)
    if not fields:
        conn.close()
        return None
    params.append(cat_id)
    cur = conn.execute(f"UPDATE categories SET {', '.join(fields)} WHERE id = ?", params)
    conn.commit()
    if cur.rowcount == 0:
        conn.close()
        return None
    row = conn.execute(
        "SELECT * FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    conn.close()
    return _row_to_category(row) if row else None


def delete_category(cat_id: int, *, empty_only=False, universe_id=None) -> bool:
    conn = _get_conn()
    try:
        with conn:
            if empty_only:
                # Lock before checking so a concurrent insert cannot be orphaned.
                conn.execute("BEGIN IMMEDIATE")
                if not conn.execute("SELECT 1 FROM categories WHERE id=? AND universe_id=?",
                                    (cat_id, universe_id)).fetchone():
                    return False
                if conn.execute("SELECT 1 FROM categories WHERE parent_id=?", (cat_id,)).fetchone() or any(
                    conn.execute(f"SELECT 1 FROM {table} WHERE category_id=? LIMIT 1", (cat_id,)).fetchone()
                    for table in ('markdowns', 'diagrams', 'tables_', 'scripts', 'document_meta', 'links')
                ):
                    raise ValueError('Category is not empty')
            return conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,)).rowcount > 0
    finally:
        conn.close()


def move_category(cat_id: int, direction: str) -> Category | None:
    """Swap sort_order with an adjacent sibling. direction is 'up' or 'down'."""
    if direction not in ("up", "down"):
        return None
    conn = _get_conn()
    row = conn.execute(
        "SELECT id, parent_id, universe_id FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    if not row:
        conn.close()
        return None
    parent_id = row["parent_id"]
    universe_id = row["universe_id"]
    if parent_id is None:
        siblings = conn.execute(
            "SELECT id FROM categories WHERE universe_id = ? AND parent_id IS NULL ORDER BY sort_order, name",
            (universe_id,),
        ).fetchall()
    else:
        siblings = conn.execute(
            "SELECT id FROM categories WHERE universe_id = ? AND parent_id = ? ORDER BY sort_order, name",
            (universe_id, parent_id),
        ).fetchall()
    ids = [r["id"] for r in siblings]
    if cat_id not in ids:
        conn.close()
        return None
    idx = ids.index(cat_id)
    if direction == "up" and idx == 0:
        conn.close()
        return None
    if direction == "down" and idx >= len(ids) - 1:
        conn.close()
        return None
    other_id = ids[idx - 1] if direction == "up" else ids[idx + 1]
    a = conn.execute("SELECT sort_order FROM categories WHERE id = ?", (cat_id,)).fetchone()
    b = conn.execute("SELECT sort_order FROM categories WHERE id = ?", (other_id,)).fetchone()
    if not a or not b:
        conn.close()
        return None
    conn.execute("UPDATE categories SET sort_order = ? WHERE id = ?", (b["sort_order"], cat_id))
    conn.execute("UPDATE categories SET sort_order = ? WHERE id = ?", (a["sort_order"], other_id))
    conn.commit()
    row = conn.execute(
        "SELECT * FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    conn.close()
    return _row_to_category(row) if row else None


BROWSE_CONTENT_TYPES = frozenset({
    "links",
    "markdowns",
    "documents",
    "diagrams",
    "tables",
    "scripts",
})


def normalize_browse_content_type(content_type: str | None) -> str:
    value = (content_type or "links").strip().lower()
    if value not in BROWSE_CONTENT_TYPES:
        raise ValueError(f"Invalid content_type: {content_type}")
    return value


def clear_category_browse_positions(cat_id: int, conn=None) -> None:
    owns_conn = conn is None
    if owns_conn:
        conn = _get_conn()
    conn.execute(
        "DELETE FROM category_browse_positions WHERE category_id = ?",
        (cat_id,),
    )
    conn.execute(
        "UPDATE categories SET browse_x = NULL, browse_y = NULL WHERE id = ?",
        (cat_id,),
    )
    if owns_conn:
        conn.commit()
        conn.close()


def move_category_to_root(cat_id: int) -> Category | None:
    """Move a nested category to the end of the universe's root categories."""
    conn = _get_conn()
    category = conn.execute(
        "SELECT * FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    if not category:
        conn.close()
        return None

    if category["parent_id"] is not None:
        next_order_row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n "
            "FROM categories WHERE universe_id = ? AND parent_id IS NULL",
            (category["universe_id"],),
        ).fetchone()
        next_order = int(next_order_row["n"] if next_order_row else 0)
        conn.execute(
            "UPDATE categories "
            "SET parent_id = NULL, sort_order = ?, browse_x = NULL, browse_y = NULL "
            "WHERE id = ?",
            (next_order, cat_id),
        )
        clear_category_browse_positions(cat_id, conn=conn)
        conn.commit()

    row = conn.execute(
        "SELECT * FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    conn.close()
    return _row_to_category(row) if row else None


def move_category_to_parent(cat_id: int, parent_id: int | None) -> Category | None:
    """Move a category under another category, rejecting cross-universe moves and cycles."""
    conn = _get_conn()
    category = conn.execute(
        "SELECT * FROM categories WHERE id = ?",
        (cat_id,),
    ).fetchone()
    if not category:
        conn.close()
        return None

    if parent_id == cat_id:
        conn.close()
        raise ValueError("A category cannot be its own parent")

    if parent_id is not None:
        parent = conn.execute(
            "SELECT id, parent_id, universe_id FROM categories WHERE id = ?",
            (parent_id,),
        ).fetchone()
        if not parent:
            conn.close()
            raise ValueError("Parent category not found")
        if parent["universe_id"] != category["universe_id"]:
            conn.close()
            raise ValueError("Parent category must be in the same universe")

        ancestor = parent
        while ancestor is not None:
            if ancestor["id"] == cat_id:
                conn.close()
                raise ValueError("Cannot move a category under one of its descendants")
            ancestor_parent_id = ancestor["parent_id"]
            if ancestor_parent_id is None:
                break
            ancestor = conn.execute(
                "SELECT id, parent_id, universe_id FROM categories WHERE id = ?",
                (ancestor_parent_id,),
            ).fetchone()

    if category["parent_id"] == parent_id:
        conn.close()
        return _row_to_category(category)

    if parent_id is None:
        next_order_row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n "
            "FROM categories WHERE universe_id = ? AND parent_id IS NULL",
            (category["universe_id"],),
        ).fetchone()
    else:
        next_order_row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n "
            "FROM categories WHERE universe_id = ? AND parent_id = ?",
            (category["universe_id"], parent_id),
        ).fetchone()
    next_order = int(next_order_row["n"] if next_order_row else 0)

    conn.execute(
        "UPDATE categories "
        "SET parent_id = ?, sort_order = ?, browse_x = NULL, browse_y = NULL "
        "WHERE id = ?",
        (parent_id, next_order, cat_id),
    )
    clear_category_browse_positions(cat_id, conn=conn)
    conn.commit()
    row = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
    conn.close()
    return _row_to_category(row) if row else None


def set_category_pinned(cat_id: int, pinned: bool) -> bool:
    conn = _get_conn()
    cur = conn.execute("UPDATE categories SET pinned = ? WHERE id = ?", (int(pinned), cat_id))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def set_category_browse_position(
    cat_id: int,
    x: float,
    y: float,
    content_type: str = "links",
) -> Category | None:
    content_type = normalize_browse_content_type(content_type)
    conn = _get_conn()
    row = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
    if not row:
        conn.close()
        return None
    if row["parent_id"] is not None:
        conn.close()
        raise ValueError("Only root categories can have canvas positions")

    conn.execute(
        """
        INSERT INTO category_browse_positions (category_id, content_type, x, y)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(category_id, content_type) DO UPDATE SET x = excluded.x, y = excluded.y
        """,
        (cat_id, content_type, float(x), float(y)),
    )
    # Keep legacy columns in sync for links during transition.
    if content_type == "links":
        conn.execute(
            "UPDATE categories SET browse_x = ?, browse_y = ? WHERE id = ?",
            (float(x), float(y), cat_id),
        )
    conn.commit()
    updated = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
    conn.close()
    return _row_to_category(updated) if updated else None


def list_category_browse_positions(universe_id: int, content_type: str = "links") -> dict[str, dict[str, float]]:
    content_type = normalize_browse_content_type(content_type)
    conn = _get_conn()
    rows = conn.execute(
        """
        SELECT cbp.category_id, cbp.x, cbp.y
        FROM category_browse_positions cbp
        JOIN categories c ON c.id = cbp.category_id
        WHERE c.universe_id = ?
          AND c.parent_id IS NULL
          AND cbp.content_type = ?
        """,
        (universe_id, content_type),
    ).fetchall()
    # Fallback to legacy columns for links when typed table is empty for a category.
    if content_type == "links":
        typed_ids = {int(r["category_id"]) for r in rows}
        legacy = conn.execute(
            """
            SELECT id, browse_x, browse_y
            FROM categories
            WHERE universe_id = ?
              AND parent_id IS NULL
              AND browse_x IS NOT NULL
              AND browse_y IS NOT NULL
            """,
            (universe_id,),
        ).fetchall()
        for r in legacy:
            if int(r["id"]) not in typed_ids:
                rows = [*rows, {"category_id": r["id"], "x": r["browse_x"], "y": r["browse_y"]}]
    conn.close()
    return {
        str(int(r["category_id"])): {"x": float(r["x"]), "y": float(r["y"])}
        for r in rows
    }


def uncategorized_browse_setting_key(universe_id: int) -> str:
    return f"browse_uncategorized_pos_{int(universe_id)}"


def get_uncategorized_browse_position(
    universe_id: int,
    content_type: str = "links",
) -> tuple[float | None, float | None]:
    content_type = normalize_browse_content_type(content_type)
    conn = _get_conn()
    row = conn.execute(
        """
        SELECT x, y FROM universe_browse_positions
        WHERE universe_id = ? AND content_type = ?
        """,
        (universe_id, content_type),
    ).fetchone()
    conn.close()
    if row:
        return float(row["x"]), float(row["y"])

    if content_type != "links":
        return None, None

    import json
    raw = get_setting(uncategorized_browse_setting_key(universe_id), "")
    if not raw:
        return None, None
    try:
        data = json.loads(raw)
        x = data.get("x")
        y = data.get("y")
        if x is None or y is None:
            return None, None
        return float(x), float(y)
    except (TypeError, ValueError, json.JSONDecodeError):
        return None, None


def set_uncategorized_browse_position(
    universe_id: int,
    x: float,
    y: float,
    content_type: str = "links",
) -> tuple[float, float]:
    content_type = normalize_browse_content_type(content_type)
    conn = _get_conn()
    conn.execute(
        """
        INSERT INTO universe_browse_positions (universe_id, content_type, x, y)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(universe_id, content_type) DO UPDATE SET x = excluded.x, y = excluded.y
        """,
        (universe_id, content_type, float(x), float(y)),
    )
    conn.commit()
    conn.close()
    if content_type == "links":
        import json
        set_setting(
            uncategorized_browse_setting_key(universe_id),
            json.dumps({"x": float(x), "y": float(y)}),
        )
    return float(x), float(y)


def set_category_sort_order(cat_id: int, sort_order: int) -> None:
    conn = _get_conn()
    conn.execute("UPDATE categories SET sort_order = ? WHERE id = ?", (sort_order, cat_id))
    conn.commit()
    conn.close()


def list_pinned_categories(universe_id: int | None = None) -> list[Category]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute(
            "SELECT * FROM categories WHERE pinned = 1 AND universe_id = ? ORDER BY sort_order, name",
            (universe_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM categories WHERE pinned = 1 ORDER BY universe_id, sort_order, name"
        ).fetchall()
    conn.close()
    return [_row_to_category(r) for r in rows]


def get_descendant_ids(category_id: int) -> set[int]:
    """Return category_id plus all its descendant IDs."""
    conn = _get_conn()
    all_cats = conn.execute("SELECT id, parent_id FROM categories").fetchall()
    conn.close()
    ids = {category_id}
    changed = True
    while changed:
        changed = False
        for r in all_cats:
            if r["parent_id"] in ids and r["id"] not in ids:
                ids.add(r["id"])
                changed = True
    return ids


def category_to_dict(cat: Category) -> dict:
    return asdict(cat)


# ── Markdowns CRUD ──────────────────────────────────────────────────────────


def _row_to_markdown(row: sqlite3.Row) -> Markdown:
    return Markdown(
        id=row["id"],
        title=row["title"],
        body=row["body"],
        category_id=row["category_id"],
        pinned=bool(row["pinned"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        universe_id=row["universe_id"],
    )


def list_markdowns(query: str = "", category_id: int | None = None, universe_id: int | None = None) -> list[Markdown]:
    conn = _get_conn()
    conditions: list[str] = []
    params: list = []
    if universe_id is not None:
        conditions.append("universe_id = ?")
        params.append(universe_id)
    if query:
        conditions.append("(title LIKE ? OR body LIKE ?)")
        params += [f"%{query}%", f"%{query}%"]
    if category_id is not None:
        ids = get_descendant_ids(category_id)
        placeholders = ",".join("?" * len(ids))
        conditions.append(f"category_id IN ({placeholders})")
        params.extend(ids)
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    rows = conn.execute(f"SELECT * FROM markdowns{where} ORDER BY updated_at DESC", params).fetchall()
    conn.close()
    return [_row_to_markdown(r) for r in rows]


def get_markdown(markdown_id: int) -> Markdown | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM markdowns WHERE id = ?", (markdown_id,)).fetchone()
    conn.close()
    return _row_to_markdown(row) if row else None


def create_markdown(title: str, body: str, category_id: int | None = None, universe_id: int = 1) -> Markdown:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO markdowns (title, body, category_id, universe_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        (title, body, category_id, universe_id, now, now),
    )
    conn.commit()
    nid = cur.lastrowid
    conn.close()
    return get_markdown(nid)  # type: ignore[return-value]


def update_markdown(markdown_id: int, title: str, body: str, category_id: int | None = None) -> Markdown | None:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "UPDATE markdowns SET title = ?, body = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (title, body, category_id, now, markdown_id),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_markdown(markdown_id)


def delete_markdown(markdown_id: int) -> bool:
    conn = _get_conn()
    conn.execute("DELETE FROM dashboard_markdown_links WHERE markdown_id = ?", (markdown_id,))
    cur = conn.execute("DELETE FROM markdowns WHERE id = ?", (markdown_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def markdown_to_dict(markdown: Markdown) -> dict:
    return asdict(markdown)


# ── Document metadata ─────────────────────────────────────────────────────


def get_document_category_id(path: str) -> int | None:
    conn = _get_conn()
    row = conn.execute("SELECT category_id FROM document_meta WHERE path = ?", (path,)).fetchone()
    conn.close()
    return row["category_id"] if row else None


def set_document_universe(path: str, universe_id: int) -> None:
    """Tag a document path with a universe (called at upload time)."""
    conn = _get_conn()
    conn.execute(
        "INSERT INTO document_meta (path, universe_id) VALUES (?, ?) "
        "ON CONFLICT(path) DO UPDATE SET universe_id = excluded.universe_id",
        (path, universe_id),
    )
    conn.commit()
    conn.close()


def set_document_category(path: str, category_id: int | None, universe_id: int = 1) -> None:
    conn = _get_conn()
    conn.execute(
        "INSERT INTO document_meta (path, category_id, universe_id) VALUES (?, ?, ?) "
        "ON CONFLICT(path) DO UPDATE SET category_id = excluded.category_id",
        (path, category_id, universe_id),
    )
    conn.commit()
    conn.close()


def delete_document_meta(path: str, *, unlink_file: Path | None = None) -> None:
    conn = _get_conn()
    try:
        with conn:
            conn.execute("DELETE FROM document_meta WHERE path = ?", (path,))
            # Roll back the metadata removal if the filesystem refuses deletion.
            if unlink_file is not None:
                unlink_file.unlink()
    finally:
        conn.close()


def get_all_document_categories() -> dict[str, int | None]:
    """Return {path: category_id} for all documents with metadata."""
    conn = _get_conn()
    rows = conn.execute("SELECT path, category_id FROM document_meta").fetchall()
    conn.close()
    return {r["path"]: r["category_id"] for r in rows}


def get_all_document_meta(universe_id: int | None = None) -> dict[str, dict]:
    """Return {path: {category_id, pinned, universe_id}} for documents, optionally filtered by universe."""
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute("SELECT path, category_id, pinned, universe_id FROM document_meta WHERE universe_id = ?", (universe_id,)).fetchall()
    else:
        rows = conn.execute("SELECT path, category_id, pinned, universe_id FROM document_meta").fetchall()
    conn.close()
    return {r["path"]: {"category_id": r["category_id"], "pinned": bool(r["pinned"]), "universe_id": r["universe_id"]} for r in rows}


def set_markdown_pinned(markdown_id: int, pinned: bool) -> bool:
    conn = _get_conn()
    cur = conn.execute("UPDATE markdowns SET pinned = ? WHERE id = ?", (int(pinned), markdown_id))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def list_pinned_markdowns(universe_id: int | None = None) -> list[Markdown]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute("SELECT * FROM markdowns WHERE pinned = 1 AND universe_id = ? ORDER BY updated_at DESC", (universe_id,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM markdowns WHERE pinned = 1 ORDER BY updated_at DESC").fetchall()
    conn.close()
    return [_row_to_markdown(r) for r in rows]


def set_document_pinned(path: str, pinned: bool, universe_id: int = 1) -> None:
    conn = _get_conn()
    conn.execute(
        "INSERT INTO document_meta (path, pinned, universe_id) VALUES (?, ?, ?) "
        "ON CONFLICT(path) DO UPDATE SET pinned = excluded.pinned",
        (path, int(pinned), universe_id),
    )
    conn.commit()
    conn.close()


def list_pinned_documents(universe_id: int | None = None) -> list[str]:
    """Return [path] for all pinned documents, optionally filtered by universe."""
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute("SELECT path FROM document_meta WHERE pinned = 1 AND universe_id = ?", (universe_id,)).fetchall()
    else:
        rows = conn.execute("SELECT path FROM document_meta WHERE pinned = 1").fetchall()
    conn.close()
    return [r["path"] for r in rows]


def get_document_pinned(path: str) -> bool:
    conn = _get_conn()
    row = conn.execute("SELECT pinned FROM document_meta WHERE path = ?", (path,)).fetchone()
    conn.close()
    return bool(row["pinned"]) if row else False


def get_document_paths_for_category(category_id: int) -> set[str]:
    """Return all document paths assigned to category_id or its descendants."""
    ids = get_descendant_ids(category_id)
    conn = _get_conn()
    placeholders = ",".join("?" * len(ids))
    rows = conn.execute(f"SELECT path FROM document_meta WHERE category_id IN ({placeholders})", list(ids)).fetchall()
    conn.close()
    return {r["path"] for r in rows}


# ── Links CRUD ────────────────────────────────────────────────────────────


def _row_to_bookmark(row: sqlite3.Row) -> Link:
    keys = row.keys()
    synced = bool(row["synced"]) if "synced" in keys else bool(row["pinned"]) if "pinned" in keys else False
    return Link(
        id=row["id"],
        title=row["title"],
        url=row["url"],
        category_id=row["category_id"],
        synced=synced,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        universe_id=row["universe_id"],
        sort_order=int(row["sort_order"]) if "sort_order" in keys else 0,
    )


def _next_link_sort_order(conn: sqlite3.Connection, universe_id: int) -> int:
    row = conn.execute(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM links WHERE universe_id = ?",
        (universe_id,),
    ).fetchone()
    return int(row["n"])


def list_links(query: str = "", category_id: int | None = None, universe_id: int | None = None) -> list[Link]:
    conn = _get_conn()
    conditions: list[str] = []
    params: list = []
    if universe_id is not None:
        conditions.append("universe_id = ?")
        params.append(universe_id)
    if query:
        conditions.append("(title LIKE ? OR url LIKE ?)")
        params += [f"%{query}%", f"%{query}%"]
    if category_id is not None:
        ids = get_descendant_ids(category_id)
        placeholders = ",".join("?" * len(ids))
        conditions.append(f"category_id IN ({placeholders})")
        params.extend(ids)
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    rows = conn.execute(
        f"SELECT * FROM links{where} ORDER BY sort_order ASC, id ASC",
        params,
    ).fetchall()
    conn.close()
    return [_row_to_bookmark(r) for r in rows]


def get_link(link_id: int) -> Link | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM links WHERE id = ?", (link_id,)).fetchone()
    conn.close()
    return _row_to_bookmark(row) if row else None


def create_link(title: str, url: str, category_id: int | None = None, universe_id: int = 1) -> Link:
    now = _now()
    conn = _get_conn()
    sort_order = _next_link_sort_order(conn, universe_id)
    cur = conn.execute(
        "INSERT INTO links (title, url, category_id, universe_id, created_at, updated_at, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (title, url, category_id, universe_id, now, now, sort_order),
    )
    conn.commit()
    lid = cur.lastrowid
    conn.close()
    return get_link(lid)  # type: ignore[return-value]


def update_link(link_id: int, title: str, url: str, category_id: int | None = None) -> Link | None:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "UPDATE links SET title = ?, url = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (title, url, category_id, now, link_id),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_link(link_id)


def delete_link(link_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute("DELETE FROM links WHERE id = ?", (link_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def set_link_synced(link_id: int, synced: bool) -> bool:
    conn = _get_conn()
    cur = conn.execute("UPDATE links SET synced = ? WHERE id = ?", (int(synced), link_id))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def reorder_links(universe_id: int, link_ids: list[int]) -> list[Link]:
    """Set sort_order for links in a universe from the given id sequence."""
    if not link_ids:
        return list_links(universe_id=universe_id)

    conn = _get_conn()
    existing = {
        int(row["id"])
        for row in conn.execute(
            "SELECT id FROM links WHERE universe_id = ?",
            (universe_id,),
        ).fetchall()
    }
    ordered_ids = [int(lid) for lid in link_ids if int(lid) in existing]
    missing = [lid for lid in existing if lid not in set(ordered_ids)]
    ordered_ids.extend(sorted(missing))

    for index, link_id in enumerate(ordered_ids):
        conn.execute(
            "UPDATE links SET sort_order = ? WHERE id = ? AND universe_id = ?",
            (index, link_id, universe_id),
        )
    conn.commit()
    conn.close()
    return list_links(universe_id=universe_id)


def list_synced_links(universe_id: int | None = None) -> list[Link]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute(
            "SELECT * FROM links WHERE synced = 1 AND universe_id = ? ORDER BY sort_order ASC, id ASC",
            (universe_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM links WHERE synced = 1 ORDER BY universe_id, sort_order ASC, id ASC"
        ).fetchall()
    conn.close()
    return [_row_to_bookmark(r) for r in rows]


def link_to_dict(link: Link) -> dict:
    return asdict(link)


# ── Markdown images ────────────────────────────────────────────────────────


def _row_to_image(row: sqlite3.Row) -> MarkdownImage:
    return MarkdownImage(
        id=row["id"],
        markdown_id=row["markdown_id"],
        filename=row["filename"],
        original_name=row["original_name"],
        created_at=row["created_at"],
    )


def add_markdown_image(markdown_id: int, original_name: str, data: bytes) -> MarkdownImage:
    """Save image bytes to disk and record in DB."""
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    ext = Path(original_name).suffix.lower() or ".png"
    filename = f"{uuid.uuid4().hex}{ext}"
    (IMAGES_DIR / filename).write_bytes(data)
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO markdown_images (markdown_id, filename, original_name, created_at) VALUES (?, ?, ?, ?)",
        (markdown_id, filename, original_name, now),
    )
    conn.commit()
    img_id = cur.lastrowid
    conn.close()
    return MarkdownImage(id=img_id, markdown_id=markdown_id, filename=filename, original_name=original_name, created_at=now)


def list_markdown_images(markdown_id: int) -> list[MarkdownImage]:
    conn = _get_conn()
    rows = conn.execute(
        "SELECT * FROM markdown_images WHERE markdown_id = ? ORDER BY created_at", (markdown_id,)
    ).fetchall()
    conn.close()
    return [_row_to_image(r) for r in rows]


def delete_markdown_image(image_id: int) -> bool:
    conn = _get_conn()
    row = conn.execute("SELECT filename FROM markdown_images WHERE id = ?", (image_id,)).fetchone()
    if not row:
        conn.close()
        return False
    filepath = IMAGES_DIR / row["filename"]
    if filepath.is_file():
        filepath.unlink()
    conn.execute("DELETE FROM markdown_images WHERE id = ?", (image_id,))
    conn.commit()
    conn.close()
    return True


def delete_all_markdown_images(markdown_id: int) -> int:
    """Delete all images for a markdown. Returns count removed."""
    conn = _get_conn()
    rows = conn.execute("SELECT filename FROM markdown_images WHERE markdown_id = ?", (markdown_id,)).fetchall()
    for r in rows:
        filepath = IMAGES_DIR / r["filename"]
        if filepath.is_file():
            filepath.unlink()
    cur = conn.execute("DELETE FROM markdown_images WHERE markdown_id = ?", (markdown_id,))
    conn.commit()
    count = cur.rowcount
    conn.close()
    return count


def markdown_image_to_dict(img: MarkdownImage) -> dict:
    return asdict(img)


# ── App settings ─────────────────────────────────────────────────────────


def get_setting(key: str, default: str = "") -> str:
    conn = _get_conn()
    row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    conn.close()
    return row["value"] if row else default


def set_setting(key: str, value: str) -> None:
    conn = _get_conn()
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )
    conn.commit()
    conn.close()


# ── Diagrams CRUD ─────────────────────────────────────────────────────────


@dataclass
class Diagram:
    id: int | None
    title: str
    data: str
    category_id: int | None
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


@dataclass
class DiagramSummary:
    id: int
    title: str
    category_id: int | None
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


@dataclass
class Table:
    id: int | None
    title: str
    columns: str  # JSON string: [{"name": "col1", "type": "string"}, ...]
    category_id: int | None
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


@dataclass
class TableRow:
    id: int | None
    table_id: int
    data: str  # JSON string: {"col1": "value1", ...}
    sort_order: int
    created_at: str


def _row_to_diagram(row: sqlite3.Row) -> Diagram:
    return Diagram(
        id=row["id"],
        title=row["title"],
        data=row["data"],
        category_id=row["category_id"],
        pinned=bool(row["pinned"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        universe_id=row["universe_id"],
    )


def _row_to_diagram_summary(row: sqlite3.Row) -> DiagramSummary:
    return DiagramSummary(
        id=row["id"],
        title=row["title"],
        category_id=row["category_id"],
        pinned=bool(row["pinned"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        universe_id=row["universe_id"],
    )


def _diagrams_list_where(
    query: str = "", category_id: int | None = None, universe_id: int | None = None
) -> tuple[str, list]:
    conditions: list[str] = []
    params: list = []
    if universe_id is not None:
        conditions.append("universe_id = ?")
        params.append(universe_id)
    if query:
        conditions.append("title LIKE ?")
        params.append(f"%{query}%")
    if category_id is not None:
        ids = get_descendant_ids(category_id)
        placeholders = ",".join("?" * len(ids))
        conditions.append(f"category_id IN ({placeholders})")
        params.extend(ids)
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    return where, params


def list_diagrams(query: str = "", category_id: int | None = None, universe_id: int | None = None) -> list[Diagram]:
    where, params = _diagrams_list_where(query, category_id, universe_id)
    conn = _get_conn()
    rows = conn.execute(f"SELECT * FROM diagrams{where} ORDER BY updated_at DESC", params).fetchall()
    conn.close()
    return [_row_to_diagram(r) for r in rows]


def list_diagram_summaries(query: str = "", category_id: int | None = None, universe_id: int | None = None) -> list[DiagramSummary]:
    where, params = _diagrams_list_where(query, category_id, universe_id)
    conn = _get_conn()
    rows = conn.execute(
        f"SELECT id, title, category_id, pinned, created_at, updated_at, universe_id FROM diagrams{where} ORDER BY updated_at DESC",
        params,
    ).fetchall()
    conn.close()
    return [_row_to_diagram_summary(r) for r in rows]


def get_diagram(diagram_id: int) -> Diagram | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM diagrams WHERE id = ?", (diagram_id,)).fetchone()
    conn.close()
    return _row_to_diagram(row) if row else None


def create_diagram(title: str, data: str = '{"type":"excalidraw","version":2,"source":"https://excalidraw.com","elements":[],"appState":{"viewBackgroundColor":"#ffffff","gridSize":20},"files":{}}', category_id: int | None = None, universe_id: int = 1) -> Diagram:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO diagrams (title, data, category_id, universe_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        (title, data, category_id, universe_id, now, now),
    )
    conn.commit()
    did = cur.lastrowid
    conn.close()
    return get_diagram(did)  # type: ignore[return-value]


def update_diagram(diagram_id: int, title: str, data: str, category_id: int | None = None) -> Diagram | None:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "UPDATE diagrams SET title = ?, data = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (title, data, category_id, now, diagram_id),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_diagram(diagram_id)


def delete_diagram(diagram_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute("DELETE FROM diagrams WHERE id = ?", (diagram_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def set_diagram_pinned(diagram_id: int, pinned: bool) -> bool:
    conn = _get_conn()
    cur = conn.execute("UPDATE diagrams SET pinned = ? WHERE id = ?", (int(pinned), diagram_id))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def list_pinned_diagram_summaries(universe_id: int | None = None) -> list[DiagramSummary]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute(
            "SELECT id, title, category_id, pinned, created_at, updated_at, universe_id FROM diagrams WHERE pinned = 1 AND universe_id = ? ORDER BY updated_at DESC",
            (universe_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, title, category_id, pinned, created_at, updated_at, universe_id FROM diagrams WHERE pinned = 1 ORDER BY updated_at DESC"
        ).fetchall()
    conn.close()
    return [_row_to_diagram_summary(r) for r in rows]


def diagram_to_dict(d: Diagram) -> dict:
    return asdict(d)


def diagram_summary_to_dict(d: DiagramSummary) -> dict:
    return asdict(d)


# ── Tables CRUD ──────────────────────────────────────────────────────────


def _row_to_table(row: sqlite3.Row) -> Table:
    return Table(
        id=row["id"], title=row["title"], columns=row["columns"],
        category_id=row["category_id"], pinned=bool(row["pinned"]),
        created_at=row["created_at"], updated_at=row["updated_at"],
        universe_id=row["universe_id"],
    )


def _row_to_table_row(row: sqlite3.Row) -> TableRow:
    return TableRow(
        id=row["id"], table_id=row["table_id"], data=row["data"],
        sort_order=row["sort_order"], created_at=row["created_at"],
    )


def list_tables(query: str = "", category_id: int | None = None, universe_id: int | None = None) -> list[Table]:
    conn = _get_conn()
    sql = "SELECT * FROM tables_"
    conditions = []
    params: list = []
    if universe_id is not None:
        conditions.append("universe_id = ?")
        params.append(universe_id)
    if category_id is not None:
        conditions.append("category_id = ?")
        params.append(category_id)
    if query:
        conditions.append("title LIKE ?")
        params.append(f"%{query}%")
    if conditions:
        sql += " WHERE " + " AND ".join(conditions)
    sql += " ORDER BY pinned DESC, updated_at DESC"
    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [_row_to_table(r) for r in rows]


def get_table(table_id: int) -> Table | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM tables_ WHERE id = ?", (table_id,)).fetchone()
    conn.close()
    return _row_to_table(row) if row else None


def create_table(title: str, columns: str = "[]", category_id: int | None = None, universe_id: int = 1) -> Table:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO tables_ (title, columns, category_id, universe_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        (title, columns, category_id, universe_id, now, now),
    )
    conn.commit()
    tid = cur.lastrowid
    conn.close()
    return Table(id=tid, title=title, columns=columns, category_id=category_id, pinned=False, created_at=now, updated_at=now, universe_id=universe_id)


def update_table(table_id: int, title: str, columns: str, category_id: int | None = None) -> Table | None:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "UPDATE tables_ SET title = ?, columns = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (title, columns, category_id, now, table_id),
    )
    conn.commit()
    if cur.rowcount == 0:
        conn.close()
        return None
    row = conn.execute("SELECT * FROM tables_ WHERE id = ?", (table_id,)).fetchone()
    conn.close()
    return _row_to_table(row)


def category_in_universe(category_id: int | None, universe_id: int) -> bool:
    """True if category_id is None, or the category exists in the given universe."""
    if category_id is None:
        return True
    conn = _get_conn()
    row = conn.execute(
        "SELECT 1 FROM categories WHERE id = ? AND universe_id = ?",
        (category_id, universe_id),
    ).fetchone()
    conn.close()
    return row is not None


def move_markdown_to_universe(markdown_id: int, universe_id: int, category_id: int | None = None) -> Markdown | None:
    """Move a markdown to another universe; optional category in the destination. Updates vector store and agent tasks."""
    if get_universe(universe_id) is None:
        return None
    md = get_markdown(markdown_id)
    if not md:
        return None
    if md.universe_id == universe_id:
        return md
    now = _now()
    conn = _get_conn()
    conn.execute(
        "UPDATE markdowns SET universe_id = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (universe_id, category_id, now, markdown_id),
    )
    conn.execute(
        "UPDATE agent_tasks SET universe_id = ?, updated_at = ? WHERE markdown_id = ?",
        (universe_id, now, markdown_id),
    )
    conn.commit()
    conn.close()
    md = get_markdown(markdown_id)
    if not md:
        return None
    from src.embedding_queue import schedule_reindex

    schedule_reindex("markdown", md.id)
    return md


def move_link_to_universe(link_id: int, universe_id: int, category_id: int | None = None) -> Link | None:
    if get_universe(universe_id) is None:
        return None
    link = get_link(link_id)
    if not link:
        return None
    if link.universe_id == universe_id:
        return link
    now = _now()
    conn = _get_conn()
    sort_order = _next_link_sort_order(conn, universe_id)
    cur = conn.execute(
        "UPDATE links SET universe_id = ?, category_id = ?, sort_order = ?, updated_at = ? WHERE id = ?",
        (universe_id, category_id, sort_order, now, link_id),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_link(link_id)


def move_diagram_to_universe(diagram_id: int, universe_id: int, category_id: int | None = None) -> Diagram | None:
    if get_universe(universe_id) is None:
        return None
    d = get_diagram(diagram_id)
    if not d:
        return None
    if d.universe_id == universe_id:
        return d
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "UPDATE diagrams SET universe_id = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (universe_id, category_id, now, diagram_id),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_diagram(diagram_id)


def move_table_to_universe(table_id: int, universe_id: int, category_id: int | None = None) -> Table | None:
    if get_universe(universe_id) is None:
        return None
    t = get_table(table_id)
    if not t:
        return None
    if t.universe_id == universe_id:
        return t
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "UPDATE tables_ SET universe_id = ?, category_id = ?, updated_at = ? WHERE id = ?",
        (universe_id, category_id, now, table_id),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_table(table_id)


def delete_table(table_id: int) -> bool:
    conn = _get_conn()
    conn.execute("DELETE FROM table_rows WHERE table_id = ?", (table_id,))
    cur = conn.execute("DELETE FROM tables_ WHERE id = ?", (table_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def set_table_pinned(table_id: int, pinned: bool) -> bool:
    conn = _get_conn()
    cur = conn.execute("UPDATE tables_ SET pinned = ? WHERE id = ?", (int(pinned), table_id))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def list_pinned_tables(universe_id: int | None = None) -> list[Table]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute("SELECT * FROM tables_ WHERE pinned = 1 AND universe_id = ? ORDER BY title", (universe_id,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM tables_ WHERE pinned = 1 ORDER BY title").fetchall()
    conn.close()
    return [_row_to_table(r) for r in rows]


def table_to_dict(t: Table) -> dict:
    return asdict(t)


# ── Table rows CRUD ──────────────────────────────────────────────────────


def list_table_rows(
    table_id: int,
    search: str = "",
    page: int = 1,
    page_size: int = 50,
    sort_by: str | None = None,
    sort_dir: str = "asc",
) -> tuple[list[TableRow], int]:
    """List rows. When sort_by matches a column name from the table schema, order by that
    JSON field via json_each (arbitrary keys, SQL-safe bound parameters)."""
    conn = _get_conn()
    base = "FROM table_rows WHERE table_id = ?"
    params: list = [table_id]
    if search:
        base += " AND data LIKE ?"
        params.append(f"%{search}%")
    total = conn.execute(f"SELECT COUNT(*) {base}", params).fetchone()[0]
    offset = (page - 1) * page_size

    t = get_table(table_id)
    order_sql = "sort_order, id"
    order_extra: list = []
    if sort_by and t:
        try:
            cols = json.loads(t.columns)
        except json.JSONDecodeError:
            cols = []
        col_meta = next((c for c in cols if isinstance(c, dict) and c.get("name") == sort_by), None)
        if col_meta:
            ctype = col_meta.get("type") or "string"
            direction = "DESC" if str(sort_dir).lower() == "desc" else "ASC"
            if ctype == "number":
                sub = (
                    "(SELECT COALESCE(CAST(value AS REAL), 0.0) FROM json_each(data) WHERE key = ? LIMIT 1)"
                )
            elif ctype == "boolean":
                sub = "(SELECT COALESCE(CAST(value AS INTEGER), 0) FROM json_each(data) WHERE key = ? LIMIT 1)"
            else:
                # string, datetime — ISO-8601 strings sort lexicographically
                sub = "(SELECT COALESCE(value, '') FROM json_each(data) WHERE key = ? LIMIT 1)"
            order_sql = f"{sub} {direction}, id ASC"
            order_extra = [sort_by]

    rows = conn.execute(
        f"SELECT * {base} ORDER BY {order_sql} LIMIT ? OFFSET ?",
        params + order_extra + [page_size, offset],
    ).fetchall()
    conn.close()
    return [_row_to_table_row(r) for r in rows], total


def list_all_table_rows(table_id: int) -> list[TableRow]:
    conn = _get_conn()
    rows = conn.execute(
        "SELECT * FROM table_rows WHERE table_id = ? ORDER BY sort_order, id",
        (table_id,),
    ).fetchall()
    conn.close()
    return [_row_to_table_row(r) for r in rows]


def get_table_row(row_id: int) -> TableRow | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM table_rows WHERE id = ?", (row_id,)).fetchone()
    conn.close()
    return _row_to_table_row(row) if row else None


def create_table_row(table_id: int, data: str = "{}", sort_order: int = 0) -> TableRow:
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO table_rows (table_id, data, sort_order, created_at) VALUES (?, ?, ?, ?)",
        (table_id, data, sort_order, now),
    )
    conn.commit()
    # Touch parent table updated_at
    conn.execute("UPDATE tables_ SET updated_at = ? WHERE id = ?", (now, table_id))
    conn.commit()
    rid = cur.lastrowid
    conn.close()
    return TableRow(id=rid, table_id=table_id, data=data, sort_order=sort_order, created_at=now)


def update_table_row(row_id: int, data: str, sort_order: int | None = None) -> TableRow | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM table_rows WHERE id = ?", (row_id,)).fetchone()
    if not row:
        conn.close()
        return None
    new_order = sort_order if sort_order is not None else row["sort_order"]
    conn.execute(
        "UPDATE table_rows SET data = ?, sort_order = ? WHERE id = ?",
        (data, new_order, row_id),
    )
    now = _now()
    conn.execute("UPDATE tables_ SET updated_at = ? WHERE id = ?", (now, row["table_id"]))
    conn.commit()
    updated = conn.execute("SELECT * FROM table_rows WHERE id = ?", (row_id,)).fetchone()
    conn.close()
    return _row_to_table_row(updated)


def delete_table_row(row_id: int) -> bool:
    conn = _get_conn()
    row = conn.execute("SELECT table_id FROM table_rows WHERE id = ?", (row_id,)).fetchone()
    if not row:
        conn.close()
        return False
    conn.execute("DELETE FROM table_rows WHERE id = ?", (row_id,))
    now = _now()
    conn.execute("UPDATE tables_ SET updated_at = ? WHERE id = ?", (now, row["table_id"]))
    conn.commit()
    conn.close()
    return True


def table_row_to_dict(r: TableRow) -> dict:
    return asdict(r)


# ── Agent Tasks (Slack delivery of markdown instructions) ─────────────────


@dataclass
class AgentTask:
    id: int | None
    title: str
    markdown_id: int
    channel: str
    slack_user_id: str
    slack_user_ids: list[str]
    universe_id: int
    schedule_mode: str  # manual | cron | once
    cron_expr: str | None
    run_at: str | None
    enabled: bool
    last_run_at: str | None
    created_at: str
    updated_at: str


def _row_to_agent_task(row: sqlite3.Row) -> AgentTask:
    keys = row.keys()
    # IDs are alphanumeric; comma separation keeps existing single-ID rows unchanged.
    targets = row["slack_user_id"].split(",") if "slack_user_id" in keys and row["slack_user_id"] else []
    return AgentTask(
        id=row["id"],
        title=row["title"],
        markdown_id=row["markdown_id"],
        channel=row["channel"],
        slack_user_id=targets[0] if targets else "",
        slack_user_ids=targets,
        universe_id=row["universe_id"],
        schedule_mode=row["schedule_mode"],
        cron_expr=row["cron_expr"],
        run_at=row["run_at"],
        enabled=bool(row["enabled"]),
        last_run_at=row["last_run_at"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _compute_next_run_preview(t: AgentTask) -> str | None:
    """ISO timestamp of next scheduled execution, or None if not applicable."""
    if not t.enabled:
        return None
    now_utc = datetime.now(timezone.utc)
    if t.schedule_mode == "manual":
        return None
    if t.schedule_mode == "once":
        if not t.run_at:
            return None
        try:
            dt = datetime.fromisoformat(t.run_at.replace("Z", "+00:00"))
            if dt > now_utc:
                return t.run_at
        except (ValueError, TypeError):
            return None
        return None
    if t.schedule_mode == "cron" and t.cron_expr and t.cron_expr.strip():
        try:
            from croniter import croniter

            from src.schedule_tz import now_in_schedule_tz

            if not croniter.is_valid(t.cron_expr.strip()):
                return None
            now_sched = now_in_schedule_tz()
            c = croniter(t.cron_expr.strip(), now_sched)
            nxt = c.get_next(datetime)
            if nxt.tzinfo is None:
                nxt = nxt.replace(tzinfo=now_sched.tzinfo)
            return nxt.isoformat()
        except Exception:
            return None
    return None


def agent_task_to_dict(t: AgentTask, markdown_title: str | None = None) -> dict:
    d = asdict(t)
    d["next_run_at"] = _compute_next_run_preview(t)
    d["markdown_title"] = markdown_title
    return d


def list_agent_tasks(universe_id: int | None = None) -> list[AgentTask]:
    conn = _get_conn()
    if universe_id is not None:
        rows = conn.execute(
            "SELECT * FROM agent_tasks WHERE universe_id = ? ORDER BY title COLLATE NOCASE",
            (universe_id,),
        ).fetchall()
    else:
        rows = conn.execute("SELECT * FROM agent_tasks ORDER BY title COLLATE NOCASE").fetchall()
    conn.close()
    return [_row_to_agent_task(r) for r in rows]


def get_agent_task(task_id: int) -> AgentTask | None:
    conn = _get_conn()
    row = conn.execute("SELECT * FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()
    conn.close()
    return _row_to_agent_task(row) if row else None


def create_agent_task(
    title: str,
    markdown_id: int,
    channel: str,
    universe_id: int,
    schedule_mode: str,
    slack_user_id: str = "",
    cron_expr: str | None = None,
    run_at: str | None = None,
    enabled: bool = True,
    slack_user_ids: list[str] | None = None,
) -> AgentTask:
    from src.slack_client import task_targets

    targets = task_targets(slack_user_id, slack_user_ids)
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        """
        INSERT INTO agent_tasks (
            title, markdown_id, channel, slack_user_id, universe_id, schedule_mode, cron_expr, run_at,
            enabled, last_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        """,
        (
            title.strip(),
            markdown_id,
            channel.strip(),
            ",".join(targets),
            universe_id,
            schedule_mode,
            (cron_expr or "").strip() or None,
            run_at,
            int(enabled),
            now,
            now,
        ),
    )
    conn.commit()
    tid = cur.lastrowid
    conn.close()
    return get_agent_task(tid)  # type: ignore[return-value]


def update_agent_task(
    task_id: int,
    title: str,
    markdown_id: int,
    channel: str,
    universe_id: int,
    schedule_mode: str,
    slack_user_id: str = "",
    cron_expr: str | None = None,
    run_at: str | None = None,
    enabled: bool = True,
    slack_user_ids: list[str] | None = None,
) -> AgentTask | None:
    from src.slack_client import task_targets

    targets = task_targets(slack_user_id, slack_user_ids)
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        """
        UPDATE agent_tasks SET
            title = ?, markdown_id = ?, channel = ?, slack_user_id = ?, universe_id = ?,
            schedule_mode = ?, cron_expr = ?, run_at = ?, enabled = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            title.strip(),
            markdown_id,
            channel.strip(),
            ",".join(targets),
            universe_id,
            schedule_mode,
            (cron_expr or "").strip() or None,
            run_at,
            int(enabled),
            now,
            task_id,
        ),
    )
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        return None
    return get_agent_task(task_id)


def delete_agent_task(task_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute("DELETE FROM agent_tasks WHERE id = ?", (task_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def mark_agent_task_run(task_id: int) -> None:
    """Record last run; if one-time schedule, clear it."""
    now = _now()
    conn = _get_conn()
    row = conn.execute("SELECT schedule_mode FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        conn.close()
        return
    conn.execute("DELETE FROM agent_dispatch WHERE task_id = ?", (task_id,))
    mode = row["schedule_mode"]
    if mode == "once":
        conn.execute(
            "UPDATE agent_tasks SET last_run_at = ?, schedule_mode = 'manual', run_at = NULL, updated_at = ? WHERE id = ?",
            (now, now, task_id),
        )
    else:
        conn.execute(
            "UPDATE agent_tasks SET last_run_at = ?, updated_at = ? WHERE id = ?",
            (now, now, task_id),
        )
    conn.commit()
    conn.close()
