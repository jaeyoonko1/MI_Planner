from __future__ import annotations

from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
from typing import Iterator, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, StrictInt

from app import db, issue_pages, journal, journal_links, memo, search
from app.repositories import structure_free, tasks as repo
from app.routers.confluence_publish import record_linked_saved
from app.vault import Vault, VaultError, content_revision

router = APIRouter(prefix="/api/todos")


class FreeAnchor(BaseModel):
    kind: Literal["group", "issue"]
    id: StrictInt


class FreePlacement(BaseModel):
    parent_id: StrictInt | None = None
    before: FreeAnchor | None = None


class PageSelection(BaseModel):
    path: str
    page_uid: str


class TodoIn(BaseModel):
    title: str
    status: str | None = None
    priority: int | None = None
    requester: str | None = None
    due_date: str | None = None
    planned_date: str | None = None
    parent_task_id: int | None = None
    eval_id: int | None = None
    page_path: str | None = None
    note: str | None = None
    props: dict | None = None
    mark: str | None = None
    level_id: StrictInt | None = None

    free_placement: FreePlacement | None = None
    page_links: list[PageSelection] = []


class TodoPatch(BaseModel):
    title: str | None = None
    status: str | None = None
    priority: int | None = None
    requester: str | None = None
    due_date: str | None = None
    planned_date: str | None = None
    parent_task_id: int | None = None
    eval_id: int | None = None
    page_path: str | None = None
    note: str | None = None
    note_revision: str | None = None
    props: dict | None = None
    mark: str | None = None
    level_id: StrictInt | None = None


def get_conn(request: Request) -> Iterator:
    conn = db.connect(request.app.state.db_path)
    try:
        yield conn
    finally:
        conn.close()


def _csv(value: str | None) -> list[str]:
    return [v.strip() for v in value.split(",") if v.strip()] if value else []


def _review_source(db_path: Path, conn) -> str:
    path = db_path.resolve()
    stat = path.stat()
    initial = conn.execute(
        "SELECT applied_at FROM schema_migrations ORDER BY name LIMIT 1"
    ).fetchone()
    # The file identity survives writes and restarts. Migration provenance also
    # distinguishes independently created databases copied over the same file.
    birth = getattr(stat, "st_birthtime_ns", stat.st_ctime_ns if path.drive else 0)
    identity = (str(path), stat.st_dev, stat.st_ino, birth, initial["applied_at"])
    return sha256(repr(identity).encode()).hexdigest()


@router.get("")
def list_todos(
    request: Request,
    conn=Depends(get_conn),
    status: str | None = Query(None, description="comma-separated"),
    priority: str | None = Query(None, description="comma-separated 1-3"),
    requester: str | None = None,
    due_within: int | None = Query(None, ge=0),
    overdue: bool = False,
    planned_date: str | None = None,
    eval_id: int | None = None,
    page_path: str | None = None,
    parent_task_id: int | None = None,
    top_level: bool = False,
    q: str | None = None,
    ids: str | None = Query(None, description="comma-separated task ids"),
    planned_from: str | None = None,
    planned_to: str | None = None,
    due_from: str | None = None,
    due_to: str | None = None,
    unplanned: bool = False,
    marked: bool = False,
    open_only: bool = False,
    review_source: bool = False,
) -> dict:
    try:
        prios = [int(p) for p in _csv(priority)]
    except ValueError:
        raise repo.TaskError("priority는 쉼표로 구분한 숫자여야 합니다.") from None
    try:
        id_list = [int(i) for i in _csv(ids)] if ids is not None else None
    except ValueError:
        raise repo.TaskError("ids는 쉼표로 구분한 숫자여야 합니다.") from None
    # user-defined fields: ?field_<key>=a,b (OR within a field, AND across fields)
    ff = {k[6:]: _csv(v) for k, v in request.query_params.items() if k.startswith("field_")}
    items = repo.list_tasks(
        conn, status=_csv(status), priority=prios, requester=requester,
        due_within=due_within, overdue=overdue, planned_date=planned_date,
        eval_id=eval_id, page_path=page_path, parent_task_id=parent_task_id,
        top_level=top_level, q=q, field_filters=ff or None,
        search_body=search.task_list_body(request.app.state.vault, conn) if q else None,
        ids=id_list, planned_from=planned_from, planned_to=planned_to, due_from=due_from,
        due_to=due_to, unplanned=unplanned, marked=marked, open_only=open_only,
    )
    result = {"items": items, "requesters": repo.requesters(conn)}
    if review_source:
        result["review_source"] = _review_source(request.app.state.db_path, conn)
    return result


def _normalize_page_path(vault: Vault, data: dict) -> None:
    path = data.get("page_path")
    if path:
        if not path.strip("/\\ "):
            raise VaultError("연결할 페이지 경로가 필요해요.")
        try:
            data["page_path"] = vault.page_path(path)
        except VaultError as exc:
            raise VaultError("그 경로의 페이지가 없어요. 이미 지워졌거나 옮겨졌을 수 있어요.", 409) from exc


@router.post("", status_code=201)
def create_todo(request: Request, body: TodoIn, conn=Depends(get_conn)) -> dict:
    data = body.model_dump(exclude_none=True, exclude={"free_placement", "page_links"})
    place = body.free_placement
    vault = request.app.state.vault
    # an explicit page_path is a write of the same data the tree deletion checks: take the page lock for it (V-025)
    with vault.content_lock(), ExitStack() as rollback:
        _normalize_page_path(vault, data)
        pages = issue_pages.validate(vault, [p.model_dump() for p in body.page_links])
        if place is None:
            with conn:
                conn.execute('BEGIN IMMEDIATE')
                task = repo.insert(conn, data)
                issue_pages.add(conn, task['id'], pages)
                if task.get('page_path'):
                    issue_pages.default_link(conn, vault, task['id'], task['page_path'])
                    task = repo.get(conn, task['id'])
                days = journal_links.after_task_change(vault, None, task, rollback=rollback)
        else:
            before = (place.before.kind, place.before.id) if place.before else None
            task = structure_free.create_task(conn, data, place.parent_id, before, linked_pages=pages)
            days = journal_links.after_task_change(vault, None, task, rollback=rollback)
        rollback.pop_all()
        return {**task, "journal_days": days}


class FromLine(BaseModel):
    date: str  # journal day, YYYY-MM-DD
    line_index: int  # 0-based line within that day's body
    expected_revision: str | None = None


@router.post("/from-line", status_code=201)
def promote_line(request: Request, body: FromLine, conn=Depends(get_conn)) -> dict:
    """Journal checkbox line -> task (planned_date = that day); the line keeps a link."""
    def make(spec: dict) -> dict:
        return repo.insert(conn, spec)

    def existing(title: str, day: str) -> dict | None:
        key = title.casefold()
        for t in repo.list_tasks(conn, planned_date=day, open_only=True):
            if t["title"].strip().casefold() == key:
                return t
        return None

    vault = request.app.state.vault
    day = journal.parse_day(body.date)
    with vault.content_lock(), ExitStack() as rollback:
        journal.require_day_revision(vault, day, body.expected_revision)
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            res = journal.promote_line(vault, day, body.line_index, make, existing, rollback=rollback)
            res["tasks"] = journal_links.task_map(conn, list(res["days"].values()))
        rollback.pop_all()
    return res


@router.get("/{task_id}/journal-lines")
def journal_lines(request: Request, task_id: int, conn=Depends(get_conn)) -> dict:
    """Journal days and line texts that link this issue (V-023)."""
    repo.get(conn, task_id)
    return {"lines": journal_links.task_lines(request.app.state.vault, task_id)}


@router.get("/{task_id}")
def get_todo(request: Request, task_id: int, conn=Depends(get_conn)) -> dict:
    # the memo of an issue with a page IS the page body (P2B-10); reading unifies old diverged pairs once
    vault = request.app.state.vault
    with vault.content_lock():
        return memo.read(conn, vault, task_id)


@router.patch("/{task_id}")
def patch_todo(request: Request, task_id: int, body: TodoPatch, conn=Depends(get_conn)) -> dict:
    # fields_set lets clients clear a field by sending null explicitly
    data = body.model_dump(exclude_unset=True, exclude={"note_revision"})
    vault = request.app.state.vault
    with vault.content_lock(), ExitStack() as rollback:
        _normalize_page_path(vault, data)  # under the lock: a tree deleted while this waited is not recorded as a page
        before = repo.get(conn, task_id)
        repo.validate_update(conn, task_id, data)  # a doomed request must not touch the page body
        if "note" in data:
            memo.write_note(vault, before, data["note"], body.note_revision, rollback=rollback)
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            task = repo.update_in_transaction(conn, task_id, data)
            if data.get('page_path'):
                issue_pages.default_link(conn, vault, task_id, data['page_path'])
                task = repo.get(conn, task_id)
            days = journal_links.after_task_change(vault, before, task, rollback=rollback)
        rollback.pop_all()
        if "note" in data:
            task["note_revision"] = content_revision(task.get("note"))
            queue_error = record_linked_saved(request, before)
            if queue_error:
                task["publish_queue_error"] = queue_error
    # the linked journal line follows the task (title, check, mark, planned day)
    return {**task, "journal_days": days}


@router.delete("/{task_id}")
def delete_todo(request: Request, task_id: int, conn=Depends(get_conn)) -> dict:
    vault = request.app.state.vault
    with vault.content_lock(), ExitStack() as rollback:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            before = repo.get(conn, task_id)
            repo.delete_in_transaction(conn, task_id)
            days = journal_links.after_task_change(vault, before, None, rollback=rollback)
        rollback.pop_all()
        try:  # leftover pre-page images go to .trash/ so a reused id never inherits them
            vault.trash_issue_files(task_id)
        except OSError:
            pass
    return {"ok": True, "journal_days": days}
