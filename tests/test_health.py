import mimetypes
from pathlib import Path

from fastapi.responses import FileResponse
from fastapi.testclient import TestClient

from app.main import WEB_DIR, create_app


def test_health(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as client:
        res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"
    assert (tmp_path / "t.db").exists()


def test_health_returns_build_id(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as client:
        build = client.get("/api/health").json()["build"]
    assert isinstance(build, str) and build


def test_static_javascript_ignores_host_mime_mapping(tmp_path: Path, monkeypatch) -> None:
    mimetypes.guess_type("main.js")  # Initialize platform MIME mappings before overriding one.
    monkeypatch.setitem(mimetypes.types_map, ".js", "text/plain")

    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as client:
        for path in ("/js/main.js", "/js/pulse-bridge.js"):
            old_path = WEB_DIR / path.lstrip("/")
            old_headers = FileResponse(old_path, stat_result=old_path.stat()).headers
            assert old_headers["content-type"] == "text/plain; charset=utf-8"
            modified_since = {"If-Modified-Since": old_headers["last-modified"]}
            script = client.get(path, headers={**modified_since, "If-None-Match": old_headers["etag"]})
            assert script.status_code == 200
            assert script.headers["content-type"] == "text/javascript; charset=utf-8"
            assert script.headers["cache-control"] == "no-cache"
            assert client.head(path).headers["content-type"] == script.headers["content-type"]
            assert client.get(path, headers=modified_since).status_code == 200
            cached = client.get(path, headers={"If-None-Match": script.headers["etag"]})
            assert cached.status_code == 304
        assert client.get("/js/missing-module.js").status_code == 404


def test_build_id_format_and_dirty_flag(tmp_path: Path) -> None:
    import subprocess

    from app.build_info import read_build_id

    def git(*a: str) -> None:
        subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)

    git("init")
    (tmp_path / "a.txt").write_text("x", encoding="utf-8")
    git("add", "a.txt")
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "m")
    clean = read_build_id(tmp_path)
    assert " · " in clean and not clean.endswith("+수정")
    (tmp_path / "a.txt").write_text("y", encoding="utf-8")
    assert read_build_id(tmp_path) == clean + " +수정"


def test_build_id_falls_back_to_dev(tmp_path: Path, monkeypatch) -> None:
    from app import build_info

    assert build_info.read_build_id(tmp_path / "missing") == "dev"  # cwd does not exist
    monkeypatch.setattr(build_info.subprocess, "run", lambda *a, **k: (_ for _ in ()).throw(FileNotFoundError()))
    assert build_info.read_build_id(tmp_path) == "dev"  # git not installed
