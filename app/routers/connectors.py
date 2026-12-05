import re
from asyncio import Lock
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.connectors import Discovery, SyntheticAccess, discover
from app.connectors.history_note import HistoryKind, ReviewedSource, approved_evidence
from app.connectors.read import Citation, Grants, ReadResult, SyntheticReadScope
from app.routers.pages import PageContent, write_page
from app.routers.review_followups import _contains_record, _record_key
from app.vault import VaultError, check_content_revision

router = APIRouter(prefix="/api/connectors/v1")
NO_STORE = {"Cache-Control": "no-store"}


def synthetic_access() -> SyntheticAccess | None:
    # Only isolated app fixtures override this dependency. Production has no client-facing mode switch.
    return None


def synthetic_read_scope() -> SyntheticReadScope | None:
    return None


async def synthetic_approval_boundary(request: Request):
    """Order synthetic permission changes and I/O within this app's injected scope."""
    lock = getattr(request.app.state, "synthetic_approval_lock", None)
    if lock is None:
        lock = request.app.state.synthetic_approval_lock = Lock()
    async with lock:
        yield


def _read_context(
    access: SyntheticAccess | None = Depends(synthetic_access),
    scope: SyntheticReadScope | None = Depends(synthetic_read_scope),
) -> tuple[SyntheticReadScope, Grants] | None:
    if scope is None or access is None or access.actor is None or access.status(scope.adapter, "read") != "available":
        return None
    grants = scope.grants.get(access.actor)
    return (scope, grants) if grants is not None else None


def _read_error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status_code, headers=NO_STORE)


@router.get("/discover")
def discover_connectors(
    response: Response, access: SyntheticAccess | None = Depends(synthetic_access),
    scope: SyntheticReadScope | None = Depends(synthetic_read_scope),
) -> Discovery:
    response.headers.update(NO_STORE)
    return discover(access, scope.adapter if scope is not None else None)


@router.get("/read", response_model=ReadResult, dependencies=[Depends(synthetic_approval_boundary)])
def read_connectors(
    response: Response, context: tuple[SyntheticReadScope, Grants] | None = Depends(_read_context),
) -> ReadResult | JSONResponse:
    if context is None:
        return _read_error(403, "읽기 권한을 확인할 수 없습니다.")
    scope, grants = context
    response.headers.update(NO_STORE)
    return scope.read(grants)


class ReviewHistoryNote(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Annotated[str, Field(min_length=1)]
    page_uid: Annotated[str, Field(min_length=1)]
    content_revision: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    kind: HistoryKind
    previous: ReviewedSource
    current: ReviewedSource


@router.post("/review-history-note", response_model=None, dependencies=[Depends(synthetic_approval_boundary)])
def save_review_history_note(
    request: Request, body: ReviewHistoryNote, response: Response,
    context: tuple[SyntheticReadScope, Grants] | None = Depends(_read_context),
) -> dict | JSONResponse:
    if context is None:
        return _read_error(403, "이력의 읽기 권한을 확인할 수 없어요.")
    evidence, markdown = approved_evidence(*context, body.kind, (body.previous, body.current))
    vault = request.app.state.vault
    with vault.content_lock():
        if not vault.exists(body.path):
            raise VaultError("노트가 바뀌었어요. 다시 열어 현재 내용을 확인해 주세요.", 409)
        page = vault.read(body.path)
        check_content_revision(page["content"], body.content_revision)
        key, url = _record_key(evidence), evidence["source"]["url"]
        if _contains_record(page["content"], key, url):
            raise VaultError("이 버전의 근거가 이미 선택한 노트에 있어요.", 409)
        match = re.search(r"\r\n|\r|\n", page["content"])
        eol = match[0] if match else "\n"
        prefix = page["content"] + eol * 2 if page["content"] else ""
        combined = prefix + markdown.replace("\n", eol)
        if not _contains_record(combined, key, url):
            raise VaultError("기존 노트에서 근거 블록을 확인할 수 없어요.", 409)
        saved = write_page(request, body.path, PageContent(content=combined,
                          content_revision=body.content_revision, expected_page_uid=body.page_uid))
    response.headers.update(NO_STORE)
    return {"path": saved["path"], "content_revision": saved["content_revision"]}


@router.get("/read/{instance}/{source_id}/citation", response_model=Citation)
def cite_connector(
    instance: str, source_id: str, response: Response,
    context: tuple[SyntheticReadScope, Grants] | None = Depends(_read_context),
) -> Citation | JSONResponse:
    if context is None:
        return _read_error(403, "읽기 권한을 확인할 수 없습니다.")
    scope, grants = context
    citation = scope.cite(grants, instance, source_id)
    if citation is None:
        return _read_error(404, "인용을 찾을 수 없습니다.")
    response.headers.update(NO_STORE)
    return citation
