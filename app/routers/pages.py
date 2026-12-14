from __future__ import annotations

from contextlib import ExitStack, closing, nullcontext
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator

from app import db, issue_pages, memo, placement, top_trees
from app.routers import canvas
from app.routers.confluence_publish import ordinary_page_meta, record_saved
from app.vault import Vault, VaultError, content_revision

router = APIRouter(prefix="/api/pages")
router.include_router(canvas.router)


def _vault(request: Request) -> Vault:
    return request.app.state.vault


class PageCreate(BaseModel):
    parent: str = ""
    title: str
    type: str = "note"


class PageUpdate(BaseModel):
    title: Optional[str] = None
    parent: Optional[str] = None
    order: Optional[int] = None
    expected_page_uid: str | None = Field(default=None, min_length=1)
    expected_title: str | None = None

    @model_validator(mode="after")
    def check_rename(self) -> PageUpdate:
        if self.expected_page_uid is not None or self.expected_title is not None:
            if (not self.expected_page_uid or self.expected_title is None or self.title is None
                    or self.parent is not None or self.order is not None):
                raise ValueError("이름 변경에는 대상 문서와 이전 제목을 함께 보내 주세요.")
        return self


class PageIconUpdate(BaseModel, extra="forbid"):
    page_uid: str = Field(min_length=1)
    field: Literal["icon_shape", "icon_color"]
    previous: str | None
    value: str | None


class PageRestore(BaseModel):
    trashed: str
    original: str


class PageContent(BaseModel):
    content: str
    content_revision: str | None = None
    expected_page_uid: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def check_expected_page(self) -> PageContent:
        if self.expected_page_uid is not None and self.content_revision is None:
            raise ValueError("대상 문서와 본문 리비전을 함께 보내 주세요.")
        return self


Percent = Annotated[int, Field(strict=True, gt=0, le=100)]


class NoteLayout(BaseModel):
    mode: Literal["fit", "scroll"]
    widths: Annotated[list[Percent], Field(min_length=2, max_length=4)] | None = None
    # V-008: one width list per column row (1~4 columns each, up to 6 rows). Written only for multi-row notes.
    rows: Annotated[list[Annotated[list[Percent], Field(min_length=1, max_length=4)]], Field(min_length=2, max_length=6)] | None = None

    @model_validator(mode="after")
    def check_total(self) -> NoteLayout:
        if self.widths is not None and sum(self.widths) != 100:
            raise ValueError("단 너비 비율의 합은 100이어야 합니다.")
        if self.rows is not None and any(sum(row) != 100 for row in self.rows):
            raise ValueError("단 너비 비율의 합은 100이어야 합니다.")
        return self


def _relink(request: Request, fn) -> None:
    conn = db.connect(request.app.state.db_path)
    try:
        fn(conn)
        conn.commit()
    finally:
        conn.close()


@router.get("/tree")
def tree(request: Request, include_page_identity: bool = False) -> dict:
    return {"tree": _vault(request).tree(include_page_identity=include_page_identity)}


@router.get("")
def read_page(request: Request, path: str) -> dict:
    vault = _vault(request)
    with vault.content_lock():
        page = vault.read(path)
        if page["meta"].get("task_id") is not None and not page["meta"].get(memo.FLAG):
            _relink(request, lambda c: memo.before_page_write(c, vault, path))
            page = vault.read(path)
        page = issue_pages.identity(vault, path)
        conn = db.connect(request.app.state.db_path)
        try:
            page['linked_issues'] = issue_pages.linked_issues(conn, page['meta']['page_uid'])
            tid = page['meta'].get('task_id')
            if tid is not None:
                row = conn.execute('SELECT id,issue_uid,default_page_uid FROM tasks WHERE id=?', (tid,)).fetchone()
                if issue_pages.default_task_id(page['meta'], row) is None:
                    page['meta'] = {**page['meta'], 'task_id': None}
        finally:
            conn.close()
    return {**page, "content_revision": content_revision(page["content"])}


@router.put("")
def write_page(request: Request, path: str, body: PageContent) -> dict:
    vault = _vault(request)
    with vault.content_lock():
        if body.expected_page_uid is not None:
            current = vault.read(path)
            if (current["meta"].get("page_uid") != body.expected_page_uid
                    or content_revision(current["content"]) != body.content_revision):
                raise VaultError("노트가 바뀌었어요. 다시 열어 현재 내용을 확인해 주세요.", 409)
        conn = db.connect(request.app.state.db_path)
        try:
            if body.expected_page_uid is not None:
                meta = current["meta"]
                if (meta.get("type") != "note" or meta.get("task_id") is not None
                        or issue_pages.linked_issues(conn, body.expected_page_uid)):
                    raise VaultError("노트가 더 이상 일반 노트가 아니에요. 저장할 노트를 다시 선택해 주세요.", 409)
            tid = memo.before_page_write(conn, vault, path)
            page = vault.write(path, body.content, body.content_revision)
            if tid is not None:
                memo.after_page_write(conn, tid, body.content)
        finally:
            conn.close()
        record_saved(request, page)
    return {**page, "content_revision": content_revision(page["content"])}


@router.patch("/icon")
def update_icon(request: Request, path: str, body: PageIconUpdate) -> dict:
    _vault(request).set_page_icon(path, body.page_uid, body.field, body.previous, body.value)
    return {body.field: body.value}


@router.put("/layout")
def write_note_layout(request: Request, path: str, body: NoteLayout) -> dict:
    layout = body.model_dump(exclude_none=True)
    _vault(request).set_note_layout(path, layout)
    return {"note_layout": layout}


@router.post("/files")
async def upload_file(request: Request, path: str, name: str = "image.png") -> dict:
    """Raw-body image upload (pasted screenshots). Returns the page-relative file path."""
    return {"file": await run_in_threadpool(_vault(request).save_file, path, name, await request.body())}


@router.get("/file")
def get_file(request: Request, path: str, name: str) -> FileResponse:
    return FileResponse(_vault(request).file_path(path, name))


@router.post("")
def create_page(request: Request, body: PageCreate) -> dict:
    title = body.title
    if not body.parent.strip("/"):  # a new top-level tree (V-025)
        conn = db.connect(request.app.state.db_path)
        try:
            title = top_trees.check_name(_vault(request), body.title, names=top_trees.display_names(conn))
        finally:
            conn.close()
    vault = _vault(request)
    with vault.content_lock():
        meta = ordinary_page_meta(request, body.parent, body.type)
        return vault.create(body.parent, title, body.type, extra_meta=meta)


@router.get("/tree-blockers")
def tree_blockers(request: Request) -> dict:
    """Top-level trees that cannot be deleted because issue / evaluation pages live in them (V-025)."""
    vault = _vault(request)
    with vault.content_lock():
        conn = db.connect(request.app.state.db_path)
        try:
            return {"blocked": top_trees.blocked_trees(vault, conn)}
        finally:
            conn.close()


@router.get("/rename-impact")
def rename_impact(request: Request, path: str, title: str) -> dict:
    """What renaming a top-level tree breaks (path links, rules), before the user confirms (V-025)."""
    if not top_trees.is_top(path):
        raise VaultError("최상위 트리만 확인할 수 있어요.")
    vault = _vault(request)
    conn = db.connect(request.app.state.db_path)
    try:
        top_trees.check_name(vault, title, exclude=path, names=top_trees.display_names(conn))
        return top_trees.rename_impact(vault, conn, path, title)
    finally:
        conn.close()


@router.patch("")
def update_page(request: Request, path: str, body: PageUpdate) -> dict:
    vault = _vault(request)
    with vault.content_lock(), ExitStack() as rollback:
        path = vault.page_path(path)
        title = body.title
        top = top_trees.is_top(path)
        if top_trees.is_system(path) and (body.title is not None or body.parent not in (None, "")):
            raise VaultError("시스템 트리는 폴더 이름과 위치를 바꿀 수 없어요. 이름 변경은 사이드바 표시 이름만 바뀌어요.")
        if (top and body.title is not None) or (not top and body.parent == "" and body.title is None):
            conn = db.connect(request.app.state.db_path)
            try:
                title = top_trees.check_name(vault, body.title if body.title is not None else path.rsplit("/", 1)[-1],
                                             exclude=path, names=top_trees.display_names(conn),
                                             duplicate_status=409 if body.expected_page_uid else 400)
            finally:
                conn.close()
            if body.title is None:
                title = None  # moved to the top level under its own name; the check above only guards the name
        changes_path = title is not None or body.parent is not None
        with closing(db.connect(request.app.state.db_path)) if changes_path else nullcontext() as conn:
            if conn is not None:
                placement.prepare_page_paths(conn, vault, path)
            page = vault.update(path, title=title, parent=body.parent, order=body.order,
                                expected_page_uid=body.expected_page_uid, expected_title=body.expected_title,
                                rollback=rollback)
            if conn is not None and page["path"] != path:
                placement.repoint(conn, path, page["path"])
                top_trees.repoint_folds(conn, path, page["path"])
                conn.commit()
        rollback.pop_all()
    return page


@router.delete("")
def delete_page(request: Request, path: str) -> dict:
    vault = _vault(request)
    with vault.content_lock(), ExitStack() as rollback:
        path = vault.page_path(path)
        if top_trees.is_system(path):
            raise VaultError("시스템 트리는 지울 수 없어요. 일지 자동 생성과 할일 자동 배치가 이 폴더를 써요.")
        # The checks and the move to the trash run under the same lock that everything writing an issue / evaluation page_path
        # takes (page creation, moves, the task API), so nothing can attach a page to the tree between the check and the move.
        if top_trees.is_top(path):
            if len(vault.tree()) <= 1:
                raise VaultError("최상위 트리는 최소 1개 남아야 해요.")
            conn = db.connect(request.app.state.db_path)
            try:
                blockers = top_trees.blocking_pages(vault, conn).get(path, [])
            finally:
                conn.close()
            if blockers:  # a tree that still holds issue / evaluation pages is not deleted (API too, not only the UI)
                raise VaultError(top_trees.delete_block_message(blockers), 409)
        with closing(db.connect(request.app.state.db_path)) as conn:
            placement.prepare_page_paths(conn, vault, path)
            trashed = vault.delete(path, rollback=rollback)
            placement.unlink(conn, path)
            conn.commit()
        rollback.pop_all()
    return {"trashed": trashed}


@router.post("/restore")
def restore_page(request: Request, body: PageRestore) -> dict:
    """Undo a page delete (V-010 sidebar menu): put the trashed folder back next to where it was."""
    vault = _vault(request)
    with vault.content_lock():
        path = vault.restore_page(body.trashed, body.original)
        _relink(request, lambda c: issue_pages.restored(c, vault, path))
        return vault.read(path)
