import logging
from typing import Annotated, TypeVar

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from app import db, top_trees
from app.confluence_import import ConfluencePreview, PreviewError
from app.confluence_import_advice import ApprovedConfluenceAdvice, unavailable_advice
from app.confluence_import_refresh import refresh_import, saved_child_paths
from app.confluence_import_save import SaveRequest, SelectionRequest, save_import
from app.vault import VaultError

router = APIRouter(prefix="/api/confluence-import")
HEADERS = {"Cache-Control": "no-store"}
logger = logging.getLogger(__name__)
Body = TypeVar("Body", bound=BaseModel)


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: Annotated[str, StringConstraints(max_length=2048, min_length=1)]


async def _request(request: Request, schema: type[Body], limit: int) -> tuple[ConfluencePreview, Body]:
    if (request.headers.getlist("content-type") != ["application/json"]
            or request.headers.getlist("x-mi-confluence-preview") != ["1"]
            or request.headers.get("sec-fetch-site") not in (None, "same-origin")):
        raise PreviewError("플래너의 가져오기 화면에서 요청하세요.", 403)
    service: ConfluencePreview | None = getattr(request.app.state, "confluence_preview", None)
    if service is None:
        raise PreviewError("Confluence 읽기 연결이 설정되지 않았습니다.", 503)
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > limit:
            raise PreviewError("가져오기 요청이 너무 깁니다.", 413)
        raw.extend(chunk)
    try:
        return service, schema.model_validate_json(raw)
    except ValidationError:
        raise PreviewError("루트 링크와 선택 항목을 확인하세요.", 422) from None


@router.post("/preview")
async def preview(request: Request) -> JSONResponse:
    try:
        service, body = await _request(request, PreviewRequest, 16384)
        tree = await run_in_threadpool(service.preview, body.url)
    except PreviewError as exc:
        return JSONResponse({"error": str(exc)}, status_code=exc.status, headers=HEADERS)
    return JSONResponse({"root": tree.to_dict()}, headers=HEADERS)


@router.post("/save")
async def save(request: Request) -> JSONResponse:
    def write(service: ConfluencePreview, body: SaveRequest) -> dict:
        conn = db.connect(request.app.state.db_path)
        try:
            names = top_trees.display_names(conn)
        finally:
            conn.close()
        vault = request.app.state.vault
        result = save_import(vault, service, body, names)
        return {**result, "child_paths": saved_child_paths(vault, service, body, result["path"])}

    try:
        service, body = await _request(request, SaveRequest, 65536)
        result = await run_in_threadpool(write, service, body)
    except (PreviewError, VaultError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=exc.status, headers=HEADERS)
    except OSError as exc:
        logger.error("Confluence import save failed (%s)", type(exc).__name__)
        return JSONResponse({"error": "노트를 저장할 수 없습니다. 잠시 후 다시 시도하세요."},
                            status_code=503, headers=HEADERS)
    return JSONResponse(result, headers=HEADERS)


@router.post("/refresh")
async def refresh(request: Request) -> JSONResponse:
    try:
        service, body = await _request(request, SaveRequest, 65536)
        result = await run_in_threadpool(refresh_import, request.app.state.vault, service, body)
    except (PreviewError, VaultError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=exc.status, headers=HEADERS)
    except OSError as exc:
        logger.error("Confluence import refresh failed (%s)", type(exc).__name__)
        return JSONResponse({"error": "노트를 갱신할 수 없습니다. 잠시 후 다시 시도하세요."},
                            status_code=503, headers=HEADERS)
    return JSONResponse(result, headers=HEADERS)


@router.post("/advice")
async def advice(request: Request) -> JSONResponse:
    try:
        service, body = await _request(request, SelectionRequest, 65536)
        service.approved_root_id(body.url)
        model: ApprovedConfluenceAdvice | None = getattr(request.app.state, "confluence_advice", None)
        result = (await run_in_threadpool(model.advise, request.app.state.vault, service, body)
                  if model is not None else unavailable_advice())
    except (PreviewError, VaultError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=exc.status, headers=HEADERS)
    return JSONResponse(result, headers=HEADERS)
