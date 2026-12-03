from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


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
