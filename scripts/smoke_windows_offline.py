"""Exercise the Windows batch files using disposable synthetic installations."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from pathlib import Path
from urllib.request import ProxyHandler, build_opener
from zipfile import ZipFile


def result(root: Path, env: dict[str, str], batch: str, *arguments: str, success: bool = True) -> str:
    command = [os.environ["ComSpec"], "/d", "/c", f".\\{batch}", *arguments]
    check = subprocess.run(command, cwd=root, env=env, capture_output=True, encoding="utf-8",
                           errors="replace", timeout=220)
    assert (check.returncode == 0) == success, check.stdout + check.stderr
    return check.stdout


def expect(message: str) -> None:
    print(f"PASS {message}", flush=True)


def new_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def live(root: Path, env: dict[str, str]) -> None:
    port = new_port()
    url = f"http://127.0.0.1:{port}"
    opener = build_opener(ProxyHandler({}))
    cmd = [os.environ["ComSpec"], "/d", "/c", ".\\START.bat", "-NoBrowser", "-Port", str(port)]
    process = subprocess.Popen(cmd, cwd=root, env=env, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 45
        while process.poll() is None and time.monotonic() < deadline:
            try:
                with opener.open(f"{url}/api/health", timeout=0.5) as reply:
                    if json.load(reply)["status"] == "ok":
                        break
            except OSError:
                time.sleep(0.2)
        else:
            raise AssertionError("synthetic server never became ready")
        with opener.open(url, timeout=3) as reply:
            assert reply.status == 200 and b"MI_Planner" in reply.read()
        message = result(root, env, "START.bat", "-NoBrowser", "-Port", str(new_port()), success=False)
        assert "이 폴더에서 MI_Planner" in message, message
        expect("실제 서버와 정적 웹, 포트를 바꿔도 같은 폴더에서 서버 중복 차단")
    finally:
        if process.poll() is None:
            process.send_signal(signal.CTRL_BREAK_EVENT)
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def seed(root: Path) -> tuple[Path, ...]:
    database = root / "data/mi_planner.db"
    page = root / "vault/synthetic/index.md"
    attachment = root / "vault/synthetic/attachments/test.bin"
    config = root / "config/local.json"
    for path in (database, page, attachment, config):
        path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("CREATE TABLE synthetic_deployment_test (value TEXT)")
        db.execute("INSERT INTO synthetic_deployment_test VALUES ('synthetic')")
    page.write_bytes(b"synthetic note\n")
    attachment.write_bytes(b"synthetic attachment\n")
    config.write_text('{"windows_update":{"auto_check":true,"approved_origin":"https://example.org/repo.git"}}')
    return database, page, attachment, config


def smoke(archive: Path, temp: Path) -> None:
    root = temp / "플래너 설치 시험"
    with ZipFile(archive) as package:
        package.extractall(root)
    pointer = root / ".mi-deploy/environment.json"
    lock = root / "requirements-windows.lock.json"
    req = root / "requirements.txt"
    database, page, attachment, config = seed(root)
    assets = (page, attachment, config)
    before = tuple(path.read_bytes() for path in assets)
    empty_path = temp / "empty-path"
    empty_path.mkdir()
    env = {**os.environ, "PATH": str(empty_path),
           "HTTPS_PROXY": "http://127.0.0.1:9", "HTTP_PROXY": "http://127.0.0.1:9",
           "PIP_INDEX_URL": "https://example.invalid/simple", "PIP_CONFIG_FILE": "U:\\unusable.ini"}
    assert shutil.which("python", path=env["PATH"]) is None and shutil.which("py", path=env["PATH"]) is None
    output = result(root, env, "START.bat", "-Check")
    assert "검증된 wheel" in output, output
    original = pointer.read_bytes()
    expect("PATH에 Python/py가 없고 프록시가 응답하지 않는 환경에서 번들로 초기 설치")
    for _ in range(2):
        assert "검증된 wheel" not in result(root, env, "START.bat", "-Check")
        assert pointer.read_bytes() == original
    expect("정상 재실행 2회 설치 경로 진입 0회")

    wheel = root / "vendor/wheels" / json.loads(lock.read_bytes())["wheels"][0]["filename"]
    wheel_bytes = wheel.read_bytes()
    wheel.write_bytes(b"corrupted wheel")
    output = result(root, env, "REPAIR.bat", "-Check", success=False)
    assert "wheel 무결성" in output and pointer.read_bytes() == original
    wheel.write_bytes(wheel_bytes)
    expect("변조 wheel 거부 및 기존 환경 선택 보존")

    main_module = root / "app/main.py"
    app_code = main_module.read_bytes()
    main_module.write_text("raise RuntimeError('synthetic health failure')")
    output = result(root, env, "REPAIR.bat", "-Check", success=False)
    assert "새 실행 환경 검사" in output and pointer.read_bytes() == original
    main_module.write_bytes(app_code)
    expect("wheel 설치 후 건강검사 실패 시 기존 환경 선택 보존")

    active = json.loads(original)["generation"]
    library = root / ".mi-deploy" / active / "site-packages/fastapi/__init__.py"
    library.write_text("raise RuntimeError('corrupted')")
    result(root, env, "START.bat", "-Check")
    assert pointer.read_bytes() != original
    expect("설치 라이브러리 손상 자동 복구")

    runtime = next((root / ".mi-deploy").glob("runtime-*/pythonw.exe"))
    runtime.write_bytes(b"corrupted runtime")
    selection = pointer.read_bytes()
    result(root, env, "START.bat", "-Check")
    assert pointer.read_bytes() != selection
    expect("손상된 런타임을 검증된 번들에서 복구")

    selection = pointer.read_bytes()
    original_requirements = req.read_bytes()
    manifest = json.loads(lock.read_bytes())
    fastapi_version = next(wheel["version"] for wheel in manifest["wheels"] if wheel["name"] == "fastapi")
    req.write_bytes(original_requirements.replace(b"fastapi>=0.110", f"fastapi=={fastapi_version}".encode()))
    output = result(root, env, "START.bat", "-Check", success=False)
    assert "잠금 목록" in output and pointer.read_bytes() == selection
    manifest["requirements_sha256"] = hashlib.sha256(req.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    lock.write_text(json.dumps(manifest), encoding="utf-8")
    result(root, env, "START.bat", "-Check")
    assert pointer.read_bytes() != selection
    expect("requirements 변경 시 일치하는 lock 전까지 중단하고 새 lock으로 환경 재검증")

    with socket.socket() as occupied:
        occupied.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        occupied.bind(("127.0.0.1", 0))
        occupied.listen()
        port = occupied.getsockname()[1]
        output = result(root, env, "START.bat", "-NoBrowser", "-Port", str(port), success=False)
        assert f"포트 {port}" in output
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            pass
    expect("타 프로그램 포트 충돌 거부 및 기존 소켓 유지")
    live(root, env)
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT value FROM synthetic_deployment_test").fetchone() == ("synthetic",)
    assert tuple(path.read_bytes() for path in assets) == before
    assert not (root / ".mi-deploy/update-attempt.json").exists()
    expect("DB 레코드, vault 본문·첨부 및 로컬 설정 보존")

    system_copy = temp / "시스템 Python 시험"
    with ZipFile(archive) as package:
        package.extractall(system_copy)
    system_manifest = json.loads((system_copy / lock.name).read_bytes())
    (system_copy / "vendor/offline-package.json").unlink()
    (system_copy / "vendor" / system_manifest["runtime"]["filename"]).unlink()
    system_env = {**env, "PATH": f"{Path(sys.executable).parent};{env['PATH']}"}
    result(system_copy, system_env, "START.bat", "-Check")
    moved = temp / "복사한 시스템 venv"
    shutil.copytree(system_copy, moved)
    assert "검증된 wheel" in result(moved, system_env, "START.bat", "-Check")
    result(moved, system_env, "REPAIR.bat", "-Check")
    expect("시스템 Python venv 없음·경로가 바뀐 복사본·명시적 복구")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="mi-offline-") as directory:
        smoke(args.archive.resolve(), Path(directory))


if __name__ == "__main__":
    main()
