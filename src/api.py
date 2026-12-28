"""FastAPI backend for Astro web UI."""

import logging
import os
import shutil
import tempfile
from typing import Annotated, Optional

from datetime import datetime, timezone

import fastapi
from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from starlette.background import BackgroundTask
from fastapi.staticfiles import StaticFiles
from pathlib import Path
from pydantic import BaseModel

from dotenv import load_dotenv

load_dotenv()

from src.backup import create_backup, estimate_backup_size, restore_backup
from src.canvas import CanvasAction, canvas_state
from src import column_actions
from src.dashboard import (
    create_dashboard_markdown_link,
    create_dashboard_widget,
    delete_dashboard_markdown_link,
    delete_dashboard_widget,
    list_dashboard_markdown_links,
    list_dashboard_widgets,
    markdown_link_to_dict,
    move_dashboard_markdown_link,
    move_dashboard_widget,
    reorder_dashboard_items,
    reorder_dashboard_widgets,
    update_dashboard_markdown_link_color,
    update_dashboard_widget,
    update_dashboard_widget_color,
    upsert_dashboard_widget,
    widget_to_dict,
)
from src.agent_skills import (
    AmbiguousSkillError,
    PackageHashConflictError,
    add_skill_to_collection as add_agent_skill_to_collection,
    create_agent,
    create_collection as create_agent_skill_collection,
    create_skill as create_agent_skill,
    create_skill_task as create_agent_skill_task,
    delete_agent,
    delete_collection as delete_agent_skill_collection,
    delete_skill as delete_agent_skill,
    delete_skill_file as delete_agent_skill_file,
    delete_skill_task as delete_agent_skill_task,
    delete_sync_conflict as delete_agent_skill_conflict,
    effective_skill_md,
    export_registry_zip as export_agent_skills_registry_zip,
    export_skill_zip as export_agent_skill_zip,
    get_collection as get_agent_skill_collection,
    get_skill_file as get_agent_skill_file,
    get_skill_full as get_agent_skill_full,
    get_skill_task as get_agent_skill_task,
    import_skills_zip as import_agent_skills_zip,
    list_agents,
    list_collections as list_agent_skill_collections,
    list_skill_files as list_agent_skill_files,
    list_skill_tasks as list_agent_skill_tasks,
    list_skills as list_agent_skills,
    list_sync_conflicts as list_agent_skill_conflicts,
    parse_skill_md,
    remove_skill_from_collection as remove_agent_skill_from_collection,
    resolve_skill as resolve_agent_skill,
    resolve_sync_conflict as resolve_agent_skill_conflict,
    skill_file_to_dict as agent_skill_file_to_dict,
    update_agent,
    update_collection as update_agent_skill_collection,
    update_skill as update_agent_skill,
    validate_agent_slug,
    update_skill_task as update_agent_skill_task,
    upsert_skill_file as upsert_agent_skill_file,
    upsert_skill_from_md as upsert_agent_skill_from_md,
    upsert_sync_conflict as upsert_agent_skill_conflict,
)
from src.python_tasks import (
    create_python_task,
    delete_python_task,
    get_python_task,
    list_python_tasks,
    python_task_to_dict,
    update_python_task,
)
from src.scripts import (
    create_script,
    delete_script,
    get_script,
    list_scripts,
    move_script_to_universe,
    script_to_dict,
    update_script,
)
from src.ingest import SUPPORTED_EXTENSIONS, chunk_documents, load_document
from src.markdowns import (
    list_explorer_items,
    set_header_pin,
    IMAGES_DIR,
    agent_task_to_dict,
    add_markdown_image,
    category_to_dict,
    create_agent_task,
    create_category,
    create_link,
    create_markdown,
    create_universe,
    delete_agent_task,
    delete_all_markdown_images,
    delete_category,
    delete_document_meta,
    delete_link,
    delete_markdown,
    delete_markdown_image,
    delete_universe,
    get_agent_task,
    get_all_document_categories,
    get_all_document_meta,
    get_document_paths_for_category,
    get_document_pinned,
    set_category_browse_position,
    list_category_browse_positions,
    get_uncategorized_browse_position,
    set_uncategorized_browse_position,
    normalize_browse_content_type,
    get_link,
    get_markdown,
    get_universe,
    get_universe_document_paths,
    get_universe_markdown_ids,
    list_agent_tasks,
    list_links,
    list_categories,
    list_markdown_images,
    list_markdowns,
    list_synced_links,
    category_in_universe,
    list_universes,
    link_to_dict,
    markdown_image_to_dict,
    markdown_to_dict,
    move_category,
    move_category_to_parent,
    move_category_to_root,
    move_diagram_to_universe,
    move_link_to_universe,
    move_markdown_to_universe,
    move_table_to_universe,
    reorder_links,
    update_category,
    rename_universe,
    set_document_category,
    set_document_universe,
    set_link_synced,
    get_setting,
    set_setting,
    universe_to_dict,
    update_agent_task,
    update_link,
    update_markdown,
    create_diagram,
    create_table,
    create_table_row,
    delete_diagram,
    delete_table,
    delete_table_row,
    diagram_summary_to_dict,
    diagram_to_dict,
    get_diagram,
    get_table,
    get_table_row,
    list_diagram_summaries,
    list_diagrams,
    list_table_rows,
    list_tables,
    table_row_to_dict,
    table_to_dict,
    update_diagram,
    update_table,
    update_table_row,
)
from src.store import (
    add_documents,
    delete_document_chunks,
    doc_count,
    search_content,
    upsert_item,
    upsert_markdown,
    INDEXED_CONTENT_TYPES,
)
from src.text_search import text_search
from src.embedding_queue import (
    EmbeddingQueue,
    schedule_delete_index,
    schedule_markdown_delete,
    schedule_markdown_embed,
    schedule_reindex,
)
from src.index_content import build_index_payload, list_universe_item_ids
from src.universe_pack import build_universe_export_zip, import_universe_bundle_from_bytes

DOCUMENTS_DIR = Path(__file__).resolve().parent.parent / "documents"

# MCP server for AI agent integration
from contextlib import asynccontextmanager
from src.mcp_server import mcp as _mcp

_mcp_app = _mcp.http_app(path="/", stateless_http=True)


@asynccontextmanager
async def _lifespan(application):
    from src.agent_task_runner import AgentTaskRunner
    from src.python_task_runner import PythonTaskRunner

    AgentTaskRunner.get()
    PythonTaskRunner.get()
    EmbeddingQueue.get()

    async with _mcp_app.lifespan(application):
        yield

    from src.agent_task_runner import AgentTaskRunner as _ATR
    from src.python_task_runner import PythonTaskRunner as _PTR

    if _ATR._instance is not None:
        _ATR._instance.stop()
    if _PTR._instance is not None:
        _PTR._instance.stop()
    if EmbeddingQueue._instance is not None:
        EmbeddingQueue._instance.stop()


app = FastAPI(title="Astro", version="1.0.0", lifespan=_lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/mcp", _mcp_app)


@app.middleware("http")
async def api_key_middleware(request: fastapi.Request, call_next):
    path = request.url.path
    skip_paths = (
        "/api/auth/",
        "/api/version",
        "/api/agent-skills/hermes/install.sh",
        "/api/agent-skills/hermes/astro_skills_sync.py",
        "/assets/",
        "/index.html",
        "/favicon",
    )
    if path == "/" or any(path.startswith(p) for p in skip_paths):
        return await call_next(request)
    if not path.startswith("/api/") and not path.startswith("/mcp"):
        return await call_next(request)
    stored_key = get_setting("api_key", "")
    if not stored_key:
        return await call_next(request)
    provided = request.headers.get("x-api-key", "") or request.query_params.get("api_key", "")
    if provided == stored_key:
        return await call_next(request)
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=401, content={"detail": "Invalid or missing API key"})



# ── Schemas ───────────────────────────────────────────────────────────────



class StatsResponse(BaseModel):
    chunks: int
    schema_version: int = 0


class MarkdownRequest(BaseModel):
    title: str
    body: str
    category_id: Optional[int] = None


class MarkdownResponse(BaseModel):
    id: int
    title: str
    body: str
    category_id: Optional[int]
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


class MoveToUniverseRequest(BaseModel):
    universe_id: int
    category_id: Optional[int] = None


class CategoryRequest(BaseModel):
    name: str
    parent_id: Optional[int] = None
    emoji: Optional[str] = None


class CategoryUpdateRequest(BaseModel):
    name: str
    emoji: Optional[str] = None


class CategoryMoveParentRequest(BaseModel):
    parent_id: Optional[int] = None


class CategoryResponse(BaseModel):
    id: int
    name: str
    parent_id: Optional[int]
    universe_id: int = 1
    emoji: Optional[str] = None
    sort_order: int = 0
    browse_x: Optional[float] = None
    browse_y: Optional[float] = None


class BrowsePositionRequest(BaseModel):
    x: float
    y: float


class DocumentInfo(BaseModel):
    name: str
    path: str
    folder: str
    size: int
    extension: str
    category_id: Optional[int]
    pinned: bool = False
    modified_at: str = ""


class DocumentCategoryRequest(BaseModel):
    category_id: Optional[int] = None


class LinkRequest(BaseModel):
    title: str
    url: str
    category_id: Optional[int] = None


class LinkResponse(BaseModel):
    id: int
    title: str
    url: str
    category_id: Optional[int]
    synced: bool
    created_at: str
    updated_at: str
    universe_id: int = 1
    sort_order: int = 0


class LinkReorderRequest(BaseModel):
    universe_id: int = 1
    link_ids: list[int]


# ── Universes ─────────────────────────────────────────────────────────────


class UniverseRequest(BaseModel):
    name: str


class UniverseResponse(BaseModel):
    id: int
    name: str
    created_at: str
    updated_at: str


@app.get("/api/universes", response_model=list[UniverseResponse])
def api_list_universes():
    return [universe_to_dict(u) for u in list_universes()]


@app.post("/api/universes", response_model=UniverseResponse, status_code=201)
def api_create_universe(req: UniverseRequest):
    u = create_universe(req.name.strip())
    return universe_to_dict(u)


@app.put("/api/universes/{uid}", response_model=UniverseResponse)
def api_rename_universe(uid: int, req: UniverseRequest):
    u = rename_universe(uid, req.name.strip())
    if not u:
        raise HTTPException(status_code=404, detail="Universe not found")
    return universe_to_dict(u)


@app.delete("/api/universes/{uid}")
def api_delete_universe(uid: int):
    """Delete a universe and ALL its content. Cannot delete the last universe."""
    u = get_universe(uid)
    if not u:
        raise HTTPException(status_code=404, detail="Universe not found")

    # Clean up vector store entries before deleting DB rows
    for content_type in INDEXED_CONTENT_TYPES:
        for item_id in list_universe_item_ids(content_type, uid):
            schedule_delete_index(content_type, item_id)
    for path in get_universe_document_paths(uid):
        delete_document_chunks(str(DOCUMENTS_DIR / path))
        # Remove physical file
        f = DOCUMENTS_DIR / path
        if f.is_file():
            f.unlink()

    if not delete_universe(uid):
        raise HTTPException(status_code=400, detail="Cannot delete the last universe")
    return {"ok": True}


class UniverseExportRequest(BaseModel):
    markdowns: bool = False
    markdown_ids: list[int] = []
    links: bool = False
    link_ids: list[int] = []
    tables: bool = False
    table_ids: list[int] = []
    diagrams: bool = False
    diagram_ids: list[int] = []
    documents: bool = False
    document_paths: list[str] = []


@app.post("/api/universes/{universe_id}/export")
def api_export_universe(universe_id: int, body: UniverseExportRequest, background_tasks: BackgroundTasks):
    """Export selected content from a universe as a ZIP with manifest.json for re-import."""
    if not any(
        [
            body.markdowns,
            body.links,
            body.tables,
            body.diagrams,
            body.documents,
        ]
    ):
        raise HTTPException(status_code=400, detail="Select at least one content type")
    try:
        path = build_universe_export_zip(
            universe_id,
            markdowns=body.markdowns,
            markdown_ids=body.markdown_ids if body.markdowns else None,
            links=body.links,
            link_ids=body.link_ids if body.links else None,
            tables=body.tables,
            table_ids=body.table_ids if body.tables else None,
            diagrams=body.diagrams,
            diagram_ids=body.diagram_ids if body.diagrams else None,
            documents=body.documents,
            document_paths=body.document_paths if body.documents else None,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    u = get_universe(universe_id)
    safe_name = "".join(c if c.isalnum() or c in "._-" else "_" for c in (u.name if u else "universe"))[:80]
    fname = f"astro-universe-{safe_name}-{universe_id}.zip"
    background_tasks.add_task(lambda p=path: p.unlink(missing_ok=True))
    return FileResponse(path, media_type="application/zip", filename=fname)


@app.post("/api/universes/import", response_model=UniverseResponse, status_code=201)
async def api_import_universe_bundle(
    file: UploadFile = File(...),
    name: str = Form(...),
):
    """Import a bundle ZIP (from export) into a new universe."""
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file")
    try:
        uid = import_universe_bundle_from_bytes(data, name.strip())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    u = get_universe(uid)
    if not u:
        raise HTTPException(status_code=500, detail="Import failed")
    return universe_to_dict(u)


# ── Categories ────────────────────────────────────────────────────────────


@app.get("/api/categories", response_model=list[CategoryResponse])
def api_list_categories(universe_id: Optional[int] = None):
    return [category_to_dict(c) for c in list_categories(universe_id=universe_id)]


@app.post("/api/categories", response_model=CategoryResponse, status_code=201)
def api_create_category(req: CategoryRequest, universe_id: int = 1):
    cat = create_category(req.name, req.parent_id, universe_id=universe_id, emoji=req.emoji)
    return category_to_dict(cat)


@app.put("/api/categories/{cat_id}", response_model=CategoryResponse)
def api_update_category(cat_id: int, req: CategoryUpdateRequest):
    cat = update_category(cat_id, name=req.name, emoji=req.emoji)
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return category_to_dict(cat)


@app.put("/api/categories/{cat_id}/move", response_model=CategoryResponse)
def api_move_category(cat_id: int, direction: str):
    if direction not in ("up", "down"):
        raise HTTPException(status_code=400, detail="direction must be 'up' or 'down'")
    cat = move_category(cat_id, direction)
    if not cat:
        raise HTTPException(status_code=400, detail="Cannot move category in that direction")
    return category_to_dict(cat)


@app.put("/api/categories/{cat_id}/move-to-root", response_model=CategoryResponse)
def api_move_category_to_root(cat_id: int):
    cat = move_category_to_root(cat_id)
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return category_to_dict(cat)


@app.put("/api/categories/{cat_id}/move-to-parent", response_model=CategoryResponse)
def api_move_category_to_parent(cat_id: int, req: CategoryMoveParentRequest):
    try:
        cat = move_category_to_parent(cat_id, req.parent_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return category_to_dict(cat)


@app.put("/api/categories/{cat_id}/browse-position", response_model=CategoryResponse)
def api_set_category_browse_position(cat_id: int, req: BrowsePositionRequest, content_type: str = "links"):
    try:
        content_type = normalize_browse_content_type(content_type)
        cat = set_category_browse_position(cat_id, req.x, req.y, content_type=content_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return category_to_dict(cat)


@app.put("/api/categories/{cat_id}/browse-position/{content_type}", response_model=CategoryResponse)
def api_set_category_browse_position_typed(cat_id: int, content_type: str, req: BrowsePositionRequest):
    return api_set_category_browse_position(cat_id, req, content_type=content_type)


@app.get("/api/universes/{uid}/browse-positions/{content_type}")
def api_list_universe_browse_positions(uid: int, content_type: str):
    if not get_universe(uid):
        raise HTTPException(status_code=404, detail="Universe not found")
    try:
        content_type = normalize_browse_content_type(content_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    categories = list_category_browse_positions(uid, content_type)
    x, y = get_uncategorized_browse_position(uid, content_type=content_type)
    return {
        "universe_id": uid,
        "content_type": content_type,
        "categories": categories,
        "uncategorized": {"x": x, "y": y} if x is not None and y is not None else None,
    }


@app.get("/api/universes/{uid}/uncategorized-browse-position")
def api_get_uncategorized_browse_position(uid: int, content_type: str = "links"):
    if not get_universe(uid):
        raise HTTPException(status_code=404, detail="Universe not found")
    try:
        content_type = normalize_browse_content_type(content_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    x, y = get_uncategorized_browse_position(uid, content_type=content_type)
    return {"universe_id": uid, "content_type": content_type, "x": x, "y": y}


@app.put("/api/universes/{uid}/uncategorized-browse-position")
def api_set_uncategorized_browse_position(uid: int, req: BrowsePositionRequest, content_type: str = "links"):
    if not get_universe(uid):
        raise HTTPException(status_code=404, detail="Universe not found")
    try:
        content_type = normalize_browse_content_type(content_type)
        x, y = set_uncategorized_browse_position(uid, req.x, req.y, content_type=content_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"universe_id": uid, "content_type": content_type, "x": x, "y": y}


@app.delete("/api/categories/{cat_id}")
def api_delete_category(cat_id: int, empty_only: bool = False, universe_id: Optional[int] = None):
    try:
        deleted = delete_category(cat_id, empty_only=empty_only, universe_id=universe_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Category not found")
    return {"ok": True}


# ── Markdowns ─────────────────────────────────────────────────────────────


@app.get("/api/markdowns", response_model=list[MarkdownResponse])
def api_list_markdowns(q: str = "", category_id: Optional[int] = None, universe_id: Optional[int] = None):
    return [markdown_to_dict(n) for n in list_markdowns(q, category_id, universe_id=universe_id)]


@app.get("/api/markdowns/{markdown_id}", response_model=MarkdownResponse)
def api_get_markdown(markdown_id: int):
    markdown = get_markdown(markdown_id)
    if not markdown:
        raise HTTPException(status_code=404, detail="Markdown not found")
    return markdown_to_dict(markdown)


@app.post("/api/markdowns", response_model=MarkdownResponse, status_code=201)
def api_create_markdown(req: MarkdownRequest, universe_id: int = 1):
    markdown = create_markdown(req.title, req.body, req.category_id, universe_id=universe_id)
    schedule_markdown_embed(markdown.id, markdown.title, markdown.body, universe_id=universe_id)
    return markdown_to_dict(markdown)


@app.put("/api/markdowns/{markdown_id}", response_model=MarkdownResponse)
def api_update_markdown(markdown_id: int, req: MarkdownRequest):
    markdown = update_markdown(markdown_id, req.title, req.body, req.category_id)
    if not markdown:
        raise HTTPException(status_code=404, detail="Markdown not found")
    schedule_markdown_embed(
        markdown.id, markdown.title, markdown.body, universe_id=markdown.universe_id
    )
    return markdown_to_dict(markdown)


def _validate_move_category(req: MoveToUniverseRequest) -> None:
    if not category_in_universe(req.category_id, req.universe_id):
        raise HTTPException(status_code=400, detail="Category does not belong to the target universe")


@app.post("/api/markdowns/{markdown_id}/move-universe", response_model=MarkdownResponse)
def api_move_markdown_universe(markdown_id: int, req: MoveToUniverseRequest):
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    _validate_move_category(req)
    markdown = move_markdown_to_universe(markdown_id, req.universe_id, req.category_id)
    if not markdown:
        raise HTTPException(status_code=404, detail="Markdown not found")
    return markdown_to_dict(markdown)


@app.delete("/api/markdowns/{markdown_id}")
def api_delete_markdown(markdown_id: int):
    delete_all_markdown_images(markdown_id)
    if not delete_markdown(markdown_id):
        raise HTTPException(status_code=404, detail="Markdown not found")
    schedule_markdown_delete(markdown_id)
    return {"ok": True}


# ── Synced links ──────────────────────────────────────────────────────────


@app.get("/api/synced")
def api_list_synced(universe_id: Optional[int] = None):
    """Return links marked for browser bookmark sync."""
    return {
        "links": [link_to_dict(l) for l in list_synced_links(universe_id=universe_id)],
    }


# ── Links (bookmarks) ───────────────────────────────────────────────────


@app.get("/api/links", response_model=list[LinkResponse])
def api_list_links(q: str = "", category_id: Optional[int] = None, universe_id: Optional[int] = None):
    return [link_to_dict(l) for l in list_links(q, category_id, universe_id=universe_id)]


@app.post("/api/links/reorder", response_model=list[LinkResponse])
def api_reorder_links(req: LinkReorderRequest):
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    return [link_to_dict(l) for l in reorder_links(req.universe_id, req.link_ids)]


@app.get("/api/links/{link_id}", response_model=LinkResponse)
def api_get_link(link_id: int):
    link = get_link(link_id)
    if not link:
        raise HTTPException(status_code=404, detail="Link not found")
    return link_to_dict(link)


@app.post("/api/links", response_model=LinkResponse, status_code=201)
def api_create_link(req: LinkRequest, universe_id: int = 1):
    link = create_link(req.title, req.url, req.category_id, universe_id=universe_id)
    schedule_reindex("link", link.id)
    return link_to_dict(link)


@app.put("/api/links/{link_id}", response_model=LinkResponse)
def api_update_link(link_id: int, req: LinkRequest):
    link = update_link(link_id, req.title, req.url, req.category_id)
    if not link:
        raise HTTPException(status_code=404, detail="Link not found")
    schedule_reindex("link", link.id)
    return link_to_dict(link)


@app.post("/api/links/{link_id}/move-universe", response_model=LinkResponse)
def api_move_link_universe(link_id: int, req: MoveToUniverseRequest):
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    _validate_move_category(req)
    link = move_link_to_universe(link_id, req.universe_id, req.category_id)
    if not link:
        raise HTTPException(status_code=404, detail="Link not found")
    schedule_reindex("link", link.id)
    return link_to_dict(link)


@app.delete("/api/links/{link_id}")
def api_delete_link(link_id: int):
    if not delete_link(link_id):
        raise HTTPException(status_code=404, detail="Link not found")
    schedule_delete_index("link", link_id)
    return {"ok": True}


@app.put("/api/links/{link_id}/sync")
def api_toggle_link_sync(link_id: int, synced: bool = True):
    if not set_link_synced(link_id, synced):
        raise HTTPException(status_code=404, detail="Link not found")
    return {"ok": True}


# ── Markdown images ──────────────────────────────────────────────────────

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"}


@app.get("/api/markdowns/{markdown_id}/images")
def api_list_markdown_images(markdown_id: int):
    return [markdown_image_to_dict(img) for img in list_markdown_images(markdown_id)]


@app.post("/api/markdowns/{markdown_id}/images", status_code=201)
async def api_upload_markdown_image(markdown_id: int, file: UploadFile):
    markdown = get_markdown(markdown_id)
    if not markdown:
        raise HTTPException(status_code=404, detail="Markdown not found")
    if not file.filename:
        raise HTTPException(status_code=400, detail="No filename provided")
    ext = Path(file.filename).suffix.lower()
    if ext not in IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported image type: {ext}. Supported: {', '.join(sorted(IMAGE_EXTENSIONS))}",
        )
    data = await file.read()
    img = add_markdown_image(markdown_id, file.filename, data)
    return markdown_image_to_dict(img)


@app.delete("/api/markdown-images/{image_id}")
def api_delete_markdown_image(image_id: int):
    if not delete_markdown_image(image_id):
        raise HTTPException(status_code=404, detail="Image not found")
    return {"ok": True}


@app.get("/api/markdown-images/file/{filename}")
def api_serve_markdown_image(filename: str):
    safe = (IMAGES_DIR / filename).resolve()
    if not str(safe).startswith(str(IMAGES_DIR.resolve())) or not safe.is_file():
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(safe)


# ── Documents (archive) ──────────────────────────────────────────────────


class ExplorerTarget(BaseModel):
    kind: str
    item_id: str


class HeaderPin(ExplorerTarget):
    pinned: bool


@app.delete("/api/explorer/delete")
def api_delete_explorer_item(universe_id: int, target: ExplorerTarget):
    # Recheck the selection against current membership before delegating to
    # the existing handlers (image, file, task and search-index cleanup).
    handlers = {
        "markdown": api_delete_markdown, "document": api_delete_document,
        "diagram": api_delete_diagram, "table": api_delete_table,
        "link": api_delete_link, "script": api_delete_script,
    }
    for item in list_explorer_items(universe_id):
        if item["type"] == target.kind and str(item["id"]) == target.item_id:
            return handlers[target.kind](item["id"])
    raise HTTPException(status_code=404, detail="Item not found in this Universe")


@app.put("/api/explorer/pin")
def api_header_pin(universe_id: int, pin: HeaderPin):
    if not set_header_pin(universe_id, pin.kind, pin.item_id, pin.pinned):
        raise HTTPException(status_code=404, detail="Item not found in this Universe")
    return {"ok": True}


@app.get("/api/explorer")
def api_explorer(universe_id: int):
    return list_explorer_items(universe_id)


@app.get("/api/documents", response_model=list[DocumentInfo])
def api_list_documents(q: str = "", category_id: Optional[int] = None, universe_id: Optional[int] = None):
    """List documents, optionally filtered by search, category, and universe."""
    if not DOCUMENTS_DIR.exists():
        return []

    meta_map = get_all_document_meta(universe_id=universe_id)

    # If filtering by category, pre-compute the allowed paths
    allowed_paths: set[str] | None = None
    if category_id is not None:
        allowed_paths = get_document_paths_for_category(category_id)

    results: list[DocumentInfo] = []
    for f in DOCUMENTS_DIR.rglob("*"):
        if not f.is_file():
            continue
        if f.suffix.lower() not in SUPPORTED_EXTENSIONS:
            continue
        rel = f.relative_to(DOCUMENTS_DIR)
        rel_str = str(rel)
        folder = str(rel.parent) if str(rel.parent) != "." else ""
        if q and q.lower() not in f.name.lower():
            continue
        if allowed_paths is not None and rel_str not in allowed_paths:
            continue
        if universe_id is not None and rel_str not in meta_map:
            continue
        meta = meta_map.get(rel_str, {})
        stat = f.stat()
        mtime = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat()
        results.append(
            DocumentInfo(
                name=f.name,
                path=rel_str,
                folder=folder,
                size=stat.st_size,
                extension=f.suffix.lower().lstrip("."),
                category_id=meta.get("category_id"),
                pinned=meta.get("pinned", False),
                modified_at=mtime,
            )
        )
    results.sort(key=lambda d: d.modified_at, reverse=True)
    return results


@app.get("/api/documents/download")
def api_download_document(path: str):
    safe = (DOCUMENTS_DIR / path).resolve()
    if not str(safe).startswith(str(DOCUMENTS_DIR)):
        raise HTTPException(status_code=400, detail="Invalid path")
    if not safe.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(safe, filename=safe.name)


@app.get("/api/documents/view")
def api_view_document(path: str):
    """Serve a document inline (for in-browser viewing)."""
    safe = (DOCUMENTS_DIR / path).resolve()
    if not str(safe).startswith(str(DOCUMENTS_DIR)):
        raise HTTPException(status_code=400, detail="Invalid path")
    if not safe.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    ext = safe.suffix.lower()

    # XLSX / XLS → render as HTML table
    if ext in (".xlsx", ".xls"):
        from openpyxl import load_workbook
        from html import escape

        wb = load_workbook(str(safe), data_only=True)
        sheets_html = []
        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            rows = list(ws.iter_rows(values_only=True))
            if not rows:
                continue
            table = f"<h2>{escape(sheet_name)}</h2><table><thead><tr>"
            # Use first row as header
            for cell in rows[0]:
                table += f"<th>{escape(str(cell)) if cell is not None else ''}</th>"
            table += "</tr></thead><tbody>"
            for row in rows[1:]:
                table += "<tr>"
                for cell in row:
                    table += f"<td>{escape(str(cell)) if cell is not None else ''}</td>"
                table += "</tr>"
            table += "</tbody></table>"
            sheets_html.append(table)

        html = f"""<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<title>{escape(safe.name)}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
         margin: 2rem; background: #f8f9fa; color: #1a1a2e; }}
  h2 {{ margin-top: 2rem; color: #333; }}
  table {{ border-collapse: collapse; width: 100%; margin-bottom: 2rem;
           background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.1); border-radius: 6px;
           overflow: hidden; }}
  th, td {{ border: 1px solid #e0e0e0; padding: 8px 12px; text-align: left; }}
  th {{ background: #4a5568; color: #fff; font-weight: 600; }}
  tr:nth-child(even) {{ background: #f7fafc; }}
  tr:hover {{ background: #edf2f7; }}
</style>
</head><body>
<h1>{escape(safe.name)}</h1>
{''.join(sheets_html)}
</body></html>"""
        return HTMLResponse(content=html)

    # PDF → inline
    return FileResponse(
        safe,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename=\"{safe.name}\""},
    )


@app.put("/api/documents/category")
def api_set_document_category(path: str, req: DocumentCategoryRequest):
    safe = (DOCUMENTS_DIR / path).resolve()
    if not str(safe).startswith(str(DOCUMENTS_DIR)) or not safe.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    set_document_category(path, req.category_id)
    return {"ok": True}


@app.post("/api/documents/move-universe")
def api_move_document_universe(path: str, req: MoveToUniverseRequest):
    """Move an archived document to another universe; optional category; re-ingests vector chunks."""
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    _validate_move_category(req)
    safe = (DOCUMENTS_DIR / path).resolve()
    if not str(safe).startswith(str(DOCUMENTS_DIR)) or not safe.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    documents = load_document(str(safe))
    if not documents:
        raise HTTPException(status_code=400, detail="Could not extract content from file for re-indexing")
    delete_document_chunks(str(safe))
    for doc in documents:
        doc.metadata["source"] = str(safe)
    chunks = chunk_documents(documents)
    add_documents(chunks, universe_id=req.universe_id)
    set_document_universe(path, req.universe_id)
    set_document_category(path, req.category_id, req.universe_id)
    return {"ok": True, "path": path}


@app.delete("/api/documents")
def api_delete_document(path: str):
    try:
        root = DOCUMENTS_DIR.resolve()
        safe = (root / path).resolve()
        if not safe.is_relative_to(root) or str(safe.relative_to(root)) != path:
            raise HTTPException(status_code=400, detail="Invalid path")
        if not safe.is_file():
            raise HTTPException(status_code=404, detail="File not found")
        if not os.access(safe.parent, os.W_OK | os.X_OK):
            raise PermissionError
        try:
            removed = delete_document_chunks(str(safe))
        except Exception as exc:
            logging.getLogger(__name__).exception("Document index cleanup failed")
            raise HTTPException(status_code=500, detail="Could not clean up the document index") from exc
        delete_document_meta(path, unlink_file=safe)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Permission denied deleting document") from exc
    return {"ok": True, "chunks_removed": removed}


@app.post("/api/documents/upload")
def api_upload_document(file: UploadFile, universe_id: int = 1):
    if not file.filename:
        raise HTTPException(status_code=400, detail="No filename provided")
    ext = Path(file.filename).suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type: {ext}. Supported: {', '.join(sorted(SUPPORTED_EXTENSIONS))}",
        )
    DOCUMENTS_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
        shutil.copyfileobj(file.file, tmp)
        tmp_path = tmp.name
    try:
        documents = load_document(tmp_path)
        if not documents:
            raise HTTPException(status_code=400, detail="Could not extract content from file")
        archive_folder = ext.lstrip(".")
        archive_dir = DOCUMENTS_DIR / archive_folder
        archive_dir.mkdir(exist_ok=True)
        dest = archive_dir / file.filename
        counter = 1
        while dest.exists():
            stem = Path(file.filename).stem
            dest = archive_dir / f"{stem}_{counter}{ext}"
            counter += 1
        for doc in documents:
            doc.metadata["source"] = str(dest)
        chunks = chunk_documents(documents)
        add_documents(chunks, universe_id=universe_id)
        shutil.move(tmp_path, str(dest))
    except HTTPException:
        Path(tmp_path).unlink(missing_ok=True)
        raise
    except Exception as e:
        Path(tmp_path).unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Ingestion failed: {e}")
    rel = dest.relative_to(DOCUMENTS_DIR)
    set_document_universe(str(rel), universe_id)
    from src.document_search import index_document_text

    index_document_text(str(rel))
    return {"name": dest.name, "path": str(rel), "chunks": len(chunks)}


# ── Agent Tasks ────────────────────────────────────────────────────────────


class AgentTaskRequest(BaseModel):
    title: str
    markdown_id: int
    channel: str
    slack_user_id: str
    universe_id: int = 1
    schedule_mode: str = "manual"  # manual | cron | once
    cron_expr: str = ""
    run_at: str | None = None
    enabled: bool = True


def _validate_agent_task_markdown(markdown_id: int, universe_id: int) -> None:
    m = get_markdown(markdown_id)
    if not m:
        raise HTTPException(status_code=404, detail="Markdown not found")
    if m.universe_id != universe_id:
        raise HTTPException(status_code=400, detail="Markdown must belong to the selected universe")


def _normalize_channel(ch: str) -> str:
    from src.slack_client import normalize_channel_id

    return normalize_channel_id(ch)


def _normalize_slack_user(user_id: str) -> str:
    from src.slack_client import normalize_user_id

    if not (user_id or "").strip():
        raise HTTPException(status_code=400, detail="slack_user_id is required")
    try:
        return normalize_user_id(user_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@app.get("/api/agent-tasks")
def api_list_agent_tasks(universe_id: Optional[int] = None):
    tasks = list_agent_tasks(universe_id=universe_id)
    out = []
    for t in tasks:
        md = get_markdown(t.markdown_id)
        out.append(agent_task_to_dict(t, md.title if md else None))
    return out


@app.post("/api/agent-tasks", status_code=201)
def api_create_agent_task(req: AgentTaskRequest):
    if req.schedule_mode not in ("manual", "cron", "once"):
        raise HTTPException(status_code=400, detail="Invalid schedule_mode")
    if req.schedule_mode == "cron" and not (req.cron_expr or "").strip():
        raise HTTPException(status_code=400, detail="cron_expr required for cron schedule")
    if req.schedule_mode == "once" and not (req.run_at or "").strip():
        raise HTTPException(status_code=400, detail="run_at required for one-time schedule")
    _validate_agent_task_markdown(req.markdown_id, req.universe_id)
    try:
        ch = _normalize_channel(req.channel)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    uid = _normalize_slack_user(req.slack_user_id)
    t = create_agent_task(
        title=req.title,
        markdown_id=req.markdown_id,
        channel=ch,
        universe_id=req.universe_id,
        schedule_mode=req.schedule_mode,
        slack_user_id=uid,
        cron_expr=(req.cron_expr or "").strip() or None,
        run_at=(req.run_at or "").strip() or None,
        enabled=req.enabled,
    )
    md = get_markdown(t.markdown_id)
    return agent_task_to_dict(t, md.title if md else None)


@app.put("/api/agent-tasks/{task_id}")
def api_update_agent_task(task_id: int, req: AgentTaskRequest):
    if req.schedule_mode not in ("manual", "cron", "once"):
        raise HTTPException(status_code=400, detail="Invalid schedule_mode")
    if req.schedule_mode == "cron" and not (req.cron_expr or "").strip():
        raise HTTPException(status_code=400, detail="cron_expr required for cron schedule")
    if req.schedule_mode == "once" and not (req.run_at or "").strip():
        raise HTTPException(status_code=400, detail="run_at required for one-time schedule")
    _validate_agent_task_markdown(req.markdown_id, req.universe_id)
    try:
        ch = _normalize_channel(req.channel)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    uid = _normalize_slack_user(req.slack_user_id)
    t = update_agent_task(
        task_id,
        title=req.title,
        markdown_id=req.markdown_id,
        channel=ch,
        universe_id=req.universe_id,
        schedule_mode=req.schedule_mode,
        slack_user_id=uid,
        cron_expr=(req.cron_expr or "").strip() or None,
        run_at=(req.run_at or "").strip() or None,
        enabled=req.enabled,
    )
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    md = get_markdown(t.markdown_id)
    return agent_task_to_dict(t, md.title if md else None)


@app.delete("/api/agent-tasks/{task_id}")
def api_delete_agent_task(task_id: int):
    if not delete_agent_task(task_id):
        raise HTTPException(status_code=404, detail="Task not found")
    return {"ok": True}


@app.post("/api/agent-tasks/{task_id}/run")
def api_run_agent_task_now(task_id: int):
    from src.agent_task_runner import ChannelCooldownError, send_agent_task_message_now

    try:
        send_agent_task_message_now(task_id)
        return {"ok": True}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except ChannelCooldownError as e:
        raise HTTPException(
            status_code=429,
            detail=f"Channel {e.channel} was sent to recently; wait {e.wait_seconds:.0f}s",
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to send: {e}")


# ── Python Tasks ───────────────────────────────────────────────────────────


class PythonTaskRequest(BaseModel):
    title: str
    script_id: int
    universe_id: int = 1
    schedule_mode: str = "manual"  # manual | cron | once
    cron_expr: str = ""
    run_at: str | None = None
    enabled: bool = True
    timeout_seconds: int = 120


def _validate_python_task_schedule(req: PythonTaskRequest) -> None:
    if req.schedule_mode not in ("manual", "cron", "once"):
        raise HTTPException(status_code=400, detail="Invalid schedule_mode")
    if req.schedule_mode == "cron" and not (req.cron_expr or "").strip():
        raise HTTPException(status_code=400, detail="cron_expr required for cron schedule")
    if req.schedule_mode == "once" and not (req.run_at or "").strip():
        raise HTTPException(status_code=400, detail="run_at required for one-time schedule")


def _validate_python_task_script(script_id: int, universe_id: int) -> None:
    s = get_script(script_id)
    if not s:
        raise HTTPException(status_code=404, detail="Script not found")
    if s.universe_id != universe_id:
        raise HTTPException(status_code=400, detail="Script must belong to the selected universe")


def _python_task_response(t):
    script = get_script(t.script_id)
    return python_task_to_dict(t, script.title if script else None)


@app.get("/api/python-tasks")
def api_list_python_tasks(universe_id: Optional[int] = None):
    out = []
    for t in list_python_tasks(universe_id=universe_id):
        script = get_script(t.script_id)
        out.append(python_task_to_dict(t, script.title if script else None))
    return out


@app.get("/api/python-tasks/{task_id}")
def api_get_python_task(task_id: int):
    t = get_python_task(task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    return _python_task_response(t)


@app.post("/api/python-tasks", status_code=201)
def api_create_python_task(req: PythonTaskRequest):
    _validate_python_task_schedule(req)
    _validate_python_task_script(req.script_id, req.universe_id)
    try:
        t = create_python_task(
            title=req.title,
            script_id=req.script_id,
            universe_id=req.universe_id,
            schedule_mode=req.schedule_mode,
            cron_expr=(req.cron_expr or "").strip() or None,
            run_at=(req.run_at or "").strip() or None,
            enabled=req.enabled,
            timeout_seconds=req.timeout_seconds,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return _python_task_response(t)


@app.put("/api/python-tasks/{task_id}")
def api_update_python_task(task_id: int, req: PythonTaskRequest):
    _validate_python_task_schedule(req)
    _validate_python_task_script(req.script_id, req.universe_id)
    try:
        t = update_python_task(
            task_id,
            title=req.title,
            script_id=req.script_id,
            universe_id=req.universe_id,
            schedule_mode=req.schedule_mode,
            cron_expr=(req.cron_expr or "").strip() or None,
            run_at=(req.run_at or "").strip() or None,
            enabled=req.enabled,
            timeout_seconds=req.timeout_seconds,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    return _python_task_response(t)


@app.delete("/api/python-tasks/{task_id}")
def api_delete_python_task(task_id: int):
    if not delete_python_task(task_id):
        raise HTTPException(status_code=404, detail="Task not found")
    return {"ok": True}


@app.post("/api/python-tasks/{task_id}/run")
def api_run_python_task_now(task_id: int):
    from src.python_task_runner import PythonTaskAlreadyRunningError, run_python_task_now

    try:
        result = run_python_task_now(task_id)
        return {"ok": True, **result}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except PythonTaskAlreadyRunningError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to run: {e}")


# ── Agent Skills Registry (agentskills.io open format) ────────────────────


class AgentSkillFilePayload(BaseModel):
    path: str
    content: str = ""


class AgentSkillCreateRequest(BaseModel):
    skill_md: Optional[str] = None
    name: Optional[str] = None
    description: Optional[str] = None
    license: Optional[str] = None
    compatibility: Optional[str] = None
    metadata: Optional[dict[str, str]] = None
    allowed_tools: Optional[str] = None
    body: Optional[str] = None
    files: Optional[list[AgentSkillFilePayload]] = None
    collection_id: Optional[int] = None


class AgentSkillUpdateRequest(BaseModel):
    skill_md: Optional[str] = None
    name: Optional[str] = None
    description: Optional[str] = None
    license: Optional[str] = None
    compatibility: Optional[str] = None
    metadata: Optional[dict[str, str]] = None
    allowed_tools: Optional[str] = None
    body: Optional[str] = None
    files: Optional[list[AgentSkillFilePayload]] = None
    expected_hash: Optional[str] = None


class AgentSkillCollectionRequest(BaseModel):
    name: str
    description: str = ""


class AgentRequest(BaseModel):
    slug: str = ""
    name: str = ""
    description: str = ""


class AgentUpdateRequest(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None


class AgentSkillCollectionMemberRequest(BaseModel):
    skill_id: int


class AgentSkillConflictReportRequest(BaseModel):
    skill_id: Optional[int] = None
    skill_name: str
    local_path: str
    astro_hash: str
    local_hash: str
    base_hash: Optional[str] = None
    local_skill_md: str = ""
    local_files: Optional[list[AgentSkillFilePayload]] = None


class AgentSkillConflictResolveRequest(BaseModel):
    resolution: str  # keep_astro | keep_local


class AgentSkillImportMdRequest(BaseModel):
    skill_md: str
    overwrite: bool = True
    files: Optional[list[AgentSkillFilePayload]] = None
    collection_id: Optional[int] = None


class AgentSkillValidateRequest(BaseModel):
    skill_md: str


class AgentSkillFilePutRequest(BaseModel):
    content: str = ""


class AgentSkillTaskCreateRequest(BaseModel):
    title: str
    description: str = ""
    status: str = "todo"
    skill_id: Optional[int] = None
    linked_task_type: Optional[str] = None
    linked_task_id: Optional[int] = None


class AgentSkillTaskUpdateRequest(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    status: Optional[str] = None
    skill_id: Optional[int] = None
    linked_task_type: Optional[str] = None
    linked_task_id: Optional[int] = None


HERMES_SYNC_DIR = Path(__file__).resolve().parent / "hermes_sync"


def _detect_public_base_url(request: fastapi.Request) -> str:
    """Detect public Astro base URL honoring agent_task_base_url and reverse-proxy headers."""
    configured = (get_setting("agent_task_base_url") or "").strip().rstrip("/")
    if configured:
        return configured
    proto = (
        request.headers.get("x-forwarded-proto", "").split(",")[0].strip()
        or request.url.scheme
    )
    host = (
        request.headers.get("x-forwarded-host", "").split(",")[0].strip()
        or request.headers.get("host", "").strip()
        or request.url.netloc
    )
    prefix = (
        request.headers.get("x-forwarded-prefix", "").split(",")[0].strip()
        or str(request.scope.get("root_path") or "").strip()
    )
    if prefix and not prefix.startswith("/"):
        prefix = "/" + prefix
    prefix = prefix.rstrip("/")
    return f"{proto}://{host}{prefix}"


@app.get("/api/agent-skills/hermes/connect-info")
def api_hermes_connect_info(request: fastapi.Request):
    return {
        "public_url": _detect_public_base_url(request),
        "configured_url": (get_setting("agent_task_base_url") or "").strip().rstrip("/"),
        "auth_enabled": bool((get_setting("api_key", "") or "").strip()),
    }


@app.get("/api/agent-skills/hermes/install.sh")
def api_hermes_install_script():
    script_path = HERMES_SYNC_DIR / "install.sh"
    if not script_path.is_file():
        raise HTTPException(status_code=404, detail="Installer script not found")
    return Response(
        content=script_path.read_text(encoding="utf-8"),
        media_type="text/x-shellscript; charset=utf-8",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/agent-skills/hermes/astro_skills_sync.py")
def api_hermes_sync_utility():
    script_path = HERMES_SYNC_DIR / "astro_skills_sync.py"
    if not script_path.is_file():
        raise HTTPException(status_code=404, detail="Sync utility not found")
    return Response(
        content=script_path.read_text(encoding="utf-8"),
        media_type="text/x-python; charset=utf-8",
        headers={"Cache-Control": "no-store"},
    )


AGENT_HEADER = "x-astro-agent"


def _agent_scope(request: fastapi.Request, agent: Optional[str] = None) -> Optional[str]:
    """Agent scope from the `agent` query value, else the self-declared X-Astro-Agent header.

    Agent identity labels ownership and filters results. It is not an authenticated
    credential, so it is not enforced as an access boundary.
    """
    raw = (agent or "").strip() or (request.headers.get(AGENT_HEADER) or "").strip()
    if not raw:
        return None
    try:
        return validate_agent_slug(raw)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


AgentScope = Annotated[Optional[str], Depends(_agent_scope)]


@app.exception_handler(AmbiguousSkillError)
def _ambiguous_skill_handler(request: fastapi.Request, exc: AmbiguousSkillError):
    from fastapi.responses import JSONResponse

    return JSONResponse(status_code=409, content={"detail": str(exc)})


@app.get("/api/agents")
def api_list_agents():
    return list_agents()


@app.post("/api/agents", status_code=201)
def api_create_agent(req: AgentRequest):
    try:
        return create_agent(req.slug, req.name, req.description)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@app.put("/api/agents/{agent_ref}")
def api_update_agent(agent_ref: str, req: AgentUpdateRequest):
    try:
        updated = update_agent(agent_ref, name=req.name, description=req.description)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not updated:
        raise HTTPException(status_code=404, detail="Agent not found")
    return updated


@app.delete("/api/agents/{agent_ref}")
def api_delete_agent(agent_ref: str):
    try:
        deleted = delete_agent(agent_ref)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    if not deleted:
        raise HTTPException(status_code=404, detail="Agent not found")
    return {"ok": True}


@app.get("/api/agent-skills")
def api_list_agent_skills(
    owner: AgentScope,
    q: str = "",
    collection_id: Optional[int] = None,
):
    return list_agent_skills(query=q, collection_id=collection_id, agent=owner)


@app.post("/api/agent-skills", status_code=201)
def api_create_agent_skill(req: AgentSkillCreateRequest, owner: AgentScope):
    files_payload = (
        [{"path": f.path, "content": f.content} for f in req.files]
        if req.files is not None
        else None
    )
    try:
        if req.skill_md is not None:
            parsed = parse_skill_md(req.skill_md)
            skill = create_agent_skill(
                name=parsed["name"],
                description=parsed["description"],
                license=parsed["license"],
                compatibility=parsed["compatibility"],
                metadata=parsed["metadata"],
                allowed_tools=parsed["allowed_tools"],
                body=parsed["body"],
                extra_frontmatter=parsed["extra_frontmatter"],
                raw_skill_md=req.skill_md,
                files=files_payload,
                collection_id=req.collection_id,
                agent=owner,
            )
        else:
            skill = create_agent_skill(
                name=req.name or "",
                description=req.description or "",
                license=req.license,
                compatibility=req.compatibility,
                metadata=req.metadata,
                allowed_tools=req.allowed_tools,
                body=req.body or "",
                files=files_payload,
                collection_id=req.collection_id,
                agent=owner,
            )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return get_agent_skill_full(skill.id or 0)


@app.post("/api/agent-skills/validate")
def api_validate_agent_skill_md(req: AgentSkillValidateRequest):
    try:
        parsed = parse_skill_md(req.skill_md)
        return {"valid": True, "parsed": parsed}
    except ValueError as e:
        return {"valid": False, "error": str(e)}


@app.post("/api/agent-skills/import-md")
def api_import_agent_skill_md(req: AgentSkillImportMdRequest, owner: AgentScope):
    files_payload = (
        [{"path": f.path, "content": f.content} for f in req.files]
        if req.files is not None
        else None
    )
    try:
        skill, created = upsert_agent_skill_from_md(
            req.skill_md,
            overwrite=req.overwrite,
            files=files_payload,
            collection_id=req.collection_id,
            agent=owner,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    full = get_agent_skill_full(skill.id or 0)
    return {"created": created, "skill": full}


@app.post("/api/agent-skills/import-zip")
async def api_import_agent_skills_zip(
    owner: AgentScope,
    file: UploadFile = File(...),
    overwrite: bool = Form(True),
    collection_id: Optional[int] = Form(None),
):
    data = await file.read()
    try:
        imported = import_agent_skills_zip(
            data, overwrite=overwrite, collection_id=collection_id, agent=owner
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return {"imported": imported, "count": len(imported)}


@app.get("/api/agent-skills/export.zip")
def api_export_agent_skills_registry(owner: AgentScope):
    data = export_agent_skills_registry_zip(agent=owner)
    return Response(
        content=data,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="agent-skills-registry.zip"'},
    )


@app.get("/api/agent-skills/{skill_ref}")
def api_get_agent_skill(skill_ref: str, owner: AgentScope):
    full = get_agent_skill_full(skill_ref, agent=owner)
    if not full:
        raise HTTPException(status_code=404, detail="Skill not found")
    return full


@app.put("/api/agent-skills/{skill_ref}")
def api_update_agent_skill(skill_ref: str, owner: AgentScope, req: AgentSkillUpdateRequest):
    files_arg = (
        [{"path": f.path, "content": f.content} for f in req.files]
        if req.files is not None
        else ...
    )
    try:
        if req.skill_md is not None:
            parsed = parse_skill_md(req.skill_md)
            updated = update_agent_skill(
                skill_ref,
                name=parsed["name"],
                description=parsed["description"],
                license=parsed["license"],
                compatibility=parsed["compatibility"],
                metadata=parsed["metadata"],
                allowed_tools=parsed["allowed_tools"],
                body=parsed["body"],
                extra_frontmatter=parsed["extra_frontmatter"],
                raw_skill_md=req.skill_md,
                files=files_arg,
                expected_hash=req.expected_hash,
                agent=owner,
            )
        else:
            fields_set = req.model_fields_set
            updated = update_agent_skill(
                skill_ref,
                name=req.name if "name" in fields_set else None,
                description=req.description if "description" in fields_set else None,
                license=req.license if "license" in fields_set else ...,
                compatibility=req.compatibility if "compatibility" in fields_set else ...,
                metadata=req.metadata if "metadata" in fields_set else ...,
                allowed_tools=req.allowed_tools if "allowed_tools" in fields_set else ...,
                body=req.body if "body" in fields_set else None,
                files=files_arg,
                expected_hash=req.expected_hash,
                agent=owner,
            )
    except PackageHashConflictError as e:
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=409,
            content={"detail": str(e), "current_hash": e.current_hash},
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not updated or updated.id is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    return get_agent_skill_full(updated.id)


@app.delete("/api/agent-skills/{skill_ref}")
def api_delete_agent_skill(skill_ref: str, owner: AgentScope, expected_hash: Optional[str] = None):
    try:
        deleted = delete_agent_skill(skill_ref, expected_hash=expected_hash, agent=owner)
    except PackageHashConflictError as e:
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=409,
            content={"detail": str(e), "current_hash": e.current_hash},
        )
    if not deleted:
        raise HTTPException(status_code=404, detail="Skill not found")
    return {"ok": True}


@app.get("/api/agent-skills/{skill_ref}/SKILL.md")
def api_get_agent_skill_md(skill_ref: str, owner: AgentScope):
    s = resolve_agent_skill(skill_ref, agent=owner)
    if not s:
        raise HTTPException(status_code=404, detail="Skill not found")
    return Response(content=effective_skill_md(s), media_type="text/markdown; charset=utf-8")


@app.get("/api/agent-skills/{skill_ref}/export.zip")
def api_export_agent_skill(skill_ref: str, owner: AgentScope):
    try:
        filename, data = export_agent_skill_zip(skill_ref, agent=owner)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return Response(
        content=data,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.get("/api/agent-skills/{skill_ref}/files")
def api_list_agent_skill_files(skill_ref: str, owner: AgentScope):
    s = resolve_agent_skill(skill_ref, agent=owner)
    if not s or s.id is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    return [agent_skill_file_to_dict(f) for f in list_agent_skill_files(s.id)]


@app.get("/api/agent-skills/{skill_ref}/files/{file_path:path}")
def api_get_agent_skill_file(skill_ref: str, owner: AgentScope, file_path: str):
    s = resolve_agent_skill(skill_ref, agent=owner)
    if not s or s.id is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    try:
        f = get_agent_skill_file(s.id, file_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not f:
        raise HTTPException(status_code=404, detail="File not found")
    return agent_skill_file_to_dict(f)


@app.put("/api/agent-skills/{skill_ref}/files/{file_path:path}")
def api_put_agent_skill_file(skill_ref: str, owner: AgentScope, file_path: str, req: AgentSkillFilePutRequest):
    s = resolve_agent_skill(skill_ref, agent=owner)
    if not s or s.id is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    try:
        f = upsert_agent_skill_file(s.id, file_path, req.content)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return agent_skill_file_to_dict(f)


@app.delete("/api/agent-skills/{skill_ref}/files/{file_path:path}")
def api_delete_agent_skill_file(skill_ref: str, owner: AgentScope, file_path: str):
    s = resolve_agent_skill(skill_ref, agent=owner)
    if not s or s.id is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    try:
        deleted = delete_agent_skill_file(s.id, file_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not deleted:
        raise HTTPException(status_code=404, detail="File not found")
    return {"ok": True}


@app.get("/api/agent-skill-collections")
def api_list_agent_skill_collections():
    return list_agent_skill_collections()


@app.post("/api/agent-skill-collections", status_code=201)
def api_create_agent_skill_collection(req: AgentSkillCollectionRequest):
    try:
        return create_agent_skill_collection(req.name, req.description)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@app.get("/api/agent-skill-collections/{collection_id}")
def api_get_agent_skill_collection(collection_id: int):
    coll = get_agent_skill_collection(collection_id)
    if not coll:
        raise HTTPException(status_code=404, detail="Collection not found")
    return coll


@app.put("/api/agent-skill-collections/{collection_id}")
def api_update_agent_skill_collection(
    collection_id: int, req: AgentSkillCollectionRequest
):
    try:
        coll = update_agent_skill_collection(
            collection_id, name=req.name, description=req.description
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not coll:
        raise HTTPException(status_code=404, detail="Collection not found")
    return coll


@app.delete("/api/agent-skill-collections/{collection_id}")
def api_delete_agent_skill_collection(collection_id: int):
    if not delete_agent_skill_collection(collection_id):
        raise HTTPException(status_code=404, detail="Collection not found")
    return {"ok": True}


@app.get("/api/agent-skill-collections/{collection_id}/skills")
def api_list_agent_skill_collection_skills(collection_id: int, owner: AgentScope):
    if not get_agent_skill_collection(collection_id):
        raise HTTPException(status_code=404, detail="Collection not found")
    return list_agent_skills(collection_id=collection_id, agent=owner)


@app.post("/api/agent-skill-collections/{collection_id}/skills", status_code=201)
def api_add_skill_to_collection(
    collection_id: int, req: AgentSkillCollectionMemberRequest
):
    try:
        add_agent_skill_to_collection(collection_id, req.skill_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"ok": True, "collection_id": collection_id, "skill_id": req.skill_id}


@app.delete("/api/agent-skill-collections/{collection_id}/skills/{skill_id}")
def api_remove_skill_from_collection(collection_id: int, skill_id: int):
    if not remove_agent_skill_from_collection(collection_id, skill_id):
        raise HTTPException(status_code=404, detail="Membership not found")
    return {"ok": True}


@app.get("/api/agent-skill-conflicts")
def api_list_agent_skill_conflicts(
    owner: AgentScope,
    collection_id: Optional[int] = None,
    include_resolved: bool = False,
):
    return list_agent_skill_conflicts(
        collection_id=collection_id, include_resolved=include_resolved, agent=owner
    )


@app.post("/api/agent-skill-collections/{collection_id}/conflicts", status_code=201)
def api_report_agent_skill_conflict(
    collection_id: int, req: AgentSkillConflictReportRequest, owner: AgentScope
):
    local_files = (
        [{"path": f.path, "content": f.content} for f in req.local_files]
        if req.local_files is not None
        else []
    )
    try:
        return upsert_agent_skill_conflict(
            collection_id=collection_id,
            skill_id=req.skill_id,
            skill_name=req.skill_name,
            local_path=req.local_path,
            astro_hash=req.astro_hash,
            local_hash=req.local_hash,
            base_hash=req.base_hash,
            local_skill_md=req.local_skill_md,
            local_files=local_files,
            agent=owner,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@app.post("/api/agent-skill-conflicts/{conflict_id}/resolve")
def api_resolve_agent_skill_conflict(
    conflict_id: int, req: AgentSkillConflictResolveRequest
):
    try:
        resolved = resolve_agent_skill_conflict(conflict_id, req.resolution)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not resolved:
        raise HTTPException(status_code=404, detail="Conflict not found")
    return resolved


@app.delete("/api/agent-skill-conflicts/{conflict_id}")
def api_delete_agent_skill_conflict(conflict_id: int):
    if not delete_agent_skill_conflict(conflict_id):
        raise HTTPException(status_code=404, detail="Conflict not found")
    return {"ok": True}


@app.get("/api/agent-skill-tasks")
def api_list_agent_skill_tasks(
    skill_id: Optional[int] = None,
    unassigned: bool = False,
    status: Optional[str] = None,
):
    try:
        return list_agent_skill_tasks(
            skill_id=skill_id, unassigned_only=unassigned, status=status
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@app.get("/api/agent-skill-tasks/{task_id}")
def api_get_agent_skill_task(task_id: int):
    t = get_agent_skill_task(task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    return t


@app.post("/api/agent-skill-tasks", status_code=201)
def api_create_agent_skill_task(req: AgentSkillTaskCreateRequest):
    try:
        return create_agent_skill_task(
            title=req.title,
            description=req.description,
            status=req.status,
            skill_id=req.skill_id,
            linked_task_type=req.linked_task_type,
            linked_task_id=req.linked_task_id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@app.put("/api/agent-skill-tasks/{task_id}")
def api_update_agent_skill_task(task_id: int, req: AgentSkillTaskUpdateRequest):
    fields_set = req.model_fields_set
    try:
        t = update_agent_skill_task(
            task_id,
            title=req.title if "title" in fields_set else None,
            description=req.description if "description" in fields_set else None,
            status=req.status if "status" in fields_set else None,
            skill_id=req.skill_id if "skill_id" in fields_set else ...,
            linked_task_type=req.linked_task_type if "linked_task_type" in fields_set else ...,
            linked_task_id=req.linked_task_id if "linked_task_id" in fields_set else ...,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    return t


@app.delete("/api/agent-skill-tasks/{task_id}")
def api_delete_agent_skill_task(task_id: int):
    if not delete_agent_skill_task(task_id):
        raise HTTPException(status_code=404, detail="Task not found")
    return {"ok": True}


# ── Scripts ───────────────────────────────────────────────────────────────


class ScriptRequest(BaseModel):
    title: str
    source: str = ""
    category_id: Optional[int] = None


class ScriptResponse(BaseModel):
    id: int
    title: str
    source: str
    category_id: Optional[int]
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


class ScriptRunRequest(BaseModel):
    source: str = ""
    universe_id: int = 1
    timeout_seconds: int = 120


@app.get("/api/scripts", response_model=list[ScriptResponse])
def api_list_scripts(q: str = "", category_id: Optional[int] = None, universe_id: Optional[int] = None):
    return [script_to_dict(s) for s in list_scripts(q, category_id, universe_id=universe_id)]


@app.get("/api/scripts/{script_id}", response_model=ScriptResponse)
def api_get_script(script_id: int):
    s = get_script(script_id)
    if not s:
        raise HTTPException(status_code=404, detail="Script not found")
    return script_to_dict(s)


@app.post("/api/scripts", response_model=ScriptResponse, status_code=201)
def api_create_script(req: ScriptRequest, universe_id: int = 1):
    try:
        s = create_script(req.title, req.source, req.category_id, universe_id=universe_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    schedule_reindex("script", s.id)
    return script_to_dict(s)


@app.put("/api/scripts/{script_id}", response_model=ScriptResponse)
def api_update_script(script_id: int, req: ScriptRequest):
    try:
        s = update_script(script_id, req.title, req.source, req.category_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not s:
        raise HTTPException(status_code=404, detail="Script not found")
    schedule_reindex("script", s.id)
    return script_to_dict(s)


@app.post("/api/scripts/{script_id}/move-universe", response_model=ScriptResponse)
def api_move_script_universe(script_id: int, req: MoveToUniverseRequest):
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    _validate_move_category(req)
    s = move_script_to_universe(script_id, req.universe_id, req.category_id)
    if not s:
        raise HTTPException(status_code=404, detail="Script not found")
    schedule_reindex("script", s.id)
    return script_to_dict(s)


@app.delete("/api/scripts/{script_id}")
def api_delete_script(script_id: int):
    if not delete_script(script_id):
        raise HTTPException(status_code=404, detail="Script not found")
    schedule_delete_index("script", script_id)
    return {"ok": True}


@app.post("/api/scripts/{script_id}/run")
def api_run_script(script_id: int, timeout_seconds: int = 120):
    from src.python_task_executor import execute_python_source

    s = get_script(script_id)
    if not s:
        raise HTTPException(status_code=404, detail="Script not found")
    try:
        result = execute_python_source(s.source, timeout_seconds, s.universe_id)
        return {"ok": True, **result}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to run: {e}")


@app.post("/api/scripts/run-preview")
def api_run_script_preview(req: ScriptRunRequest):
    from src.python_task_executor import execute_python_source

    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    try:
        result = execute_python_source(req.source, req.timeout_seconds, req.universe_id)
        return {"ok": True, **result}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to run: {e}")


# ── App settings ──────────────────────────────────────────────────────────


class SettingRequest(BaseModel):
    value: str


@app.get("/api/settings/{key}")
def api_get_setting(key: str):
    out: dict = {"key": key, "value": get_setting(key) or ""}
    if key == "agent_task_message_template":
        from src.agent_task_runner import DEFAULT_AGENT_TASK_TEMPLATE

        out["default_value"] = DEFAULT_AGENT_TASK_TEMPLATE
    if key == "schedule_timezone":
        from src.schedule_tz import (
            COMMON_SCHEDULE_TIMEZONES,
            DEFAULT_SCHEDULE_TIMEZONE,
            get_schedule_timezone_name,
        )

        out["default_value"] = DEFAULT_SCHEDULE_TIMEZONE
        out["value"] = get_schedule_timezone_name()
        out["options"] = COMMON_SCHEDULE_TIMEZONES
    if key == "slack_bot_token":
        stored = out["value"]
        out["configured"] = bool(stored.strip())
        out["value"] = ""
    return out


@app.put("/api/settings/{key}")
def api_set_setting(key: str, req: SettingRequest):
    if key == "slack_bot_token":
        val = (req.value or "").strip()
        if val and not val.startswith("xox"):
            raise HTTPException(
                status_code=400,
                detail="Slack bot token should start with xoxb- or xoxp-",
            )
    if key == "schedule_timezone":
        from src.schedule_tz import validate_timezone_name

        try:
            set_setting(key, validate_timezone_name(req.value))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        return {"ok": True}
    set_setting(key, req.value)
    return {"ok": True}


# ── Auth ──────────────────────────────────────────────────────────────────


@app.get("/api/auth/status")
def api_auth_status():
    """Check if API key auth is enabled and if a provided key is valid."""
    stored = get_setting("api_key", "")
    return {"enabled": bool(stored)}


@app.post("/api/auth/login")
def api_auth_login(req: SettingRequest):
    """Validate an API key."""
    stored = get_setting("api_key", "")
    if not stored:
        return {"ok": True}
    if req.value == stored:
        return {"ok": True, "api_key": stored}
    raise HTTPException(status_code=401, detail="Invalid API key")


@app.post("/api/auth/generate-key")
def api_auth_generate_key():
    """Generate a new API key (requires existing key if one is set)."""
    import uuid
    new_key = str(uuid.uuid4())
    set_setting("api_key", new_key)
    return {"api_key": new_key}


@app.post("/api/auth/clear-key")
def api_auth_clear_key():
    """Clear the API key, making the app open again."""
    set_setting("api_key", "")
    return {"ok": True}


# ── Version ───────────────────────────────────────────────────────────────


@app.get("/api/version")
def api_get_version():
    """Return the current running version."""
    import os
    version_file = Path(__file__).resolve().parent.parent / "VERSION"
    version = "dev"
    if version_file.exists():
        version = version_file.read_text().strip()
    build_id = os.environ.get("ASTRO_BUILD_ID", "")
    return {"version": version, "build_id": build_id}


@app.get("/api/version/latest")
def api_get_latest_version():
    """Check Docker Hub for a newer image of marksnyder/astro."""
    import json, os, re, urllib.request

    version_file = Path(__file__).resolve().parent.parent / "VERSION"
    current = "dev"
    if version_file.exists():
        current = version_file.read_text().strip()
    build_id = os.environ.get("ASTRO_BUILD_ID", "")

    try:
        url = "https://hub.docker.com/v2/repositories/marksnyder/astro/tags/?page_size=50&ordering=last_updated"
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode())

        tags = data.get("results", [])
        sha_re = re.compile(r"^[0-9a-f]{7,12}$")
        semver_re = re.compile(r"^\d+\.\d+\.\d+$")

        latest_tag = next((t for t in tags if t["name"] == "latest"), None)
        if not latest_tag:
            return {"current": current, "latest": current, "update_available": False, "build_id": build_id}

        latest_digest = latest_tag.get("digest", "")

        # Strategy 1: compare build SHA against the SHA tag that matches
        # the 'latest' digest (most reliable for Docker-based deploys)
        if build_id:
            latest_sha_tag = next(
                (t["name"] for t in tags if sha_re.match(t["name"]) and t.get("digest") == latest_digest),
                None,
            )
            if latest_sha_tag:
                update_available = not build_id.lower().startswith(latest_sha_tag.lower())
                return {
                    "current": current,
                    "latest": current if not update_available else f"{current} ({latest_sha_tag})",
                    "update_available": update_available,
                    "build_id": build_id,
                    "latest_build": latest_sha_tag,
                }

        # Strategy 2: compare semver VERSION against semver Docker tags
        semver_tags = [t["name"] for t in tags if semver_re.match(t["name"])]
        if semver_tags and current != "dev" and semver_re.match(current):
            semver_tags.sort(key=lambda v: tuple(int(x) for x in v.split(".")), reverse=True)
            latest_ver = semver_tags[0]
            update_available = tuple(int(x) for x in latest_ver.split(".")) > tuple(int(x) for x in current.split("."))
            return {
                "current": current,
                "latest": latest_ver,
                "update_available": update_available,
                "build_id": build_id,
            }

        return {"current": current, "latest": current, "update_available": False, "build_id": build_id}
    except Exception as e:
        print(f"[Astro] WARNING: Version check failed: {e}")
        return {"current": current, "latest": current, "update_available": False, "build_id": build_id}


@app.get("/api/backup/info")
def api_backup_info():
    """Return estimated backup size before creating the archive."""
    return estimate_backup_size()


@app.get("/api/backup")
def api_backup():
    """Download a ZIP archive of all Astro data (DB, images, documents, vector store)."""
    zip_path = create_backup()
    ts = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")

    def _cleanup() -> None:
        zip_path.unlink(missing_ok=True)

    return FileResponse(
        zip_path,
        filename=f"astro-backup-{ts}.zip",
        media_type="application/zip",
        background=BackgroundTask(_cleanup),
    )


@app.post("/api/restore")
async def api_restore(file: UploadFile):
    """Restore Astro data from a backup ZIP archive.

    This replaces the current database, images, documents, and vector store.
    """
    if not file.filename or not file.filename.endswith(".zip"):
        raise HTTPException(status_code=400, detail="Please upload a .zip file")

    with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as tmp:
        shutil.copyfileobj(file.file, tmp)
        tmp_path = Path(tmp.name)

    try:
        summary = restore_backup(tmp_path)
    except Exception as e:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Invalid backup file: {e}")
    finally:
        tmp_path.unlink(missing_ok=True)

    return {
        "ok": True,
        "restored": summary,
        "message": "Restore complete (including vector store).",
    }


@app.post("/api/reindex")
def api_reindex():
    """Rebuild the entire vector store from the database and document files.

    Call this after a restore to re-create all embeddings.
    """
    import traceback
    from src.store import clear, add_documents as add_docs, upsert_item

    counts = {t: 0 for t in INDEXED_CONTENT_TYPES}
    counts["document_chunks"] = 0

    try:
        print("[reindex] Clearing vector store...")
        clear()

        print("[reindex] Indexing structured content...")
        for content_type in INDEXED_CONTENT_TYPES:
            list_fn = {
                "markdown": list_markdowns,
                "script": list_scripts,
                "link": list_links,
                "diagram": list_diagrams,
                "table": list_tables,
            }[content_type]
            items = list_fn()
            for item in items:
                payload = build_index_payload(content_type, item.id)
                if not payload:
                    continue
                content, title, uid, extra = payload
                if not content.strip():
                    continue
                upsert_item(content_type, item.id, content, title, uid, extra)
                counts[content_type] += 1

        print("[reindex] Indexing documents...")
        all_meta = get_all_document_meta()
        if DOCUMENTS_DIR.is_dir():
            for f in DOCUMENTS_DIR.rglob("*"):
                if not f.is_file():
                    continue
                if f.suffix.lower() not in SUPPORTED_EXTENSIONS:
                    continue
                try:
                    rel = str(f.relative_to(DOCUMENTS_DIR))
                    uid = all_meta.get(rel, {}).get("universe_id", 1)
                    docs = load_document(str(f))
                    if docs:
                        for doc in docs:
                            doc.metadata["source"] = str(f)
                        chunks = chunk_documents(docs)
                        add_docs(chunks, universe_id=uid)
                        counts["document_chunks"] += len(chunks)
                    from src.document_search import index_document_text

                    index_document_text(rel)
                except Exception as e:
                    print(f"[reindex] Error processing {f.name}: {e}")

        print(f"[reindex] Done: {counts}")
        return {"ok": True, "reindexed": counts}

    except Exception as e:
        print(f"[reindex] FATAL: {e}")
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Reindex failed: {str(e)}")


@app.get("/api/agent-tasks/delivery")
def api_agent_task_delivery():
    from src.slack_client import get_status

    return {
        "delivery": "slack",
        "label": "Slack",
        "status": get_status(),
    }


@app.get("/api/slack/status")
def api_slack_status():
    from src.slack_client import get_status

    return get_status()


@app.get("/api/slack/channels")
def api_slack_channels():
    from src.slack_client import get_status, list_channels

    status = get_status()
    if not status.get("connected"):
        raise HTTPException(
            status_code=503,
            detail=status.get("error") or "Slack not connected",
        )
    try:
        return list_channels()
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@app.get("/api/slack/users")
def api_slack_users():
    from src.slack_client import get_status, list_users

    status = get_status()
    if not status.get("connected"):
        raise HTTPException(
            status_code=503,
            detail=status.get("error") or "Slack not connected",
        )
    try:
        return list_users()
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


# ── Diagrams ──────────────────────────────────────────────────────────────


class DiagramRequest(BaseModel):
    title: str
    data: str = '{"type":"excalidraw","version":2,"source":"https://excalidraw.com","elements":[],"appState":{"viewBackgroundColor":"#ffffff","gridSize":20},"files":{}}'
    category_id: Optional[int] = None


class DiagramResponse(BaseModel):
    id: int
    title: str
    data: str
    category_id: Optional[int]
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


class DiagramSummaryResponse(BaseModel):
    id: int
    title: str
    category_id: Optional[int]
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


@app.get("/api/diagrams", response_model=list[DiagramSummaryResponse])
def api_list_diagrams(q: str = "", category_id: Optional[int] = None, universe_id: Optional[int] = None):
    return [diagram_summary_to_dict(d) for d in list_diagram_summaries(q, category_id, universe_id=universe_id)]


@app.get("/api/diagrams/{diagram_id}", response_model=DiagramResponse)
def api_get_diagram(diagram_id: int):
    diagram = get_diagram(diagram_id)
    if not diagram:
        raise HTTPException(status_code=404, detail="Diagram not found")
    return diagram_to_dict(diagram)


@app.post("/api/diagrams", response_model=DiagramResponse, status_code=201)
def api_create_diagram(req: DiagramRequest, universe_id: int = 1):
    diagram = create_diagram(req.title, req.data, req.category_id, universe_id=universe_id)
    schedule_reindex("diagram", diagram.id)
    return diagram_to_dict(diagram)


@app.put("/api/diagrams/{diagram_id}", response_model=DiagramResponse)
def api_update_diagram(diagram_id: int, req: DiagramRequest):
    diagram = update_diagram(diagram_id, req.title, req.data, req.category_id)
    if not diagram:
        raise HTTPException(status_code=404, detail="Diagram not found")
    schedule_reindex("diagram", diagram.id)
    return diagram_to_dict(diagram)


@app.post("/api/diagrams/{diagram_id}/move-universe", response_model=DiagramResponse)
def api_move_diagram_universe(diagram_id: int, req: MoveToUniverseRequest):
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    _validate_move_category(req)
    diagram = move_diagram_to_universe(diagram_id, req.universe_id, req.category_id)
    if not diagram:
        raise HTTPException(status_code=404, detail="Diagram not found")
    schedule_reindex("diagram", diagram.id)
    return diagram_to_dict(diagram)


@app.delete("/api/diagrams/{diagram_id}")
def api_delete_diagram(diagram_id: int):
    if not delete_diagram(diagram_id):
        raise HTTPException(status_code=404, detail="Diagram not found")
    schedule_delete_index("diagram", diagram_id)
    return {"ok": True}


# ── Tables ────────────────────────────────────────────────────────────────


class TableRequest(BaseModel):
    title: str
    columns: str = "[]"
    category_id: Optional[int] = None


class TableResponse(BaseModel):
    id: int
    title: str
    columns: str
    category_id: Optional[int]
    pinned: bool
    created_at: str
    updated_at: str
    universe_id: int = 1


class TableRowRequest(BaseModel):
    data: str = "{}"
    sort_order: int = 0


class TableRowResponse(BaseModel):
    id: int
    table_id: int
    data: str
    sort_order: int
    created_at: str


@app.get("/api/tables", response_model=list[TableResponse])
def api_list_tables(q: str = "", category_id: Optional[int] = None, universe_id: Optional[int] = None):
    return [table_to_dict(t) for t in list_tables(q, category_id, universe_id=universe_id)]


@app.get("/api/tables/{table_id}", response_model=TableResponse)
def api_get_table(table_id: int):
    t = get_table(table_id)
    if not t:
        raise HTTPException(status_code=404, detail="Table not found")
    return table_to_dict(t)


@app.post("/api/tables", response_model=TableResponse, status_code=201)
def api_create_table(req: TableRequest, universe_id: int = 1):
    t = create_table(req.title, req.columns, req.category_id, universe_id=universe_id)
    schedule_reindex("table", t.id)
    return table_to_dict(t)


@app.put("/api/tables/{table_id}", response_model=TableResponse)
def api_update_table(table_id: int, req: TableRequest):
    t = update_table(table_id, req.title, req.columns, req.category_id)
    if not t:
        raise HTTPException(status_code=404, detail="Table not found")
    schedule_reindex("table", t.id)
    return table_to_dict(t)


@app.post("/api/tables/{table_id}/move-universe", response_model=TableResponse)
def api_move_table_universe(table_id: int, req: MoveToUniverseRequest):
    if not get_universe(req.universe_id):
        raise HTTPException(status_code=400, detail="Universe not found")
    _validate_move_category(req)
    t = move_table_to_universe(table_id, req.universe_id, req.category_id)
    if not t:
        raise HTTPException(status_code=404, detail="Table not found")
    schedule_reindex("table", t.id)
    return table_to_dict(t)


@app.delete("/api/tables/{table_id}")
def api_delete_table(table_id: int):
    if not delete_table(table_id):
        raise HTTPException(status_code=404, detail="Table not found")
    schedule_delete_index("table", table_id)
    return {"ok": True}


# ── Table rows ────────────────────────────────────────────────────────────


@app.get("/api/tables/{table_id}/rows")
def api_list_table_rows(
    table_id: int,
    search: str = "",
    page: int = 1,
    page_size: int = 50,
    sort_by: str = "",
    sort_dir: str = "asc",
):
    if not get_table(table_id):
        raise HTTPException(status_code=404, detail="Table not found")
    page_size = min(page_size, 200)
    sort_key = sort_by.strip() or None
    rows, total = list_table_rows(
        table_id,
        search,
        page=page,
        page_size=page_size,
        sort_by=sort_key,
        sort_dir=sort_dir,
    )
    return {
        "rows": [table_row_to_dict(r) for r in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
        "has_more": (page * page_size) < total,
    }


@app.post("/api/tables/{table_id}/rows", status_code=201)
def api_create_table_row(table_id: int, req: TableRowRequest):
    if not get_table(table_id):
        raise HTTPException(status_code=404, detail="Table not found")
    row = create_table_row(table_id, req.data, req.sort_order)
    schedule_reindex("table", table_id)
    return table_row_to_dict(row)


@app.put("/api/table-rows/{row_id}")
def api_update_table_row(row_id: int, req: TableRowRequest):
    row = update_table_row(row_id, req.data, req.sort_order)
    if not row:
        raise HTTPException(status_code=404, detail="Row not found")
    schedule_reindex("table", row.table_id)
    return table_row_to_dict(row)


@app.delete("/api/table-rows/{row_id}")
def api_delete_table_row(row_id: int):
    row = get_table_row(row_id)
    if not row:
        raise HTTPException(status_code=404, detail="Row not found")
    table_id = row.table_id
    if not delete_table_row(row_id):
        raise HTTPException(status_code=404, detail="Row not found")
    schedule_reindex("table", table_id)
    return {"ok": True}


# ── Table CSV import/export ───────────────────────────────────────────────


@app.get("/api/tables/{table_id}/export-csv")
def api_export_table_csv(table_id: int):
    import csv, io, json
    t = get_table(table_id)
    if not t:
        raise HTTPException(status_code=404, detail="Table not found")
    columns = json.loads(t.columns)
    col_names = [c["name"] for c in columns]
    all_rows, _ = list_table_rows(table_id, page=1, page_size=100000)
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(col_names)
    for row in all_rows:
        row_data = json.loads(row.data)
        writer.writerow([row_data.get(cn, "") for cn in col_names])
    from fastapi.responses import Response
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{t.title or "table"}.csv"'},
    )


@app.post("/api/tables/{table_id}/import-csv")
async def api_import_table_csv(table_id: int, file: UploadFile):
    import csv, io, json
    t = get_table(table_id)
    if not t:
        raise HTTPException(status_code=404, detail="Table not found")
    columns = json.loads(t.columns)
    col_map = {c["name"]: c["type"] for c in columns}
    content = (await file.read()).decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(content))
    count = 0
    for csv_row in reader:
        data = {}
        for key, val in csv_row.items():
            if key not in col_map:
                continue
            ctype = col_map[key]
            if ctype == "number":
                try:
                    data[key] = float(val) if val else 0
                except ValueError:
                    data[key] = 0
            elif ctype == "boolean":
                data[key] = val.lower() in ("true", "1", "yes") if val else False
            elif ctype == "datetime":
                data[key] = val or ""
            else:
                data[key] = val or ""
        create_table_row(table_id, json.dumps(data), count)
        count += 1
    schedule_reindex("table", table_id)
    return {"ok": True, "imported": count}


@app.post("/api/tables/import-csv-new")
async def api_import_csv_new_table(file: UploadFile, universe_id: int = 1):
    import csv, io, json
    if not file.filename:
        raise HTTPException(status_code=400, detail="No filename")
    content = (await file.read()).decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(content))
    fieldnames = reader.fieldnames or []
    if not fieldnames:
        raise HTTPException(status_code=400, detail="CSV has no headers")
    # Infer column types from first row
    first_rows = []
    for i, row in enumerate(reader):
        first_rows.append(row)
        if i >= 20:
            break
    columns = []
    for fn in fieldnames:
        ctype = "string"
        sample_vals = [r.get(fn, "") for r in first_rows if r.get(fn, "")]
        if sample_vals:
            if all(v.lower() in ("true", "false", "1", "0", "yes", "no") for v in sample_vals):
                ctype = "boolean"
            else:
                try:
                    for v in sample_vals:
                        float(v)
                    ctype = "number"
                except ValueError:
                    import re

                    if all(
                        re.match(
                            r"^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$",
                            v.strip(),
                        )
                        for v in sample_vals
                    ):
                        ctype = "datetime"
        columns.append({"name": fn, "type": ctype})
    title = file.filename.rsplit(".", 1)[0] if "." in file.filename else file.filename
    t = create_table(title, json.dumps(columns), universe_id=universe_id)
    # Re-read for all rows
    all_reader = csv.DictReader(io.StringIO(content))
    col_map = {c["name"]: c["type"] for c in columns}
    count = 0
    for csv_row in all_reader:
        data = {}
        for key, val in csv_row.items():
            if key not in col_map:
                continue
            ctype = col_map[key]
            if ctype == "number":
                try:
                    data[key] = float(val) if val else 0
                except ValueError:
                    data[key] = 0
            elif ctype == "boolean":
                data[key] = val.lower() in ("true", "1", "yes") if val else False
            else:
                data[key] = val or ""
        create_table_row(t.id, json.dumps(data), count)
        count += 1
    schedule_reindex("table", t.id)
    return {"ok": True, "table_id": t.id, "title": t.title, "columns": len(columns), "rows": count}


# ── Search ────────────────────────────────────────────────────────────────


@app.get("/api/search")
def api_search(
    q: str,
    k: int = 20,
    universe_id: Optional[int] = None,
    global_search: bool = False,
    semantic: bool = False,
):
    """Search markdowns, scripts, documents, diagrams, tables, and links.

    Default: fast text search (titles + content). Pass semantic=true to also include
    vector-store results (better for topical/RAG queries, weaker for exact names).
    """
    if not q.strip():
        raise HTTPException(status_code=400, detail="Query parameter 'q' is required")
    scope_uid = None if global_search or universe_id is None else universe_id
    results = text_search(q.strip(), k=k, universe_id=scope_uid)

    if semantic:
        seen = {
            f"{r['content_type']}:{r.get('item_id') or r.get('document_path')}"
            for r in results
        }
        for hit in search_content(q.strip(), k=k, universe_id=scope_uid):
            key = f"{hit['content_type']}:{hit.get('item_id') or hit.get('document_path')}"
            if key not in seen:
                seen.add(key)
                results.append(hit)
        results = results[: max(1, min(k, 50))]

    return {
        "query": q.strip(),
        "global": scope_uid is None,
        "universe_id": universe_id,
        "mode": "hybrid" if semantic else "text",
        "results": results,
    }


# ── Dashboard widgets ────────────────────────────────────────────────────


class DashboardWidgetRequest(BaseModel):
    tag: str
    title: str = ""
    body: str = ""
    column_index: int = 0
    sort_order: int | None = None
    bg_color: str | None = None
    universe_id: int = 1


class DashboardWidgetUpdateRequest(BaseModel):
    title: str = ""
    body: str = ""
    bg_color: str | None = None


class DashboardColorUpdateRequest(BaseModel):
    universe_id: int = 1
    bg_color: str | None = None


class DashboardWidgetMoveRequest(BaseModel):
    column_index: int
    sort_order: int | None = None
    universe_id: int = 1


class DashboardWidgetReorderRequest(BaseModel):
    universe_id: int = 1
    widgets: list[dict]


class DashboardMarkdownLinkRequest(BaseModel):
    """Link an existing markdown, or create a new markdown and link it."""
    universe_id: int = 1
    markdown_id: int | None = None
    title: str | None = None
    body: str = ""
    category_id: int | None = None
    column_index: int = 0
    sort_order: int | None = None
    bg_color: str | None = None


class DashboardMarkdownLinkMoveRequest(BaseModel):
    column_index: int
    sort_order: int | None = None
    universe_id: int = 1


class DashboardReorderRequest(BaseModel):
    universe_id: int = 1
    items: list[dict]


@app.get("/api/canvas")
def api_get_canvas(universe_id: int = 1):
    try:
        return canvas_state(universe_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.post("/api/canvas")
def api_change_canvas(req: CanvasAction, universe_id: int = 1):
    try:
        return canvas_state(universe_id, req)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/dashboard/widgets")
def api_list_dashboard_widgets(universe_id: int = 1):
    return [widget_to_dict(w) for w in list_dashboard_widgets(universe_id)]


@app.post("/api/dashboard/widgets", status_code=201)
def api_create_dashboard_widget(req: DashboardWidgetRequest):
    try:
        w = create_dashboard_widget(
            universe_id=req.universe_id,
            tag=req.tag,
            title=req.title,
            body=req.body,
            column_index=req.column_index,
            sort_order=req.sort_order,
            bg_color=req.bg_color,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return widget_to_dict(w)


@app.put("/api/dashboard/widgets/{tag}")
def api_upsert_dashboard_widget(tag: str, req: DashboardWidgetRequest):
    try:
        kwargs = dict(
            universe_id=req.universe_id,
            tag=tag,
            title=req.title,
            body=req.body,
            column_index=req.column_index,
            sort_order=req.sort_order,
        )
        if "bg_color" in req.model_fields_set:
            kwargs["bg_color"] = req.bg_color
        w = upsert_dashboard_widget(**kwargs)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return widget_to_dict(w)


@app.patch("/api/dashboard/widgets/{tag}")
def api_update_dashboard_widget(tag: str, req: DashboardWidgetUpdateRequest, universe_id: int = 1):
    kwargs = {}
    if "bg_color" in req.model_fields_set:
        kwargs["bg_color"] = req.bg_color
    w = update_dashboard_widget(universe_id, tag, req.title, req.body, **kwargs)
    if not w:
        raise HTTPException(status_code=404, detail="Widget not found")
    return widget_to_dict(w)


@app.patch("/api/dashboard/widgets/{tag}/color")
def api_update_dashboard_widget_color(tag: str, req: DashboardColorUpdateRequest):
    w = update_dashboard_widget_color(req.universe_id, tag, req.bg_color)
    if not w:
        raise HTTPException(status_code=404, detail="Widget not found")
    return widget_to_dict(w)


@app.patch("/api/dashboard/widgets/{tag}/move")
def api_move_dashboard_widget(tag: str, req: DashboardWidgetMoveRequest):
    try:
        w = move_dashboard_widget(
            req.universe_id,
            tag,
            req.column_index,
            req.sort_order,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not w:
        raise HTTPException(status_code=404, detail="Widget not found")
    return widget_to_dict(w)


@app.post("/api/dashboard/widgets/reorder")
def api_reorder_dashboard_widgets(req: DashboardWidgetReorderRequest):
    try:
        widgets = reorder_dashboard_widgets(req.universe_id, req.widgets)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return [widget_to_dict(w) for w in widgets]


@app.delete("/api/dashboard/widgets/{tag}")
def api_delete_dashboard_widget(tag: str, universe_id: int = 1):
    if not delete_dashboard_widget(universe_id, tag):
        raise HTTPException(status_code=404, detail="Widget not found")
    return {"ok": True, "tag": tag}


class DashboardActionClick(BaseModel):
    universe_id: int
    column_index: int
    revision: str
    action_id: int | None = None


@app.get("/api/dashboard/column-actions")
def api_column_actions(universe_id: int, multiple: bool = False):
    groups = column_actions.list_actions(universe_id)
    return groups if multiple else {col: rows[0] for col, rows in groups.items()}


@app.put("/api/dashboard/column-actions/{column_index}")
def api_set_column_action(universe_id: int, column_index: int, req: column_actions.ColumnAction,
                          action_id: int | None = None, append: bool = False, position: int | None = None):
    try:
        return column_actions.set_action(universe_id, column_index, req, action_id, append, position)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/dashboard/column-actions/{column_index}")
def api_clear_column_action(universe_id: int, column_index: int, action_id: int | None = None):
    try:
        return column_actions.clear_action(universe_id, column_index, action_id)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/dashboard/markdown-links/{link_id}/action")
def api_dashboard_action(link_id: int, req: DashboardActionClick):
    from src.agent_task_runner import ChannelCooldownError, deliver_agent_message

    message = column_actions.resolve_message(req.universe_id, req.column_index, link_id, req.revision, req.action_id)
    if not message:
        raise HTTPException(409, "Entry or action changed. Refresh the dashboard before sending.")
    try:
        deliver_agent_message(*message)
    except ChannelCooldownError as e:
        raise HTTPException(429, f"Channel cooldown: wait {e.wait_seconds:.0f}s")
    except Exception:
        raise HTTPException(502, "Slack delivery failed. Check the channel before retrying.")
    return {"ok": True}


@app.get("/api/dashboard/markdown-links")
def api_list_dashboard_markdown_links(universe_id: int = 1):
    return [markdown_link_to_dict(link) for link in list_dashboard_markdown_links(universe_id)]


@app.post("/api/dashboard/markdown-links", status_code=201)
def api_create_dashboard_markdown_link(req: DashboardMarkdownLinkRequest):
    try:
        markdown_id = req.markdown_id
        if markdown_id is None:
            title = (req.title or "").strip()
            if not title:
                raise ValueError("Provide markdown_id to link an existing markdown, or title to create one")
            markdown = create_markdown(
                title=title,
                body=req.body or "",
                category_id=req.category_id,
                universe_id=req.universe_id,
            )
            schedule_markdown_embed(
                markdown.id, markdown.title, markdown.body, universe_id=req.universe_id
            )
            markdown_id = markdown.id
        link = create_dashboard_markdown_link(
            universe_id=req.universe_id,
            markdown_id=markdown_id,
            column_index=req.column_index,
            sort_order=req.sort_order,
            bg_color=req.bg_color,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return markdown_link_to_dict(link)


@app.patch("/api/dashboard/markdown-links/{link_id}/color")
def api_update_dashboard_markdown_link_color(link_id: int, req: DashboardColorUpdateRequest):
    link = update_dashboard_markdown_link_color(req.universe_id, link_id, req.bg_color)
    if not link:
        raise HTTPException(status_code=404, detail="Markdown link not found")
    return markdown_link_to_dict(link)


@app.patch("/api/dashboard/markdown-links/{link_id}/move")
def api_move_dashboard_markdown_link(link_id: int, req: DashboardMarkdownLinkMoveRequest):
    try:
        link = move_dashboard_markdown_link(
            req.universe_id,
            link_id,
            req.column_index,
            req.sort_order,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not link:
        raise HTTPException(status_code=404, detail="Markdown link not found")
    return markdown_link_to_dict(link)


@app.delete("/api/dashboard/markdown-links/{link_id}")
def api_delete_dashboard_markdown_link(link_id: int, universe_id: int = 1):
    if not delete_dashboard_markdown_link(universe_id, link_id):
        raise HTTPException(status_code=404, detail="Markdown link not found")
    return {"ok": True, "id": link_id}


@app.post("/api/dashboard/reorder")
def api_reorder_dashboard(req: DashboardReorderRequest):
    try:
        return reorder_dashboard_items(req.universe_id, req.items)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


# ── Stats ────────────────────────────────────────────────────────────────


@app.get("/api/stats", response_model=StatsResponse)
def api_stats():
    from src.migrate import get_current_version
    from src.markdowns import _get_conn
    conn = _get_conn()
    version = get_current_version(conn)
    conn.close()
    return StatsResponse(chunks=doc_count(), schema_version=version)


# Serve built React app if it exists
_static = Path(__file__).resolve().parent.parent / "web" / "dist"
if _static.is_dir():
    # SPA catch-all: serve index.html for client-side routes like /mobile
    _index_html = _static / "index.html"

    @app.get("/sw.js")
    def service_worker():
        return FileResponse(
            str(_static / "sw.js"),
            media_type="application/javascript",
            headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
        )

    @app.get("/manifest.json")
    def pwa_manifest():
        return FileResponse(
            str(_static / "manifest.json"),
            media_type="application/manifest+json",
        )

    @app.get("/mobile")
    @app.get("/mobile/{rest:path}")
    def spa_mobile(rest: str = ""):
        return FileResponse(str(_index_html))

    @app.get("/browse")
    @app.get("/browse/{rest:path}")
    def spa_browse(rest: str = "", offer: str | None = None, url: str | None = None, title: str | None = None, save: str | None = None):
        params = {"view": "links"}
        if offer is not None:
            params["offer"] = offer
        if save is not None:
            params["save"] = save
        if url is not None:
            params["url"] = url
        if title is not None:
            params["title"] = title
        from urllib.parse import urlencode
        return RedirectResponse(url=f"/?{urlencode(params)}", status_code=307)

    app.mount("/", StaticFiles(directory=str(_static), html=True), name="static")
