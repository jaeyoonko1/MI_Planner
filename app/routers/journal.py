from __future__ import annotations

import calendar
from datetime import date as Date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app import db, journal, journal_carry, journal_excerpts, journal_links, journal_pulse, journal_recovery, top_trees
from app.routers import settings
from app.vault import MAX_UPLOAD_BYTES, Vault, VaultError, content_revision

router = APIRouter(prefix="/api/journal")


class DayContent(BaseModel):
    content: str
    expected_revision: str | None = None


PulseHash = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class PulseMemo(BaseModel):
    source: PulseHash
    request_id: UUID
    captured_at: datetime
    text: Annotated[str, Field(min_length=1, max_length=journal_pulse.MAX_MEMO)]
    expected_revision: PulseHash | None


def _vault(request: Request) -> Vault:
    return request.app.state.vault


def _local_pulse(request: Request, response: Response) -> None:
    server = request.scope.get("server")
    headers = request.headers
    if not (server and server[0] == "127.0.0.1" and request.client and request.client.host == "127.0.0.1"
            and request.url.scheme == "http"
            and headers.getlist("host") == ["127.0.0.1" if server[1] == 80 else f"127.0.0.1:{server[1]}"]
            and headers.getlist("x-mi-pulse") == ["1"]
            and not any(key in {"origin", "forwarded"} or key.startswith(("sec-fetch-", "x-forwarded-"))
                        for key in headers)):
        raise VaultError("빠른 메모는 이 PC의 Pulse에서 연결할 수 있어요.", 403)
    response.headers["Cache-Control"] = "no-store"


@router.get("/pulse/preview/{day}", dependencies=[Depends(_local_pulse)])
def pulse_preview(request: Request, day: Date, source: PulseHash) -> dict:
    return journal_pulse.preview(_vault(request), request.app.state.db_path, source, day)


@router.get("/pulse/receipt/{request_id}", dependencies=[Depends(_local_pulse)])
def pulse_receipt(request: Request, request_id: UUID, source: PulseHash) -> dict:
    return journal_pulse.find_receipt(_vault(request), request.app.state.db_path, source, request_id)


@router.post("/pulse", dependencies=[Depends(_local_pulse)])
def pulse_append(request: Request, body: PulseMemo) -> dict:
    return journal_pulse.append(_vault(request), request.app.state.db_path, body.source, body.request_id,
                                body.captured_at, body.text, body.expected_revision)


class CarryPick(BaseModel):
    day: str
    index: int
    expected_revision: str | None = None


class CarryBody(BaseModel):
    date: str
    items: list[CarryPick]


class ExcerptPick(BaseModel):
    date: Date
    startLine: Annotated[int, Field(strict=True, ge=0)]
    endLine: Annotated[int, Field(strict=True, gt=0)]
    dayRevision: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class ExcerptNote(BaseModel):
    requestId: UUID
    parent: Annotated[str, Field(max_length=2048)] = ""
    title: Annotated[str, Field(max_length=top_trees.MAX_NAME)]
    picks: Annotated[list[ExcerptPick], Field(min_length=1, max_length=200)]


@router.get("/excerpts/day/{day}")
def excerpt_day(request: Request, day: Date) -> dict:
    """Read saved text without creating a journal page for an empty date."""
    content = journal_excerpts.read_day(_vault(request), day)
    return {"content": content, "dayRevision": content_revision(content)}


@router.get("/excerpts/source/{day}/{request_id}/{index}")
def excerpt_source(request: Request, day: Date, request_id: UUID, index: int) -> dict:
    return journal_excerpts.resolve_source(_vault(request), day, str(request_id), index)


@router.post("/excerpts")
def create_excerpt_note(request: Request, body: ExcerptNote) -> dict:
    vault = _vault(request)

    def check_destination(parent: str, title: str) -> None:
        if parent:
            pending = vault.tree()
            while pending:
                node = pending.pop()
                if node["path"] == parent:
                    # Apply the same Windows-safe naming rules without imposing root-name uniqueness.
                    top_trees.check_name(vault, title, enforce_unique=False)
                    return
                pending.extend(node["children"])
            raise VaultError("페이지를 만들 위치를 다시 선택하세요.", 400)
        conn = db.connect(request.app.state.db_path)
        try:
            top_trees.check_name(vault, title, names=top_trees.display_names(conn))
        finally:
            conn.close()

    return journal_excerpts.create_note(
        vault, str(body.requestId), body.parent, body.title,
        [pick.model_dump() for pick in body.picks], check_destination,
    )


@router.get("/carry")
def carry_candidates(request: Request, date: str) -> dict:
    """V-041: unfinished checkbox lines of the days before `date` (read-only)."""
    with _vault(request).content_lock():
        items = journal_carry.candidates(_vault(request), date)
    return {"date": date, "items": items}


@router.post("/carry")
def carry_lines(request: Request, body: CarryBody) -> dict:
    """V-041: bring the picked lines to `date` (linked issues move, plain lines are copied and held)."""
    vault = _vault(request)
    conn = db.connect(request.app.state.db_path)
    try:
        with vault.content_lock():
            res = journal_carry.carry(vault, conn, body.date, [p.model_dump() for p in body.items])
        res["tasks"] = journal_links.task_map(conn, list(res["days"].values()))
    finally:
        conn.close()
    return res


def _with_tasks(request: Request, data: dict) -> dict:
    conn = db.connect(request.app.state.db_path)
    try:
        data["tasks"] = journal_links.task_map(conn, list(data["days"].values()))
        data["draft_source"] = journal.draft_source(_vault(request), request.app.state.db_path)
    finally:
        conn.close()
    return data


@router.get("/{month}")
def get_month(request: Request, month: str, include_identity: bool = False) -> dict:
    return _with_tasks(request, journal.get_month(_vault(request), month, include_identity=include_identity))


@router.get("/{month}/existing")
def get_existing_month(request: Request, month: str, page_uid: str | None = None, created: str | None = None) -> dict:
    return _with_tasks(request, journal.read_existing_month(_vault(request), month, page_uid, created))


@router.get("/{month}/auto")
def get_auto(request: Request, month: str) -> dict:
    """Read-only extras for the grid: open tasks due per day (never written to the file)."""
    journal.month_path(month)  # validates the format
    enabled = settings.read_all(request.app.state.db_path)["journal_auto_show"] == "on"
    days: dict[str, list[dict]] = {}
    if enabled:
        conn = db.connect(request.app.state.db_path)
        try:
            rows = conn.execute(
                "SELECT id, title, status, priority, due_date FROM tasks "
                "WHERE due_date LIKE ? AND status != 'done' ORDER BY priority, id",
                (f"{month}-%",),
            )
            for r in rows:
                days.setdefault(r["due_date"], []).append(dict(r))
        finally:
            conn.close()
    return {"month": month, "enabled": enabled, "days": days}


@router.post("/{month}/{dd}/images")
async def upload_day_image(
    request: Request, month: str, dd: int, name: str, expected_revision: str | None = None,
) -> dict:
    year, mm = journal._split_month(month)
    if not 1 <= dd <= calendar.monthrange(year, mm)[1]:
        raise VaultError("해당 월에 없는 날짜입니다.")
    day = Date(year, mm, dd).isoformat()
    vault = _vault(request)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_UPLOAD_BYTES:
            raise VaultError("이미지가 너무 큽니다 (최대 20MB).")
        data.extend(chunk)

    def store() -> dict:
        with vault.content_lock():
            journal.require_day_revision(vault, day, expected_revision)
            return {"file": vault.save_file(journal.month_path(month), name, bytes(data))}

    return await run_in_threadpool(store)


@router.put("/{month}/{dd}")
def put_day(request: Request, month: str, dd: int, body: DayContent) -> dict:
    """Save one day. Linked lines (`→ 할일 #id`) are synced to their tasks first (P2B-05);
    `content` is the stored (normalized) body, `changed` the tasks updated by this save."""
    vault = _vault(request)
    year, mm = journal._split_month(month)
    if not 1 <= dd <= calendar.monthrange(year, mm)[1]:
        raise journal.VaultError("해당 월에 없는 날짜입니다.")
    day = Date(year, mm, dd).isoformat()
    conn = db.connect(request.app.state.db_path)
    try:
        with vault.content_lock():
            old = journal.require_day_revision(vault, day, body.expected_revision)
            with journal_recovery.day_save(vault, request.app.state.db_path, conn):
                content, changed, others = journal_links.sync_day(
                    vault, conn, day, old, "\n".join(body.content.splitlines()).strip("\n"),
                )
                data = journal.put_day(vault, month, dd, content)
                data["tasks"] = journal_links.task_map(conn, list(data["days"].values()))
                data["draft_source"] = journal.draft_source(vault, request.app.state.db_path)
    finally:
        conn.close()
    return {**data, "content": data["days"].get(day, ""), "changed": [t["id"] for t in changed], "other_days": others}
