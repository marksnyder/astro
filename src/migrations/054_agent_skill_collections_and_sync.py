"""Collections, preserved frontmatter/raw SKILL.md, and Hermes sync conflicts."""

import sqlite3
from datetime import datetime, timezone


def up(conn: sqlite3.Connection) -> None:
    cols = {
        row[1] for row in conn.execute("PRAGMA table_info(agent_skills)").fetchall()
    }
    if "extra_frontmatter_json" not in cols:
        conn.execute(
            "ALTER TABLE agent_skills ADD COLUMN extra_frontmatter_json TEXT NOT NULL DEFAULT '{}'"
        )
    if "raw_skill_md" not in cols:
        conn.execute("ALTER TABLE agent_skills ADD COLUMN raw_skill_md TEXT")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_skill_collections (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL DEFAULT '',
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        )
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_skill_collection_members (
            collection_id INTEGER NOT NULL REFERENCES agent_skill_collections(id) ON DELETE CASCADE,
            skill_id      INTEGER NOT NULL REFERENCES agent_skills(id) ON DELETE CASCADE,
            added_at      TEXT NOT NULL,
            PRIMARY KEY (collection_id, skill_id)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_skill_coll_members_skill ON agent_skill_collection_members(skill_id)"
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_skill_sync_conflicts (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_id    INTEGER NOT NULL REFERENCES agent_skill_collections(id) ON DELETE CASCADE,
            skill_id         INTEGER REFERENCES agent_skills(id) ON DELETE CASCADE,
            skill_name       TEXT NOT NULL,
            local_path       TEXT NOT NULL,
            astro_hash       TEXT NOT NULL,
            local_hash       TEXT NOT NULL,
            base_hash        TEXT,
            local_skill_md   TEXT NOT NULL,
            local_files_json TEXT NOT NULL DEFAULT '[]',
            resolution       TEXT,
            resolved_at      TEXT,
            created_at       TEXT NOT NULL,
            updated_at       TEXT NOT NULL,
            UNIQUE(collection_id, local_path)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_skill_sync_conflicts_coll ON agent_skill_sync_conflicts(collection_id)"
    )

    # Ensure a default collection exists for immediate use.
    existing = conn.execute("SELECT COUNT(*) FROM agent_skill_collections").fetchone()[0]
    if existing == 0:
        now = datetime.now(timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO agent_skill_collections (name, description, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            ("Default", "Default Agent Skills collection", now, now),
        )
