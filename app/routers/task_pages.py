"""Optional issue pages and page placement (P2B-09). Mounted under /api/todos before the generic task routes."""
from __future__ import annotations

from contextlib import ExitStack
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from app import issue_pages, journal_links, memo, placement
from app.repositories import task_fields as tf
from app.repositories import tasks as repo
from app.routers.tasks import PageSelection, get_conn

router = APIRouter(prefix="/api/todos")


def _vault(request: Request):
    return request.app.state.vault


def _override(body: dict[str, Any]) -> dict[str, Any] | None:
    o = body.get("override")
    if o is not None and not isinstance(o, dict):
        raise repo.TaskError("override는 객체여야 합니다.")
    return o


@router.get("/page-candidates")
def page_candidates(request: Request, q: str = "") -> dict:
    vault = _vault(request)
    with vault.content_lock():
        return {"items": issue_pages.candidates(vault, q)}


@router.get("/{task_id}/pages")
def linked_pages(request: Request, task_id: int, conn=Depends(get_conn)) -> dict:
    vault = _vault(request)
    with vault.content_lock():
        return {"items": issue_pages.list_links(conn, vault, task_id)}


@router.post("/{task_id}/pages")
def link_pages(request: Request, task_id: int, body: list[PageSelection], conn=Depends(get_conn)) -> dict:
    vault = _vault(request)
    with vault.content_lock(), conn:
        pages = issue_pages.validate(vault, [p.model_dump() for p in body])
        conn.execute('BEGIN IMMEDIATE')
        issue_pages.add(conn, task_id, pages)
    return {"items": issue_pages.list_links(conn, vault, task_id)}


@router.delete("/{task_id}/pages")
def unlink_page(request: Request, task_id: int, page_uid: str, conn=Depends(get_conn)) -> dict:
    with _vault(request).content_lock(), conn:
        repo.get(conn, task_id)
        conn.execute('DELETE FROM issue_page_links WHERE issue_id=? AND page_uid=?', (task_id, page_uid))
    return {"items": issue_pages.list_links(conn, _vault(request), task_id)}


@router.post("/page-preview")
def preview(request: Request, body: dict[str, Any], conn=Depends(get_conn)) -> dict:
    """Where would the page go? `{task_id}` for an existing issue or `{draft:{title,props,...}}` for a new one."""
    vault = _vault(request)
    if body.get("task_id") is not None:
        task = repo.get(conn, int(body["task_id"]))
        found = placement.existing_page(vault, task)
        if found and not body.get("relocate"):
            return {"exists": True, "path": found}
        if found:  # moving an existing page: say where it is now
            return {"exists": True, "current": found, **placement.plan(conn, vault, task, _override(body))}
    else:
        task = placement.draft_task(body.get("draft") or {})
        if not task["title"]:
            raise repo.TaskError("제목을 입력하세요.")
    return {"exists": False, **placement.plan(conn, vault, task, _override(body))}


@router.post("/with-page", status_code=201)
def create_with_page(request: Request, body: dict[str, Any], conn=Depends(get_conn)) -> dict:
    """'할일 페이지 추가': the issue and its page in one step (all or nothing)."""
    data = {k: v for k, v in body.items() if k != "override" and v is not None}
    vault = _vault(request)
    with vault.content_lock(), ExitStack() as rollback:
        res = placement.create_with_page(conn, vault, data, _override(body))
        task = res["task"]
        days = journal_links.after_task_change(vault, None, task, rollback=rollback)
        rollback.pop_all()
        return {**res, "task": {**task, "journal_days": days}}


@router.post("/{task_id}/page")
def expand_page(request: Request, task_id: int, body: dict[str, Any] | None = None, conn=Depends(get_conn)) -> dict:
    """Issue-only -> issue + page, once. Calling again returns the existing page (created: false)."""
    return placement.expand(conn, _vault(request), task_id, _override(body or {}))


@router.post("/{task_id}/page/relocate")
def relocate_page(request: Request, task_id: int, body: dict[str, Any] | None = None, conn=Depends(get_conn)) -> dict:
    return placement.relocate(conn, _vault(request), task_id, _override(body or {}))


@router.post("/page-rules/overview")
def rules_overview(request: Request, body: dict[str, Any] | None = None, conn=Depends(get_conn)) -> dict:
    body = body or {}
    rules = body.get("rules")
    clean = tf.validate_rules(conn, rules) if rules is not None else None
    return placement.overview(conn, _vault(request), clean, body.get("fallback"))


@router.post("/{task_id}/files")
async def upload_issue_file(request: Request, task_id: int, name: str = "image.png", conn=Depends(get_conn)) -> dict:
    """Pasted/dropped image for an issue memo. Goes into the page's files/ when the issue has a page,
    else into the issue's own folder (moved along when the page is created). Returns the markdown ref."""
    rel = await run_in_threadpool(memo.save_file, conn, _vault(request), task_id, name, await request.body())
    return {"file": rel, "url": f"/api/todos/{task_id}/file?name={rel.rsplit('/', 1)[-1]}"}


@router.get("/{task_id}/file")
def get_issue_file(request: Request, task_id: int, name: str, conn=Depends(get_conn)) -> FileResponse:
    return FileResponse(memo.file_path(conn, _vault(request), task_id, name))
