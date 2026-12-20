"""Agent Skills registry (agentskills.io open format), collections, sync conflicts, and skill tasks."""

from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import zipfile
from dataclasses import asdict, dataclass, field
from pathlib import PurePosixPath
from typing import Any

import yaml

from src.markdowns import _get_conn, _now, get_agent_task
from src.python_tasks import get_python_task

MAX_NAME_LEN = 64
MAX_DESCRIPTION_LEN = 1024
MAX_COMPATIBILITY_LEN = 500
VALID_TASK_STATUSES = ("todo", "in_progress", "done")
VALID_LINKED_TASK_TYPES = ("agent_task", "python_task")
VALID_CONFLICT_RESOLUTIONS = ("keep_astro", "keep_local")
DEFAULT_AGENT_SLUG = "default"
# Column list for skill queries that also resolve the owning agent's slug.
_SKILL_SELECT = (
    "SELECT s.*, a.slug AS owner_agent "
    "FROM agent_skills s JOIN agents a ON a.id = s.owner_agent_id"
)
KNOWN_FRONTMATTER_KEYS = frozenset(
    {
        "name",
        "description",
        "license",
        "compatibility",
        "metadata",
        "allowed-tools",
        "allowed_tools",
    }
)


class AmbiguousSkillError(ValueError):
    """Raised when a skill name matches several owners and no agent scope was given."""


class PackageHashConflictError(Exception):
    """Raised when an expected_hash optimistic lock does not match current package hash."""

    def __init__(self, expected_hash: str, current_hash: str):
        self.expected_hash = expected_hash
        self.current_hash = current_hash
        super().__init__(
            f"Package hash mismatch: expected {expected_hash}, current is {current_hash}"
        )


# ── Spec Validation, Parsing, Rendering & Hashing ──────────────────────────


def validate_skill_name(name: str) -> str:
    """Validate skill name per https://agentskills.io/specification."""
    if not isinstance(name, str):
        raise ValueError("Skill name must be a string")  # noqa: TRY004
    clean = name.strip()
    if not clean:
        raise ValueError("Skill name is required")
    if len(clean) > MAX_NAME_LEN:
        raise ValueError(f"Skill name must be at most {MAX_NAME_LEN} characters")
    if clean.startswith("-") or clean.endswith("-"):
        raise ValueError("Skill name must not start or end with a hyphen")
    if "--" in clean:
        raise ValueError("Skill name must not contain consecutive hyphens (--)")
    for ch in clean:
        if ch == "-":
            continue
        if not ch.isalnum() or ch != ch.lower() or ch.isupper():
            raise ValueError(
                "Skill name may only contain lowercase alphanumeric characters and hyphens"
            )
    return clean


def validate_metadata(metadata: dict[str, Any] | None) -> dict[str, str]:
    """Validate optional frontmatter metadata map (string keys -> string values)."""
    if metadata is None:
        return {}
    if not isinstance(metadata, dict):
        raise ValueError("metadata must be a key-value mapping")  # noqa: TRY004
    out: dict[str, str] = {}
    for k, v in metadata.items():
        if not isinstance(k, str) or not k.strip():
            raise ValueError("metadata keys must be non-empty strings")
        out[k.strip()] = "" if v is None else str(v)
    return out


def _sanitize_extra_frontmatter(extra: dict[str, Any] | None) -> dict[str, Any]:
    if not extra or not isinstance(extra, dict):
        return {}
    return {
        str(k): v
        for k, v in extra.items()
        if str(k) not in KNOWN_FRONTMATTER_KEYS
    }


def validate_skill_fields(
    *,
    name: str,
    description: str,
    license: str | None = None,
    compatibility: str | None = None,
    metadata: dict[str, Any] | None = None,
    allowed_tools: str | None = None,
    body: str = "",
    extra_frontmatter: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate and normalize all Agent Skill fields per agentskills.io spec."""
    clean_name = validate_skill_name(name)
    if not isinstance(description, str) or not description.strip():
        raise ValueError("Skill description is required")
    clean_desc = description.strip()
    if len(clean_desc) > MAX_DESCRIPTION_LEN:
        raise ValueError(
            f"Skill description must be at most {MAX_DESCRIPTION_LEN} characters"
        )

    clean_license = (license or "").strip() or None
    clean_compat = (compatibility or "").strip() or None
    if clean_compat and len(clean_compat) > MAX_COMPATIBILITY_LEN:
        raise ValueError(
            f"Skill compatibility must be at most {MAX_COMPATIBILITY_LEN} characters"
        )

    clean_meta = validate_metadata(metadata)
    clean_allowed = (allowed_tools or "").strip() or None
    clean_body = body if isinstance(body, str) else str(body or "")
    clean_extra = _sanitize_extra_frontmatter(extra_frontmatter)

    return {
        "name": clean_name,
        "description": clean_desc,
        "license": clean_license,
        "compatibility": clean_compat,
        "metadata": clean_meta,
        "allowed_tools": clean_allowed,
        "body": clean_body,
        "extra_frontmatter": clean_extra,
    }


def validate_skill_file_path(path: str) -> str:
    """Validate a relative file path inside a skill directory (e.g. scripts/run.py)."""
    if not isinstance(path, str) or not path.strip():
        raise ValueError("File path is required")
    norm = path.strip().replace("\\", "/")
    while norm.startswith("./"):
        norm = norm[2:]
    if not norm or norm.startswith("/") or norm.endswith("/"):
        raise ValueError("File path must be a relative file path")
    parts = norm.split("/")
    for seg in parts:
        if not seg or seg in (".", ".."):
            raise ValueError(f"Invalid path segment in '{path}'")
        if any(ord(c) < 32 for c in seg):
            raise ValueError("File path contains invalid control characters")
    joined = "/".join(parts)
    if joined.lower() == "skill.md":
        raise ValueError("SKILL.md is managed by the skill itself, not as an extra file")
    return joined


def parse_skill_md(raw: str) -> dict[str, Any]:
    """Parse a SKILL.md document (YAML frontmatter + Markdown body) and validate it.

    Unknown frontmatter keys are preserved in `extra_frontmatter`.
    """
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("SKILL.md content is required")

    text = raw.replace("\r\n", "\n").replace("\r", "\n").removeprefix("\ufeff")

    lines = text.split("\n")
    if not lines or lines[0].strip() != "---":
        raise ValueError("SKILL.md must begin with YAML frontmatter delimited by '---'")

    end_idx = None
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            end_idx = i
            break
    if end_idx is None:
        raise ValueError("SKILL.md YAML frontmatter is missing closing '---'")

    fm_raw = "\n".join(lines[1:end_idx])
    body = "\n".join(lines[end_idx + 1 :]).removeprefix("\n")

    try:
        fm = yaml.safe_load(fm_raw)
    except yaml.YAMLError as e:
        raise ValueError(f"Invalid YAML frontmatter: {e}") from e

    if not isinstance(fm, dict):
        raise ValueError("SKILL.md YAML frontmatter must be a mapping")  # noqa: TRY004

    allowed_tools = fm.get("allowed-tools")
    if allowed_tools is None and "allowed_tools" in fm:
        allowed_tools = fm.get("allowed_tools")
    if isinstance(allowed_tools, list):
        allowed_tools = " ".join(str(x).strip() for x in allowed_tools if str(x).strip())

    extra = {k: v for k, v in fm.items() if k not in KNOWN_FRONTMATTER_KEYS}

    return validate_skill_fields(
        name=str(fm.get("name") or ""),
        description=str(fm.get("description") or ""),
        license=str(fm["license"]) if fm.get("license") is not None else None,
        compatibility=str(fm["compatibility"]) if fm.get("compatibility") is not None else None,
        metadata=fm.get("metadata"),
        allowed_tools=str(allowed_tools) if allowed_tools is not None else None,
        body=body,
        extra_frontmatter=extra,
    )


def render_skill_md(
    *,
    name: str,
    description: str,
    license: str | None = None,
    compatibility: str | None = None,
    metadata: dict[str, str] | None = None,
    allowed_tools: str | None = None,
    body: str = "",
    extra_frontmatter: dict[str, Any] | None = None,
) -> str:
    """Render an Agent Skill into spec-compliant SKILL.md format, preserving extra frontmatter."""
    fm: dict[str, Any] = {
        "name": name,
        "description": description,
    }
    if license:
        fm["license"] = license
    if compatibility:
        fm["compatibility"] = compatibility
    if metadata:
        fm["metadata"] = {str(k): str(v) for k, v in metadata.items()}
    if allowed_tools:
        fm["allowed-tools"] = allowed_tools
    if extra_frontmatter:
        for k, v in extra_frontmatter.items():
            if k not in fm and k not in KNOWN_FRONTMATTER_KEYS:
                fm[k] = v

    fm_yaml = yaml.safe_dump(
        fm,
        sort_keys=False,
        allow_unicode=True,
        default_flow_style=False,
        width=1000,
    ).strip()

    clean_body = (body or "").lstrip("\n")
    if clean_body:
        return f"---\n{fm_yaml}\n---\n\n{clean_body}"
    return f"---\n{fm_yaml}\n---\n"


def compute_package_hash(
    skill_md: str,
    files: list[Any] | None = None,
) -> str:
    """Compute deterministic SHA-256 hash over SKILL.md and all relative supporting files.

    Matches the exact hashing algorithm used by `astro_skills_sync.py`.
    """
    entries: list[tuple[str, bytes]] = [("SKILL.md", (skill_md or "").encode("utf-8"))]
    for item in files or []:
        if isinstance(item, AgentSkillFile):
            rel, content = item.path, item.content or ""
        elif isinstance(item, dict):
            rel, content = str(item.get("path", "")), str(item.get("content", ""))
        else:
            rel, content = str(item[0]), str(item[1])
        entries.append((rel, content.encode("utf-8")))
    entries.sort(key=lambda pair: pair[0])

    h = hashlib.sha256()
    for rel_path, raw_bytes in entries:
        h.update(f"{rel_path}\0{len(raw_bytes)}\0".encode())
        h.update(raw_bytes)
        h.update(b"\n")
    return h.hexdigest()


# ── Dataclasses ────────────────────────────────────────────────────────────


@dataclass
class AgentSkill:
    id: int | None
    name: str
    description: str
    license: str | None
    compatibility: str | None
    metadata: dict[str, str]
    allowed_tools: str | None
    body: str
    created_at: str
    updated_at: str
    extra_frontmatter: dict[str, Any] = field(default_factory=dict)
    raw_skill_md: str | None = None
    owner_agent_id: int | None = None
    owner_agent: str | None = None


@dataclass
class AgentSkillFile:
    id: int | None
    skill_id: int
    path: str
    content: str
    created_at: str
    updated_at: str


@dataclass
class AgentSkillTask:
    id: int | None
    title: str
    description: str
    status: str
    skill_id: int | None
    linked_task_type: str | None
    linked_task_id: int | None
    created_at: str
    updated_at: str


def effective_skill_md(s: AgentSkill) -> str:
    """Return preserved raw SKILL.md if present, else render from structured fields."""
    if s.raw_skill_md is not None:
        return s.raw_skill_md
    return render_skill_md(
        name=s.name,
        description=s.description,
        license=s.license,
        compatibility=s.compatibility,
        metadata=s.metadata,
        allowed_tools=s.allowed_tools,
        body=s.body,
        extra_frontmatter=s.extra_frontmatter,
    )


def _row_to_skill(row: sqlite3.Row) -> AgentSkill:
    keys = row.keys()
    try:
        meta = json.loads(row["metadata_json"] or "{}")
        if not isinstance(meta, dict):
            meta = {}
    except (json.JSONDecodeError, TypeError):
        meta = {}
    extra: dict[str, Any] = {}
    if "extra_frontmatter_json" in keys:
        try:
            loaded = json.loads(row["extra_frontmatter_json"] or "{}")
            if isinstance(loaded, dict):
                extra = loaded
        except (json.JSONDecodeError, TypeError):
            extra = {}
    raw_md = row["raw_skill_md"] if "raw_skill_md" in keys else None
    owner_id = row["owner_agent_id"] if "owner_agent_id" in keys else None
    owner_slug = row["owner_agent"] if "owner_agent" in keys else None
    return AgentSkill(
        id=row["id"],
        name=row["name"],
        description=row["description"],
        license=row["license"],
        compatibility=row["compatibility"],
        metadata={str(k): str(v) for k, v in meta.items()},
        allowed_tools=row["allowed_tools"],
        body=row["body"] or "",
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        extra_frontmatter=extra,
        raw_skill_md=raw_md,
        owner_agent_id=int(owner_id) if owner_id is not None else None,
        owner_agent=owner_slug,
    )


def _row_to_skill_file(row: sqlite3.Row) -> AgentSkillFile:
    return AgentSkillFile(
        id=row["id"],
        skill_id=row["skill_id"],
        path=row["path"],
        content=row["content"] or "",
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _row_to_skill_task(row: sqlite3.Row) -> AgentSkillTask:
    return AgentSkillTask(
        id=row["id"],
        title=row["title"],
        description=row["description"] or "",
        status=row["status"],
        skill_id=row["skill_id"],
        linked_task_type=row["linked_task_type"],
        linked_task_id=row["linked_task_id"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def skill_summary_to_dict(
    s: AgentSkill,
    file_paths: list[str] | None = None,
    task_count: int = 0,
    package_hash: str | None = None,
    collection_ids: list[int] | None = None,
) -> dict[str, Any]:
    """Progressive-disclosure summary for registry listing."""
    d: dict[str, Any] = {
        "id": s.id,
        "name": s.name,
        "description": s.description,
        "license": s.license,
        "compatibility": s.compatibility,
        "metadata": s.metadata,
        "allowed_tools": s.allowed_tools,
        "owner_agent_id": s.owner_agent_id,
        "owner_agent": s.owner_agent,
        "file_paths": file_paths if file_paths is not None else [],
        "file_count": len(file_paths) if file_paths is not None else 0,
        "task_count": task_count,
        "collection_ids": collection_ids if collection_ids is not None else [],
        "created_at": s.created_at,
        "updated_at": s.updated_at,
    }
    if package_hash is not None:
        d["package_hash"] = package_hash
    return d


def skill_to_dict(
    s: AgentSkill,
    files: list[AgentSkillFile] | None = None,
    tasks: list[dict[str, Any]] | None = None,
    collection_ids: list[int] | None = None,
) -> dict[str, Any]:
    """Full skill payload including effective SKILL.md, package_hash, files, and assigned tasks."""
    skill_md = effective_skill_md(s)
    d = asdict(s)
    d.pop("raw_skill_md", None)
    d["skill_md"] = skill_md
    if files is not None:
        d["files"] = [asdict(f) for f in files]
        d["file_paths"] = [f.path for f in files]
        d["file_count"] = len(files)
        d["package_hash"] = compute_package_hash(skill_md, files)
    if tasks is not None:
        d["tasks"] = tasks
        d["task_count"] = len(tasks)
    if collection_ids is not None:
        d["collection_ids"] = collection_ids
    return d


def skill_file_to_dict(f: AgentSkillFile) -> dict[str, Any]:
    return asdict(f)


def _resolve_linked_task_title(
    linked_task_type: str | None, linked_task_id: int | None
) -> str | None:
    if not linked_task_type or linked_task_id is None:
        return None
    if linked_task_type == "agent_task":
        t = get_agent_task(linked_task_id)
        return t.title if t else None
    if linked_task_type == "python_task":
        t = get_python_task(linked_task_id)
        return t.title if t else None
    return None


def skill_task_to_dict(
    t: AgentSkillTask,
    skill_name: str | None = None,
    linked_task_title: str | None = None,
) -> dict[str, Any]:
    d = asdict(t)
    d["skill_name"] = skill_name
    d["linked_task_title"] = linked_task_title
    return d


# ── Agent Registry & Ownership ─────────────────────────────────────────────


def validate_agent_slug(slug: str) -> str:
    """Agent slugs follow the skill-name rules; digit-only slugs are reserved for IDs."""
    if not isinstance(slug, str) or not slug.strip():
        raise ValueError("Agent slug is required")
    clean = validate_skill_name(slug)
    if clean.isdigit():
        raise ValueError("Agent slug must not be numeric")
    return clean


def _agent_to_dict(row: sqlite3.Row, skill_count: int = 0) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "slug": row["slug"],
        "name": row["name"],
        "description": row["description"] or "",
        "is_default": bool(row["is_default"]),
        "skill_count": skill_count,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _find_agent_id(agent_ref: int | str | None) -> int | None:
    """Return the agent ID for a numeric ID or slug. Blank refs mean the default agent."""
    text = "" if agent_ref is None else str(agent_ref).strip()
    conn = _get_conn()
    try:
        if not text:
            row = conn.execute(
                "SELECT id FROM agents WHERE is_default = 1 ORDER BY id LIMIT 1"
            ).fetchone()
        elif text.isdigit():
            row = conn.execute("SELECT id FROM agents WHERE id = ?", (int(text),)).fetchone()
        else:
            slug = validate_agent_slug(text)
            row = conn.execute("SELECT id FROM agents WHERE slug = ?", (slug,)).fetchone()
    finally:
        conn.close()
    return int(row["id"]) if row else None


def resolve_agent_id(agent_ref: int | str | None = None, *, create: bool = False) -> int:
    """Resolve an agent reference to its ID. With create=True, unknown slugs are registered.

    Agent identity is self-declared (not authenticated), so auto-registration on
    write keeps agents from needing a separate setup step.
    """
    agent_id = _find_agent_id(agent_ref)
    if agent_id is not None:
        return agent_id
    text = "" if agent_ref is None else str(agent_ref).strip()
    if not text:
        raise ValueError("Default agent is missing")
    if not create or text.isdigit():
        raise ValueError(f"Agent '{text}' not found")
    created = create_agent(text)
    return int(created["id"])


def list_agents() -> list[dict[str, Any]]:
    conn = _get_conn()
    rows = conn.execute(
        """
        SELECT a.*, COUNT(s.id) AS skill_count
        FROM agents a
        LEFT JOIN agent_skills s ON s.owner_agent_id = a.id
        GROUP BY a.id
        ORDER BY a.is_default DESC, a.slug COLLATE NOCASE
        """
    ).fetchall()
    conn.close()
    return [_agent_to_dict(r, int(r["skill_count"])) for r in rows]


def get_agent(agent_ref: int | str | None) -> dict[str, Any] | None:
    agent_id = _find_agent_id(agent_ref)
    if agent_id is None:
        return None
    conn = _get_conn()
    row = conn.execute(
        """
        SELECT a.*, (SELECT COUNT(*) FROM agent_skills s WHERE s.owner_agent_id = a.id) AS skill_count
        FROM agents a WHERE a.id = ?
        """,
        (agent_id,),
    ).fetchone()
    conn.close()
    return _agent_to_dict(row, int(row["skill_count"])) if row else None


def create_agent(slug: str, name: str = "", description: str = "") -> dict[str, Any]:
    clean_slug = validate_agent_slug(slug)
    clean_name = (name or "").strip() or clean_slug
    now = _now()
    conn = _get_conn()
    try:
        cur = conn.execute(
            """
            INSERT INTO agents (slug, name, description, is_default, created_at, updated_at)
            VALUES (?, ?, ?, 0, ?, ?)
            """,
            (clean_slug, clean_name, (description or "").strip(), now, now),
        )
        conn.commit()
        agent_id = int(cur.lastrowid or 0)
    except sqlite3.IntegrityError as e:
        raise ValueError(f"Agent '{clean_slug}' already exists") from e
    finally:
        conn.close()
    created = get_agent(agent_id)
    return created  # type: ignore[return-value]


def update_agent(
    agent_ref: int | str, *, name: str | None = None, description: str | None = None
) -> dict[str, Any] | None:
    existing = get_agent(agent_ref)
    if not existing:
        return None
    new_name = existing["name"] if name is None else ((name or "").strip() or existing["slug"])
    new_desc = existing["description"] if description is None else (description or "").strip()
    conn = _get_conn()
    conn.execute(
        "UPDATE agents SET name = ?, description = ?, updated_at = ? WHERE id = ?",
        (new_name, new_desc, _now(), existing["id"]),
    )
    conn.commit()
    conn.close()
    return get_agent(existing["id"])


def delete_agent(agent_ref: int | str) -> bool:
    existing = get_agent(agent_ref)
    if not existing:
        return False
    if existing["is_default"]:
        raise ValueError("The default agent cannot be deleted")
    if existing["skill_count"]:
        raise ValueError(
            f"Agent '{existing['slug']}' still owns {existing['skill_count']} skill(s); "
            "delete or reassign them first"
        )
    conn = _get_conn()
    cur = conn.execute("DELETE FROM agents WHERE id = ?", (existing["id"],))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ── Skill CRUD ─────────────────────────────────────────────────────────────


def _load_files_map(conn: sqlite3.Connection) -> dict[int, list[AgentSkillFile]]:
    rows = conn.execute(
        "SELECT * FROM agent_skill_files ORDER BY path COLLATE NOCASE"
    ).fetchall()
    by_skill: dict[int, list[AgentSkillFile]] = {}
    for r in rows:
        f = _row_to_skill_file(r)
        by_skill.setdefault(f.skill_id, []).append(f)
    return by_skill


def _load_collections_map(conn: sqlite3.Connection) -> dict[int, list[int]]:
    rows = conn.execute(
        "SELECT skill_id, collection_id FROM agent_skill_collection_members ORDER BY collection_id"
    ).fetchall()
    by_skill: dict[int, list[int]] = {}
    for r in rows:
        by_skill.setdefault(int(r["skill_id"]), []).append(int(r["collection_id"]))
    return by_skill


def list_skills(
    query: str = "",
    collection_id: int | None = None,
    agent: int | str | None = None,
) -> list[dict[str, Any]]:
    """List skills in progressive-disclosure summary format with file paths, hashes, and task counts.

    `agent` limits results to one owner. Unknown agents yield an empty list.
    """
    conn = _get_conn()
    q = (query or "").strip()
    clauses: list[str] = []
    params: list[Any] = []
    join = ""
    if agent is not None and str(agent).strip():
        owner_id = _find_agent_id(agent)
        if owner_id is None:
            conn.close()
            return []
        clauses.append("s.owner_agent_id = ?")
        params.append(owner_id)
    if collection_id is not None:
        join = "JOIN agent_skill_collection_members m ON m.skill_id = s.id"
        clauses.append("m.collection_id = ?")
        params.append(collection_id)
    if q:
        like = f"%{q}%"
        clauses.append(
            "(s.name LIKE ? COLLATE NOCASE OR s.description LIKE ? COLLATE NOCASE OR s.body LIKE ? COLLATE NOCASE)"
        )
        params.extend([like, like, like])

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"{_SKILL_SELECT} {join} {where} ORDER BY s.name COLLATE NOCASE",
        params,
    ).fetchall()

    files_by_skill = _load_files_map(conn)
    colls_by_skill = _load_collections_map(conn)

    task_rows = conn.execute(
        "SELECT skill_id, COUNT(*) AS cnt FROM agent_skill_tasks WHERE skill_id IS NOT NULL GROUP BY skill_id"
    ).fetchall()
    tasks_by_skill = {int(tr["skill_id"]): int(tr["cnt"]) for tr in task_rows}

    conn.close()
    out: list[dict[str, Any]] = []
    for r in rows:
        s = _row_to_skill(r)
        sid = s.id or 0
        sfiles = files_by_skill.get(sid, [])
        pkg_hash = compute_package_hash(effective_skill_md(s), sfiles)
        out.append(
            skill_summary_to_dict(
                s,
                file_paths=[f.path for f in sfiles],
                task_count=tasks_by_skill.get(sid, 0),
                package_hash=pkg_hash,
                collection_ids=colls_by_skill.get(sid, []),
            )
        )
    return out


def get_skill(skill_id: int) -> AgentSkill | None:
    conn = _get_conn()
    row = conn.execute(f"{_SKILL_SELECT} WHERE s.id = ?", (skill_id,)).fetchone()
    conn.close()
    return _row_to_skill(row) if row else None


def _get_skill_by_owner_name(owner_id: int, name: str) -> AgentSkill | None:
    conn = _get_conn()
    row = conn.execute(
        f"{_SKILL_SELECT} WHERE s.owner_agent_id = ? AND s.name = ?",
        (owner_id, name.strip()),
    ).fetchone()
    conn.close()
    return _row_to_skill(row) if row else None


def get_skill_by_name(name: str, agent: int | str | None = None) -> AgentSkill | None:
    """Look up a skill by name, scoped to `agent` when given.

    Without an agent scope, a name owned by several agents raises
    AmbiguousSkillError so the caller must say which agent is meant.
    """
    if agent is not None and str(agent).strip():
        owner_id = _find_agent_id(agent)
        if owner_id is None:
            return None
        return _get_skill_by_owner_name(owner_id, name)

    conn = _get_conn()
    rows = conn.execute(
        f"{_SKILL_SELECT} WHERE s.name = ? ORDER BY s.id", (name.strip(),)
    ).fetchall()
    conn.close()
    if not rows:
        return None
    if len(rows) > 1:
        owners = ", ".join(sorted(str(r["owner_agent"]) for r in rows))
        raise AmbiguousSkillError(
            f"Skill '{name.strip()}' exists under several agents ({owners}); specify the agent"
        )
    return _row_to_skill(rows[0])


def resolve_skill(skill_ref: int | str, agent: int | str | None = None) -> AgentSkill | None:
    """Resolve a skill by numeric ID or by name (scoped to `agent` when given)."""
    if isinstance(skill_ref, int):
        return get_skill(skill_ref)
    ref = str(skill_ref).strip()
    if not ref:
        return None
    if ref.isdigit():
        by_id = get_skill(int(ref))
        if by_id:
            return by_id
    return get_skill_by_name(ref, agent=agent)


def list_skill_collection_ids(skill_id: int) -> list[int]:
    conn = _get_conn()
    rows = conn.execute(
        "SELECT collection_id FROM agent_skill_collection_members WHERE skill_id = ? ORDER BY collection_id",
        (skill_id,),
    ).fetchall()
    conn.close()
    return [int(r["collection_id"]) for r in rows]


def get_skill_full(skill_ref: int | str, agent: int | str | None = None) -> dict[str, Any] | None:
    """Return full skill dict including effective SKILL.md, package_hash, files, collections, and assigned tasks."""
    s = resolve_skill(skill_ref, agent=agent)
    if not s or s.id is None:
        return None
    files = list_skill_files(s.id)
    tasks = list_skill_tasks(skill_id=s.id)
    coll_ids = list_skill_collection_ids(s.id)
    return skill_to_dict(s, files=files, tasks=tasks, collection_ids=coll_ids)


def _validate_files_list(files: list[dict[str, str]] | None) -> list[tuple[str, str]]:
    validated: list[tuple[str, str]] = []
    if not files:
        return validated
    seen_paths: set[str] = set()
    for f in files:
        fpath = validate_skill_file_path(f.get("path", ""))
        if fpath in seen_paths:
            raise ValueError(f"Duplicate file path '{fpath}'")
        seen_paths.add(fpath)
        validated.append((fpath, str(f.get("content", ""))))
    return validated


def create_skill(
    *,
    name: str,
    description: str,
    license: str | None = None,
    compatibility: str | None = None,
    metadata: dict[str, Any] | None = None,
    allowed_tools: str | None = None,
    body: str = "",
    files: list[dict[str, str]] | None = None,
    extra_frontmatter: dict[str, Any] | None = None,
    raw_skill_md: str | None = None,
    collection_id: int | None = None,
    agent: int | str | None = None,
) -> AgentSkill:
    fields = validate_skill_fields(
        name=name,
        description=description,
        license=license,
        compatibility=compatibility,
        metadata=metadata,
        allowed_tools=allowed_tools,
        body=body,
        extra_frontmatter=extra_frontmatter,
    )
    validated_files = _validate_files_list(files)
    owner_id = resolve_agent_id(agent, create=True)

    now = _now()
    conn = _get_conn()
    if collection_id is not None:
        crow = conn.execute(
            "SELECT id FROM agent_skill_collections WHERE id = ?", (collection_id,)
        ).fetchone()
        if not crow:
            conn.close()
            raise ValueError(f"Collection {collection_id} not found")

    try:
        cur = conn.execute(
            """
            INSERT INTO agent_skills (
                owner_agent_id, name, description, license, compatibility, metadata_json,
                allowed_tools, body, extra_frontmatter_json, raw_skill_md,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                owner_id,
                fields["name"],
                fields["description"],
                fields["license"],
                fields["compatibility"],
                json.dumps(fields["metadata"]),
                fields["allowed_tools"],
                fields["body"],
                json.dumps(fields["extra_frontmatter"]),
                raw_skill_md,
                now,
                now,
            ),
        )
        skill_id = cur.lastrowid
        for fpath, fcontent in validated_files:
            conn.execute(
                """
                INSERT INTO agent_skill_files (skill_id, path, content, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (skill_id, fpath, fcontent, now, now),
            )
        if collection_id is not None:
            conn.execute(
                """
                INSERT OR IGNORE INTO agent_skill_collection_members (collection_id, skill_id, added_at)
                VALUES (?, ?, ?)
                """,
                (collection_id, skill_id, now),
            )
        conn.commit()
    except sqlite3.IntegrityError as e:
        conn.close()
        raise ValueError(
            f"A skill named '{fields['name']}' already exists for this agent"
        ) from e

    conn.close()
    created = get_skill(int(skill_id or 0))
    return created  # type: ignore[return-value]


def update_skill(
    skill_ref: int | str,
    *,
    name: str | None = None,
    description: str | None = None,
    license: str | None = ...,
    compatibility: str | None = ...,
    metadata: dict[str, Any] | None = ...,
    allowed_tools: str | None = ...,
    body: str | None = None,
    extra_frontmatter: dict[str, Any] | None = ...,
    raw_skill_md: str | None = ...,
    files: list[dict[str, str]] | None = ...,
    expected_hash: str | None = None,
    agent: int | str | None = None,
) -> AgentSkill | None:
    existing = resolve_skill(skill_ref, agent=agent)
    if not existing or existing.id is None:
        return None

    if expected_hash is not None:
        existing_files = list_skill_files(existing.id)
        current_hash = compute_package_hash(effective_skill_md(existing), existing_files)
        if current_hash != expected_hash:
            raise PackageHashConflictError(expected_hash, current_hash)

    fields = validate_skill_fields(
        name=existing.name if name is None else name,
        description=existing.description if description is None else description,
        license=existing.license if license is ... else license,
        compatibility=existing.compatibility if compatibility is ... else compatibility,
        metadata=existing.metadata if metadata is ... else metadata,
        allowed_tools=existing.allowed_tools if allowed_tools is ... else allowed_tools,
        body=existing.body if body is None else body,
        extra_frontmatter=(
            existing.extra_frontmatter if extra_frontmatter is ... else extra_frontmatter
        ),
    )

    # If raw_skill_md was explicitly provided, store it verbatim; if structured fields were edited,
    # clear raw_skill_md so effective_skill_md renders cleanly (preserving extra_frontmatter).
    new_raw_md = None if raw_skill_md is ... else raw_skill_md
    validated_files = None if files is ... else _validate_files_list(files)

    now = _now()
    conn = _get_conn()
    try:
        conn.execute(
            """
            UPDATE agent_skills
            SET name = ?, description = ?, license = ?, compatibility = ?,
                metadata_json = ?, allowed_tools = ?, body = ?,
                extra_frontmatter_json = ?, raw_skill_md = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                fields["name"],
                fields["description"],
                fields["license"],
                fields["compatibility"],
                json.dumps(fields["metadata"]),
                fields["allowed_tools"],
                fields["body"],
                json.dumps(fields["extra_frontmatter"]),
                new_raw_md,
                now,
                existing.id,
            ),
        )
        if validated_files is not None:
            conn.execute(
                "DELETE FROM agent_skill_files WHERE skill_id = ?", (existing.id,)
            )
            for fpath, fcontent in validated_files:
                conn.execute(
                    """
                    INSERT INTO agent_skill_files (skill_id, path, content, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (existing.id, fpath, fcontent, now, now),
                )
        conn.commit()
    except sqlite3.IntegrityError as e:
        conn.close()
        raise ValueError(
            f"A skill named '{fields['name']}' already exists for this agent"
        ) from e

    conn.close()
    return get_skill(existing.id)


def upsert_skill_from_md(
    raw_skill_md: str,
    *,
    overwrite: bool = True,
    files: list[dict[str, str]] | None = None,
    collection_id: int | None = None,
    agent: int | str | None = None,
) -> tuple[AgentSkill, bool]:
    """Parse SKILL.md and create or update the owner's skill by name. Returns (skill, created).

    Names are unique per owner, so an upsert only ever touches `agent`'s skills
    (default agent when omitted).
    """
    parsed = parse_skill_md(raw_skill_md)
    owner_id = resolve_agent_id(agent, create=True)
    existing = _get_skill_by_owner_name(owner_id, parsed["name"])
    if existing and existing.id is not None:
        if not overwrite:
            raise ValueError(
                f"A skill named '{parsed['name']}' already exists for this agent"
            )
        updated = update_skill(
            existing.id,
            name=parsed["name"],
            description=parsed["description"],
            license=parsed["license"],
            compatibility=parsed["compatibility"],
            metadata=parsed["metadata"],
            allowed_tools=parsed["allowed_tools"],
            body=parsed["body"],
            extra_frontmatter=parsed["extra_frontmatter"],
            raw_skill_md=raw_skill_md,
            files=files if files is not None else ...,
        )
        if collection_id is not None:
            add_skill_to_collection(collection_id, existing.id)
        return updated or existing, False

    created = create_skill(
        name=parsed["name"],
        description=parsed["description"],
        license=parsed["license"],
        compatibility=parsed["compatibility"],
        metadata=parsed["metadata"],
        allowed_tools=parsed["allowed_tools"],
        body=parsed["body"],
        extra_frontmatter=parsed["extra_frontmatter"],
        raw_skill_md=raw_skill_md,
        files=files,
        collection_id=collection_id,
        agent=owner_id,
    )
    return created, True


def delete_skill(
    skill_ref: int | str,
    *,
    expected_hash: str | None = None,
    agent: int | str | None = None,
) -> bool:
    existing = resolve_skill(skill_ref, agent=agent)
    if not existing or existing.id is None:
        return False
    if expected_hash is not None:
        existing_files = list_skill_files(existing.id)
        current_hash = compute_package_hash(effective_skill_md(existing), existing_files)
        if current_hash != expected_hash:
            raise PackageHashConflictError(expected_hash, current_hash)
    conn = _get_conn()
    cur = conn.execute("DELETE FROM agent_skills WHERE id = ?", (existing.id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ── Skill Files CRUD ───────────────────────────────────────────────────────


def list_skill_files(skill_id: int) -> list[AgentSkillFile]:
    conn = _get_conn()
    rows = conn.execute(
        "SELECT * FROM agent_skill_files WHERE skill_id = ? ORDER BY path COLLATE NOCASE",
        (skill_id,),
    ).fetchall()
    conn.close()
    return [_row_to_skill_file(r) for r in rows]


def get_skill_file(skill_id: int, path: str) -> AgentSkillFile | None:
    clean_path = validate_skill_file_path(path)
    conn = _get_conn()
    row = conn.execute(
        "SELECT * FROM agent_skill_files WHERE skill_id = ? AND path = ?",
        (skill_id, clean_path),
    ).fetchone()
    conn.close()
    return _row_to_skill_file(row) if row else None


def upsert_skill_file(skill_id: int, path: str, content: str) -> AgentSkillFile:
    clean_path = validate_skill_file_path(path)
    skill = get_skill(skill_id)
    if not skill:
        raise ValueError("Skill not found")
    now = _now()
    conn = _get_conn()
    conn.execute(
        """
        INSERT INTO agent_skill_files (skill_id, path, content, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(skill_id, path) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at
        """,
        (skill_id, clean_path, content or "", now, now),
    )
    conn.execute("UPDATE agent_skills SET updated_at = ? WHERE id = ?", (now, skill_id))
    conn.commit()
    row = conn.execute(
        "SELECT * FROM agent_skill_files WHERE skill_id = ? AND path = ?",
        (skill_id, clean_path),
    ).fetchone()
    conn.close()
    return _row_to_skill_file(row)


def delete_skill_file(skill_id: int, path: str) -> bool:
    clean_path = validate_skill_file_path(path)
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        "DELETE FROM agent_skill_files WHERE skill_id = ? AND path = ?",
        (skill_id, clean_path),
    )
    if cur.rowcount > 0:
        conn.execute("UPDATE agent_skills SET updated_at = ? WHERE id = ?", (now, skill_id))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ── Collections CRUD & Membership ──────────────────────────────────────────


def list_collections() -> list[dict[str, Any]]:
    conn = _get_conn()
    rows = conn.execute(
        """
        SELECT c.*, COUNT(m.skill_id) AS skill_count
        FROM agent_skill_collections c
        LEFT JOIN agent_skill_collection_members m ON m.collection_id = c.id
        GROUP BY c.id
        ORDER BY c.id ASC
        """
    ).fetchall()
    conn.close()
    return [
        {
            "id": int(r["id"]),
            "name": r["name"],
            "description": r["description"] or "",
            "skill_count": int(r["skill_count"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }
        for r in rows
    ]


def get_collection(collection_id: int) -> dict[str, Any] | None:
    conn = _get_conn()
    row = conn.execute(
        """
        SELECT c.*, COUNT(m.skill_id) AS skill_count
        FROM agent_skill_collections c
        LEFT JOIN agent_skill_collection_members m ON m.collection_id = c.id
        WHERE c.id = ?
        GROUP BY c.id
        """,
        (collection_id,),
    ).fetchone()
    conn.close()
    if not row:
        return None
    return {
        "id": int(row["id"]),
        "name": row["name"],
        "description": row["description"] or "",
        "skill_count": int(row["skill_count"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def create_collection(name: str, description: str = "") -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Collection name is required")
    now = _now()
    conn = _get_conn()
    try:
        cur = conn.execute(
            """
            INSERT INTO agent_skill_collections (name, description, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            (clean_name, (description or "").strip(), now, now),
        )
        conn.commit()
        cid = cur.lastrowid
    except sqlite3.IntegrityError as e:
        conn.close()
        raise ValueError(f"Collection '{clean_name}' already exists") from e
    conn.close()
    return get_collection(cid)  # type: ignore[return-value]


def update_collection(
    collection_id: int, *, name: str | None = None, description: str | None = None
) -> dict[str, Any] | None:
    existing = get_collection(collection_id)
    if not existing:
        return None
    new_name = existing["name"] if name is None else (name or "").strip()
    if not new_name:
        raise ValueError("Collection name is required")
    new_desc = existing["description"] if description is None else (description or "").strip()
    now = _now()
    conn = _get_conn()
    try:
        conn.execute(
            """
            UPDATE agent_skill_collections
            SET name = ?, description = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_desc, now, collection_id),
        )
        conn.commit()
    except sqlite3.IntegrityError as e:
        conn.close()
        raise ValueError(f"Collection '{new_name}' already exists") from e
    conn.close()
    return get_collection(collection_id)


def delete_collection(collection_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute(
        "DELETE FROM agent_skill_collections WHERE id = ?", (collection_id,)
    )
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def add_skill_to_collection(collection_id: int, skill_id: int) -> bool:
    if not get_collection(collection_id):
        raise ValueError(f"Collection {collection_id} not found")
    if not get_skill(skill_id):
        raise ValueError(f"Skill {skill_id} not found")
    now = _now()
    conn = _get_conn()
    conn.execute(
        """
        INSERT OR IGNORE INTO agent_skill_collection_members (collection_id, skill_id, added_at)
        VALUES (?, ?, ?)
        """,
        (collection_id, skill_id, now),
    )
    conn.commit()
    conn.close()
    return True


def remove_skill_from_collection(collection_id: int, skill_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute(
        """
        DELETE FROM agent_skill_collection_members
        WHERE collection_id = ? AND skill_id = ?
        """,
        (collection_id, skill_id),
    )
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ── Sync Conflicts ─────────────────────────────────────────────────────────

_CONFLICT_SELECT = """
    SELECT c.*, col.name AS collection_name, a.slug AS agent_slug
    FROM agent_skill_sync_conflicts c
    JOIN agent_skill_collections col ON col.id = c.collection_id
    JOIN agents a ON a.id = c.agent_id
"""


def _row_to_conflict(row: sqlite3.Row, collection_name: str | None = None) -> dict[str, Any]:
    row_keys = row.keys()
    try:
        local_files = json.loads(row["local_files_json"] or "[]")
        if not isinstance(local_files, list):
            local_files = []
    except (json.JSONDecodeError, TypeError):
        local_files = []
    return {
        "id": int(row["id"]),
        "collection_id": int(row["collection_id"]),
        "collection_name": collection_name,
        "agent_id": int(row["agent_id"]),
        "agent": row["agent_slug"] if "agent_slug" in row_keys else None,
        "skill_id": int(row["skill_id"]) if row["skill_id"] is not None else None,
        "skill_name": row["skill_name"],
        "local_path": row["local_path"],
        "astro_hash": row["astro_hash"],
        "local_hash": row["local_hash"],
        "base_hash": row["base_hash"],
        "local_skill_md": row["local_skill_md"],
        "local_files": local_files,
        "resolution": row["resolution"],
        "resolved_at": row["resolved_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_sync_conflicts(
    *,
    collection_id: int | None = None,
    include_resolved: bool = False,
    agent: int | str | None = None,
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if collection_id is not None:
        clauses.append("c.collection_id = ?")
        params.append(collection_id)
    if agent is not None and str(agent).strip():
        owner_id = _find_agent_id(agent)
        if owner_id is None:
            return []
        clauses.append("c.agent_id = ?")
        params.append(owner_id)
    if not include_resolved:
        clauses.append("c.resolution IS NULL")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    conn = _get_conn()
    rows = conn.execute(
        f"{_CONFLICT_SELECT} {where} ORDER BY c.updated_at DESC",
        params,
    ).fetchall()
    conn.close()
    return [_row_to_conflict(r, r["collection_name"]) for r in rows]


def upsert_sync_conflict(
    *,
    collection_id: int,
    skill_id: int | None,
    skill_name: str,
    local_path: str,
    astro_hash: str,
    local_hash: str,
    base_hash: str | None = None,
    local_skill_md: str = "",
    local_files: list[dict[str, str]] | None = None,
    agent: int | str | None = None,
) -> dict[str, Any]:
    if not get_collection(collection_id):
        raise ValueError(f"Collection {collection_id} not found")
    clean_name = (skill_name or "").strip()
    clean_path = (local_path or "").strip()
    if not clean_name or not clean_path:
        raise ValueError("skill_name and local_path are required")
    owner_id = resolve_agent_id(agent, create=True)

    now = _now()
    conn = _get_conn()
    conn.execute(
        """
        INSERT INTO agent_skill_sync_conflicts (
            collection_id, agent_id, skill_id, skill_name, local_path,
            astro_hash, local_hash, base_hash,
            local_skill_md, local_files_json,
            resolution, resolved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
        ON CONFLICT(collection_id, agent_id, local_path) DO UPDATE SET
            skill_id = excluded.skill_id,
            skill_name = excluded.skill_name,
            astro_hash = excluded.astro_hash,
            local_hash = excluded.local_hash,
            base_hash = excluded.base_hash,
            local_skill_md = excluded.local_skill_md,
            local_files_json = excluded.local_files_json,
            resolution = NULL,
            resolved_at = NULL,
            updated_at = excluded.updated_at
        """,
        (
            collection_id,
            owner_id,
            skill_id,
            clean_name,
            clean_path,
            astro_hash,
            local_hash,
            base_hash,
            local_skill_md or "",
            json.dumps(local_files or []),
            now,
            now,
        ),
    )
    conn.commit()
    row = conn.execute(
        f"{_CONFLICT_SELECT} WHERE c.collection_id = ? AND c.agent_id = ? AND c.local_path = ?",
        (collection_id, owner_id, clean_path),
    ).fetchone()
    conn.close()
    return _row_to_conflict(row, row["collection_name"])


def resolve_sync_conflict(conflict_id: int, resolution: str) -> dict[str, Any] | None:
    clean = (resolution or "").strip().lower()
    if clean not in VALID_CONFLICT_RESOLUTIONS:
        raise ValueError(
            f"resolution must be one of {', '.join(VALID_CONFLICT_RESOLUTIONS)}"
        )
    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        """
        UPDATE agent_skill_sync_conflicts
        SET resolution = ?, resolved_at = ?, updated_at = ?
        WHERE id = ?
        """,
        (clean, now, now, conflict_id),
    )
    conn.commit()
    if cur.rowcount == 0:
        conn.close()
        return None
    row = conn.execute(f"{_CONFLICT_SELECT} WHERE c.id = ?", (conflict_id,)).fetchone()
    conn.close()
    return _row_to_conflict(row, row["collection_name"]) if row else None


def delete_sync_conflict(conflict_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute(
        "DELETE FROM agent_skill_sync_conflicts WHERE id = ?", (conflict_id,)
    )
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ── Zip Export & Import (agentskills.io directory format) ──────────────────


def _write_skill_to_zip(zf: zipfile.ZipFile, s: AgentSkill) -> None:
    if s.id is None:
        return
    zf.writestr(f"{s.name}/SKILL.md", effective_skill_md(s).encode("utf-8"))
    for f in list_skill_files(s.id):
        zf.writestr(f"{s.name}/{f.path}", (f.content or "").encode("utf-8"))


def export_skill_zip(skill_ref: int | str, agent: int | str | None = None) -> tuple[str, bytes]:
    s = resolve_skill(skill_ref, agent=agent)
    if not s or s.id is None:
        raise ValueError("Skill not found")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        _write_skill_to_zip(zf, s)
    return f"{s.name}.zip", buf.getvalue()


def export_registry_zip(agent: int | str | None = None) -> bytes:
    skills = list_skills_raw(agent=agent)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for s in skills:
            _write_skill_to_zip(zf, s)
    return buf.getvalue()


def list_skills_raw(agent: int | str | None = None) -> list[AgentSkill]:
    """All skill rows ordered by name, optionally limited to one owner."""
    conn = _get_conn()
    clauses: list[str] = []
    params: list[Any] = []
    if agent is not None and str(agent).strip():
        owner_id = _find_agent_id(agent)
        if owner_id is None:
            conn.close()
            return []
        clauses.append("s.owner_agent_id = ?")
        params.append(owner_id)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"{_SKILL_SELECT} {where} ORDER BY s.name COLLATE NOCASE", params
    ).fetchall()
    conn.close()
    return [_row_to_skill(r) for r in rows]


def _is_ignored_zip_entry(parts: tuple[str, ...]) -> bool:
    if not parts:
        return True
    for p in parts:
        if p in ("__MACOSX", ".DS_Store", "Thumbs.db"):
            return True
    return False


def import_skills_zip(
    zip_bytes: bytes,
    *,
    overwrite: bool = True,
    collection_id: int | None = None,
    agent: int | str | None = None,
) -> list[dict[str, Any]]:
    """Import one or more skills from an agentskills.io-formatted zip archive into `agent`'s namespace."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
    except zipfile.BadZipFile as e:
        raise ValueError("Invalid zip archive") from e

    with zf:
        entries: dict[str, bytes] = {}
        skill_md_roots: list[tuple[tuple[str, ...], str]] = []
        for info in zf.infolist():
            if info.is_dir():
                continue
            norm = info.filename.replace("\\", "/").lstrip("/")
            parts = tuple(p for p in PurePosixPath(norm).parts if p not in ("", "."))
            if _is_ignored_zip_entry(parts) or any(p == ".." for p in parts):
                continue
            data = zf.read(info)
            rel_key = "/".join(parts)
            entries[rel_key] = data
            if parts[-1] == "SKILL.md":
                skill_md_roots.append((parts[:-1], rel_key))

        if not skill_md_roots:
            raise ValueError("No SKILL.md found in zip archive")

        results: list[dict[str, Any]] = []
        for root_parts, md_key in skill_md_roots:
            try:
                raw_md = entries[md_key].decode("utf-8")
            except UnicodeDecodeError as e:
                raise ValueError(f"'{md_key}' is not valid UTF-8 text") from e

            parsed = parse_skill_md(raw_md)
            if root_parts:
                parent_dir = root_parts[-1]
                if parent_dir != parsed["name"]:
                    raise ValueError(
                        f"Directory '{parent_dir}' must match SKILL.md name '{parsed['name']}'"
                    )

            prefix = "/".join(root_parts) + "/" if root_parts else ""
            bundled_files: list[dict[str, str]] = []
            for entry_key, entry_bytes in entries.items():
                if entry_key == md_key:
                    continue
                if prefix and not entry_key.startswith(prefix):
                    continue
                rel = entry_key[len(prefix) :] if prefix else entry_key
                if rel.endswith("/SKILL.md") or rel == "SKILL.md":
                    continue
                try:
                    clean_rel = validate_skill_file_path(rel)
                except ValueError:
                    continue
                try:
                    text = entry_bytes.decode("utf-8")
                except UnicodeDecodeError:
                    continue
                bundled_files.append({"path": clean_rel, "content": text})

            skill, created = upsert_skill_from_md(
                raw_md,
                overwrite=overwrite,
                files=bundled_files,
                collection_id=collection_id,
                agent=agent,
            )
            results.append(
                {
                    "id": skill.id,
                    "name": skill.name,
                    "created": created,
                    "file_count": len(bundled_files),
                }
            )
        return results


# ── Skill Tasks CRUD & Assignment ──────────────────────────────────────────


def _validate_task_status(status: str) -> str:
    clean = (status or "todo").strip().lower()
    if clean not in VALID_TASK_STATUSES:
        raise ValueError(
            f"Invalid status '{status}'; must be one of {', '.join(VALID_TASK_STATUSES)}"
        )
    return clean


def _validate_linked_task(
    linked_task_type: str | None, linked_task_id: int | None
) -> tuple[str | None, int | None]:
    if not linked_task_type and linked_task_id is None:
        return None, None
    if linked_task_type not in VALID_LINKED_TASK_TYPES:
        raise ValueError(
            f"linked_task_type must be one of {', '.join(VALID_LINKED_TASK_TYPES)}"
        )
    if linked_task_id is None:
        raise ValueError("linked_task_id is required when linked_task_type is set")
    if linked_task_type == "agent_task" and not get_agent_task(int(linked_task_id)):
        raise ValueError(f"Agent task {linked_task_id} not found")
    if linked_task_type == "python_task" and not get_python_task(int(linked_task_id)):
        raise ValueError(f"Python task {linked_task_id} not found")
    return linked_task_type, int(linked_task_id)


def _enrich_task(t: AgentSkillTask, skill_names: dict[int, str]) -> dict[str, Any]:
    sname = skill_names.get(t.skill_id) if t.skill_id is not None else None
    ltitle = _resolve_linked_task_title(t.linked_task_type, t.linked_task_id)
    return skill_task_to_dict(t, skill_name=sname, linked_task_title=ltitle)


def list_skill_tasks(
    *,
    skill_id: int | None = None,
    unassigned_only: bool = False,
    status: str | None = None,
) -> list[dict[str, Any]]:
    conn = _get_conn()
    clauses: list[str] = []
    params: list[Any] = []
    if unassigned_only:
        clauses.append("skill_id IS NULL")
    elif skill_id is not None:
        clauses.append("skill_id = ?")
        params.append(skill_id)
    if status:
        clauses.append("status = ?")
        params.append(_validate_task_status(status))

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"SELECT * FROM agent_skill_tasks {where} ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, updated_at DESC",
        params,
    ).fetchall()
    skill_rows = conn.execute("SELECT id, name FROM agent_skills").fetchall()
    conn.close()

    skill_names = {int(r["id"]): r["name"] for r in skill_rows}
    return [_enrich_task(_row_to_skill_task(r), skill_names) for r in rows]


def get_skill_task(task_id: int) -> dict[str, Any] | None:
    conn = _get_conn()
    row = conn.execute(
        "SELECT * FROM agent_skill_tasks WHERE id = ?", (task_id,)
    ).fetchone()
    if not row:
        conn.close()
        return None
    t = _row_to_skill_task(row)
    skill_names: dict[int, str] = {}
    if t.skill_id is not None:
        srow = conn.execute(
            "SELECT id, name FROM agent_skills WHERE id = ?", (t.skill_id,)
        ).fetchone()
        if srow:
            skill_names[int(srow["id"])] = srow["name"]
    conn.close()
    return _enrich_task(t, skill_names)


def create_skill_task(
    *,
    title: str,
    description: str = "",
    status: str = "todo",
    skill_id: int | None = None,
    linked_task_type: str | None = None,
    linked_task_id: int | None = None,
) -> dict[str, Any]:
    clean_title = (title or "").strip()
    if not clean_title:
        raise ValueError("Task title is required")
    clean_status = _validate_task_status(status)
    if skill_id is not None and not get_skill(skill_id):
        raise ValueError(f"Skill {skill_id} not found")
    ltype, lid = _validate_linked_task(linked_task_type, linked_task_id)

    now = _now()
    conn = _get_conn()
    cur = conn.execute(
        """
        INSERT INTO agent_skill_tasks (
            title, description, status, skill_id,
            linked_task_type, linked_task_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (clean_title, description or "", clean_status, skill_id, ltype, lid, now, now),
    )
    conn.commit()
    task_id = cur.lastrowid
    conn.close()
    return get_skill_task(task_id)  # type: ignore[return-value]


def update_skill_task(
    task_id: int,
    *,
    title: str | None = None,
    description: str | None = None,
    status: str | None = None,
    skill_id: int | None = ...,
    linked_task_type: str | None = ...,
    linked_task_id: int | None = ...,
) -> dict[str, Any] | None:
    conn = _get_conn()
    row = conn.execute(
        "SELECT * FROM agent_skill_tasks WHERE id = ?", (task_id,)
    ).fetchone()
    if not row:
        conn.close()
        return None
    existing = _row_to_skill_task(row)
    conn.close()

    new_title = existing.title if title is None else (title or "").strip()
    if not new_title:
        raise ValueError("Task title is required")
    new_desc = existing.description if description is None else (description or "")
    new_status = existing.status if status is None else _validate_task_status(status)
    new_skill_id = existing.skill_id if skill_id is ... else skill_id
    if new_skill_id is not None and not get_skill(new_skill_id):
        raise ValueError(f"Skill {new_skill_id} not found")

    if linked_task_type is ... and linked_task_id is ...:
        new_ltype, new_lid = existing.linked_task_type, existing.linked_task_id
    else:
        raw_ltype = existing.linked_task_type if linked_task_type is ... else linked_task_type
        raw_lid = existing.linked_task_id if linked_task_id is ... else linked_task_id
        new_ltype, new_lid = _validate_linked_task(raw_ltype, raw_lid)

    now = _now()
    conn = _get_conn()
    conn.execute(
        """
        UPDATE agent_skill_tasks
        SET title = ?, description = ?, status = ?, skill_id = ?,
            linked_task_type = ?, linked_task_id = ?, updated_at = ?
        WHERE id = ?
        """,
        (new_title, new_desc, new_status, new_skill_id, new_ltype, new_lid, now, task_id),
    )
    conn.commit()
    conn.close()
    return get_skill_task(task_id)


def assign_skill_task(task_id: int, skill_id: int | None) -> dict[str, Any] | None:
    return update_skill_task(task_id, skill_id=skill_id)


def delete_skill_task(task_id: int) -> bool:
    conn = _get_conn()
    cur = conn.execute("DELETE FROM agent_skill_tasks WHERE id = ?", (task_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0
