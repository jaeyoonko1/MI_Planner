"""Offline Windows environment activation and local application startup."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import socket
import stat
import struct
import subprocess
import sys
import sysconfig
import threading
import time
import webbrowser
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from types import ModuleType
from typing import Any
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4

ROOT = Path(__file__).resolve().parent.parent
STATE = ".mi-deploy"
LOCK = "requirements-windows.lock.json"
HOST = "127.0.0.1"
PORT = 8765
UPDATE_INTERVAL = 86400
START_TIMEOUT = 45


class SetupError(Exception):
    pass


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def atomic_json(path: Path, value: Any) -> None:
    staged = path.with_name(f".{path.name}-{uuid4().hex}.tmp")
    with staged.open("x", encoding="utf-8") as stream:
        json.dump(value, stream)
        stream.flush()
        os.fsync(stream.fileno())
    staged.replace(path)


def log(root: Path, message: str) -> None:
    print(message, flush=True)
    path = root / STATE / "bootstrap.log"
    try:
        plain(path.parent)
        if os.path.lexists(path):
            plain(path)
        with path.open("a", encoding="utf-8") as stream:
            stream.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}\n")
    except (OSError, SetupError):
        # The console preserves the message when the installation cannot write diagnostics safely.
        pass


def plain(path: Path) -> None:
    attributes = getattr(path.lstat(), "st_file_attributes", 0)
    if path.is_symlink() or attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise SetupError("설치 경로에 링크가 있습니다. 일반 폴더에 압축을 풀어 주세요.")


@contextmanager
def launch_lock(state: Path) -> Iterator[None]:
    import msvcrt

    state.mkdir(exist_ok=True)
    plain(state)
    path = state / "launch.lock"
    if path.exists():
        plain(path)
    with path.open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            raise SetupError("이 폴더에서 MI_Planner를 시작했거나 복구하는 중입니다.") from exc
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def inventory(folder: Path) -> dict[str, str]:
    plain(folder)

    def fail(error: OSError) -> None:
        raise error

    hashes = {}
    for parent, directories, files in os.walk(folder, onerror=fail):
        for name in directories + files:
            plain(Path(parent) / name)
        for name in files:
            path = Path(parent) / name
            hashes[path.relative_to(folder).as_posix()] = digest(path)
    return hashes


def command(python: Path, code_root: Path, mode: str, *args: str) -> list[str]:
    return [str(python), "-I", "-B", "-X", "utf8",
            str(code_root / "app/windows_bootstrap.py"), mode, *args]


def run_quiet(arguments: list[str], timeout: int, message: str, *, env: dict[str, str] | None = None) -> None:
    try:
        subprocess.run(arguments, check=True, env=env, timeout=timeout, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        raise SetupError(message) from exc


def prepare_environment(code_root: Path, distribution_root: Path, *,
                        force: bool = False) -> tuple[Path, Path | None]:
    manifest = read_json(code_root / LOCK)
    state = code_root / STATE
    state.mkdir(exist_ok=True)
    plain(state)
    base = Path(sys.executable)
    bundled = (base.parent / f"python{sys.version_info.major}{sys.version_info.minor}._pth").is_file()
    abi = f"cp{sys.version_info.major}{sys.version_info.minor}"
    if (sys.implementation.name != "cpython" or sysconfig.get_platform() != "win-amd64"
            or struct.calcsize("P") != 8 or sysconfig.get_config_var("Py_GIL_DISABLED")
            or abi not in manifest["abis"]):
        raise SetupError("지원하는 Python은 CPython 3.11 또는 3.13 x64입니다.")
    if bundled and ".".join(map(str, sys.version_info[:3])) != manifest["runtime"]["version"]:
        raise SetupError("필요한 번들 Python 버전이 바뀌었습니다. 새 배포 ZIP을 받아 주세요.")
    requirements_hash = digest(code_root / "requirements.txt")
    if requirements_hash != manifest["requirements_sha256"]:
        # Git on Windows may check out CRLF while the release archive uses LF.
        normalized = (code_root / "requirements.txt").read_bytes().replace(b"\r\n", b"\n")
        requirements_hash = hashlib.sha256(normalized).hexdigest()
    if requirements_hash != manifest["requirements_sha256"]:
        raise SetupError("requirements.txt에 맞는 오프라인 잠금 목록과 wheelhouse가 필요합니다.")
    fingerprint = {
        "python": str(base), "version": sys.version, "executable_sha256": digest(base),
        "root": str(code_root), "requirements": requirements_hash, "lock": digest(code_root / LOCK),
        "architecture": sysconfig.get_platform(), "bundled": bundled,
    }
    base_dll = base.parent / f"python{sys.version_info.major}{sys.version_info.minor}.dll"
    fingerprint["dll"] = digest(base_dll)
    wheels = distribution_root / "vendor/wheels"
    if not wheels.is_dir():
        raise SetupError("검증된 wheelhouse가 없습니다. 배포 ZIP을 모두 풀어 주세요.")
    plain(wheels.parent)
    plain(wheels)
    sources = [wheel for wheel in manifest["wheels"] if abi in wheel["abis"]]
    for item in sources:
        wheel = wheels / item["filename"]
        if wheel.parent != wheels or not wheel.is_file():
            raise SetupError("검증된 wheel이 없습니다. 이 버전의 배포 ZIP을 다시 풀어 주세요.")
        plain(wheel)
        if digest(wheel) != item["sha256"]:
            raise SetupError("wheel 무결성 검사에 실패했습니다. 검증된 배포 ZIP을 다시 풀어 주세요.")
    pointer = state / "environment.json"
    if not force:
        try:
            plain(pointer)
            selection = read_json(pointer)
            name = selection["generation"]
            if re.fullmatch(r"env-[0-9a-f]{32}", name) and selection["fingerprint"] == fingerprint:
                current = state / name
                if inventory(current) == selection["files"]:
                    return environment_paths(base, current, bundled)
        except (OSError, ValueError, KeyError, TypeError, SetupError):
            pass

    generation = state / f"env-{uuid4().hex}"
    generation.mkdir()
    python, site = environment_paths(base, generation, bundled)
    if not bundled:
        run_quiet([str(base), "-I", "-B", "-m", "venv", "--without-pip", str(generation)], 60,
                  "가상환경을 만들 수 없습니다. 시스템 Python 설치를 확인해 주세요.")
    pip = next(item for item in sources if item["name"] == "pip")
    wheel_arguments = [
        f"{(wheels / item['filename']).as_uri()}#sha256={item['sha256']}"
        for item in sources if item["name"] != "pip"
    ]
    env = {name: value for name, value in os.environ.items() if not name.upper().startswith("PIP_")}
    env["PIP_CONFIG_FILE"] = os.devnull
    log(distribution_root, "검증된 wheel로 실행 환경을 준비합니다.")
    run_quiet(command(python, ROOT, "--install-wheels", str(wheels / pip["filename"]),
                      str(site or ""), *wheel_arguments), 180,
              "오프라인 의존성 설치가 실패했습니다. wheelhouse와 잠금 목록을 확인해 주세요.", env=env)
    run_quiet(command(python, ROOT, "--check-wheels", str(wheels / pip["filename"]),
                      str(site or ""), str(code_root / "requirements.txt")), 30,
              "오프라인 의존성 조합이 requirements.txt와 호환되지 않습니다.", env=env)
    run_quiet(command(python, ROOT, "--probe", str(code_root), str(site or "")), START_TIMEOUT,
              "새 실행 환경 검사에 실패했습니다. 배포 파일을 확인해 주세요.")
    atomic_json(pointer, {"generation": generation.name, "fingerprint": fingerprint,
                          "files": inventory(generation)})
    return python, site


def environment_paths(base: Path, generation: Path, bundled: bool) -> tuple[Path, Path | None]:
    if bundled:
        return base, generation / "site-packages"
    return generation / "Scripts/python.exe", None


def pip_command(mode: str, pip_wheel: str, site: str, *inputs: str) -> int:
    sys.path.insert(0, pip_wheel)
    from pip._internal.cli.main import main as pip_main

    if mode == "--check-wheels":
        if site:
            sys.path.insert(1, site)
        from importlib.metadata import version

        from pip._vendor.packaging.requirements import Requirement

        for line in Path(inputs[0]).read_text(encoding="utf-8-sig").splitlines():
            specifier = line.partition("#")[0].strip()
            if not specifier:
                continue
            requirement = Requirement(specifier)
            if requirement.url or requirement.extras:
                return 1
            if requirement.marker is None or requirement.marker.evaluate():
                if not requirement.specifier.contains(version(requirement.name), prereleases=True):
                    return 1
        return pip_main(["--isolated", "--disable-pip-version-check", "check"])
    target = ["--target", site] if site else []
    return pip_main(["--isolated", "--disable-pip-version-check", "--no-cache-dir", "install",
                     "--no-index", "--no-deps", "--require-hashes", "--only-binary=:all:", "--no-compile",
                     *target, *inputs])


def load_app(code_root: str, site: str):
    # The bootstrap is invoked as a file under -I; add only the selected app and dependencies.
    sys.path.insert(0, code_root)
    if site:
        sys.path.insert(1, site)
    from app.main import app
    from zoneinfo import ZoneInfo

    ZoneInfo("Asia/Seoul")
    return app


def prepare_pulse_runtime(runtime: Path) -> None:
    plain(runtime)
    if sys.getwindowsversion().build < 22000:
        # Fixed Version on Windows 10 uses AppContainer to run the renderer.
        icacls = Path(os.environ["SystemRoot"]) / "System32" / "icacls.exe"
        try:
            run_quiet([str(icacls), str(runtime), "/grant", "*S-1-15-2-1:(OI)(CI)(RX)", "*S-1-15-2-2:(OI)(CI)(RX)"],
                      5, "이 배포 폴더의 Pulse 렌더러 읽기 권한을 설정할 수 없습니다.")
        except SetupError as error:
            raise PermissionError(str(error)) from error


def start_pulse(root: Path, python: Path, site: Path | None, port: int, memo: bool,
                db_path: Path | None, vault_path: Path | None) -> int:
    renderer = root / "vendor/pulse"
    if not (renderer / "PulseWindow.exe").is_file() or not (renderer / "runtime/msedgewebview2.exe").is_file():
        raise SetupError("Pulse 오프라인 렌더러가 없습니다. 배포 ZIP을 모두 풀어 주세요.")
    args = ["--port", str(port)] + (["--memo"] if memo else [])
    if db_path is not None:
        args.extend(("--db", str(db_path.resolve())))
    if vault_path is not None:
        args.extend(("--vault", str(vault_path.resolve())))
    subprocess.Popen(command(python.with_name("pythonw.exe"), ROOT, "--run-pulse", str(root), str(site or ""), *args),
                     cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=subprocess.CREATE_NO_WINDOW)
    return 0


def serve(code_root: str, site: str, token: str, port: str) -> int:
    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind((HOST, int(port)))
        except OSError:
            return 3
        app = load_app(code_root, site)
        app.state.pulse_start = (int(port), Path(site) if site else None)
        import uvicorn

        async def identified(scope, receive, send):
            async def add_identity(message):
                if (message["type"] == "http.response.start" and scope["path"] == "/api/health"
                        and (b"x-mi-launch", token.encode("ascii")) in scope["headers"]):
                    message["headers"].append((b"x-mi-launch", token.encode("ascii")))
                await send(message)
            await app(scope, receive, add_identity)

        server = uvicorn.Server(uvicorn.Config(identified, proxy_headers=False, lifespan="on"))

        def wait_for_parent():
            sys.stdin.buffer.read()
            server.should_exit = True

        threading.Thread(target=wait_for_parent, daemon=True).start()
        server.run(sockets=[listener])
        return 0 if server.started else 1


def run_local(root: Path, python: Path, site: Path | None, *,
              port: int, browser: bool, on_ready: Callable[[], None]) -> int:
    token = uuid4().hex
    url = f"http://{HOST}:{port}"
    request = Request(f"{url}/api/health", headers={"X-MI-Launch": token})
    opener = build_opener(ProxyHandler({}))
    with subprocess.Popen(command(python, ROOT, "--serve", str(root), str(site or ""), token, str(port)),
                          cwd=root, stdin=subprocess.PIPE,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            deadline = time.monotonic() + START_TIMEOUT
            while process.poll() is None and time.monotonic() < deadline:
                try:
                    with opener.open(request, timeout=0.5) as response:
                        if (response.headers.get("X-MI-Launch") == token
                                and json.load(response).get("status") == "ok"):
                            break
                except (OSError, ValueError):
                    pass
                time.sleep(0.15)
            else:
                if process.poll() == 3:
                    raise SetupError(f"포트 {port}를 다른 프로그램이 사용하고 있습니다. 해당 창에서 직접 종료해 주세요.")
                raise SetupError("앱 시작 검사에 실패했습니다. 배포 파일을 확인한 뒤 REPAIR.bat을 실행해 주세요.")
            log(ROOT, f"MI_Planner를 시작했습니다. {url}")
            on_ready()
            if browser:
                try:
                    webbrowser.open(url)
                except (OSError, webbrowser.Error):
                    log(ROOT, "브라우저를 자동으로 열 수 없습니다. 위 주소를 브라우저에 입력해 주세요.")
            return process.wait()
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.terminate()


def update_origin(root: Path) -> str:
    try:
        section = read_json(root / "config/local.json").get("windows_update", {})
        origin = section.get("approved_origin", "")
        # Avoid passing credential-bearing URLs or Git's external transport syntax.
        if (section.get("auto_check") is True and isinstance(origin, str)
                and re.fullmatch(r"https://[A-Za-z0-9.-]+/[A-Za-z0-9_./-]+", origin)):
            return origin
    except (OSError, ValueError, AttributeError):
        pass
    return ""


def check_daily(root: Path, code_root: Path, updater: ModuleType) -> None:
    origin = update_origin(code_root)
    if not origin:
        return
    state = root / STATE
    stamp = state / "update-attempt.json"
    try:
        last = float(read_json(stamp))
    except (OSError, ValueError, TypeError):
        last = 0
    now = time.time()
    if now - last < UPDATE_INTERVAL:
        return
    try:
        atomic_json(stamp, now)
        candidate = updater.check_update(root, origin, timeout=8)
        if candidate is not None:
            atomic_json(state / "update-candidate.json",
                        {**asdict(candidate), "source": str(candidate.source)})
    except (OSError, ValueError, subprocess.SubprocessError, updater.UpdateError, updater.InstallStateError):
        log(root, "Git 업데이트 확인을 마치지 못했습니다. 현재 버전으로 계속 실행합니다.")


def launch(root: Path, options: argparse.Namespace) -> int:
    state = root / STATE
    git = (root / ".git").exists()
    if git and options.port != PORT:
        raise SetupError("Git 체크아웃은 기본 포트 8765로 시작해 주세요. ZIP 배포는 다른 포트를 지원합니다.")
    active = root / ".mi-update/active"
    updater = None
    if git and (update_origin(root) or active.exists()):
        try:
            from app import windows_update as updater
        except ImportError:
            if active.exists():
                raise SetupError("활성 업데이트를 실행하는 모듈이 없습니다. 배포 담당자에게 문의해 주세요.")
    pending = state / "update-candidate.json"

    def prepare(code_root: Path):
        return prepare_environment(code_root, root, force=options.repair)

    def background_check(code_root: Path):
        check_daily(root, code_root, updater)

    with launch_lock(state):
        try:
            selected = updater.selected_install(root) if updater and active.exists() else root
        except (OSError, ValueError, updater.InstallStateError) as exc:
            raise SetupError("활성 설치 폴더를 확인할 수 없습니다. 배포 담당자에게 문의해 주세요.") from exc
        origin = update_origin(selected)
        if updater and origin and pending.exists() and not (options.repair or options.check):
            try:
                try:
                    record = read_json(pending)
                finally:
                    pending.unlink()
                if record["origin"] == origin:
                    record["source"] = Path(record["source"])
                    result = updater.execute(root, "update", candidate=updater.UpdateCandidate(**record),
                                             prepare_runtime=prepare, on_ready=background_check,
                                             browser=not options.no_browser)
                    if result in {0, 130}:
                        return result
            except (OSError, KeyError, TypeError, ValueError, updater.UpdateError):
                pass
            log(root, "준비된 업데이트를 적용하지 못했습니다. 선택된 버전으로 실행합니다.")
        if updater and active.exists() and not (options.repair or options.check):
            return updater.execute(root, "run", prepare_runtime=prepare, on_ready=background_check,
                                   browser=not options.no_browser)
        python, site = prepare(selected)
        if options.repair or options.check:
            run_quiet(command(python, ROOT, "--probe", str(selected), str(site or "")), START_TIMEOUT,
                      "앱을 불러올 수 없습니다. 검증된 배포 ZIP을 다시 풀어 주세요.")
            log(root, "실행 환경 검사를 마쳤습니다. START.bat으로 실행해 주세요.")
            return 0

        def ready():
            if updater and origin:
                threading.Thread(target=background_check, args=(root,), daemon=True).start()

        return run_local(selected, python, site, port=options.port,
                         browser=not options.no_browser, on_ready=ready)


def main() -> int:
    first, *rest = sys.argv[1:] or [""]
    if first in {"--install-wheels", "--check-wheels"}:
        return pip_command(first, *rest)
    if first == "--probe":
        load_app(*rest)
        return 0
    if first == "--serve":
        return serve(*rest)
    if first == "--run-pulse":
        code_root, site, *args = rest
        sys.path.insert(0, code_root)
        if site:
            sys.path.insert(1, site)
        from app.pulse import main as pulse_main

        sys.argv[1:] = args
        return pulse_main()
    parser = argparse.ArgumentParser()
    parser.add_argument("--repair", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--bundled", action="store_true")
    parser.add_argument("--pulse", action="store_true")
    parser.add_argument("--memo", action="store_true")
    parser.add_argument("--db", type=Path)
    parser.add_argument("--vault", type=Path)
    parser.add_argument("--port", type=int, default=PORT)
    options = parser.parse_args()
    if not options.pulse and (options.memo or options.db is not None or options.vault is not None):
        parser.error("--memo, --db, --vault에는 --pulse가 필요합니다.")
    if not 1024 <= options.port <= 65535:
        parser.error("포트는 1024~65535 범위여야 합니다.")
    sys.path.insert(0, str(ROOT))
    try:
        if options.bundled and not (Path(sys.executable).parent / "python313._pth").is_file():
            raise SetupError("번들 Python 경로가 올바르지 않습니다.")
        if options.pulse:
            if (ROOT / ".git").exists():
                raise SetupError("Git 체크아웃은 준비한 렌더러와 pythonw -m app.pulse로 시작해 주세요.")
            python, site = prepare_environment(ROOT, ROOT)
            return start_pulse(ROOT, python, site, options.port, options.memo, options.db, options.vault)
        return launch(ROOT, options)
    except SetupError as exc:
        log(ROOT, str(exc))
    except (OSError, KeyError, TypeError, ValueError) as exc:
        log(ROOT, f"실행 준비 실패 ({type(exc).__name__}). 배포 ZIP과 폴더 쓰기 권한을 확인해 주세요.")
    except KeyboardInterrupt:
        return 130
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
