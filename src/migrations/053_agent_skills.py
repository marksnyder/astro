"""Agent Skills registry (agentskills.io open format) and skill tasks."""

import sqlite3


def up(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_skills (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            name          TEXT NOT NULL UNIQUE,
            description   TEXT NOT NULL,
            license       TEXT,
            compatibility TEXT,
            metadata_json TEXT NOT NULL DEFAULT '{}',
            allowed_tools TEXT,
            body          TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_skills_name ON agent_skills(name)"
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_skill_files (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            skill_id   INTEGER NOT NULL REFERENCES agent_skills(id) ON DELETE CASCADE,
            path       TEXT NOT NULL,
            content    TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(skill_id, path)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_agent_skill_files_skill ON agent_skill_files(skill_id)"
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_skill_tasks (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            title            TEXT NOT NULL,
            description      TEXT NOT NULL DEFAULT '',
            status           TEXT NOT NULL DEFAULT 'todo',
            skill_id         INTEGER REFERENCES agent_skills(id) ON DELETE SET NULL,
            linked_task_type TEXT,
            linked_task_id   INTEGER,
            created_at       TEXT NOT NULL,
            updated_at       TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_agent_skill_tasks_skill ON agent_skill_tasks(skill_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_agent_skill_tasks_status ON agent_skill_tasks(status)"
    )
