"""Loopback-only shortcut catalog and registered application activation."""
import base64
import binascii
import ctypes
import json
import logging
import re
from pathlib import Path, PureWindowsPath
from threading import Lock, Timer

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from app.config import DEFAULT_CONFIG_PATH
from app import launcher_browse, launcher_icons, launcher_lnk, launcher_windows
from app import launcher_store as store
from app.launcher import (
    BLOCKED_EXTENSIONS,
    Catalog,
    Entry,
    LaunchTickets,
    file_syntax,
    file_target,
    hold_executable,
    hold_file,
    icon_resource,
    lnk_source,
    normalize_extension,
    open_file,
    portable_identity,
    portable_target,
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


def _app_target(request: Request, entry: Entry) -> Path | None:
    if entry.portable_id:
        return portable_target(entry.target, entry.portable_id)
    return _target(request, entry.target)


def _file_target(request: Request, raw: str) -> Path | None:
    return getattr(request.app.state, "launcher_file_target", file_target)(raw)


def _stale_launch() -> JSONResponse:
    return JSONResponse({"error": "바로가기 등록이 바뀌었어요. 현재 목록에서 다시 선택해 주세요.", "code": "stale"},
                        status_code=409, headers=HEADERS)


def _authorize_program(request: Request, program_id: str, kind: str, version: str) -> tuple[Entry, Path] | JSONResponse:
    catalog, current_version = store.snapshot(_config_path(request))
    if current_version != version:
        return _stale_launch()
    if not (catalog.files_enabled if kind == "file" else catalog.apps_enabled):
        return _error("이 PC에서 파일 열기가 꺼져 있어요." if kind == "file" else "이 PC에서 프로그램 실행이 꺼져 있어요.", 403)
    entry = catalog.entries.get(program_id)
    if entry is None or entry.kind != kind:
        return _error("등록된 파일을 찾을 수 없어요." if kind == "file" else "등록된 프로그램을 찾을 수 없어요.", 404)
    target = _file_target(request, entry.target) if kind == "file" else _app_target(request, entry)
    if target is None:
        return _error("파일을 열 수 없어요. 파일이 있는지, 등록 설정이 그대로인지 확인해 주세요." if kind == "file"
                      else "프로그램을 열 수 없어요. 이 PC의 설치 상태와 등록 설정을 확인해 주세요.", 409)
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
            config.files_enabled and _file_target(request, entry.target) is not None if entry.kind == "file"
            else config.apps_enabled and _app_target(request, entry) is not None
        )) for entry in config.entries.values()
    ]
    body = {"items": items, "invalid": config.invalid, "version": version}
    if config.reuse_link_tabs:  # only present when the person opted in
        body["reuse_link_tabs"] = True
    return JSONResponse(body, headers=HEADERS)


async def _ticket(request: Request, program_id: str, kind: str) -> JSONResponse:
    if not await _program_request(request):
        return _error("프로그램 실행 요청이 허용되지 않아요.", 403)
    version = _version(request)
    if version is None:
        return _stale_launch()
    result = await run_in_threadpool(_authorize_program, request, program_id, kind, version)
    if isinstance(result, JSONResponse):
        return result
    entry, _ = result
    tickets: LaunchTickets = request.app.state.launcher_tickets
    token = tickets.issue(entry, version)
    if token is None:
        return _error("잠시 후 다시 시도해 주세요.", 429)
    return JSONResponse({"ticket": token}, headers=HEADERS)


@router.post("/apps/{program_id}/ticket")
async def ticket(request: Request, program_id: str) -> JSONResponse:
    return await _ticket(request, program_id, "app")


@router.post("/files/{program_id}/ticket")
async def file_ticket(request: Request, program_id: str) -> JSONResponse:
    return await _ticket(request, program_id, "file")


def _launch(request: Request, program_id: str, token: str, kind: str, version: str) -> JSONResponse:
    result = _authorize_program(request, program_id, kind, version)
    if isinstance(result, JSONResponse):
        return result
    entry, target = result
    tickets: LaunchTickets = request.app.state.launcher_tickets
    status = tickets.consume(token, entry, version)
    if status != 200:
        message = "잠시 후 다시 시도해 주세요." if status == 429 else "실행 요청이 만료됐어요. 다시 선택해 주세요."
        return _error(message, status)
    if kind == "file":
        return _open_registered_file(request, entry, target, version)
    locked = None
    if entry.portable_id:
        locked = hold_executable(target)
        if locked is None:
            return _error("프로그램 파일을 확인할 수 없어요. 다른 프로그램에서 파일을 사용 중인지 확인해 주세요.", 409)
    try:
        if locked is not None and (
            _app_target(request, entry) != target or portable_identity(target, locked) != entry.portable_id
        ):
            return _error("프로그램 파일이나 등록이 바뀌었어요. 다시 선택해 주세요.", 409)
        again = _recheck_launch(request, entry, target, version)
        if again is not None:
            return again
        activated = _existing_window(request, entry, target, kind)
        if activated:  # already open: show it instead of starting a second copy
            return JSONResponse({"accepted": True, "activated": activated}, headers=HEADERS)
        again = _recheck_launch(request, entry, target, version)
        if again is not None:
            return again
        try:
            getattr(request.app.state, "launcher_spawn", spawn_program)(target)
        except (OSError, ValueError, KeyError):
            return _error("Windows에 실행을 요청하지 못했어요. 설치 상태와 권한을 확인해 주세요.", 409)
        return JSONResponse({"accepted": True}, headers=HEADERS)
    finally:
        if locked is not None:
            locked.close()


HOLD_SECONDS = 3.0


def _recheck_launch(request: Request, entry: Entry, target: Path, version: str) -> JSONResponse | None:
    again = _authorize_program(request, entry.id, entry.kind, version)
    if isinstance(again, JSONResponse):
        return again
    if again != (entry, target):
        return _error("실행 대상이 바뀌었어요. 다시 선택해 주세요.", 409)
    return None


def _open_registered_file(request: Request, entry: Entry, target: Path, version: str) -> JSONResponse:
    """The file may have changed since the ticket was issued. Check again, hold the file so it cannot be swapped,
    check once more with it held, and only then hand it to Windows."""
    again = _recheck_launch(request, entry, target, version)
    if again is not None:
        return again
    closer = getattr(request.app.state, "launcher_hold_file", hold_file)(target)
    if closer is None:
        return _error("파일을 열 수 없어요. 파일이 있는지, 다른 프로그램이 막고 있지 않은지 확인해 주세요.", 409)
    try:
        again = _recheck_launch(request, entry, target, version)
        if again is not None:
            return again
        activated = _existing_window(request, entry, target, "file")
        if activated:
            return JSONResponse({"accepted": True, "activated": activated}, headers=HEADERS)
        again = _recheck_launch(request, entry, target, version)
        if again is not None:
            return again
        try:
            getattr(request.app.state, "launcher_open_file", open_file)(target)
        except (OSError, ValueError, KeyError):
            return _error("Windows에 실행을 요청하지 못했어요. 설치 상태와 권한을 확인해 주세요.", 409)
        return JSONResponse({"accepted": True}, headers=HEADERS)
    finally:
        timer = Timer(HOLD_SECONDS, closer)  # the associated program opens the file a moment after we return
        timer.daemon = True
        timer.start()


def _existing_window(request: Request, entry: Entry, target: Path, kind: str) -> str | None:
    """Only for the registered entry that was just authorized; the browser never names a process or a window.

    An app: its own executable's window. A file, only when the person turned on focus_file_windows: a window of the
    program Windows associates with the extension whose title has the file name as a word. Otherwise the caller opens
    it the usual way."""
    focus = getattr(request.app.state, "launcher_focus", launcher_windows.focus_existing)
    if kind == "app":
        return focus(target, None)
    if not _catalog(request).focus_file_windows:  # a title carries no folder, so a same-named file elsewhere would match
        return None
    associated = getattr(request.app.state, "launcher_associated_exe", launcher_windows.associated_exe)
    program = associated(target.suffix.lower())
    if program is None:
        return None
    return focus(program, target.name)


def _running(request: Request) -> list[str]:
    """Ids of registered programs and files that already have a window (one enumeration for the whole list)."""
    config = _catalog(request)
    snapshot = getattr(request.app.state, "launcher_snapshot", launcher_windows.snapshot)()
    associated = getattr(request.app.state, "launcher_associated_exe", launcher_windows.associated_exe)
    ids = []
    for entry in config.entries.values():
        if entry.kind == "app" and config.apps_enabled:
            target = _app_target(request, entry)
            if target and launcher_windows.matching(snapshot, target):
                ids.append(entry.id)
        elif entry.kind == "file" and config.files_enabled and config.focus_file_windows:
            target = _file_target(request, entry.target)
            program = associated(target.suffix.lower()) if target else None
            if program and launcher_windows.matching(snapshot, program, target.name):
                ids.append(entry.id)
    return ids


@router.get("/running")
async def running(request: Request) -> JSONResponse:
    if not _allowed(request) or request.scope.get("query_string"):
        return _error("이 컴퓨터의 플래너에서만 볼 수 있어요.", 403)
    try:
        ids = await run_in_threadpool(_running, request)
    except Exception:  # noqa: BLE001 - a dot on an icon is decoration
        ids = []
    return JSONResponse({"ids": ids}, headers=HEADERS)


async def _open(request: Request, program_id: str, kind: str) -> JSONResponse:
    if not await _program_request(request):
        return _error("프로그램 실행 요청이 허용되지 않아요.", 403)
    tokens = request.headers.getlist("x-mi-launch-ticket")
    if len(tokens) != 1 or not TICKET.fullmatch(tokens[0]):
        return _error("실행 요청이 만료됐어요. 다시 선택해 주세요.", 403)
    version = _version(request)
    if version is None:
        return _stale_launch()
    return await run_in_threadpool(_launch, request, program_id, tokens[0], kind, version)


@router.post("/apps/{program_id}/open")
async def launch(request: Request, program_id: str) -> JSONResponse:
    return await _open(request, program_id, "app")


@router.post("/files/{program_id}/open")
async def open_registered_file(request: Request, program_id: str) -> JSONResponse:
    return await _open(request, program_id, "file")


async def _write_body(request: Request, *, empty: bool = False, limit: int = 0) -> object | JSONResponse:
    """Mutation guard: direct loopback, same origin, JSON body of bounded size (none for DELETE)."""
    if not _allowed(request, mutation=True) or request.scope.get("query_string"):
        return _error("바로가기 설정 요청이 허용되지 않아요.", 403)
    types = request.headers.getlist("content-type")
    if types not in ((["application/json"], []) if empty else (["application/json"],)):
        return _error("바로가기 설정 요청이 허용되지 않아요.", 403)
    body = b""
    async for chunk in request.stream():
        if len(body) + len(chunk) > (limit or store.MAX_BODY):
            return _error("요청이 너무 커요.", 413)
        body += chunk
    if empty:
        return {} if body in (b"", b"{}") else _error("요청 내용이 올바르지 않아요.", 422)
    try:
        return json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeError, RecursionError):
        return _error("요청 내용이 올바르지 않아요.", 422)


def _store_error(exc: store.StoreError) -> JSONResponse:
    content = {"error": str(exc), **exc.extra}
    if exc.code:
        content["code"] = exc.code
    return JSONResponse(content, status_code=exc.status, headers=HEADERS)


def _config_path(request: Request) -> Path:
    return getattr(request.app.state, "launcher_config", DEFAULT_CONFIG_PATH)


def _version(request: Request) -> str | None:
    values = request.headers.getlist("x-mi-launcher-version")
    return values[0] if len(values) == 1 and re.fullmatch(r"[0-9a-z]{1,16}", values[0]) else None


def _exe_check(request: Request):
    def check(raw: str) -> tuple[Path, str | None] | None:
        installed = _target(request, raw)
        if installed is not None:
            return installed, None
        target = portable_target(raw)
        locked = hold_executable(target) if target else None
        if locked is None:
            return None
        with locked:
            identity = portable_identity(target, locked) if portable_target(raw) == target else None
            return (target, identity) if identity else None
    return check


def _file_check(request: Request):
    return lambda raw: _file_target(request, raw)


@router.post("/entries")
async def add_entry(request: Request) -> JSONResponse:
    body = await _write_body(request)
    if isinstance(body, JSONResponse):
        return body
    try:
        entry_id = await run_in_threadpool(store.add_entry, _config_path(request), body, _exe_check(request),
                                          _version(request), _file_check(request))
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
                                          _exe_check(request), _version(request), _file_check(request))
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


def _resource_image(resource):
    source = icon_resource(resource)
    release = hold_file(source) if source else None
    if not release:
        return None
    try:
        if icon_resource(resource) != source:
            return None
        return launcher_icons.resource_icon_png(source, resource["index"])
    finally:
        release()


def _entry_image(request, catalog, entry, *, refresh=False):
    cache = getattr(request.app.state, "launcher_icons", launcher_icons.ICON_DIR)
    target = None
    if entry.kind == "app":
        if not catalog.apps_enabled:
            return None
        target = _app_target(request, entry)
    if entry.kind == "link" and not entry.manual_icon:
        return None
    resource = entry.manual_icon or entry.shortcut_icon
    extension = normalize_extension(Path(entry.target).suffix) if entry.kind == "file" else None
    if not resource and extension and extension != ".appref-ms":
        key = f"type256|{extension}"
    else:
        key = json.dumps([entry.id, entry.kind, entry.target, resource], sort_keys=True)

    def detect():
        if resource:
            image = _resource_image(resource)
            if image or refresh or entry.manual_icon:
                return image
        if entry.kind == "file":
            if extension == ".appref-ms" and catalog.files_enabled:
                source = _file_target(request, entry.target)
                image = launcher_icons.cached_shell_image(source) if source else None
                if image or refresh:
                    return image
            produce = getattr(request.app.state, "launcher_type_icon", launcher_icons.type_icon_png)
            return produce(extension) if extension else None
        produce = getattr(request.app.state, "launcher_exe_icon", launcher_icons.exe_icon_png)
        return produce(target) if target else None

    return launcher_icons.cached(cache, key, detect, refresh=refresh, source=target if not resource else None)


def _icon(request: Request, entry_id: str) -> Response:
    catalog = _catalog(request)
    entry = catalog.entries.get(entry_id)
    if entry is None:
        return _error("등록된 바로가기를 찾을 수 없어요.", 404)
    found = _entry_image(request, catalog, entry)
    if found is None:
        return _error("아이콘이 없어요.", 404)
    return Response(found[0], media_type=found[1], headers=ICON_HEADERS)


def _refresh_images(request, entry_id):
    catalog = _catalog(request)
    entries = catalog.entries.values()
    if entry_id is not None:
        if entry_id not in catalog.entries:
            return _error("등록된 바로가기를 찾을 수 없어요.", 404)
        entries = [catalog.entries[entry_id]]
    result = {"updated": 0, "kept": 0, "skipped": 0}
    for entry in entries:
        if entry.manual_icon or entry.kind == "link":
            result["skipped"] += 1
        else:
            try:
                found = _entry_image(request, catalog, entry, refresh=True)
            except (ctypes.ArgumentError, ValueError) as exc:
                logging.getLogger(__name__).warning("Launcher icon refresh kept cached %s icon (%s)",
                                                    entry.kind, type(exc).__name__)
                found = None
            result["updated" if found else "kept"] += 1
    return JSONResponse(result, headers=HEADERS)


@router.post("/icons/refresh")
async def refresh_images(request: Request) -> JSONResponse:
    body = await _write_body(request, limit=256)
    if isinstance(body, JSONResponse):
        return body
    if not isinstance(body, dict) or set(body) - {"id"} or ("id" in body and not isinstance(body["id"], str)):
        return _error("요청 내용이 올바르지 않아요.", 422)
    return await run_in_threadpool(_refresh_images, request, body.get("id"))


@router.get("/entries/{entry_id}/icon")
async def entry_icon(request: Request, entry_id: str) -> Response:
    # The only query allowed is the list version, which gives every edit a fresh URL so a changed target never
    # shows the browser's cached icon of the old one.
    query = request.scope.get("query_string") or b""
    if not _allowed(request) or (query and not re.fullmatch(rb"v=[0-9a-z]{1,16}", query)):
        return _error("이 컴퓨터의 플래너에서만 아이콘을 볼 수 있어요.", 403)
    return await run_in_threadpool(_icon, request, entry_id)


def _classify(request: Request, raw: str) -> dict | JSONResponse:
    """The same server-side checks a typed path gets; says which kind of entry the path would become."""
    if raw.lower().endswith(".exe"):
        if _target(request, raw) is None and portable_target(raw) is None:
            return _error("이 프로그램은 등록할 수 없어요. 로컬 고정 드라이브에 있는 .exe 파일 하나를 선택해 주세요.", 422)
        return {"kind": "app", "path": raw}
    parsed = file_syntax(raw)
    if not parsed:
        if PureWindowsPath(raw).suffix.lower() in BLOCKED_EXTENSIONS:
            return JSONResponse({"error": "이 확장자는 보안상 등록할 수 없어요.", "code": "extension_blocked"},
                                status_code=422, headers=HEADERS)
        return _error("이 파일은 등록할 수 없어요. 로컬 드라이브에 있는 파일의 전체 경로가 필요해요.", 422)
    if _file_target(request, str(parsed[0])) is None:
        return _error("이 파일은 등록할 수 없어요. 로컬 고정 드라이브에 실제로 있는 파일이어야 하고, 바로가기·연결 폴더·네트워크 경로는 쓸 수 없어요.", 422)
    return {"kind": "file", "path": str(parsed[0]), "extension": parsed[1]}


def _browse(request: Request, kind: str, name: str | None) -> JSONResponse:
    if not _browsing.acquire(blocking=False):
        return _error("이미 파일 선택 창이 열려 있어요.", 409)
    try:
        try:
            extensions = sorted(_catalog(request).file_extensions)
            raw = getattr(request.app.state, "launcher_browse", launcher_browse.pick)(kind, extensions, name)
        except launcher_browse.BrowseUnavailable:
            return _error("이 PC에서는 찾아보기를 쓸 수 없어요. 경로를 직접 입력해 주세요.", 501)
    finally:
        _browsing.release()
    if not raw:
        return JSONResponse({"cancelled": True}, headers=HEADERS)
    if kind == "icon":
        resource = {"path": raw, "index": 0}
        if not _resource_image(resource):
            return _error("이 파일에서 아이콘을 읽을 수 없어요.", 422)
        return JSONResponse({"manual_icon": resource}, headers=HEADERS)
    if raw.lower().endswith(".lnk"):  # a picked shortcut is followed to its original, like a dropped one
        return _from_shortcut(request, _read_file_bytes(raw))
    result = _classify(request, raw)
    return result if isinstance(result, JSONResponse) else JSONResponse(result, headers=HEADERS)


def _read_file_bytes(raw: str) -> bytes | None:
    source = lnk_source(raw)  # same local-file rules as a registered path, checked before reading
    if source is None:
        return None
    try:
        with open(source, "rb") as handle:
            return handle.read(launcher_lnk.MAX_LNK + 1)
    except OSError:
        return None


def _from_shortcut(request: Request, data: bytes | None) -> JSONResponse:
    if data is None:
        return _error("바로가기 파일을 읽지 못했어요.", 422)
    try:
        shortcut = launcher_lnk.parse(data)
    except launcher_lnk.LnkError as exc:
        return _error(str(exc), 422)
    result = _classify(request, shortcut.target)
    if isinstance(result, JSONResponse):
        return result
    icon = {"path": shortcut.icon_path, "index": shortcut.icon_index}
    if icon_resource(icon):
        result["shortcut_icon"] = icon
    return JSONResponse({**result, "from_shortcut": True, "had_arguments": shortcut.had_arguments}, headers=HEADERS)


@router.post("/browse")
async def browse(request: Request) -> JSONResponse:
    body = await _write_body(request, limit=2048)
    if isinstance(body, JSONResponse):
        return body
    kind = body.get("kind", "app") if isinstance(body, dict) else None
    name = body.get("name") if isinstance(body, dict) else None
    if (not isinstance(body, dict) or set(body) - {"kind", "name"} or kind not in ("app", "file", "icon")
            or (name is not None and not (isinstance(name, str) and 0 < len(name) <= 128 and name.isprintable()
                                          and not re.search(r'[\\/:*?"<>|]', name)))):
        return _error("요청 내용이 올바르지 않아요.", 422)
    return await run_in_threadpool(_browse, request, kind, name)


@router.post("/resolve-lnk")
async def resolve_lnk(request: Request) -> JSONResponse:
    """A dropped shortcut's bytes (never stored) -> the original it points to, checked like any typed path."""
    body = await _write_body(request, limit=100_000)
    if isinstance(body, JSONResponse):
        return body
    raw = body.get("lnk") if isinstance(body, dict) and set(body) == {"lnk"} else None
    try:
        data = base64.b64decode(raw, validate=True) if isinstance(raw, str) else None
    except (binascii.Error, ValueError):
        data = None
    if data is None or not data:
        return _error("요청 내용이 올바르지 않아요.", 422)
    return await run_in_threadpool(_from_shortcut, request, data)
