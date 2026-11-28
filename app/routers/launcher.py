"""Loopback-only shortcut catalog and registered application activation."""
import re
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from app.config import DEFAULT_CONFIG_PATH
from app.launcher import (
    Catalog,
    Entry,
    LaunchTickets,
    read_catalog,
    spawn_program,
    windows_target,
)

router = APIRouter(prefix="/api/launcher")
TICKET = re.compile(r"[A-Za-z0-9_-]{43}", re.ASCII)
HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}


def _error(message: str, status: int) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status, headers=HEADERS)


def _allowed(request: Request, *, mutation: bool = False) -> bool:
    server = request.scope.get("server")
    client = request.scope.get("client")
    if not server or server[0] != "127.0.0.1" or not client or client[0] != "127.0.0.1":
        return False
    headers = request.headers
    if request.scope["scheme"] != "http" or any(
        name == "forwarded" or name.startswith("x-forwarded-") for name in headers
    ):
        return False
    authority = "127.0.0.1" if server[1] == 80 else f"127.0.0.1:{server[1]}"
    origin = f"http://{authority}"
    return (
        headers.getlist("host") == [authority]
        and headers.getlist("sec-fetch-site") == ["same-origin"]
        and headers.getlist("sec-fetch-mode") in (["same-origin"], ["cors"])
        and headers.getlist("x-mi-launcher") == ["1"]
        and (headers.getlist("origin") == [origin] or (not mutation and "origin" not in headers))
    )


def _catalog(request: Request) -> Catalog:
    return read_catalog(getattr(request.app.state, "launcher_config", DEFAULT_CONFIG_PATH))


def _target(request: Request, raw: str) -> Path | None:
    return getattr(request.app.state, "launcher_target", windows_target)(raw)


def _authorize_program(request: Request, program_id: str) -> tuple[Entry, Path] | JSONResponse:
    catalog = _catalog(request)
    if not catalog.apps_enabled:
        return _error("이 PC에서 프로그램 실행이 꺼져 있어요.", 403)
    entry = catalog.entries.get(program_id)
    if entry is None or entry.kind != "app":
        return _error("등록된 프로그램을 찾을 수 없어요.", 404)
    target = _target(request, entry.target)
    if target is None:
        return _error("프로그램을 열 수 없어요. 이 PC의 설치 상태와 등록 설정을 확인해 주세요.", 409)
    return entry, target


async def _program_request(request: Request) -> bool:
    if (not _allowed(request, mutation=True) or request.scope.get("query_string")
            or request.headers.getlist("content-type") != ["application/json"]):
        return False
    body = b""
    async for chunk in request.stream():
        if len(body) + len(chunk) > 2:
            return False
        body += chunk
    return body == b"{}"


@router.get("")
def catalog(request: Request) -> JSONResponse:
    if not _allowed(request):
        return _error("이 컴퓨터의 플래너에서만 바로가기를 볼 수 있어요.", 403)
    config = _catalog(request)
    items = [
        entry.public(ready=entry.kind == "link" or (
            config.apps_enabled and _target(request, entry.target) is not None
        )) for entry in config.entries.values()
    ]
    return JSONResponse({"items": items, "invalid": config.invalid}, headers=HEADERS)


@router.post("/apps/{program_id}/ticket")
async def ticket(request: Request, program_id: str) -> JSONResponse:
    if not await _program_request(request):
        return _error("프로그램 실행 요청이 허용되지 않아요.", 403)
    result = await run_in_threadpool(_authorize_program, request, program_id)
    if isinstance(result, JSONResponse):
        return result
    entry, _ = result
    tickets: LaunchTickets = request.app.state.launcher_tickets
    token = tickets.issue(entry)
    if token is None:
        return _error("잠시 후 다시 시도해 주세요.", 429)
    return JSONResponse({"ticket": token}, headers=HEADERS)


def _launch(request: Request, program_id: str, token: str) -> JSONResponse:
    result = _authorize_program(request, program_id)
    if isinstance(result, JSONResponse):
        return result
    entry, target = result
    tickets: LaunchTickets = request.app.state.launcher_tickets
    status = tickets.consume(token, entry)
    if status != 200:
        message = "잠시 후 다시 시도해 주세요." if status == 429 else "실행 요청이 만료됐어요. 다시 선택해 주세요."
        return _error(message, status)
    try:
        getattr(request.app.state, "launcher_spawn", spawn_program)(target)
    except (OSError, ValueError, KeyError):
        return _error("Windows에 실행을 요청하지 못했어요. 설치 상태와 권한을 확인해 주세요.", 409)
    return JSONResponse({"accepted": True}, headers=HEADERS)


@router.post("/apps/{program_id}/open")
async def launch(request: Request, program_id: str) -> JSONResponse:
    if not await _program_request(request):
        return _error("프로그램 실행 요청이 허용되지 않아요.", 403)
    tokens = request.headers.getlist("x-mi-launch-ticket")
    if len(tokens) != 1 or not TICKET.fullmatch(tokens[0]):
        return _error("실행 요청이 만료됐어요. 다시 선택해 주세요.", 403)
    return await run_in_threadpool(_launch, request, program_id, tokens[0])
