#!/usr/bin/env python3
"""Astro <-> Hermes two-way Agent Skills sync utility (Python 3 stdlib only).

Stores configuration, backups, lockfile, and sync state under ~/.astro-skills/
outside the scanned Hermes skills directories.
"""

from __future__ import annotations

import argparse
import datetime
import fcntl
import fnmatch
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ASTRO_DIR = Path.home() / ".astro-skills"
CONFIG_PATH = ASTRO_DIR / "config.json"
STATE_PATH = ASTRO_DIR / "state.json"
BACKUP_DIR = ASTRO_DIR / "backups"
LOCK_PATH = ASTRO_DIR / "sync.lock"

EXCLUDED_DIR_NAMES = frozenset(
    {
        ".git",
        ".hg",
        ".svn",
        "__pycache__",
        "node_modules",
        ".venv",
        "venv",
        ".cache",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        ".astro-skills",
        ".idea",
        ".vscode",
    }
)

EXCLUDED_FILE_PATTERNS = (
    ".env",
    ".env.*",
    "*secret*",
    "*credential*",
    "*.pem",
    "*.key",
    "id_rsa*",
    "id_ed25519*",
    ".DS_Store",
    "Thumbs.db",
    "config.local.*",
    "*.pyc",
    "*.pyo",
    "*.swp",
    "*.tmp",
)


# ── Helpers ────────────────────────────────────────────────────────────────


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def _is_excluded_name(name: str) -> bool:
    low = name.lower()
    for pat in EXCLUDED_FILE_PATTERNS:
        if fnmatch.fnmatch(low, pat.lower()):
            return True
    return False


def compute_package_hash(skill_md: str, files: list[dict[str, str]] | None = None) -> str:
    """Canonical SHA-256 over SKILL.md and sorted relative supporting files."""
    entries: list[tuple[str, bytes]] = [("SKILL.md", (skill_md or "").encode("utf-8"))]
    for item in files or []:
        rel = str(item.get("path", ""))
        content = str(item.get("content", ""))
        entries.append((rel, content.encode("utf-8")))
    entries.sort(key=lambda pair: pair[0])

    h = hashlib.sha256()
    for rel_path, raw_bytes in entries:
        h.update(f"{rel_path}\0{len(raw_bytes)}\0".encode())
        h.update(raw_bytes)
        h.update(b"\n")
    return h.hexdigest()


def parse_skill_name_from_md(raw_md: str, fallback: str) -> str:
    """Extract the `name:` field from SKILL.md YAML frontmatter using stdlib only."""
    text = raw_md.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    lines = text.split("\n")
    if lines and lines[0].strip() == "---":
        for line in lines[1:]:
            if line.strip() == "---":
                break
            m = re.match(r"^\s*name\s*:\s*(.+?)\s*$", line)
            if m:
                val = m.group(1).strip().strip("'\"")
                if val:
                    return val
    return fallback


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        raise RuntimeError(f"Configuration not found at {CONFIG_PATH}. Re-run the installer.")
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def save_config(cfg: dict[str, Any]) -> None:
    ASTRO_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_PATH.with_suffix(".tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    os.replace(tmp, CONFIG_PATH)
    os.chmod(CONFIG_PATH, 0o600)


def load_state() -> dict[str, Any]:
    if not STATE_PATH.exists():
        return {"tracked": {}, "unlinked": {}, "tombstones": {}}
    try:
        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data.setdefault("tracked", {})
            data.setdefault("unlinked", {})
            data.setdefault("tombstones", {})
            return data
    except (OSError, json.JSONDecodeError):
        return {"tracked": {}, "unlinked": {}, "tombstones": {}}


def save_state(state: dict[str, Any]) -> None:
    ASTRO_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    os.replace(tmp, STATE_PATH)


def backup_local_dir(local_path: Path, skill_name: str) -> Path | None:
    if not local_path.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", skill_name)
    dest = BACKUP_DIR / f"{ts}_{safe_name}"
    counter = 1
    while dest.exists():
        dest = BACKUP_DIR / f"{ts}_{safe_name}_{counter}"
        counter += 1
    shutil.copytree(local_path, dest, symlinks=False, ignore_dangling_symlinks=True)
    return dest


def prompt_tty(message: str, default: str = "") -> str:
    if not os.path.exists("/dev/tty"):
        return default
    try:
        with open("/dev/tty", "r", encoding="utf-8") as tty_in, open(
            "/dev/tty", "w", encoding="utf-8"
        ) as tty_out:
            tty_out.write(message)
            tty_out.flush()
            ans = tty_in.readline()
            return ans.strip() if ans else default
    except OSError:
        return default


# ── Hermes External Directories Detection ──────────────────────────────────


def detect_hermes_external_dirs(hermes_home: Path) -> list[str]:
    """Inspect Hermes config files (if present) for configured external skill directories."""
    found: list[str] = []
    seen: set[str] = set()

    def _add(raw_p: str) -> None:
        p = os.path.abspath(os.path.expanduser(raw_p.strip().strip("'\"")))
        if p and p not in seen and os.path.isdir(p):
            seen.add(p)
            found.append(p)

    # Check config.json
    cfg_json = hermes_home / "config.json"
    if cfg_json.is_file():
        try:
            data = json.loads(cfg_json.read_text(encoding="utf-8"))
            skills_cfg = data.get("skills") if isinstance(data, dict) else None
            candidates = []
            if isinstance(skills_cfg, dict):
                for key in ("external_dirs", "extra_dirs", "directories", "paths"):
                    val = skills_cfg.get(key)
                    if isinstance(val, list):
                        candidates.extend(val)
            if isinstance(data, dict):
                for key in ("external_skill_dirs", "skill_dirs"):
                    val = data.get(key)
                    if isinstance(val, list):
                        candidates.extend(val)
            for c in candidates:
                if isinstance(c, str):
                    _add(c)
        except (OSError, json.JSONDecodeError, ValueError) as e:
            print(f"[warn] Could not parse {cfg_json}: {e}")

    # Check config.yaml (lightweight stdlib parser for simple lists under external_dirs / skill_dirs)
    cfg_yaml = hermes_home / "config.yaml"
    if cfg_yaml.is_file():
        try:
            lines = cfg_yaml.read_text(encoding="utf-8").splitlines()
            in_list = False
            list_indent = 0
            for line in lines:
                stripped = line.strip()
                if not stripped or stripped.startswith("#"):
                    continue
                indent = len(line) - len(line.lstrip())
                if re.match(
                    r"^(external_dirs|extra_dirs|external_skill_dirs|skill_dirs)\s*:",
                    stripped,
                ):
                    in_list = True
                    list_indent = indent
                    # Inline YAML list: external_dirs: ["/a", "/b"]
                    after = stripped.split(":", 1)[1].strip()
                    if after.startswith("[") and after.endswith("]"):
                        for item in after[1:-1].split(","):
                            if item.strip():
                                _add(item)
                        in_list = False
                    continue
                if in_list:
                    if indent <= list_indent and not stripped.startswith("-"):
                        in_list = False
                        continue
                    if stripped.startswith("- "):
                        _add(stripped[2:])
        except (OSError, UnicodeDecodeError) as e:
            print(f"[warn] Could not parse {cfg_yaml}: {e}")

    return found


# ── Local Skill Discovery & Reading ────────────────────────────────────────


def read_local_package(skill_dir: Path) -> tuple[dict[str, Any], list[str]]:
    """Read a local skill package without following symlinks outside the package root.

    Returns (package_dict, excluded_paths).
    """
    pkg_root = os.path.realpath(str(skill_dir))
    skill_md_path = skill_dir / "SKILL.md"
    if skill_md_path.is_symlink():
        real_md = os.path.realpath(str(skill_md_path))
        if not (real_md == pkg_root or real_md.startswith(pkg_root + os.sep)):
            raise ValueError(f"SKILL.md symlink escapes package root: {skill_md_path}")

    skill_md = skill_md_path.read_text(encoding="utf-8")
    name = parse_skill_name_from_md(skill_md, skill_dir.name)
    files: list[dict[str, str]] = []
    excluded: list[str] = []

    for root, dirs, filenames in os.walk(pkg_root, followlinks=False):
        kept_dirs: list[str] = []
        for d in sorted(dirs):
            full_d = os.path.join(root, d)
            rel_d = os.path.relpath(full_d, pkg_root).replace(os.sep, "/")
            if d in EXCLUDED_DIR_NAMES or _is_excluded_name(d):
                excluded.append(f"{rel_d}/")
                continue
            if os.path.islink(full_d):
                real_d = os.path.realpath(full_d)
                if not (real_d == pkg_root or real_d.startswith(pkg_root + os.sep)):
                    excluded.append(f"{rel_d}/ (symlink outside package)")
                    continue
            kept_dirs.append(d)
        dirs[:] = kept_dirs

        for fn in sorted(filenames):
            full_f = os.path.join(root, fn)
            rel_f = os.path.relpath(full_f, pkg_root).replace(os.sep, "/")
            if rel_f == "SKILL.md":
                continue
            if _is_excluded_name(fn):
                excluded.append(rel_f)
                continue
            if os.path.islink(full_f):
                real_f = os.path.realpath(full_f)
                if not (real_f == pkg_root or real_f.startswith(pkg_root + os.sep)):
                    excluded.append(f"{rel_f} (symlink outside package)")
                    continue
            try:
                raw_bytes = Path(full_f).read_bytes()
                content = raw_bytes.decode("utf-8")
            except (OSError, UnicodeDecodeError):
                excluded.append(f"{rel_f} (unreadable or binary)")
                continue
            files.append({"path": rel_f, "content": content})

    pkg_hash = compute_package_hash(skill_md, files)
    return (
        {
            "name": name,
            "local_path": os.path.abspath(str(skill_dir)),
            "skill_md": skill_md,
            "files": files,
            "package_hash": pkg_hash,
        },
        excluded,
    )


def discover_local_skills(
    roots: list[str],
) -> tuple[dict[str, dict[str, Any]], list[str], list[str]]:
    """Recursively discover SKILL.md packages under roots (including category folders).

    Returns (packages_by_abs_path, skipped_dirs, flagged_exclusions).
    """
    packages: dict[str, dict[str, Any]] = {}
    skipped: list[str] = []
    exclusions: list[str] = []
    visited_real_dirs: set[str] = set()

    for root_str in roots:
        root_path = Path(root_str).expanduser()
        if not root_path.exists():
            skipped.append(f"{root_path} (does not exist)")
            continue
        if not os.access(root_path, os.R_OK | os.X_OK):
            skipped.append(f"{root_path} (not readable)")
            continue

        for cur, dirs, filenames in os.walk(str(root_path), followlinks=False):
            real_cur = os.path.realpath(cur)
            if real_cur in visited_real_dirs:
                dirs[:] = []
                continue
            visited_real_dirs.add(real_cur)

            if "SKILL.md" in filenames:
                # Found a skill package root; do not recurse for nested skills inside it.
                dirs[:] = []
                try:
                    pkg, pkg_excl = read_local_package(Path(cur))
                    packages[pkg["local_path"]] = pkg
                    for ex in pkg_excl:
                        exclusions.append(f"{cur}/{ex}")
                except (OSError, UnicodeDecodeError, ValueError) as e:
                    skipped.append(f"{cur} ({e})")
                continue

            kept: list[str] = []
            for d in sorted(dirs):
                full_d = os.path.join(cur, d)
                if d in EXCLUDED_DIR_NAMES or _is_excluded_name(d):
                    exclusions.append(f"{full_d}/")
                    continue
                if os.path.islink(full_d):
                    skipped.append(f"{full_d} (symlink skipped)")
                    continue
                if not os.access(full_d, os.R_OK | os.X_OK):
                    skipped.append(f"{full_d} (permission denied)")
                    continue
                kept.append(d)
            dirs[:] = kept

    return packages, skipped, exclusions


def write_local_package(target_dir: Path, skill_md: str, files: list[dict[str, str]]) -> None:
    """Write a complete skill package to target_dir safely (no path traversal)."""
    target_dir.mkdir(parents=True, exist_ok=True)
    root_real = os.path.realpath(str(target_dir))

    desired_rels: set[str] = {"SKILL.md"}
    # Write SKILL.md atomically
    md_tmp = target_dir / ".SKILL.md.astro.tmp"
    md_tmp.write_text(skill_md, encoding="utf-8")
    os.replace(md_tmp, target_dir / "SKILL.md")

    for f in files:
        rel = str(f.get("path", "")).strip().replace("\\", "/")
        if not rel or rel.startswith("/") or ".." in rel.split("/") or rel == "SKILL.md":
            continue
        dest = (target_dir / rel).resolve()
        if not str(dest).startswith(root_real + os.sep):
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(f".{dest.name}.astro.tmp")
        tmp.write_text(str(f.get("content", "")), encoding="utf-8")
        os.replace(tmp, dest)
        desired_rels.add(rel)

    # Remove stale tracked supporting files no longer in the package (leaving excluded files alone)
    for cur, dirs, filenames in os.walk(root_real, followlinks=False):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIR_NAMES and not _is_excluded_name(d)]
        for fn in filenames:
            if _is_excluded_name(fn):
                continue
            full = os.path.join(cur, fn)
            rel = os.path.relpath(full, root_real).replace(os.sep, "/")
            if rel not in desired_rels and not os.path.islink(full):
                try:
                    os.remove(full)
                except OSError:
                    pass


# ── Astro HTTP Client ──────────────────────────────────────────────────────


class AstroAPIError(Exception):
    def __init__(self, status: int, detail: str, payload: dict[str, Any] | None = None):
        self.status = status
        self.detail = detail
        self.payload = payload or {}
        super().__init__(f"HTTP {status}: {detail}")


class AstroClient:
    def __init__(self, base_url: str, api_key: str = "", agent: str = ""):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        # Self-declared agent identity: scopes listings and records ownership on writes.
        self.agent = (agent or "").strip()

    def _request(
        self, method: str, path: str, body: dict[str, Any] | None = None
    ) -> Any:
        url = f"{self.base_url}{path}"
        headers = {"Accept": "application/json"}
        if self.api_key:
            headers["X-Api-Key"] = self.api_key
        if self.agent:
            headers["X-Astro-Agent"] = self.agent
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            payload: dict[str, Any] = {}
            detail = raw
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    payload = parsed
                    detail = str(parsed.get("detail", raw))
            except (json.JSONDecodeError, ValueError):
                detail = raw
            raise AstroAPIError(e.code, detail, payload) from e
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            raise AstroAPIError(0, str(e)) from e

    def get_collection(self, collection_id: int) -> dict[str, Any]:
        return self._request("GET", f"/api/agent-skill-collections/{collection_id}")

    def list_collection_skills(self, collection_id: int) -> list[dict[str, Any]]:
        return self._request("GET", f"/api/agent-skill-collections/{collection_id}/skills")

    def get_skill(self, skill_ref: int | str) -> dict[str, Any]:
        ref = urllib.parse.quote(str(skill_ref), safe="")
        return self._request("GET", f"/api/agent-skills/{ref}")

    def create_skill(
        self, skill_md: str, files: list[dict[str, str]], collection_id: int
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            "/api/agent-skills",
            {"skill_md": skill_md, "files": files, "collection_id": collection_id},
        )

    def update_skill(
        self,
        skill_id: int,
        skill_md: str,
        files: list[dict[str, str]],
        expected_hash: str,
    ) -> dict[str, Any]:
        return self._request(
            "PUT",
            f"/api/agent-skills/{skill_id}",
            {
                "skill_md": skill_md,
                "files": files,
                "expected_hash": expected_hash,
            },
        )

    def delete_skill(self, skill_id: int, expected_hash: str | None = None) -> dict[str, Any]:
        q = f"?expected_hash={urllib.parse.quote(expected_hash)}" if expected_hash else ""
        return self._request("DELETE", f"/api/agent-skills/{skill_id}{q}")

    def list_conflicts(
        self, collection_id: int, include_resolved: bool = True
    ) -> list[dict[str, Any]]:
        inc = "true" if include_resolved else "false"
        return self._request(
            "GET",
            f"/api/agent-skill-conflicts?collection_id={collection_id}&include_resolved={inc}",
        )

    def report_conflict(
        self,
        *,
        collection_id: int,
        skill_id: int | None,
        skill_name: str,
        local_path: str,
        astro_hash: str,
        local_hash: str,
        base_hash: str | None,
        local_skill_md: str,
        local_files: list[dict[str, str]],
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            f"/api/agent-skill-collections/{collection_id}/conflicts",
            {
                "skill_id": skill_id,
                "skill_name": skill_name,
                "local_path": local_path,
                "astro_hash": astro_hash,
                "local_hash": local_hash,
                "base_hash": base_hash,
                "local_skill_md": local_skill_md,
                "local_files": local_files,
            },
        )

    def delete_conflict(self, conflict_id: int) -> dict[str, Any]:
        return self._request("DELETE", f"/api/agent-skill-conflicts/{conflict_id}")


# ── Core Two-Way Sync Engine ───────────────────────────────────────────────


def _all_scan_roots(cfg: dict[str, Any]) -> list[str]:
    roots = [cfg["skills_dir"]]
    for d in cfg.get("extra_dirs") or []:
        if d and d not in roots:
            roots.append(d)
    return roots


def run_sync(cfg: dict[str, Any], *, interactive: bool = False) -> dict[str, int]:
    """Execute one full two-way sync pass for the configured collection."""
    agent = str(cfg.get("agent") or "default")
    client = AstroClient(cfg["base_url"], cfg.get("api_key", ""), agent)
    collection_id = int(cfg["collection_id"])
    skills_dir = Path(cfg["skills_dir"])
    skills_dir.mkdir(parents=True, exist_ok=True)
    state = load_state()
    # Sync state is per agent: switching agents would mix two agents' skill namespaces.
    if state.get("agent") and state["agent"] != agent:
        raise RuntimeError(
            f"This sync state belongs to agent '{state['agent']}', not '{agent}'. "
            f"Move {STATE_PATH} aside and re-run the installer for the new agent."
        )
    state["agent"] = agent
    tracked: dict[str, dict[str, Any]] = state["tracked"]
    unlinked: dict[str, Any] = state["unlinked"]
    tombstones: dict[str, Any] = state["tombstones"]

    stats = {
        "uploaded": 0,
        "downloaded": 0,
        "updated_astro": 0,
        "updated_local": 0,
        "linked": 0,
        "conflicts": 0,
        "resolved": 0,
        "removed_local": 0,
        "removed_astro": 0,
        "unlinked": 0,
    }

    # Fetch remote collection state and conflicts up front; abort cleanly on failure
    remote_list = client.list_collection_skills(collection_id)
    remote_by_id = {int(s["id"]): s for s in remote_list}
    remote_by_name = {s["name"]: s for s in remote_list}
    remote_conflicts = client.list_conflicts(collection_id, include_resolved=True)

    local_pkgs, skipped_dirs, _exclusions = discover_local_skills(_all_scan_roots(cfg))
    for s in skipped_dirs:
        print(f"[warn] skipped: {s}")

    # ── Phase 1: Apply resolved conflicts if neither side changed again ────
    for conflict in remote_conflicts:
        res = conflict.get("resolution")
        if res not in ("keep_astro", "keep_local"):
            continue
        lpath = conflict["local_path"]
        cid = int(conflict["id"])
        sid = conflict.get("skill_id")
        sname = conflict["skill_name"]
        lpkg = local_pkgs.get(lpath)
        remote_summary = remote_by_id.get(int(sid)) if sid is not None else remote_by_name.get(sname)

        if not lpkg or not remote_summary:
            continue
        if (
            lpkg["package_hash"] != conflict["local_hash"]
            or remote_summary["package_hash"] != conflict["astro_hash"]
        ):
            # One or both sides changed again since the conflict was recorded; re-record conflict.
            client.report_conflict(
                collection_id=collection_id,
                skill_id=int(remote_summary["id"]),
                skill_name=sname,
                local_path=lpath,
                astro_hash=remote_summary["package_hash"],
                local_hash=lpkg["package_hash"],
                base_hash=conflict.get("base_hash"),
                local_skill_md=lpkg["skill_md"],
                local_files=lpkg["files"],
            )
            stats["conflicts"] += 1
            continue

        target_id = int(remote_summary["id"])
        if res == "keep_astro":
            full = client.get_skill(target_id)
            backup_local_dir(Path(lpath), sname)
            write_local_package(Path(lpath), full["skill_md"], full.get("files") or [])
            new_hash = full["package_hash"]
            tracked[lpath] = {
                "skill_id": target_id,
                "name": full["name"],
                "last_synced_hash": new_hash,
                "updated_at": _now_iso(),
            }
            local_pkgs[lpath]["package_hash"] = new_hash
            local_pkgs[lpath]["skill_md"] = full["skill_md"]
            local_pkgs[lpath]["files"] = full.get("files") or []
            client.delete_conflict(cid)
            save_state(state)
            stats["resolved"] += 1
        elif res == "keep_local":
            updated = client.update_skill(
                target_id,
                lpkg["skill_md"],
                lpkg["files"],
                expected_hash=conflict["astro_hash"],
            )
            new_hash = updated["package_hash"]
            tracked[lpath] = {
                "skill_id": target_id,
                "name": updated["name"],
                "last_synced_hash": new_hash,
                "updated_at": _now_iso(),
            }
            remote_by_id[target_id]["package_hash"] = new_hash
            client.delete_conflict(cid)
            save_state(state)
            stats["resolved"] += 1

    # ── Phase 2: Reconcile already-tracked skills ──────────────────────────
    for lpath, rec in list(tracked.items()):
        sid = int(rec["skill_id"])
        sname = rec["name"]
        base_hash = rec["last_synced_hash"]
        lpkg = local_pkgs.get(lpath)
        remote_summary = remote_by_id.get(sid)

        # Case A: Disappeared from collection on Astro
        if remote_summary is None:
            # Check if skill still exists in Astro (removed from collection) vs deleted entirely
            still_exists_in_astro = False
            try:
                client.get_skill(sid)
                still_exists_in_astro = True
            except AstroAPIError as e:
                if e.status != 404:
                    raise

            if still_exists_in_astro:
                # Removed from collection: stop syncing without deleting local original
                tracked.pop(lpath, None)
                unlinked[lpath] = {
                    "skill_id": sid,
                    "name": sname,
                    "hash": lpkg["package_hash"] if lpkg else base_hash,
                    "at": _now_iso(),
                }
                save_state(state)
                stats["unlinked"] += 1
                continue

            # Deleted in Astro: back up and remove ONLY an unchanged managed local copy
            if lpkg is not None:
                if lpkg["package_hash"] == base_hash:
                    backup_local_dir(Path(lpath), sname)
                    shutil.rmtree(lpath)
                    local_pkgs.pop(lpath, None)
                    stats["removed_local"] += 1
                else:
                    print(
                        f"[warn] Skill '{sname}' was deleted in Astro, but local copy at {lpath} "
                        "has local changes; keeping local copy untouched."
                    )
            tracked.pop(lpath, None)
            tombstones[lpath] = {"name": sname, "at": _now_iso()}
            save_state(state)
            continue

        # Case B: Local skill disappeared while still in Astro
        if lpkg is None:
            if interactive:
                ans = prompt_tty(
                    f"Local skill '{sname}' ({lpath}) was removed. "
                    "Delete it from Astro too? [y/N]: ",
                    default="n",
                )
                if ans.lower() in ("y", "yes"):
                    try:
                        client.delete_skill(sid, expected_hash=base_hash)
                        tracked.pop(lpath, None)
                        remote_by_id.pop(sid, None)
                        remote_by_name.pop(sname, None)
                        tombstones[lpath] = {"name": sname, "at": _now_iso()}
                        save_state(state)
                        stats["removed_astro"] += 1
                    except AstroAPIError as e:
                        print(f"[warn] Could not delete '{sname}' in Astro: {e}")
                else:
                    # Remember removal so we don't immediately re-download/re-prompt
                    tracked.pop(lpath, None)
                    unlinked[lpath] = {"skill_id": sid, "name": sname, "at": _now_iso()}
                    save_state(state)
            else:
                print(
                    f"[warn] Local skill '{sname}' disappeared ({lpath}). "
                    "Run `astro_skills_sync.py sync --interactive` to confirm Astro deletion."
                )
            continue

        # Case C: Both local and Astro exist
        lhash = lpkg["package_hash"]
        rhash = remote_summary["package_hash"]

        if lhash == base_hash and rhash == base_hash:
            continue

        if lhash == rhash:
            rec["last_synced_hash"] = lhash
            rec["updated_at"] = _now_iso()
            save_state(state)
            continue

        if lhash != base_hash and rhash == base_hash:
            # Local changed, Astro unchanged -> push to Astro with expected_hash
            try:
                updated = client.update_skill(
                    sid, lpkg["skill_md"], lpkg["files"], expected_hash=base_hash
                )
                rec["last_synced_hash"] = updated["package_hash"]
                rec["name"] = updated["name"]
                rec["updated_at"] = _now_iso()
                save_state(state)
                stats["updated_astro"] += 1
            except AstroAPIError as e:
                if e.status == 409:
                    cur_hash = str(e.payload.get("current_hash") or rhash)
                    client.report_conflict(
                        collection_id=collection_id,
                        skill_id=sid,
                        skill_name=sname,
                        local_path=lpath,
                        astro_hash=cur_hash,
                        local_hash=lhash,
                        base_hash=base_hash,
                        local_skill_md=lpkg["skill_md"],
                        local_files=lpkg["files"],
                    )
                    stats["conflicts"] += 1
                else:
                    raise
            continue

        if rhash != base_hash and lhash == base_hash:
            # Astro changed, local unchanged -> pull to original local path
            full = client.get_skill(sid)
            backup_local_dir(Path(lpath), sname)
            write_local_package(Path(lpath), full["skill_md"], full.get("files") or [])
            rec["last_synced_hash"] = full["package_hash"]
            rec["name"] = full["name"]
            rec["updated_at"] = _now_iso()
            save_state(state)
            stats["updated_local"] += 1
            continue

        # Both changed differently -> preserve both & report conflict to Astro
        client.report_conflict(
            collection_id=collection_id,
            skill_id=sid,
            skill_name=sname,
            local_path=lpath,
            astro_hash=rhash,
            local_hash=lhash,
            base_hash=base_hash,
            local_skill_md=lpkg["skill_md"],
            local_files=lpkg["files"],
        )
        stats["conflicts"] += 1

    # ── Phase 3: Newly discovered local skills ─────────────────────────────
    tracked_ids = {int(rec["skill_id"]) for rec in tracked.values()}
    unlinked_ids = {
        int(rec["skill_id"]) for rec in unlinked.values() if rec.get("skill_id") is not None
    }

    for lpath, lpkg in local_pkgs.items():
        if lpath in tracked:
            continue
        if lpath in unlinked:
            continue
        if lpath in tombstones:
            continue

        sname = lpkg["name"]
        lhash = lpkg["package_hash"]
        existing_remote = remote_by_name.get(sname)

        if existing_remote is not None:
            sid = int(existing_remote["id"])
            rhash = existing_remote["package_hash"]
            if rhash == lhash:
                # Identical package: link without duplicating
                tracked[lpath] = {
                    "skill_id": sid,
                    "name": sname,
                    "last_synced_hash": lhash,
                    "updated_at": _now_iso(),
                }
                tracked_ids.add(sid)
                save_state(state)
                stats["linked"] += 1
            else:
                # Same name, different content: preserve both & flag conflict
                client.report_conflict(
                    collection_id=collection_id,
                    skill_id=sid,
                    skill_name=sname,
                    local_path=lpath,
                    astro_hash=rhash,
                    local_hash=lhash,
                    base_hash=None,
                    local_skill_md=lpkg["skill_md"],
                    local_files=lpkg["files"],
                )
                stats["conflicts"] += 1
            continue

        # Upload new local skill to Astro collection
        try:
            created = client.create_skill(lpkg["skill_md"], lpkg["files"], collection_id)
            sid = int(created["id"])
            tracked[lpath] = {
                "skill_id": sid,
                "name": created["name"],
                "last_synced_hash": created["package_hash"],
                "updated_at": _now_iso(),
            }
            tracked_ids.add(sid)
            remote_by_id[sid] = created
            remote_by_name[created["name"]] = created
            save_state(state)
            stats["uploaded"] += 1
        except AstroAPIError as e:
            print(f"[warn] Could not upload '{sname}' ({lpath}): {e.detail}")

    # ── Phase 4: Newly added Astro collection skills -> download to Hermes ─
    for sid, remote_summary in remote_by_id.items():
        if sid in tracked_ids or sid in unlinked_ids:
            continue
        sname = remote_summary["name"]
        target_dir = skills_dir / sname
        abs_target = os.path.abspath(str(target_dir))

        if abs_target in local_pkgs:
            # Already handled as conflict or link above
            continue

        full = client.get_skill(sid)
        if target_dir.exists():
            backup_local_dir(target_dir, sname)
        write_local_package(target_dir, full["skill_md"], full.get("files") or [])
        tracked[abs_target] = {
            "skill_id": sid,
            "name": full["name"],
            "last_synced_hash": full["package_hash"],
            "updated_at": _now_iso(),
        }
        tracked_ids.add(sid)
        save_state(state)
        stats["downloaded"] += 1

    return stats


def format_stats(stats: dict[str, int]) -> str:
    parts = [
        f"uploaded={stats['uploaded']}",
        f"downloaded={stats['downloaded']}",
        f"updated_astro={stats['updated_astro']}",
        f"updated_local={stats['updated_local']}",
        f"linked={stats['linked']}",
        f"resolved={stats['resolved']}",
        f"conflicts={stats['conflicts']}",
    ]
    if stats["removed_local"]:
        parts.append(f"removed_local={stats['removed_local']}")
    if stats["removed_astro"]:
        parts.append(f"removed_astro={stats['removed_astro']}")
    if stats["unlinked"]:
        parts.append(f"unlinked={stats['unlinked']}")
    return ", ".join(parts)


# ── Interactive Init Command ───────────────────────────────────────────────


def cmd_init(assume_yes: bool = False) -> int:
    cfg = load_config()
    hermes_home = Path(cfg["hermes_home"])
    skills_dir = cfg["skills_dir"]

    # Detect any configured external skill directories and let user include them
    detected_ext = [
        d for d in detect_hermes_external_dirs(hermes_home) if d != skills_dir
    ]
    extra_dirs: list[str] = list(cfg.get("extra_dirs") or [])
    for ext in detected_ext:
        if ext in extra_dirs:
            continue
        if assume_yes:
            extra_dirs.append(ext)
        else:
            ans = prompt_tty(
                f"Detected external Hermes skills directory: {ext}\n"
                "Include this directory in sync? [y/N]: ",
                default="n",
            )
            if ans.lower() in ("y", "yes"):
                extra_dirs.append(ext)
    cfg["extra_dirs"] = extra_dirs
    save_config(cfg)

    roots = _all_scan_roots(cfg)
    local_pkgs, skipped_dirs, exclusions = discover_local_skills(roots)

    agent = str(cfg.get("agent") or "default")
    client = AstroClient(cfg["base_url"], cfg.get("api_key", ""), agent)
    collection = client.get_collection(int(cfg["collection_id"]))
    remote_skills = client.list_collection_skills(int(cfg["collection_id"]))

    print()
    print("=== Astro Skills Sync Preview ===")
    print(f"Destination URL:   {cfg['base_url']}")
    print(f"Collection:        {collection['name']} (ID {collection['id']})")
    print(f"Agent:             {agent}")
    print("Source directories:")
    for r in roots:
        print(f"  - {r}")
    print(f"Local packages:    {len(local_pkgs)}")
    print(f"Astro packages:    {len(remote_skills)}")

    if skipped_dirs:
        print(f"\nSkipped / unreadable directories ({len(skipped_dirs)}):")
        for s in skipped_dirs[:20]:
            print(f"  - {s}")
        if len(skipped_dirs) > 20:
            print(f"  ... and {len(skipped_dirs) - 20} more")

    if exclusions:
        print(f"\nExcluded files / directories flagged for review ({len(exclusions)}):")
        for ex in exclusions[:20]:
            print(f"  - {ex}")
        if len(exclusions) > 20:
            print(f"  ... and {len(exclusions) - 20} more")

    if not assume_yes:
        ans = prompt_tty("\nProceed with initial two-way sync? [Y/n]: ", default="y")
        if ans.lower() not in ("", "y", "yes"):
            print("Sync cancelled. No files were uploaded or modified.")
            return 0

    stats = run_sync(cfg, interactive=True)
    print(f"\nFirst sync complete: {format_stats(stats)}")
    if stats["conflicts"] > 0:
        print(
            f"Note: {stats['conflicts']} conflict(s) were preserved on both sides. "
            "Open the Skills screen in Astro to choose Keep Astro or Keep local."
        )
    return 0


def cmd_sync(interactive: bool = False) -> int:
    cfg = load_config()
    stats = run_sync(cfg, interactive=interactive)
    print(f"Sync complete: {format_stats(stats)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Astro <-> Hermes two-way Agent Skills sync")
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="Preview and run initial two-way import/sync")
    p_init.add_argument("--yes", action="store_true", help="Skip interactive confirmation")

    p_sync = sub.add_parser("sync", help="Run two-way sync pass")
    p_sync.add_argument(
        "--interactive", action="store_true", help="Prompt on local skill deletions"
    )

    args = parser.parse_args()

    ASTRO_DIR.mkdir(parents=True, exist_ok=True)
    with open(LOCK_PATH, "w", encoding="utf-8") as lock_fd:
        try:
            fcntl.flock(lock_fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Another Astro skills sync is already running; skipping.")
            return 0

        try:
            if args.command == "init":
                return cmd_init(assume_yes=args.yes)
            return cmd_sync(interactive=args.interactive)
        except AstroAPIError as e:
            print(f"Sync deferred (Astro API error): {e}", file=sys.stderr)
            return 1
        finally:
            fcntl.flock(lock_fd.fileno(), fcntl.LOCK_UN)


if __name__ == "__main__":
    sys.exit(main())
