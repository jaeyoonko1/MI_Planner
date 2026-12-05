import os
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date
from hashlib import sha256
from pathlib import Path
from threading import Barrier, Event
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from journal_api import day_revision, put_day

from app import db, recovery
from app.main import create_app
from app.rcp_collect import blob_rel
from app.repositories import doi, recipes
from app.vault import Vault


@pytest.fixture
def store(tmp_path):
    root = tmp_path / "source"
    db_path = root / "data" / "mi_planner.db"
    db.init_db(db_path)
    vault = Vault(root / "vault")
    page = vault.create("", "테스트", content="before")["path"]
    attachment = vault.save_file(page, "image.png", b"\x89PNG\r\n\x1a\nsynthetic")
    return root, db_path, vault, page, Path(attachment).name


def test_batch_round_trip_with_open_wal(store, tmp_path):
    root, db_path, vault, page, attachment = store
    folder = tmp_path / "새 백업"
    destination = tmp_path / "새 복구"
    original_file = vault.file_path(page, attachment)
    os.utime(original_file, (1796500001, 1796500001))
    cli = ["-m", "app.recovery"]
    if os.name == "nt":
        cli = ["cmd.exe", "/d", "/c", ".\\recovery.bat"]
    else:
        cli.insert(0, sys.executable)

    def run(*args):
        return subprocess.run(
            [*cli, *map(str, args)], capture_output=True, timeout=30,
            cwd=Path(__file__).resolve().parents[1],
        )

    with closing(db.connect(db_path)) as conn:
        assert conn.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        conn.execute("INSERT INTO settings(key, value) VALUES ('synthetic', 'from WAL')")
        conn.commit()
        doi_id = doi.create(conn, {"title": "Synthetic DOI"})["id"]
        doi_image = doi.add_image(conn, root / "data/doi", doi_id, original_file.read_bytes())
        recipe_data = b"synthetic recipe"
        digest = sha256(recipe_data).hexdigest()
        cached = blob_rel(digest)
        blob = root / "data/recipes" / cached
        blob.parent.mkdir(parents=True)
        blob.write_bytes(recipe_data)
        source_id = recipes.create_source(conn, {"name": "Synthetic source", "ftp_profile": "synthetic"})["id"]
        recipe_id = recipes.upsert_recipe(conn, source_id, "Synthetic recipe")
        recipes.add_snapshot(conn, recipe_id, [recipes.FileIn("test.txt", digest, len(recipe_data), cached)])
        conn.commit()
        staging = root / "data/doi/.import"
        staging.mkdir()
        (staging / "draft.bin").write_bytes(b"temporary")
        assert db_path.with_suffix(".db-wal").stat().st_size > 0
        result = run("daily", "--root", root, "--backup-dir", folder)
        assert result.returncode == 0, result.stderr
        archives = list(folder.glob("*.zip"))
        assert len(archives) == 1
        archive = archives[0]
        with ZipFile(archive) as copied:
            assert "data/mi_planner.db-wal" not in copied.namelist()
            assert "vault/.content-write.lock" not in copied.namelist()
            assert "data/doi/.import/draft.bin" not in copied.namelist()
        result = run("restore", archive, destination)
        assert result.returncode == 0, result.stderr
        assert run("restore", archive, destination).returncode != 0
        assert run("daily", "--root", root, "--backup-dir", folder).returncode == 0
        assert list(folder.glob("*.zip")) == [archive]
        assert conn.execute("SELECT value FROM settings WHERE key='synthetic'").fetchone()[0] == "from WAL"

    restored = Vault(destination / "vault")
    assert restored.read(page)["content"] == vault.read(page)["content"] == "before"
    assert restored.file_path(page, attachment).read_bytes() == vault.file_path(page, attachment).read_bytes()
    assert restored.file_path(page, attachment).stat().st_mtime == original_file.stat().st_mtime
    assert (destination / "data/recipes" / cached).read_bytes() == recipe_data
    with closing(db.connect(destination / "data/mi_planner.db")) as conn:
        assert conn.execute("SELECT value FROM settings WHERE key='synthetic'").fetchone()[0] == "from WAL"
        doi_path, _ = doi.image_file(conn, destination / "data/doi", doi_image["id"])
        assert doi_path.read_bytes() == original_file.read_bytes()


def test_daily_waits_for_db_and_vault_write(store, tmp_path, monkeypatch):
    _, db_path, vault, page, _ = store
    entered = Event()
    original_lock = recovery.content_write_lock

    def observed_lock(root):
        entered.set()
        return original_lock(root)

    monkeypatch.setattr(recovery, "content_write_lock", observed_lock)
    destination = tmp_path / "restore"
    with ThreadPoolExecutor(max_workers=1) as pool:
        with vault.content_lock(), closing(sqlite3.connect(db_path)) as conn:
            vault.write(page, "after")
            task = pool.submit(recovery.daily, db_path, vault.root, tmp_path / "backups")
            assert entered.wait(5)
            assert not task.done()
            conn.execute("INSERT INTO settings(key, value) VALUES ('synthetic', 'after')")
            conn.commit()
        archive = task.result(timeout=15)

    recovery.restore(archive, destination)
    assert Vault(destination / "vault").read(page)["content"] == "after"
    with closing(sqlite3.connect(destination / "data/mi_planner.db")) as conn:
        assert conn.execute("SELECT value FROM settings WHERE key='synthetic'").fetchone() == ("after",)


def test_backup_waits_for_live_attachment_upload_and_restored_app_reads_it(store, tmp_path, monkeypatch):
    _, db_path, vault, page, _ = store
    attachment_written = Event()
    finish_upload = Event()
    backup_waiting = Event()
    store_file = Vault._store
    lock_vault = recovery.content_write_lock

    def paused_upload(folder, name, data):
        result = store_file(folder, name, data)
        attachment_written.set()
        assert finish_upload.wait(10)
        return result

    def observed_lock(root):
        backup_waiting.set()
        return lock_vault(root)

    monkeypatch.setattr(Vault, "_store", staticmethod(paused_upload))
    monkeypatch.setattr(recovery, "content_write_lock", observed_lock)
    image = b"\x89PNG\r\n\x1a\nnew synthetic image"
    with TestClient(create_app(db_path, vault.root)) as client, ThreadPoolExecutor(max_workers=2) as pool:
        uploaded = pool.submit(
            client.post, "/api/pages/files", params={"path": page, "name": "synthetic.png"}, content=image,
        )
        try:
            assert attachment_written.wait(5)
            backup = pool.submit(recovery.daily, db_path, vault.root, tmp_path / "backups")
            assert backup_waiting.wait(5)
            assert not backup.done()
            assert client.get("/api/health").status_code == 200
        finally:
            finish_upload.set()
        response = uploaded.result(timeout=10)
        assert response.status_code == 200
        destination = recovery.restore(backup.result(timeout=15), tmp_path / "restored")

    with TestClient(create_app(destination / "data/mi_planner.db", destination / "vault")) as restored:
        name = Path(response.json()["file"]).name
        downloaded = restored.get("/api/pages/file", params={"path": page, "name": name})
        assert downloaded.status_code == 200
        assert downloaded.content == image


def test_daily_cannot_capture_between_promotion_and_its_journal_link(store, tmp_path, monkeypatch):
    _, db_path, vault, _, _ = store
    writing = Event()
    release = Event()
    backup_entered = Event()
    snapshot_started = Event()
    write = Vault.write
    lock = recovery.content_write_lock
    snapshot = recovery._snapshot

    def pause_promotion(self, path, text, *args, **kwargs):
        if "→ 할일 #" in text:
            writing.set()
            assert release.wait(10)
        return write(self, path, text, *args, **kwargs)

    def observed_lock(root):
        backup_entered.set()
        return lock(root)

    def observed_snapshot(*args):
        snapshot_started.set()
        return snapshot(*args)

    monkeypatch.setattr(Vault, "write", pause_promotion)
    monkeypatch.setattr(recovery, "content_write_lock", observed_lock)
    monkeypatch.setattr(recovery, "_snapshot", observed_snapshot)
    with TestClient(create_app(db_path, vault.root)) as client, ThreadPoolExecutor(max_workers=2) as pool:
        assert put_day(client, "/api/journal/2026-12/5", json={"content": "- [ ] synthetic task"}).status_code == 200
        inputs = {"date": "2026-12-05", "line_index": 0, "expected_revision": day_revision(client, "2026-12-05")}
        promoted = pool.submit(client.post, "/api/todos/from-line", json=inputs)
        try:
            assert writing.wait(5)
            backup = pool.submit(recovery.daily, db_path, vault.root, tmp_path / "backups")
            assert backup_entered.wait(5)
            assert not snapshot_started.wait(0.5)
        finally:
            release.set()
        response = promoted.result(timeout=10)
        assert response.status_code == 201
        task_id = response.json()["task"]["id"]
        restored = recovery.restore(backup.result(timeout=15), tmp_path / "restored")

    with TestClient(create_app(restored / "data/mi_planner.db", restored / "vault")) as recovered:
        assert recovered.get(f"/api/todos/{task_id}").json()["title"] == "synthetic task"
        assert f"→ 할일 #{task_id}" in recovered.get("/api/journal/2026-12").json()["days"]["2026-12-05"]


def test_promotion_write_failure_preserves_line_and_can_retry_without_duplicate(store, monkeypatch):
    _, db_path, vault, _, _ = store
    write = Vault.write

    def fail_after_write(self, *args, **kwargs):
        write(self, *args, **kwargs)
        raise OSError("synthetic journal write failure")

    inputs = {"date": "2026-12-05", "line_index": 0}
    line = "- [x] synthetic completed task"
    with TestClient(create_app(db_path, vault.root), raise_server_exceptions=False) as client:
        assert put_day(client, "/api/journal/2026-12/5", json={"content": line}).status_code == 200
        inputs["expected_revision"] = day_revision(client, inputs["date"])
        with monkeypatch.context() as patch:
            patch.setattr(Vault, "write", fail_after_write)
            assert client.post("/api/todos/from-line", json=inputs).status_code == 500
        assert client.get("/api/journal/2026-12").json()["days"]["2026-12-05"] == line
        with closing(sqlite3.connect(db_path)) as conn:
            assert conn.execute("SELECT count(*) FROM tasks").fetchone() == (0,)
        assert client.post("/api/todos/from-line", json=inputs).status_code == 201
        with closing(sqlite3.connect(db_path)) as conn:
            assert conn.execute("SELECT count(*) FROM tasks").fetchone() == (1,)


@pytest.mark.skipif(os.name != "nt", reason="Windows msvcrt contention deadline")
def test_cross_process_long_lock_returns_retryable_upload_and_preserves_attachments(store):
    _, db_path, vault, page, existing_attachment = store
    script = (
        "import sys; from pathlib import Path; from app.vault_content import content_write_lock\n"
        "with content_write_lock(Path(sys.argv[1])):\n"
        "    print('held', flush=True); sys.stdin.read(1)\n"
    )
    image = b"\x89PNG\r\n\x1a\nretry image"
    with TestClient(create_app(db_path, vault.root), raise_server_exceptions=False) as client:
        with subprocess.Popen(
            [sys.executable, "-c", script, str(vault.root)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        ) as lock_process:
            with ThreadPoolExecutor(max_workers=1) as pool:
                try:
                    assert pool.submit(lock_process.stdout.readline).result(timeout=5).strip() == "held"
                    busy = client.post("/api/pages/files", params={"path": page, "name": "retry.png"}, content=image)
                    assert busy.status_code == 503
                    assert busy.headers["Retry-After"] == "2"
                    assert "다시" in busy.json()["error"]
                    assert [p.name for p in (vault.root / page / "files").iterdir()] == [existing_attachment]
                finally:
                    lock_process.stdin.close()
        retry = client.post("/api/pages/files", params={"path": page, "name": "retry.png"}, content=image)
        assert retry.status_code == 200
        assert vault.file_path(page, Path(retry.json()["file"]).name).read_bytes() == image


def test_interrupted_backup_is_ignored_and_same_day_retry_works(store, tmp_path, monkeypatch):
    _, db_path, vault, _, _ = store
    folder = tmp_path / "backups"
    folder.mkdir()
    abandoned = folder / ".mi-backup-crash"
    abandoned.mkdir()
    (abandoned / "backup.zip").write_bytes(b"incomplete")
    original_write = ZipFile.write

    def interrupted(self, file, name=None):
        if str(name).startswith("vault"):
            raise KeyboardInterrupt
        original_write(self, file, name)

    day = date(2026, 12, 5)
    with monkeypatch.context() as patch:
        patch.setattr(ZipFile, "write", interrupted)
        with pytest.raises(KeyboardInterrupt):
            recovery.daily(db_path, vault.root, folder, day=day)
    assert list(folder.iterdir()) == [abandoned]
    archive = recovery.daily(db_path, vault.root, folder, day=day)
    assert archive.is_file()
    assert abandoned.is_dir()


def test_two_same_day_backups_publish_a_single_archive(store, tmp_path, monkeypatch):
    _, db_path, vault, _, _ = store
    folder = tmp_path / "backups"
    barrier = Barrier(2)
    original_check = recovery._check_archive

    def await_other_copy(path, marker):
        if path.name == "backup.zip":
            barrier.wait(timeout=10)
        original_check(path, marker)

    monkeypatch.setattr(recovery, "_check_archive", await_other_copy)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(recovery.daily, db_path, vault.root, folder)
        second = pool.submit(recovery.daily, db_path, vault.root, folder)
        assert first.result(timeout=15) == second.result(timeout=15)
    assert list(folder.iterdir()) == [first.result()]


def test_interrupted_restore_leaves_source_and_destination_intact(store, tmp_path, monkeypatch):
    root, db_path, vault, page, attachment = store
    archive = recovery.daily(db_path, vault.root, tmp_path / "backups")
    original_zip = archive.read_bytes()
    destination = tmp_path / "restored"
    existing = tmp_path / "existing"
    existing.mkdir()
    (existing / "keep.txt").write_text("unchanged", encoding="utf-8")

    def interrupted(source, target):
        target.write(source.read(1))
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(recovery.shutil, "copyfileobj", interrupted)
        with pytest.raises(KeyboardInterrupt):
            recovery.restore(archive, destination)
    assert not destination.exists()
    assert list(tmp_path.glob(".mi-restore-*")) == []
    for protected in (existing, root / "vault" / "new"):
        with pytest.raises(recovery.RecoveryError):
            recovery.restore(archive, protected)
    assert (existing / "keep.txt").read_text(encoding="utf-8") == "unchanged"
    recovery.restore(archive, destination)
    assert (destination / "vault" / page / "files" / attachment).is_file()
    assert archive.read_bytes() == original_zip


@pytest.mark.parametrize("member", ["vault/../outside", "vault/con.txt", "vault/note.txt:stream"])
def test_unsafe_restore_does_not_publish(store, tmp_path, member):
    _, db_path, vault, _, _ = store
    archive = recovery.daily(db_path, vault.root, tmp_path / "backups")
    with ZipFile(archive, "a") as modified:
        modified.writestr(member, b"synthetic")
    dest = tmp_path / "restore"
    with pytest.raises(recovery.RecoveryError):
        recovery.restore(archive, dest)
    assert not dest.exists()
    assert not (tmp_path / "outside").exists()
