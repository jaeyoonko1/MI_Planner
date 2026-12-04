from typing import Annotated

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from app.confluence_import import ConfluencePreview, PreviewError

router = APIRouter(prefix="/api/confluence-import")
HEADERS = {"Cache-Control": "no-store"}


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: Annotated[str, StringConstraints(max_length=2048, min_length=1)]


@router.post("/preview")
async def preview(request: Request) -> JSONResponse:
    if (request.headers.getlist("content-type") != ["application/json"]
            or request.headers.getlist("x-mi-confluence-preview") != ["1"]
            or request.headers.get("sec-fetch-site") not in (None, "same-origin")):
        return JSONResponse({"error": "플래너의 미리보기에서 요청하세요."}, status_code=403, headers=HEADERS)
    service: ConfluencePreview | None = getattr(request.app.state, "confluence_preview", None)
    if service is None:
        return JSONResponse({"error": "Confluence 읽기 연결이 설정되지 않았습니다."}, status_code=503, headers=HEADERS)
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 16384:
            return JSONResponse({"error": "링크 요청이 너무 깁니다."}, status_code=413, headers=HEADERS)
        raw.extend(chunk)
    try:
        body = PreviewRequest.model_validate_json(raw)
    except ValidationError:
        return JSONResponse({"error": "올바른 루트 링크를 입력하세요."}, status_code=422, headers=HEADERS)
    try:
        tree = await run_in_threadpool(service.preview, body.url)
    except PreviewError as exc:
        return JSONResponse({"error": str(exc)}, status_code=exc.status, headers=HEADERS)
    return JSONResponse({"root": tree.to_dict()}, headers=HEADERS)
