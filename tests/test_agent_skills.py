"""Tests for Agent Skills registry (agentskills.io open format) and skill tasks."""

from __future__ import annotations

import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

import src.markdowns as markdowns_mod
from src.agent_skills import (
    AmbiguousSkillError,
    assign_skill_task,
    create_agent,
    create_collection,
    create_skill,
    create_skill_task,
    delete_agent,
    delete_skill,
    export_registry_zip,
    export_skill_zip,
    get_skill_by_name,
    get_skill_full,
    import_skills_zip,
    list_agents,
    list_skill_tasks,
    list_skills,
    list_sync_conflicts,
    parse_skill_md,
    render_skill_md,
    resolve_skill,
    update_agent,
    upsert_skill_file,
    upsert_skill_from_md,
    upsert_sync_conflict,
    validate_skill_file_path,
    validate_skill_name,
)


class AgentSkillsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_db = markdowns_mod.DB_PATH
        self._orig_schema_ready = markdowns_mod._schema_ready
        markdowns_mod.DB_PATH = Path(self._tmp.name) / "astro_test.db"
        markdowns_mod._schema_ready = False

    def tearDown(self) -> None:
        markdowns_mod.DB_PATH = self._orig_db
        markdowns_mod._schema_ready = self._orig_schema_ready
        self._tmp.cleanup()

    def test_validate_skill_name_rules(self) -> None:
        self.assertEqual(validate_skill_name("pdf-processing"), "pdf-processing")
        self.assertEqual(validate_skill_name("a"), "a")
        self.assertEqual(validate_skill_name("data-analysis-2"), "data-analysis-2")

        for bad in [
            "",
            "PDF-Processing",
            "-leading",
            "trailing-",
            "double--hyphen",
            "has space",
            "has_underscore",
            "a" * 65,
        ]:
            with self.assertRaises(ValueError):
                validate_skill_name(bad)

    def test_validate_skill_file_path_rules(self) -> None:
        self.assertEqual(validate_skill_file_path("scripts/extract.py"), "scripts/extract.py")
        self.assertEqual(
            validate_skill_file_path("./references/REFERENCE.md"), "references/REFERENCE.md"
        )

        for bad in ["", "/abs/path.py", "../escape.py", "a/../b.py", "SKILL.md", "skill.md", "dir/"]:
            with self.assertRaises(ValueError):
                validate_skill_file_path(bad)

    def test_skill_md_round_trip(self) -> None:
        raw = render_skill_md(
            name="pdf-processing",
            description="Extract PDF text, fill forms, merge files.",
            license="Apache-2.0",
            compatibility="Requires Python 3.12+",
            metadata={"author": "example-org", "version": "1.0"},
            allowed_tools="Bash(git:*) Read",
            body="# PDF Processing\n\nUse `scripts/extract.py`.\n",
        )
        self.assertIn("allowed-tools: Bash(git:*) Read", raw)
        parsed = parse_skill_md(raw)
        self.assertEqual(parsed["name"], "pdf-processing")
        self.assertEqual(parsed["description"], "Extract PDF text, fill forms, merge files.")
        self.assertEqual(parsed["license"], "Apache-2.0")
        self.assertEqual(parsed["compatibility"], "Requires Python 3.12+")
        self.assertEqual(parsed["metadata"], {"author": "example-org", "version": "1.0"})
        self.assertEqual(parsed["allowed_tools"], "Bash(git:*) Read")
        self.assertIn("# PDF Processing", parsed["body"])

    def test_crud_files_zip_and_tasks(self) -> None:
        skill = create_skill(
            name="code-review",
            description="Perform thorough code reviews with security checks.",
            license="MIT",
            body="# Code Review\n\nCheck edge cases.",
            files=[{"path": "references/CHECKLIST.md", "content": "- Check auth\n"}],
        )
        self.assertIsNotNone(skill.id)
        upsert_skill_file(skill.id, "scripts/lint.py", "print('ok')\n")

        summaries = list_skills()
        self.assertEqual(len(summaries), 1)
        self.assertEqual(summaries[0]["name"], "code-review")
        self.assertEqual(summaries[0]["file_count"], 2)

        # Create unassigned task, then assign to skill
        task = create_skill_task(title="Add Python 3.13 check", description="Update checklist")
        self.assertIsNone(task["skill_id"])
        assigned = assign_skill_task(task["id"], skill.id)
        self.assertEqual(assigned["skill_id"], skill.id)
        self.assertEqual(assigned["skill_name"], "code-review")

        full = get_skill_full("code-review")
        self.assertIsNotNone(full)
        self.assertEqual(len(full["files"]), 2)
        self.assertEqual(len(full["tasks"]), 1)

        # Export single skill zip & registry zip, delete, then re-import
        filename, zbytes = export_skill_zip("code-review")
        self.assertEqual(filename, "code-review.zip")
        with zipfile.ZipFile(io.BytesIO(zbytes)) as zf:
            names = set(zf.namelist())
            self.assertIn("code-review/SKILL.md", names)
            self.assertIn("code-review/references/CHECKLIST.md", names)
            self.assertIn("code-review/scripts/lint.py", names)

        reg_zip = export_registry_zip()
        self.assertGreater(len(reg_zip), 0)

        # Deleting skill unassigns tasks instead of deleting them
        self.assertTrue(delete_skill("code-review"))
        remaining_tasks = list_skill_tasks(unassigned_only=True)
        self.assertEqual(len(remaining_tasks), 1)
        self.assertEqual(remaining_tasks[0]["id"], task["id"])

        # Re-import from zip
        imported = import_skills_zip(zbytes)
        self.assertEqual(len(imported), 1)
        self.assertEqual(imported[0]["name"], "code-review")
        self.assertEqual(imported[0]["file_count"], 2)

        # Directory mismatch in zip should fail per agentskills.io spec
        bad_buf = io.BytesIO()
        with zipfile.ZipFile(bad_buf, "w") as zf:
            zf.writestr(
                "wrong-dir/SKILL.md",
                "---\nname: right-name\ndescription: Mismatched dir\n---\n",
            )
        with self.assertRaisesRegex(ValueError, "must match SKILL.md name"):
            import_skills_zip(bad_buf.getvalue())

    def test_api_endpoints(self) -> None:
        from src.api import app

        client = TestClient(app)

        # Create via raw SKILL.md
        res = client.post(
            "/api/agent-skills",
            json={
                "skill_md": (
                    "---\n"
                    "name: data-analysis\n"
                    "description: Analyze CSV and Parquet datasets.\n"
                    "allowed-tools: Bash(python:*) Read\n"
                    "---\n\n"
                    "Use pandas.\n"
                )
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        created = res.json()
        self.assertEqual(created["name"], "data-analysis")

        # Pull raw SKILL.md
        md_res = client.get("/api/agent-skills/data-analysis/SKILL.md")
        self.assertEqual(md_res.status_code, 200)
        self.assertIn("name: data-analysis", md_res.text)

        # Add file via API
        file_res = client.put(
            "/api/agent-skills/data-analysis/files/scripts/analyze.py",
            json={"content": "import sys\n"},
        )
        self.assertEqual(file_res.status_code, 200)
        self.assertEqual(file_res.json()["path"], "scripts/analyze.py")

        # Create and assign a task via API
        t_res = client.post(
            "/api/agent-skill-tasks",
            json={
                "title": "Benchmark large CSVs",
                "description": "Test 1GB file",
                "skill_id": created["id"],
                "status": "in_progress",
            },
        )
        self.assertEqual(t_res.status_code, 201)
        task = t_res.json()
        self.assertEqual(task["skill_name"], "data-analysis")
        self.assertEqual(task["status"], "in_progress")

        # Update skill via API
        upd = client.put(
            f"/api/agent-skills/{created['id']}",
            json={"description": "Analyze CSV, JSON, and Parquet datasets."},
        )
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(
            upd.json()["description"], "Analyze CSV, JSON, and Parquet datasets."
        )

    def test_mcp_tools(self) -> None:
        from src import mcp_server

        added = mcp_server.add_agent_skill(
            name="release-notes",
            description="Draft changelog and release notes from commits.",
            body="# Release Notes\n\nGroup by feature and fix.",
        )
        self.assertIsInstance(added, dict)
        self.assertEqual(added["name"], "release-notes")

        pulled = mcp_server.pull_agent_skill("release-notes")
        self.assertIsInstance(pulled, dict)
        self.assertIn("name: release-notes", pulled["skill_md"])

        task = mcp_server.create_agent_skill_task(
            title="Automate tag comparison",
            skill_ref="release-notes",
        )
        self.assertIsInstance(task, dict)
        self.assertEqual(task["skill_name"], "release-notes")

    def test_unknown_frontmatter_and_files_preserved_on_form_save(self) -> None:
        from src.agent_skills import update_skill

        raw = (
            "---\n"
            "name: hermes-custom\n"
            "description: Skill with custom Hermes metadata.\n"
            "hermes-category: ops/deploy\n"
            "custom-flags:\n"
            "  - fast\n"
            "  - safe\n"
            "---\n\n"
            "# Original Body\n"
        )
        from src.agent_skills import upsert_skill_from_md

        skill, created = upsert_skill_from_md(
            raw,
            files=[{"path": "scripts/deploy.sh", "content": "#!/bin/sh\necho hi\n"}],
        )
        self.assertTrue(created)
        assert skill.id is not None

        # Simulate editing description in Astro's structured form editor (without passing files or extra_frontmatter)
        update_skill(skill.id, description="Updated description in UI.")
        full = get_skill_full(skill.id)
        assert full is not None
        self.assertEqual(full["description"], "Updated description in UI.")
        self.assertEqual(full["extra_frontmatter"]["hermes-category"], "ops/deploy")
        self.assertEqual(full["extra_frontmatter"]["custom-flags"], ["fast", "safe"])
        self.assertIn("hermes-category: ops/deploy", full["skill_md"])
        self.assertEqual(len(full["files"]), 1)
        self.assertEqual(full["files"][0]["path"], "scripts/deploy.sh")

    def test_collections_expected_hash_conflicts_and_hermes_endpoints(self) -> None:
        from src.api import app
        from src.hermes_sync import astro_skills_sync as sync_mod

        client = TestClient(app)

        # Default collection seeded by migration 054
        colls = client.get("/api/agent-skill-collections").json()
        self.assertGreaterEqual(len(colls), 1)

        # Create a new collection
        c_res = client.post(
            "/api/agent-skill-collections",
            json={"name": "Hermes VM", "description": "Synced with Hermes"},
        )
        self.assertEqual(c_res.status_code, 201)
        coll_id = c_res.json()["id"]

        # Create skill inside collection
        s_res = client.post(
            "/api/agent-skills",
            json={
                "skill_md": "---\nname: sync-test\ndescription: Test sync package.\n---\n\nHello\n",
                "files": [{"path": "references/guide.md", "content": "Guide\n"}],
                "collection_id": coll_id,
            },
        )
        self.assertEqual(s_res.status_code, 201)
        skill = s_res.json()

        # Verify Astro and Hermes sync utility compute identical package hash
        client_hash = sync_mod.compute_package_hash(skill["skill_md"], skill["files"])
        self.assertEqual(skill["package_hash"], client_hash)

        # Optimistic lock: stale expected_hash returns 409 Conflict
        stale = client.put(
            f"/api/agent-skills/{skill['id']}",
            json={"description": "Should fail", "expected_hash": "deadbeef"},
        )
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["current_hash"], skill["package_hash"])

        # Correct expected_hash succeeds
        ok_upd = client.put(
            f"/api/agent-skills/{skill['id']}",
            json={
                "skill_md": "---\nname: sync-test\ndescription: Updated.\n---\n\nHello v2\n",
                "files": [{"path": "references/guide.md", "content": "Guide v2\n"}],
                "expected_hash": skill["package_hash"],
            },
        )
        self.assertEqual(ok_upd.status_code, 200)
        self.assertNotEqual(ok_upd.json()["package_hash"], skill["package_hash"])

        # Removing from collection does NOT delete the skill
        rm = client.delete(f"/api/agent-skill-collections/{coll_id}/skills/{skill['id']}")
        self.assertEqual(rm.status_code, 200)
        self.assertEqual(client.get(f"/api/agent-skills/{skill['id']}").status_code, 200)
        self.assertEqual(
            client.get(f"/api/agent-skill-collections/{coll_id}/skills").json(), []
        )

        # Report and resolve a conflict
        rep = client.post(
            f"/api/agent-skill-collections/{coll_id}/conflicts",
            json={
                "skill_id": skill["id"],
                "skill_name": "sync-test",
                "local_path": "/home/hermes/.hermes/skills/sync-test",
                "astro_hash": ok_upd.json()["package_hash"],
                "local_hash": "localhash123",
                "base_hash": skill["package_hash"],
                "local_skill_md": "---\nname: sync-test\ndescription: Local.\n---\n",
                "local_files": [],
            },
        )
        self.assertEqual(rep.status_code, 201)
        conflict_id = rep.json()["id"]
        self.assertEqual(len(client.get("/api/agent-skill-conflicts").json()), 1)

        res_c = client.post(
            f"/api/agent-skill-conflicts/{conflict_id}/resolve",
            json={"resolution": "keep_astro"},
        )
        self.assertEqual(res_c.status_code, 200)
        self.assertEqual(res_c.json()["resolution"], "keep_astro")
        self.assertEqual(len(client.get("/api/agent-skill-conflicts").json()), 0)
        self.assertEqual(
            len(client.get("/api/agent-skill-conflicts?include_resolved=true").json()), 1
        )

        # Reverse-proxy public URL detection & installer endpoints
        info = client.get(
            "/api/agent-skills/hermes/connect-info",
            headers={
                "X-Forwarded-Proto": "https",
                "X-Forwarded-Host": "astro.example.com:8443",
                "X-Forwarded-Prefix": "/astro",
            },
        )
        self.assertEqual(info.status_code, 200)
        self.assertEqual(info.json()["public_url"], "https://astro.example.com:8443/astro")

        # Installer and sync utility are downloadable even when API key auth is enabled
        markdowns_mod.set_setting("api_key", "test-secret-key")
        try:
            self.assertEqual(
                client.get("/api/agent-skills/hermes/install.sh").status_code, 200
            )
            self.assertEqual(
                client.get("/api/agent-skills/hermes/astro_skills_sync.py").status_code,
                200,
            )
            self.assertEqual(client.get("/api/agent-skills").status_code, 401)
        finally:
            markdowns_mod.set_setting("api_key", "")

    def test_hermes_local_discovery_and_exclusions(self) -> None:
        from src.hermes_sync import astro_skills_sync as sync_mod

        root = Path(self._tmp.name) / "hermes_skills"
        pkg_dir = root / "category-a" / "my-skill"
        (pkg_dir / "scripts").mkdir(parents=True)
        (pkg_dir / "SKILL.md").write_text(
            "---\nname: my-skill\ndescription: Nested skill.\n---\n\nBody\n",
            encoding="utf-8",
        )
        (pkg_dir / "scripts" / "run.py").write_text("print(1)\n", encoding="utf-8")
        (pkg_dir / ".env").write_text("SECRET=123\n", encoding="utf-8")
        (pkg_dir / ".git").mkdir()
        (pkg_dir / ".git" / "config").write_text("[core]\n", encoding="utf-8")

        # Symlink escaping outside package must be excluded
        outside = Path(self._tmp.name) / "outside.txt"
        outside.write_text("secret outside", encoding="utf-8")
        (pkg_dir / "escape.txt").symlink_to(outside)

        pkgs, skipped, exclusions = sync_mod.discover_local_skills([str(root)])
        self.assertEqual(len(pkgs), 1)
        pkg = next(iter(pkgs.values()))
        self.assertEqual(pkg["name"], "my-skill")
        self.assertEqual([f["path"] for f in pkg["files"]], ["scripts/run.py"])
        self.assertTrue(any(".env" in ex for ex in exclusions))
        self.assertTrue(any("escape.txt" in ex for ex in exclusions))
        self.assertEqual(skipped, [])


if __name__ == "__main__":
    unittest.main()


SUMMARIZE_MD = (
    "---\n"
    "name: summarize\n"
    "description: Summarize long documents into bullet points.\n"
    "---\n\n"
    "Summarize carefully.\n"
)


class AgentOwnershipTest(unittest.TestCase):
    """Skills belong to an agent; names are unique per (owner, name)."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_db = markdowns_mod.DB_PATH
        self._orig_schema_ready = markdowns_mod._schema_ready
        markdowns_mod.DB_PATH = Path(self._tmp.name) / "astro_owner_test.db"
        markdowns_mod._schema_ready = False

    def tearDown(self) -> None:
        markdowns_mod.DB_PATH = self._orig_db
        markdowns_mod._schema_ready = self._orig_schema_ready
        self._tmp.cleanup()

    def test_default_agent_and_registry_rules(self) -> None:
        slugs = [a["slug"] for a in list_agents()]
        self.assertIn("default", slugs)

        hermes = create_agent("hermes-main", name="Hermes main")
        self.assertEqual(hermes["name"], "Hermes main")
        self.assertFalse(hermes["is_default"])

        renamed = update_agent("hermes-main", name="Hermes")
        self.assertIsNotNone(renamed)
        self.assertEqual(renamed["name"], "Hermes")

        with self.assertRaises(ValueError):
            create_agent("hermes-main")  # duplicate slug
        with self.assertRaises(ValueError):
            create_agent("2024")  # digit-only slugs are reserved for IDs
        with self.assertRaises(ValueError):
            create_agent("Not Valid")

        with self.assertRaises(ValueError):
            delete_agent("default")

        create_skill(
            name="owned-skill",
            description="Owned by hermes.",
            agent="hermes-main",
        )
        with self.assertRaises(ValueError):
            delete_agent("hermes-main")  # still owns a skill

        self.assertTrue(delete_skill("owned-skill", agent="hermes-main"))
        self.assertTrue(delete_agent("hermes-main"))
        self.assertIsNone(update_agent("hermes-main", name="gone"))

    def test_same_name_allowed_per_owner_and_lookups_are_scoped(self) -> None:
        alpha = create_skill(
            name="summarize", description="Alpha summaries.", agent="alpha", body="A"
        )
        beta = create_skill(
            name="summarize", description="Beta summaries.", agent="beta", body="B"
        )
        self.assertNotEqual(alpha.id, beta.id)
        self.assertEqual(alpha.owner_agent, "alpha")
        self.assertEqual(beta.owner_agent, "beta")

        with self.assertRaises(ValueError):
            create_skill(name="summarize", description="Duplicate", agent="alpha")

        # An unscoped name lookup must not silently pick one owner.
        with self.assertRaises(AmbiguousSkillError):
            get_skill_by_name("summarize")
        with self.assertRaises(AmbiguousSkillError):
            resolve_skill("summarize")

        self.assertEqual(resolve_skill("summarize", agent="beta").id, beta.id)
        self.assertIsNone(resolve_skill("summarize", agent="ghost"))

        self.assertEqual(
            [s["name"] for s in list_skills(agent="alpha")], ["summarize"]
        )
        self.assertEqual(
            [s["owner_agent"] for s in list_skills(agent="alpha")], ["alpha"]
        )
        self.assertEqual(list_skills(agent="ghost"), [])
        self.assertEqual(len(list_skills()), 2)

    def test_upsert_and_delete_only_touch_the_owner_namespace(self) -> None:
        alpha = create_skill(name="summarize", description="Alpha.", agent="alpha")
        beta = create_skill(name="summarize", description="Beta.", agent="beta")

        updated, created = upsert_skill_from_md(
            SUMMARIZE_MD.replace("Summarize long documents", "Beta v2 summaries"),
            agent="beta",
        )
        self.assertFalse(created)
        self.assertEqual(updated.id, beta.id)
        self.assertEqual(updated.description, "Beta v2 summaries into bullet points.")
        self.assertEqual(get_skill_full(alpha.id or 0)["description"], "Alpha.")

        self.assertTrue(delete_skill("summarize", agent="alpha"))
        self.assertIsNone(get_skill_full(alpha.id or 0))
        self.assertIsNotNone(get_skill_full(beta.id or 0))

    def test_unscoped_writes_use_default_agent(self) -> None:
        skill = create_skill(name="plain-skill", description="No agent given.")
        self.assertEqual(skill.owner_agent, "default")
        created, is_new = upsert_skill_from_md(
            "---\nname: md-skill\ndescription: From markdown.\n---\n\nBody.\n"
        )
        self.assertTrue(is_new)
        self.assertEqual(created.owner_agent, "default")

    def test_zip_import_and_export_respect_owner(self) -> None:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("summarize/SKILL.md", SUMMARIZE_MD)
        imported = import_skills_zip(buf.getvalue(), agent="gamma")
        self.assertEqual(imported[0]["name"], "summarize")
        self.assertEqual(resolve_skill("summarize", agent="gamma").owner_agent, "gamma")

        exported_names = zipfile.ZipFile(io.BytesIO(export_registry_zip(agent="gamma"))).namelist()
        self.assertEqual(exported_names, ["summarize/SKILL.md"])
        filename, _ = export_skill_zip("summarize", agent="gamma")
        self.assertEqual(filename, "summarize.zip")

    def test_sync_conflicts_are_scoped_per_agent(self) -> None:
        coll = create_collection("Shared")
        path = "/home/vscode/.hermes/skills/summarize"
        for agent in ("alpha", "beta"):
            upsert_sync_conflict(
                collection_id=coll["id"],
                skill_id=None,
                skill_name="summarize",
                local_path=path,
                astro_hash="a1",
                local_hash="l1",
                local_skill_md=SUMMARIZE_MD,
                agent=agent,
            )
        everyone = list_sync_conflicts(collection_id=coll["id"])
        self.assertEqual(sorted(c["agent"] for c in everyone), ["alpha", "beta"])
        only_alpha = list_sync_conflicts(collection_id=coll["id"], agent="alpha")
        self.assertEqual([c["agent"] for c in only_alpha], ["alpha"])
        self.assertEqual(list_sync_conflicts(collection_id=coll["id"], agent="ghost"), [])

    def test_api_agent_scope_via_query_and_header(self) -> None:
        from src.api import app

        client = TestClient(app)

        res = client.post("/api/agents", json={"slug": "hermes-main", "name": "Hermes"})
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(client.post("/api/agents", json={"slug": "hermes-main"}).status_code, 400)
        self.assertEqual(client.post("/api/agents", json={"slug": "Bad Slug"}).status_code, 400)

        res = client.post("/api/agent-skills?agent=hermes-main", json={"skill_md": SUMMARIZE_MD})
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(res.json()["owner_agent"], "hermes-main")

        # Same name under another agent (header) is allowed.
        res = client.post(
            "/api/agent-skills",
            json={"skill_md": SUMMARIZE_MD},
            headers={"X-Astro-Agent": "other-bot"},
        )
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(res.json()["owner_agent"], "other-bot")

        # Ambiguous unscoped name -> 409; scoping resolves it.
        self.assertEqual(client.get("/api/agent-skills/summarize").status_code, 409)
        scoped = client.get("/api/agent-skills/summarize?agent=hermes-main")
        self.assertEqual(scoped.status_code, 200)
        self.assertEqual(scoped.json()["owner_agent"], "hermes-main")
        header_scoped = client.get(
            "/api/agent-skills/summarize", headers={"X-Astro-Agent": "other-bot"}
        )
        self.assertEqual(header_scoped.json()["owner_agent"], "other-bot")

        listed = client.get(
            "/api/agent-skills", headers={"X-Astro-Agent": "hermes-main"}
        ).json()
        self.assertEqual([s["owner_agent"] for s in listed], ["hermes-main"])
        self.assertEqual(client.get("/api/agent-skills?agent=Bad%20Slug").status_code, 400)
        self.assertEqual(client.get("/api/agent-skills?agent=nobody").json(), [])

        # Agents that own skills cannot be deleted; renaming works.
        self.assertEqual(client.delete("/api/agents/hermes-main").status_code, 409)
        self.assertEqual(
            client.put("/api/agents/hermes-main", json={"name": "Hermes v2"}).json()["name"],
            "Hermes v2",
        )
        self.assertEqual(client.delete("/api/agents/default").status_code, 409)

    def test_api_collection_sync_routes_use_agent_header(self) -> None:
        from src.api import app

        client = TestClient(app)
        coll = client.post("/api/agent-skill-collections", json={"name": "Hermes"}).json()
        skill_alpha = client.post(
            "/api/agent-skills?agent=alpha",
            json={"skill_md": SUMMARIZE_MD, "collection_id": coll["id"]},
        )
        self.assertEqual(skill_alpha.status_code, 201, skill_alpha.text)
        client.post(
            "/api/agent-skills?agent=beta",
            json={"skill_md": SUMMARIZE_MD.replace("summarize", "other-skill")},
        )
        # Collection members for the sync client come back filtered by its agent header.
        members = client.get(
            f"/api/agent-skill-collections/{coll['id']}/skills",
            headers={"X-Astro-Agent": "alpha"},
        ).json()
        self.assertEqual([m["name"] for m in members], ["summarize"])

        conflict = client.post(
            f"/api/agent-skill-collections/{coll['id']}/conflicts",
            json={
                "skill_name": "summarize",
                "local_path": "/home/vscode/.hermes/skills/summarize",
                "astro_hash": "a",
                "local_hash": "b",
                "local_skill_md": SUMMARIZE_MD,
            },
            headers={"X-Astro-Agent": "alpha"},
        )
        self.assertEqual(conflict.status_code, 201, conflict.text)
        self.assertEqual(conflict.json()["agent"], "alpha")
        beta_view = client.get(
            f"/api/agent-skill-conflicts?collection_id={coll['id']}",
            headers={"X-Astro-Agent": "beta"},
        ).json()
        self.assertEqual(beta_view, [])

    def test_mcp_tools_take_agent_argument(self) -> None:
        from src import mcp_server

        added = mcp_server.add_agent_skill(
            skill_md=SUMMARIZE_MD, agent="alpha"
        )
        self.assertIsInstance(added, dict)
        self.assertEqual(added["owner_agent"], "alpha")
        mcp_server.add_agent_skill(skill_md=SUMMARIZE_MD, agent="beta")

        ambiguous = mcp_server.pull_agent_skill("summarize")
        self.assertIsInstance(ambiguous, str)
        self.assertIn("several agents", ambiguous)

        pulled = mcp_server.pull_agent_skill("summarize", agent="beta")
        self.assertIsInstance(pulled, dict)
        self.assertEqual(pulled["owner_agent"], "beta")

        self.assertEqual(
            [s["owner_agent"] for s in mcp_server.list_agent_skills(agent="alpha")],
            ["alpha"],
        )
        self.assertIn("alpha", [a["slug"] for a in mcp_server.list_agents()])
        self.assertIsInstance(mcp_server.list_agent_skills(agent="Bad Slug"), str)

        task = mcp_server.create_agent_skill_task(
            title="Summarize quarterly notes",
            skill_ref="summarize",
            agent="alpha",
        )
        self.assertIsInstance(task, dict)
        self.assertEqual(task["skill_name"], "summarize")

    def test_migration_055_keeps_children_and_moves_skills_to_default(self) -> None:
        import importlib
        import sqlite3

        from src.migrate import discover_migrations

        path = Path(self._tmp.name) / "migrate_055.db"
        conn = sqlite3.connect(str(path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        for version, _name, mod in discover_migrations():
            if version > 54:
                break
            mod.up(conn)
        conn.execute(
            "INSERT INTO agent_skills (name, description, body, created_at, updated_at) "
            "VALUES ('alpha', 'd', 'b', 't', 't')"
        )
        conn.execute(
            "INSERT INTO agent_skills (name, description, body, created_at, updated_at) "
            "VALUES ('beta', 'd', 'b', 't', 't')"
        )
        conn.execute(
            "INSERT INTO agent_skill_files (skill_id, path, content, created_at, updated_at) "
            "VALUES (1, 'scripts/a.py', 'x', 't', 't')"
        )
        conn.execute(
            "INSERT INTO agent_skill_collection_members (collection_id, skill_id, added_at) "
            "VALUES (1, 2, 't')"
        )
        conn.execute(
            "INSERT INTO agent_skill_tasks (title, status, skill_id, created_at, updated_at) "
            "VALUES ('t1', 'todo', 1, 't', 't')"
        )
        conn.execute(
            "INSERT INTO agent_skill_sync_conflicts (collection_id, skill_id, skill_name, "
            "local_path, astro_hash, local_hash, local_skill_md, created_at, updated_at) "
            "VALUES (1, 2, 'beta', '/p', 'a', 'b', 'md', 't', 't')"
        )
        conn.commit()

        mig = importlib.import_module("src.migrations.055_agent_owners")
        conn.execute("BEGIN EXCLUSIVE")
        mig.up(conn)
        conn.commit()
        # Re-running must be a no-op.
        conn.execute("BEGIN EXCLUSIVE")
        mig.up(conn)
        conn.commit()

        owners = {
            r["name"]: r["owner_agent_id"]
            for r in conn.execute("SELECT name, owner_agent_id FROM agent_skills")
        }
        default_id = conn.execute("SELECT id FROM agents WHERE is_default = 1").fetchone()[0]
        self.assertEqual(owners, {"alpha": default_id, "beta": default_id})
        self.assertEqual(
            conn.execute("SELECT COUNT(*) FROM agent_skill_files").fetchone()[0], 1
        )
        self.assertEqual(
            conn.execute("SELECT COUNT(*) FROM agent_skill_collection_members").fetchone()[0], 1
        )
        task = conn.execute("SELECT skill_id FROM agent_skill_tasks").fetchone()
        self.assertEqual(task["skill_id"], 1)
        conflict = conn.execute(
            "SELECT agent_id, skill_id FROM agent_skill_sync_conflicts"
        ).fetchone()
        self.assertEqual((conflict["agent_id"], conflict["skill_id"]), (default_id, 2))
        conn.close()
