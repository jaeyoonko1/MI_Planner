import json
import os
import shutil
import unicodedata
import sqlite3
from itertools import count
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db as database
from app import search
from app.cli import run
from app.main import create_app
from app.repositories import tasks
from app.vault import Vault


def test_todo_search_multiple_links_identity_and_mirror(tmp_path: Path) -> None:
    vault, db = tmp_path / "vault", tmp_path / "tasks.db"
    with TestClient(create_app(db, vault)) as client:
        task = client.post("/api/todos", json={"title": "synthetic", "note": "stored-mirror"}).json()
        tid = task["id"]
        primary = client.post(f"/api/todos/{tid}/page", json={}).json()["path"]
        (vault / primary / "index.md").write_text("live-primary", encoding="utf-8")
        extra = client.post("/api/pages", json={"title": "auxiliary", "type": "note"}).json()["path"]
        assert client.put("/api/pages", params={"path": extra}, json={"content": "first-body"}).is_success
        selection = client.get("/api/todos/page-candidates", params={"q": "auxiliary"}).json()["items"][0]
        assert client.post(f"/api/todos/{tid}/pages", json=[{
            "path": extra, "page_uid": selection["page_uid"],
        }]).status_code == 200

        def hits(q: str) -> list[int]:
            res = client.get("/api/todos", params={"q": q})
            assert res.status_code == 200
            return [t["id"] for t in res.json()["items"]]

        assert hits("live-primary") == hits("first-body") == [tid]
        assert hits("stored-mirror") == []
        assert hits("%") == hits("_") == []
        (vault / extra / "index.md").write_text("fresh-body", encoding="utf-8")
        assert hits("first-body") == []
        assert hits("fresh-body") == [tid]
        metadata = vault / extra / "_page.json"
        meta = json.loads(metadata.read_text(encoding="utf-8"))
        metadata.write_text(json.dumps({**meta, "page_uid": "replacement"}), encoding="utf-8")
        assert hits("fresh-body") == []
        with sqlite3.connect(db) as conn:
            assert conn.execute("SELECT note FROM tasks WHERE id=?", (tid,)).fetchone() == ("stored-mirror",)


@pytest.mark.parametrize("case", ["unique", "mixed_uid", "duplicate", "different_cache", "foreign_uid", "done", "conflict", "reused"])
def test_pending_legacy_cli_before_first_server(tmp_path: Path, case: str) -> None:
    legacy = tmp_path / "schema"
    legacy.mkdir()
    for migration in database.MIGRATIONS_DIR.glob("*.sql"):
        if migration.name < "015":
            shutil.copyfile(migration, legacy / migration.name)
    path = tmp_path / "test.db"
    conn = database.connect(path)
    database.migrate(conn, legacy)
    vault = Vault(tmp_path / "vault")
    cached = vault.create("", "other")["path"] if case == "different_cache" else None
    task = tasks.create(conn, {"title": "legacy", "note": "db-only", "page_path": cached})
    conn.close()
    marker = vault.create("", "legacy page", content="legacy-live-only")["path"]
    vault.set_meta(marker, task_id=task["id"])
    if case == "mixed_uid":
        foreign = vault.create("", "foreign", content="foreign-live-only")["path"]
        vault.set_meta(foreign, task_id=task["id"], task_uid="different")
    if case == "duplicate":
        vault.set_meta(vault.create("", "second")["path"], task_id=task["id"])
    if case == "foreign_uid":
        vault.set_meta(marker, task_uid="different")
    state = case if case in ("done", "conflict") else "pending"
    if case in ("done", "conflict", "reused"):
        database.init_db(path)
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE issue_page_legacy_backfill SET state=?", (state,))
            if case == "reused":
                conn.execute("UPDATE tasks SET issue_uid=?", ("a" * 32,))

    def snapshot() -> dict[Path, bytes]:
        return {f: f.read_bytes() for f in vault.root.rglob("*") if f.is_file()}

    files = snapshot()
    command = ["--db", str(path), "--vault", str(vault.root), "task", "list", "--q", "legacy-live-only"]
    expected = int(case in ("unique", "mixed_uid"))
    assert run(command)["total"] == expected
    if case == "mixed_uid":
        assert run([*command[:-1], "foreign-live-only"])["total"] == 0
    assert snapshot() == files
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT state FROM issue_page_legacy_backfill").fetchone() == (state,)
        assert conn.execute("SELECT note,page_path,default_page_uid FROM tasks").fetchone() == ("db-only", cached, None)
    with TestClient(create_app(path, vault.root)) as client:
        assert len(client.get("/api/todos", params={"q": "legacy-live-only"}).json()["items"]) == expected
        if case == "mixed_uid":
            assert client.get("/api/todos", params={"q": "foreign-live-only"}).json()["items"] == []


def test_unicode_body_matches_normalized_substring(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "db", tmp_path / "vault")) as client:
        decomposed = unicodedata.normalize("NFD", "측정É")
        task = client.post("/api/todos", json={"title": "sample", "note": "prefix " + decomposed + " suffix"}).json()
        for query in (decomposed, "측정é", "정É"):
            assert [t["id"] for t in client.get("/api/todos", params={"q": query}).json()["items"]] == [task["id"]]


def test_rewritten_body_with_preserved_mtime(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "db", vault)) as client:
        task = client.post("/api/todos", json={"title": "sample", "note": "FIRST"}).json()
        path = client.post(f"/api/todos/{task['id']}/page", json={}).json()["path"]
        body = vault / path / "index.md"
        body.write_bytes(b"FIRST")
        before = body.stat()

        def hits(term: str) -> list[int]:
            return [t["id"] for t in client.get("/api/todos", params={"q": term}).json()["items"]]

        assert hits("FIRST") == [task["id"]]
        body.write_bytes(b"LATER")
        os.utime(body, ns=(before.st_atime_ns, before.st_mtime_ns))
        assert body.stat().st_mtime_ns == before.st_mtime_ns
        assert hits("FIRST") == []
        assert hits("LATER") == [task["id"]]


@pytest.mark.parametrize("force_fallback", [False, True])
def test_search_body_bytes_on_cold_warm_and_edit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, force_fallback: bool,
) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "db", vault)) as client:
        ids, paths = [], []
        body_size = 64 * 1024
        for index in range(8):
            task = client.post("/api/todos", json={"title": f"sample-{index}"}).json()
            path = client.post(f"/api/todos/{task['id']}/page", json={}).json()["path"]
            body = vault / path / "index.md"
            body.write_bytes(b"FIRST".ljust(body_size))
            paths.append(body)
            ids.append(task["id"])

        if force_fallback:
            monkeypatch.setattr(search, "change_token", lambda fd: None)
        with paths[0].open("rb") as probe:
            can_skip = search.change_token(probe.fileno()) is not None
        reads = []
        opened = []
        original_open = Path.open

        class Meter:
            def __init__(self, stream):
                self.stream = stream

            def __enter__(self):
                return self

            def __exit__(self, *args):
                self.stream.close()

            def fileno(self):
                return self.stream.fileno()

            def read(self, *args):
                data = self.stream.read(*args)
                reads.append(len(data))
                return data

        def open_meter(path, *args, **kwargs):
            stream = original_open(path, *args, **kwargs)
            if path in paths and stream.mode == "rb":
                opened.append(stream)
                return Meter(stream)
            return stream

        monkeypatch.setattr(Path, "open", open_meter)

        def query(term):
            reads.clear()
            results = client.get("/api/todos", params={"q": term}).json()["items"]
            return {t["id"] for t in results}, (len(reads), sum(reads))

        cold, cold_io = query("FIRST")
        warm, warm_io = query("FIRST")
        before = paths[0].stat()
        paths[0].write_bytes(b"LATER".ljust(body_size))
        os.utime(paths[0], ns=(before.st_atime_ns, before.st_mtime_ns))
        changed, changed_io = query("LATER")
        print(f"body reads/bytes: cold={cold_io} warm={warm_io} edited={changed_io}")
        assert cold == warm == set(ids) and changed == {ids[0]}
        assert all(stream.closed for stream in opened)
        assert cold_io == (8, body_size * 8)
        assert warm_io == ((0, 0) if can_skip else cold_io)
        assert changed_io == ((1, body_size) if can_skip else cold_io)


def test_change_during_read_retries_before_caching(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "body"
    path.write_bytes(b"FIRST")
    calls = 0

    def version(fd: int) -> tuple[int]:
        nonlocal calls
        calls += 1
        if calls == 2:
            path.write_bytes(b"LATER")
        return (1 if calls == 1 else 2,)

    monkeypatch.setattr(search, "change_token", version)
    cache = search._PageTextCache()
    assert cache.read(path, "note", "synthetic") == "LATER"
    assert calls == 4
    assert cache.read(path, "note", "synthetic") == "LATER"
    assert calls == 5


def test_continuous_changes_report_retry_and_recover(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with TestClient(create_app(tmp_path / "db", tmp_path / "vault")) as client:
        task = client.post("/api/todos", json={"title": "sample", "note": "current body"}).json()
        client.post(f"/api/todos/{task['id']}/page", json={}).raise_for_status()
        changing = count()
        with monkeypatch.context() as patch:
            patch.setattr(search, "change_token", lambda fd: (next(changing),))
            response = client.get("/api/todos", params={"q": "current body"})
            assert response.status_code == 409
            assert "다시 검색" in response.json()["error"]
        assert [t["id"] for t in client.get("/api/todos", params={"q": "current body"}).json()["items"]] == [task["id"]]
