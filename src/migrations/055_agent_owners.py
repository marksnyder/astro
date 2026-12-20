"""Agent owners: agent registry, per-owner skill namespaces, and owner-scoped sync conflicts.

Skills were previously unique by name globally. They are now unique by
(owner_agent_id, name). Existing skills move to a seeded `default` agent so
current behaviour is preserved.

SQLite cannot drop a column-level UNIQUE constraint with ALTER TABLE, so
`agent_skills` is rebuilt. Foreign keys are enabled on every connection, so
dropping `agent_skills` cascades into its children. Child rows are therefore
snapshotted into temp tables first and restored afterwards.
"""

import sqlite3
from datetime import datetime, timezone

DEFAULT_AGENT_SLUG = "default"


def up(conn: sqlite3.Connection) -> None:
    now = datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agents (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            slug        TEXT NOT NULL UNIQUE,
            name        TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            is_default  INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        INSERT INTO agents (slug, name, description, is_default, created_at, updated_at)
        SELECT ?, ?, ?, 1, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM agents WHERE is_default = 1)
        ON CONFLICT(slug) DO UPDATE SET is_default = 1
        """,
        (
            DEFAULT_AGENT_SLUG,
            "Default agent",
            "Owner for skills created without an agent",
            now,
            now,
        ),
    )
    default_id = int(
        conn.execute(
            "SELECT id FROM agents WHERE is_default = 1 ORDER BY id LIMIT 1"
        ).fetchone()[0]
    )

    cols = {row[1] for row in conn.execute("PRAGMA table_info(agent_skills)").fetchall()}
    if "owner_agent_id" in cols:
        return

    conn.execute("CREATE TEMP TABLE _owner_mig_files AS SELECT * FROM agent_skill_files")
    conn.execute(
        "CREATE TEMP TABLE _owner_mig_members AS SELECT * FROM agent_skill_collection_members"
    )
    conn.execute("CREATE TEMP TABLE _owner_mig_tasks AS SELECT * FROM agent_skill_tasks")
    conn.execute(
        "CREATE TEMP TABLE _owner_mig_conflicts AS SELECT * FROM agent_skill_sync_conflicts"
    )

    conn.execute(
        """
        CREATE TABLE agent_skills_new (
            id                     INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_agent_id         INTEGER NOT NULL REFERENCES agents(id),
            name                   TEXT NOT NULL,
            description            TEXT NOT NULL,
            license                TEXT,
            compatibility          TEXT,
            metadata_json          TEXT NOT NULL DEFAULT '{}',
            allowed_tools          TEXT,
            body                   TEXT NOT NULL DEFAULT '',
            extra_frontmatter_json TEXT NOT NULL DEFAULT '{}',
            raw_skill_md           TEXT,
            created_at             TEXT NOT NULL,
            updated_at             TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        INSERT INTO agent_skills_new (
            id, owner_agent_id, name, description, license, compatibility,
            metadata_json, allowed_tools, body, extra_frontmatter_json,
            raw_skill_md, created_at, updated_at
        )
        SELECT
            id, ?, name, description, license, compatibility,
            metadata_json, allowed_tools, body, extra_frontmatter_json,
            raw_skill_md, created_at, updated_at
        FROM agent_skills
        """,
        (default_id,),
    )

    # Dropping these cascades into children; the snapshots above restore them.
    conn.execute("DROP TABLE agent_skills")
    conn.execute("DROP TABLE agent_skill_sync_conflicts")
    conn.execute("ALTER TABLE agent_skills_new RENAME TO agent_skills")
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_skills_owner_name ON agent_skills(owner_agent_id, name)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_agent_skills_owner ON agent_skills(owner_agent_id)"
    )

    conn.execute(
        """
        CREATE TABLE agent_skill_sync_conflicts (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_id    INTEGER NOT NULL REFERENCES agent_skill_collections(id) ON DELETE CASCADE,
            agent_id         INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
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
            UNIQUE(collection_id, agent_id, local_path)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_skill_sync_conflicts_coll ON agent_skill_sync_conflicts(collection_id)"
    )

    # Restore children (cascade/SET NULL may have altered them during DROP).
    for table in (
        "agent_skill_files",
        "agent_skill_collection_members",
        "agent_skill_tasks",
    ):
        conn.execute(f"DELETE FROM {table}")
    conn.execute("INSERT INTO agent_skill_files SELECT * FROM _owner_mig_files")
    conn.execute(
        "INSERT INTO agent_skill_collection_members SELECT * FROM _owner_mig_members"
    )
    conn.execute("INSERT INTO agent_skill_tasks SELECT * FROM _owner_mig_tasks")
    conn.execute(
        """
        INSERT INTO agent_skill_sync_conflicts (
            id, collection_id, agent_id, skill_id, skill_name, local_path,
            astro_hash, local_hash, base_hash, local_skill_md, local_files_json,
            resolution, resolved_at, created_at, updated_at
        )
        SELECT
            id, collection_id, ?, skill_id, skill_name, local_path,
            astro_hash, local_hash, base_hash, local_skill_md, local_files_json,
            resolution, resolved_at, created_at, updated_at
        FROM _owner_mig_conflicts
        """,
        (default_id,),
    )

    for table in (
        "_owner_mig_files",
        "_owner_mig_members",
        "_owner_mig_tasks",
        "_owner_mig_conflicts",
    ):
        conn.execute(f"DROP TABLE {table}")
