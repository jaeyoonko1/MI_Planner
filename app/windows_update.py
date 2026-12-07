"""Stage Windows updates alongside the current installation and activate after startup."""
from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import re
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import threading
import time
import webbrowser
import zlib
from collections.abc import Callable
from contextlib import ExitStack, closing, contextmanager
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from tempfile import TemporaryFile
from typing import BinaryIO
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4
from zipfile import BadZipFile

from app import db, recovery
from app.install_state import InstallStateError, active_name, selected_install
from app.vault_content import ContentLockBusy, content_write_lock, replace_content

PORT = 8765
HOST = "127.0.0.1"
REF = re.compile(r"refs/mi-planner/candidate/[0-9a-f]{32}")
PYTHON = Path(".venv/Scripts/python.exe") if os.name == "nt" else Path(".venv/bin/python")
Runtime = tuple[Path, Path | None]

# While switching installations, only the private health probe may reach the candidate.
SERVER = r"""
import hmac
import logging
import re
import sys
import os
import socket
import threading
from pathlib import Path

root, site_packages, host, port, pointer, name, token, pending, stop_path, proof_key, pulse_error = sys.argv[1:]
sys.path.insert(0, root)
if site_packages:
    sys.path.insert(1, site_packages)

listener = socket.socket()
if os.name == "nt":
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
listener.bind((host, int(port)))

import uvicorn
from app.main import app

activated = pending == "0"
identity = b"x-mi-update", token.encode("ascii")
pulse_start = (int(port), Path(site_packages) if site_packages else None)
pulse_control = getattr(getattr(app, "state", None), "pulse_control", None)
if activated and pulse_control is not None:
    app.state.pulse_start = pulse_start

def check_activation():
    global activated
    if not activated:
        try:
            selected = Path(pointer).read_text(encoding="utf-8").strip() == name
        except (OSError, UnicodeError):
            return
        if selected:
            activated = True

async def gate(scope, receive, send):
    if scope["type"] == "lifespan":
        await app(scope, receive, send)
        return
    check_activation()
    is_health = scope["type"] == "http" and scope["method"] == "GET" and scope["path"] == "/api/health"
    if is_health and (activated or identity in scope["headers"]):
        headers = dict(scope["headers"])
        challenge = headers.get(b"x-mi-run-challenge", b"")
        async def identify(message):
            if message["type"] == "http.response.start":
                if identity in scope["headers"]:
                    message["headers"].append(identity)
                if proof_key and re.fullmatch(rb"[0-9a-f]{32}", challenge):
                    pid = str(os.getpid()).encode("ascii")
                    proof = hmac.digest(proof_key.encode("ascii"), challenge + b":" + pid, "sha256").hex()
                    message["headers"].append((b"x-mi-run-proof", pid + b":" + proof.encode("ascii")))
            await send(message)
        await app(scope, receive, identify)
    elif activated:
        await app(scope, receive, send)
    elif scope["type"] == "websocket":
        await send({"type": "websocket.close", "code": 1013})
    else:
        await send({"type": "http.response.start", "status": 503, "headers": []})
        await send({"type": "http.response.body", "body": b""})

server = uvicorn.Server(uvicorn.Config(gate, proxy_headers=False, lifespan="on", access_log=False))

def wait_for_shutdown():
    # A restart can finish while the parent still holds the pipe open.
    # Raw reads leave no buffered stream lock held during interpreter shutdown.
    while os.read(sys.stdin.fileno(), 1):
        pass
    server.should_exit = True

threading.Thread(target=wait_for_shutdown, daemon=True).start()
if not activated:
    def wait_for_activation():
        import time
        while not activated and not server.should_exit:
            check_activation()
            if not activated:
                time.sleep(0.2)
        if activated and not server.should_exit and pulse_control is not None:
            try:
                try:
                    handoff_error = Path(root, ".mi-pulse-handoff-error").read_text(encoding="ascii")
                except OSError:
                    handoff_error = pulse_error
                if handoff_error:
                    pulse_control.start(*pulse_start, handoff_error)
                else:
                    pulse_control.start(*pulse_start)
            except Exception:
                logging.getLogger(__name__).exception("Pulse controller failed after Planner activation")

    threading.Thread(target=wait_for_activation, daemon=True).start()
if stop_path:
    def wait_for_restart():
        import time
        while not Path(stop_path).exists():
            time.sleep(0.2)
        server.should_exit = True

    threading.Thread(target=wait_for_restart, daemon=True).start()
with listener:
    server.run(sockets=[listener])
raise SystemExit(0 if server.started else 1)
"""


class UpdateError(Exception):
    pass


@dataclass(frozen=True)
class UpdateCandidate:
    source: Path
    current: str
    target: str
    origin: str
    ref: str


def _git(root: Path, *arguments: str, timeout: float = 180) -> str:
    # A Windows Git transport may keep inherited handles open after its parent times out.
    with TemporaryFile() as output:
        result = subprocess.run(
            ["git", *arguments], cwd=root, stdout=output, stderr=subprocess.DEVNULL, timeout=timeout,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"},
        )
        if result.returncode:
            raise UpdateError(f"Git {arguments[0]} 실패 ({result.returncode}). 출처와 작업 폴더를 확인해 주세요.")
        output.seek(0)
        return output.read().decode("utf-8", errors="replace").strip()


def _clean(source: Path, timeout: float = 180) -> None:
    if _git(source, "status", "--porcelain", "--untracked-files=no", timeout=timeout):
        raise UpdateError("변경한 코드가 있습니다. 변경을 보관한 뒤 다시 실행해 주세요.")


def _target(
    source: Path, approved_origin: str | None = None, *, timeout: float = 180,
) -> UpdateCandidate | None:
    deadline = time.monotonic() + timeout

    def remaining() -> float:
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise UpdateError("업데이트 확인 제한 시간을 넘겼습니다.")
        return seconds

    _clean(source, remaining())
    origin = _git(source, "remote", "get-url", "origin", timeout=remaining())
    if approved_origin is not None and (not approved_origin or origin != approved_origin):
        raise UpdateError("승인된 Git 원격 주소와 일치하지 않습니다.")
    current = _git(source, "rev-parse", "HEAD", timeout=remaining())
    ref = f"refs/mi-planner/candidate/{uuid4().hex}"
    _git(source, "fetch", "--no-tags", "--no-write-fetch-head", "--", origin, f"refs/heads/main:{ref}", timeout=remaining())
    target = _git(source, "rev-parse", f"{ref}^{{commit}}", timeout=remaining())
    if current == target:
        _git(source, "update-ref", "-d", ref, target, timeout=remaining())
        return None
    if _git(source, "merge-base", current, target, timeout=remaining()) != current:
        raise UpdateError("현재 설치와 원격 main을 이어 붙일 수 없습니다.")
    return UpdateCandidate(source, current, target, origin, ref)


def check_update(root: Path, approved_origin: str, timeout: float = 8) -> UpdateCandidate | None:
    """Check once; START owns the opt-in, daily throttle and fallback to run."""
    source = selected_install(root)
    return _target(source, approved_origin, timeout=timeout)


def _validate(source: Path, candidate: UpdateCandidate) -> None:
    _clean(source)
    if (
        source != candidate.source or _git(source, "rev-parse", "HEAD") != candidate.current
        or _git(source, "remote", "get-url", "origin") != candidate.origin
        or not REF.fullmatch(candidate.ref)
        or _git(source, "rev-parse", f"{candidate.ref}^{{commit}}") != candidate.target
        or _git(source, "merge-base", candidate.current, candidate.target) != candidate.current
    ):
        raise UpdateError("확인 이후 현재 설치 또는 원격이 바뀌었습니다. 다시 확인해 주세요.")


def _copy_local(source: Path, candidate: Path, relative: str) -> None:
    original = source / relative
    if not os.path.lexists(original):
        return
    parent = Path(relative).parent
    if not stat.S_ISDIR(recovery._mode(source / parent)):
        raise UpdateError("로컬 설정 폴더를 확인해 주세요.")
    target = candidate / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    if not stat.S_ISDIR(recovery._mode(target.parent)) or os.path.lexists(target):
        raise UpdateError("새 코드에 로컬 설정과 같은 경로가 있습니다.")
    mode = recovery._mode(original)
    if stat.S_ISDIR(mode):
        recovery._copy_tree(original, target)
    elif stat.S_ISREG(mode):
        with original.open("rb") as content, target.open("xb") as destination:
            shutil.copyfileobj(content, destination)
    else:
        raise UpdateError("일반 로컬 설정 파일만 옮길 수 있습니다.")


def _prepare(source: Path, candidate: Path, remote: str, target: str, backup: Path) -> None:
    candidate.mkdir()
    _git(source, "clone", "--no-hardlinks", "--no-checkout", "--", str(source), str(candidate))
    _git(candidate, "switch", "--detach", target)
    _git(candidate, "remote", "set-url", "origin", remote)
    restored = recovery.restore(backup, candidate / ".mi-update-data")
    for name in ("data", "vault"):
        destination = candidate / name
        if os.path.lexists(destination):
            raise UpdateError("새 코드에 데이터와 같은 경로가 있습니다.")
        (restored / name).rename(destination)
    for relative in ("config/local.json", "config/recipe_mappings", "docs/voc-assets"):
        _copy_local(source, candidate, relative)


def _environment(candidate: Path, wheels: Path, log: BinaryIO) -> None:
    if os.path.lexists(candidate / ".venv") or not stat.S_ISREG(recovery._mode(candidate / "requirements.txt")):
        raise UpdateError("새 코드의 가상환경 또는 requirements.txt 경로를 확인해 주세요.")
    commands = [[sys.executable, "-I", "-X", "utf8", "-m", "venv", ".venv"]]
    pip = [str(candidate / PYTHON), "-I", "-X", "utf8", "-m", "pip", "--disable-pip-version-check"]
    environment = os.environ.copy()
    offline = []
    if wheels.is_dir():
        offline = ["--no-index", "--find-links", str(wheels)]
        environment = {name: value for name, value in environment.items() if not name.upper().startswith("PIP_")}
        environment["PIP_CONFIG_FILE"] = os.devnull
    commands.extend([pip + ["install", *offline, "-r", "requirements.txt"], pip + ["check"]])
    for command in commands:
        result = subprocess.run(
            command, cwd=candidate, env=environment, stdout=log, stderr=subprocess.STDOUT, timeout=900,
        )
        if result.returncode:
            raise UpdateError(f"새 가상환경 준비 실패 ({result.returncode}). 업데이트 로그를 확인해 주세요.")


def _require_free_port() -> None:
    try:
        with socket.socket() as probe:
            if os.name == "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            probe.bind((HOST, PORT))
    except OSError as exc:
        raise UpdateError("앱 포트가 사용 중입니다. 실행 중인 앱을 정상 종료한 뒤 다시 시도해 주세요.") from exc


@contextmanager
def _server(
    root: Path, pointer: Path, token: str, runtime: Runtime, *,
    pending: bool = False, log: BinaryIO | None = None, stop_path: Path | None = None,
    proof_key: str = "", pulse_error: str = "",
):
    python, site_packages = runtime
    if not stat.S_ISREG(python.stat().st_mode):
        raise UpdateError("실행할 가상환경의 Python이 없습니다.")
    if site_packages is not None and not site_packages.is_dir():
        raise UpdateError("실행할 런타임의 패키지 폴더가 없습니다.")
    with subprocess.Popen(
        [
            str(python), "-E", "-s", "-X", "utf8", "-c", SERVER,
            str(root), str(site_packages) if site_packages is not None else "",
            HOST, str(PORT), str(pointer), root.name, token, "1" if pending else "0", str(stop_path or ""),
            proof_key, pulse_error,
        ],
        cwd=root, stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT,
    ) as process:
        try:
            yield process
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                if pending and active_name(pointer) != root.name:
                    process.terminate()
                else:
                    print("서버의 정상 종료를 기다리고 있습니다.", file=sys.stderr, flush=True)
                process.wait()


def _wait_ready(process: subprocess.Popen, token: str) -> None:
    deadline = time.monotonic() + 45
    request = Request(f"http://{HOST}:{PORT}/api/health", headers={"X-MI-Update": token})
    opener = build_opener(ProxyHandler({}))
    while process.poll() is None and time.monotonic() < deadline:
        try:
            with opener.open(request, timeout=1) as response:
                if response.headers.get("X-MI-Update") == token:
                    content = json.loads(response.read(8192))
                    if isinstance(content, dict) and content.get("status") == "ok" and process.poll() is None:
                        return
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    raise UpdateError("앱 시작 검사에 실패했습니다.")


def _notify_ready(root: Path, callback: Callable[[Path], None] | None) -> None:
    if callback is None:
        return

    def invoke() -> None:
        try:
            callback(root)
        except Exception as exc:
            print(f"실행 후 업데이트 확인 실패 ({type(exc).__name__}).", file=sys.stderr)

    threading.Thread(target=invoke, daemon=True, name="mi-planner-ready").start()


def _serve_current(
    source: Path, pointer: Path, runtime: Runtime, on_ready: Callable[[Path], None] | None, *, browser: bool,
    restart_state: Path | None = None, startup_guard: ExitStack | None = None,
) -> int:
    token = uuid4().hex
    stop_path = restart_state / f"stop-{token}" if restart_state else None
    proof_key = uuid4().hex if restart_state else ""
    current = restart_state / "current" if restart_state else None
    try:
        with _server(source, pointer, token, runtime, stop_path=stop_path, proof_key=proof_key) as process:
            _wait_ready(process, token)
            if current is not None:
                pid = _listener_pid(proof_key)
                if pid is None:
                    raise UpdateError("시작된 서버의 소유 확인에 실패했습니다.")
                replace_content(current, f"{token}:{pid}:{proof_key}".encode("ascii"))
            _notify_ready(source, on_ready)
            if browser:
                _open_browser()
            if startup_guard is not None:
                startup_guard.close()
            return process.wait()
    finally:
        if stop_path is not None:
            stop_path.unlink(missing_ok=True)


def _listener_pid(key: str) -> int | None:
    # The probe goes directly to the listening socket. The secret is never sent to it.
    challenge = uuid4().hex
    with closing(HTTPConnection(HOST, PORT, timeout=2)) as connection:
        try:
            connection.request("GET", "/api/health", headers={"X-MI-Run-Challenge": challenge})
            response = connection.getresponse()
            proof = response.getheader("X-MI-Run-Proof", "")
        except (OSError, HTTPException):
            return None
    match = re.fullmatch(r"([1-9][0-9]*):([0-9a-f]{64})", proof)
    if response.status == 200 and match:
        pid, signature = match.groups()
        expected = hmac.digest(key.encode("ascii"), f"{challenge}:{pid}".encode("ascii"), "sha256").hex()
        if hmac.compare_digest(signature, expected):
            return int(pid)
    return None


@dataclass(frozen=True)
class LocalRun:
    token: str
    pid: int | None = None
    proof_key: str = ""

    def owns_listener(self) -> bool:
        return self.pid is not None and _listener_pid(self.proof_key) == self.pid


def _read_local_run(state: Path) -> LocalRun | None:
    current = state / "current"
    try:
        if not stat.S_ISREG(recovery._mode(current)):
            raise UpdateError("현재 서버의 실행 기록을 확인해 주세요.")
        record = current.read_text(encoding="ascii")
    except FileNotFoundError:
        return None
    match = re.fullmatch(r"([0-9a-f]{32}):([1-9][0-9]*):([0-9a-f]{32})", record)
    if match:
        token, pid, key = match.groups()
        return LocalRun(token, int(pid), key)
    if re.fullmatch(r"[0-9a-f]{32}", record):
        return LocalRun(record)  # Older records identify a generation but cannot prove ownership.
    raise UpdateError("현재 서버의 실행 기록을 확인해 주세요.")


def _request_local_restart(
    state: Path, run: LocalRun | None, *, root: Path | None = None,
) -> bool:
    if run is None or not run.owns_listener():
        try:
            _require_free_port()
        except UpdateError:
            if root is None or os.name != "nt":
                raise
            return _take_over_desktop(root)
        return False
    try:
        (state / f"stop-{run.token}").touch(exist_ok=False)
    except FileExistsError:
        pass  # A previous start has already requested this generation's graceful exit.
    return False


@contextmanager
def _desktop_launch_lock():
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = (wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.ReleaseMutex.argtypes = kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    mutex = kernel.CreateMutexW(None, False, rf"Local\MI_Planner_{PORT}_Launch")
    if not mutex:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if kernel.WaitForSingleObject(mutex, 25_000) not in (0, 0x80):
            raise UpdateError("바탕화면 실행기의 시작 작업이 끝난 뒤 다시 실행해 주세요.")
        try:
            yield
        finally:
            kernel.ReleaseMutex(mutex)
    finally:
        kernel.CloseHandle(mutex)


def _take_over_desktop(root: Path) -> bool:
    local = os.environ.get("LOCALAPPDATA")
    system = os.environ.get("SystemRoot")
    if not local or not system or not (Path(local).is_absolute() and Path(system).is_absolute()):
        raise UpdateError("포트의 기존 서버가 이 설치에 속하는지 확인할 수 없습니다.")
    try:
        _require_free_port()
    except UpdateError:
        helper = root / "scripts/windows_desktop_restart.ps1"
        powershell = Path(system) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        with TemporaryFile() as details:
            result = subprocess.run(
                [str(powershell), "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(helper),
                 "-DesktopHome", str(Path(local) / "MI_Planner"), "-DataRoot", str(root), "-Port", str(PORT)],
                cwd=root, stdin=subprocess.DEVNULL, stdout=details, stderr=subprocess.STDOUT, timeout=60,
            )
        if result.returncode:
            raise UpdateError("포트를 사용하는 서버와 현재 설치의 소유 일치를 확인하거나 정상 종료하지 못했습니다.")
        _require_free_port()
        return True
    return False


def _restart_source(root: Path, state: Path, pointer: Path, *, desktop_handoff: bool) -> Path:
    """Keep using the handed-off checkout while the old install selection remains."""
    selected = active_name(pointer)
    marker = state / "checkout-selection"
    try:
        if not stat.S_ISREG(recovery._mode(marker)):
            raise UpdateError("로컬 체크아웃 선택 기록을 확인해 주세요.")
        previous = marker.read_text(encoding="ascii")
    except FileNotFoundError:
        previous = None
    if desktop_handoff and selected is not None:
        replace_content(marker, selected.encode("ascii"))
    elif previous != selected:
        marker.unlink(missing_ok=True)
    if desktop_handoff or (selected is not None and previous == selected):
        return root
    return selected_install(root)


@contextmanager
def _restart_startup_lock(state: Path):
    deadline = time.monotonic() + 45
    with ExitStack() as guard:
        while True:
            try:
                guard.enter_context(content_write_lock(state))
                break
            except ContentLockBusy:
                if time.monotonic() >= deadline:
                    raise
        yield


def _open_browser() -> None:
    url = f"http://{HOST}:{PORT}"
    try:
        if webbrowser.open(url):
            return
    except (OSError, webbrowser.Error):
        pass
    print(f"브라우저에서 {url}을 열어 주세요.", flush=True)


def _prepare_runtime(root: Path, prepare: Callable[[Path], Runtime] | None) -> Runtime:
    if prepare is None:
        return root / PYTHON, None
    try:
        return prepare(root)
    except Exception as exc:
        raise UpdateError(f"배포 런타임 확인 실패 ({type(exc).__name__}).") from exc


def _restart_batch(root: Path, *, from_start: bool = False) -> Path:
    start = root / "START.bat"
    if start.is_file() and (from_start or ((root / ".mi-deploy").is_dir() and not (root / PYTHON).is_file())):
        return start
    return root / "run.bat"


def _inherit_pulse_choice(source: Path, staged: Path) -> str:
    if os.name != "nt":
        return ""
    from app.pulse_control import failure_reason

    try:
        from app import pulse_rendezvous as ipc

        previous = ipc.Scope(source / recovery.DATABASE, source / "vault", PORT, root=source)
        successor = ipc.Scope(staged / recovery.DATABASE, staged / "vault", PORT, root=staged)
        predecessors = {**previous.predecessors(), previous.key: previous.source}
        active, legacy = successor.predecessor_activity(predecessors)
        saved_draft = any((successor.drafts / original / "memo.json").is_file()
                          for original in predecessors.values() if original != successor.source)
        ipc.write(successor.lineage, predecessors=predecessors, confirm=bool(active or legacy or saved_draft))
        enabled = ipc.read(previous.preference).get("enabled")
        if isinstance(enabled, bool):
            ipc.write(successor.preference, enabled=enabled)
    except Exception as exc:
        # The validated update can proceed even if the local Pulse choice could not be copied.
        logging.getLogger(__name__).warning("Pulse selection transfer failed (%s, errno=%s)",
                                           type(exc).__name__, getattr(exc, "errno", None))
        return failure_reason(exc)
    return ""


def execute(
    root: Path, action: str, *, candidate: UpdateCandidate | None = None,
    prepare_runtime: Callable[[Path], Runtime] | None = None,
    on_ready: Callable[[Path], None] | None = None,
    browser: bool = True,
    restart: bool = False,
) -> int:
    state = root / ".mi-update"
    pointer = state / "active"
    source = root
    backup = staged = None
    phase = "설치 확인"
    try:
        state.mkdir(exist_ok=True)
        if not stat.S_ISDIR(recovery._mode(state)):
            raise UpdateError("업데이트 상태 폴더를 확인해 주세요.")
        with ExitStack() as startup_guard, ExitStack() as lifetime, ExitStack() as source_guard:
            restart_state = None
            desktop_handoff = False
            if restart and action == "run":
                restart_state = state / "local-run"
                restart_state.mkdir(exist_ok=True)
                if not stat.S_ISDIR(recovery._mode(restart_state)):
                    raise UpdateError("로컬 서버 실행 상태 폴더를 확인해 주세요.")
                observed = _read_local_run(restart_state)
                startup_guard.enter_context(_restart_startup_lock(restart_state))
                if os.name == "nt":
                    startup_guard.enter_context(_desktop_launch_lock())
                current = _read_local_run(restart_state)
                if current != observed and current is not None and current.owns_listener():
                    return 0
                desktop_handoff = _request_local_restart(restart_state, current, root=root)
            # The old server releases this only after Uvicorn has drained and exited.
            lifetime.enter_context(content_write_lock(state))
            source = (_restart_source(root, restart_state, pointer, desktop_handoff=desktop_handoff)
                      if restart_state is not None else selected_install(root))
            _require_free_port()
            phase = "원격 버전 확인"
            change = (candidate or _target(source)) if action == "update" else None
            if change is None:
                phase = "현재 버전 실행"
                return _serve_current(
                    source, pointer, _prepare_runtime(source, prepare_runtime), on_ready,
                    browser=browser, restart_state=restart_state, startup_guard=startup_guard,
                )
            _validate(source, change)
            phase = "업데이트 직전 백업"
            source_guard.enter_context(content_write_lock(source / "vault"))
            current_db = source_guard.enter_context(closing(recovery._read_db(source / recovery.DATABASE)))
            version = current_db.execute("PRAGMA data_version").fetchone()
            backup = recovery.before_update(source / recovery.DATABASE, source / "vault", source / "backups")
            print(f"업데이트 직전 백업 {backup}", flush=True)
            phase = "새 설치 복원"
            staged = root.parent / f"MI_Planner-release-{uuid4().hex}"
            _prepare(source, staged, change.origin, change.target, backup)
            phase = "새 가상환경 준비"
            with (staged / "mi-update.log").open("xb") as log:
                if prepare_runtime is None:
                    _environment(staged, root / "wheels", log)
                runtime = _prepare_runtime(staged, prepare_runtime)
                phase = "새 앱 시작 검사"
                token = uuid4().hex
                with _server(staged, pointer, token, runtime, pending=True, log=log) as process:
                    _wait_ready(process, token)
                    phase = "실행 버전 전환"
                    _validate(source, change)
                    if current_db.execute("PRAGMA data_version").fetchone() != version:
                        raise UpdateError("백업 뒤 기존 DB가 변경됐습니다. 다시 업데이트해 주세요.")
                    pulse_error = _inherit_pulse_choice(source, staged)
                    if pulse_error:
                        try:
                            replace_content(staged / ".mi-pulse-handoff-error", pulse_error.encode("ascii"))
                        except OSError:
                            logging.getLogger(__name__).warning("Pulse handoff status could not be recorded")
                    replace_content(pointer, (staged.name + "\n").encode("utf-8"))
                    source_guard.close()
                    print(f"실행 버전 {change.target[:12]}  {staged}", flush=True)
                    phase = "새 버전 실행"
                    _notify_ready(staged, on_ready)
                    if browser:
                        _open_browser()
                    return process.wait()
    except KeyboardInterrupt:
        print(f"{phase} 중단", file=sys.stderr)
        result = 130
    except (
        OSError, subprocess.SubprocessError, UpdateError, InstallStateError, recovery.RecoveryError,
        BadZipFile, sqlite3.Error, UnicodeError, EOFError, zlib.error,
    ) as exc:
        detail = str(exc) if isinstance(exc, (UpdateError, InstallStateError, recovery.RecoveryError)) else type(exc).__name__
        print(f"{phase} 실패. {detail}", file=sys.stderr)
        result = 1
    if backup is not None:
        print(f"검증 백업 {backup}", file=sys.stderr)
    if staged is not None:
        print(f"준비 폴더 {staged}", file=sys.stderr)
    restart = _restart_batch(root, from_start=prepare_runtime is not None)
    print(f"다시 실행할 배치 {restart}", file=sys.stderr)
    if restart.name == "START.bat":
        command = r".\START.bat" if browser else r".\START.bat -NoBrowser"
        print(f"처음 설치한 폴더에서 {command}를 실행해 주세요.", file=sys.stderr)
    try:
        print(f"선택된 설치 {selected_install(root)}", file=sys.stderr)
    except (OSError, InstallStateError, UnicodeError):
        print(f"실행 버전 선택 파일 {pointer}", file=sys.stderr)
    return result


def main() -> int:
    restart = _restart_batch(db.ROOT)
    command = rf".\{restart.name}" + (" -NoBrowser" if restart.name == "START.bat" else "")
    parser = argparse.ArgumentParser(epilog=f"실행 복귀 시 처음 설치한 폴더에서 {command}를 실행해 주세요.")
    parser.add_argument("action", choices=["run", "update"])
    parser.add_argument("--no-browser", "-NoBrowser", action="store_true", help="브라우저 없이 앱 실행")
    parser.add_argument("--restart", action="store_true", help=argparse.SUPPRESS)
    options = parser.parse_args()
    return execute(db.ROOT, options.action, browser=not options.no_browser, restart=options.restart)


if __name__ == "__main__":
    raise SystemExit(main())
