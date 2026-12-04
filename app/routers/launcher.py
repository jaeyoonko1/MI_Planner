"""Loopback-only shortcut catalog and registered application activation."""
import json
import re
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from app.config import DEFAULT_CONFIG_PATH
from app import launcher_browse, launcher_icons
from app import launcher_store as store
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
ICON_HEADERS = {"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'"}
_browsing = Lock()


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
    config, version = store.snapshot(_config_path(request))
    items = [
        entry.public(ready=entry.kind == "link" or (
            config.apps_enabled and _target(request, entry.target) is not None
        )) for entry in config.entries.values()
    ]
    return JSONResponse({"items": items, "invalid": config.invalid,
                         "version": version}, headers=HEADERS)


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


async def _write_body(request: Request, *, empty: bool = False) -> object | JSONResponse:
    """Mutation guard: direct loopback, same origin, JSON body of bounded size (none for DELETE)."""
    if not _allowed(request, mutation=True) or request.scope.get("query_string"):
        return _error("바로가기 설정 요청이 허용되지 않아요.", 403)
    types = request.headers.getlist("content-type")
    if types not in ((["application/json"], []) if empty else (["application/json"],)):
        return _error("바로가기 설정 요청이 허용되지 않아요.", 403)
    body = b""
    async for chunk in request.stream():
        if len(body) + len(chunk) > store.MAX_BODY:
            return _error("요청이 너무 커요.", 413)
        body += chunk
    if empty:
        return {} if body in (b"", b"{}") else _error("요청 내용이 올바르지 않아요.", 422)
    try:
        return json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeError, RecursionError):
        return _error("요청 내용이 올바르지 않아요.", 422)


def _store_error(exc: store.StoreError) -> JSONResponse:
    content = {"error": str(exc)}
    if exc.code:
        content["code"] = exc.code
    return JSONResponse(content, status_code=exc.status, headers=HEADERS)


def _config_path(request: Request) -> Path:
    return getattr(request.app.state, "launcher_config", DEFAULT_CONFIG_PATH)


def _version(request: Request) -> str | None:
    values = request.headers.getlist("x-mi-launcher-version")
    return values[0] if len(values) == 1 and re.fullmatch(r"[0-9a-z]{1,16}", values[0]) else None


def _exe_check(request: Request):
    return lambda raw: _target(request, raw)


@router.post("/entries")
async def add_entry(request: Request) -> JSONResponse:
    body = await _write_body(request)
    if isinstance(body, JSONResponse):
        return body
    try:
        entry_id = await run_in_threadpool(store.add_entry, _config_path(request), body, _exe_check(request),
                                          _version(request))
    except store.StoreError as exc:
        return _store_error(exc)
    return JSONResponse({"id": entry_id, "version": store.version(_config_path(request))},
                        status_code=201, headers=HEADERS)


@router.patch("/entries/{entry_id}")
async def update_entry(request: Request, entry_id: str) -> JSONResponse:
    body = await _write_body(request)
    if isinstance(body, JSONResponse):
        return body
    try:
        await run_in_threadpool(store.update_entry, _config_path(request), entry_id, body,
                                          _exe_check(request), _version(request))
    except store.StoreError as exc:
        return _store_error(exc)
    return JSONResponse({"id": entry_id}, headers=HEADERS)


@router.delete("/entries/{entry_id}")
async def delete_entry(request: Request, entry_id: str) -> JSONResponse:
    body = await _write_body(request, empty=True)
    if isinstance(body, JSONResponse):
        return body
    try:
        await run_in_threadpool(store.delete_entry, _config_path(request), entry_id, _version(request))
    except store.StoreError as exc:
        return _store_error(exc)
    return JSONResponse({"deleted": True}, headers=HEADERS)


def _icon(request: Request, entry_id: str) -> Response:
    catalog = _catalog(request)
    entry = catalog.entries.get(entry_id)
    if entry is None:
        return _error("등록된 바로가기를 찾을 수 없어요.", 404)
    cache = getattr(request.app.state, "launcher_icons", launcher_icons.ICON_DIR)
    if entry.kind == "app":
        target = _target(request, entry.target) if catalog.apps_enabled else None
        found = launcher_icons.program_icon(cache, target, getattr(request.app.state, "launcher_exe_icon",
                                                                     launcher_icons.exe_icon_png)) if target else None
    else:
        found = launcher_icons.link_icon(cache, entry.target, getattr(request.app.state, "launcher_favicon",
                                                                      launcher_icons.fetch_favicon))
    if found is None:
        return _error("아이콘이 없어요.", 404)
    return Response(found[0], media_type=found[1], headers=ICON_HEADERS)


@router.get("/entries/{entry_id}/icon")
async def entry_icon(request: Request, entry_id: str) -> Response:
    if not _allowed(request) or request.scope.get("query_string"):
        return _error("이 컴퓨터의 플래너에서만 아이콘을 볼 수 있어요.", 403)
    return await run_in_threadpool(_icon, request, entry_id)


def _browse(request: Request) -> JSONResponse:
    if not _browsing.acquire(blocking=False):
        return _error("이미 파일 선택 창이 열려 있어요.", 409)
    try:
        try:
            raw = getattr(request.app.state, "launcher_browse", launcher_browse.pick_exe)()
        except launcher_browse.BrowseUnavailable:
            return _error("이 PC에서는 찾아보기를 쓸 수 없어요. 경로를 직접 입력해 주세요.", 501)
    finally:
        _browsing.release()
    if not raw:
        return JSONResponse({"cancelled": True}, headers=HEADERS)
    if _target(request, raw) is None:  # the same server-side check as a typed path
        return _error("이 위치의 프로그램은 등록할 수 없어요. Program Files 아래의 .exe를 고르세요.", 422)
    return JSONResponse({"path": raw}, headers=HEADERS)


@router.post("/browse")
async def browse(request: Request) -> JSONResponse:
    body = await _write_body(request, empty=True)
    if isinstance(body, JSONResponse):
        return body
    return await run_in_threadpool(_browse, request)
