import json
import subprocess
import sys
from datetime import date
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from journal_api import day_revision

from app import journal_recovery, recovery
from app.main import create_app
from app.vault import VaultError

SOURCE = "2026-11-30"
TARGET = "2026-12-01"
SAVE = "/api/journal/2026-12/01"

CRASH_PUT = """
import json
import os
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from app import journal_recovery
from app.main import create_app
from app.vault import Vault

root = Path(sys.argv[1])
with TestClient(create_app(root / "test.db", root / "vault")) as client:
    if sys.argv[2] == "committed":
        journal_recovery.recover = lambda *args: os._exit(91)
    else:
        write_meta = Vault._write_meta

        def crash_before_metadata(self, path, meta):
            if path.name == "2026-12":
                os._exit(91)
            write_meta(self, path, meta)

        Vault._write_meta = crash_before_metadata
    client.put("/api/journal/2026-12/01", json=json.loads(sys.argv[3]))
"""


def snapshot(vault):
    return {path.relative_to(vault): (path.read_bytes(), path.stat().st_mtime_ns)
            for path in vault.rglob("*") if path.name in {"index.md", "_page.json"}}


@pytest.mark.parametrize("scenario", ["retry", "intervening_edit", "committed", "changed_file"])
def test_process_exit_recovers_months_and_rejects_duplicate_writes(tmp_path, scenario) -> None:
    database, vault = tmp_path / "test.db", tmp_path / "vault"
    with TestClient(create_app(database, vault)) as client:
        task = client.post("/api/todos", json={"title": "Crash fixture", "planned_date": SOURCE}).json()
        original = f"- [ ] Crash fixture → 할일 #{task['id']}"
        req = {"content": original + "\nDraft", "expected_revision": day_revision(client, TARGET)}
        source_revision = day_revision(client, SOURCE)
    before = snapshot(vault)

    worker = subprocess.run(
        [sys.executable, "-c", CRASH_PUT, str(tmp_path), scenario, json.dumps(req)],
        capture_output=True, text=True, encoding="utf-8", timeout=60, check=False,
    )
    assert worker.returncode == 91, worker.stderr
    assert (vault / journal_recovery.PENDING).is_file()
    after_crash = snapshot(vault)
    assert after_crash != before

    if scenario == "changed_file":
        body = vault / "일지" / "2026" / "2026-12" / "index.md"
        body.write_text(f"## {TARGET}\nOutside edit\n", encoding="utf-8")
        changed = snapshot(vault)
        with pytest.raises(VaultError, match="파일이 바뀌었어요"), TestClient(create_app(database, vault)):
            pytest.fail("startup should require recovery review")
        assert snapshot(vault) == changed and (vault / journal_recovery.PENDING).is_file()
        return

    with TestClient(create_app(database, vault)) as client:
        assert not (vault / journal_recovery.PENDING).exists()
        task_url = f"/api/todos/{task['id']}"
        if scenario == "committed":
            assert snapshot(vault) == after_crash
            assert client.get(task_url).json()["planned_date"] == TARGET
            assert client.get("/api/journal/2026-11").json()["days"] == {}
            revision = day_revision(client, TARGET)
            stale = client.put(SAVE, json=req)
            assert stale.status_code == 409 and stale.json()["latest"]["content"] == req["content"]
            assert stale.json()["latest"]["revision"] == revision
            assert snapshot(vault) == after_crash
            return

        assert {p: body for p, (body, _) in snapshot(vault).items()} == {
            p: body for p, (body, _) in before.items()
        }
        assert client.get(task_url).json()["planned_date"] == SOURCE
        assert day_revision(client, SOURCE) == source_revision
        assert day_revision(client, TARGET) == req["expected_revision"]
        if scenario == "intervening_edit":
            edit = client.put(SAVE, json={**req, "content": "Intervening edit"})
            assert edit.status_code == 200
            current = snapshot(vault)
            stale = client.put(SAVE, json=req)
            assert stale.status_code == 409 and stale.json()["latest"]["content"] == "Intervening edit"
            assert stale.json()["latest"]["revision"] == edit.json()["revisions"][TARGET]
            assert snapshot(vault) == current and client.get(task_url).json()["planned_date"] == SOURCE
        else:
            saved = client.put(SAVE, json=req)
            assert saved.status_code == 200 and saved.json()["content"] == req["content"]
            assert day_revision(client, TARGET) == saved.json()["revisions"][TARGET]
            assert client.get(task_url).json()["planned_date"] == TARGET
            assert client.get("/api/journal/2026-11").json()["days"] == {}
            current = snapshot(vault)
            assert client.put(SAVE, json=req).status_code == 409
            assert snapshot(vault) == current

def test_backup_waits_for_recovery_before_publishing_or_returning_archive(tmp_path):
    source = tmp_path / "source"
    database, vault = source / "test.db", source / "vault"
    backups = tmp_path / "backups"
    with TestClient(create_app(database, vault)) as client:
        task = client.post("/api/todos", json={"title": "Backup recovery fixture", "planned_date": SOURCE}).json()
        req = {
            "content": f"- [ ] Backup recovery fixture → 할일 #{task['id']}",
            "expected_revision": day_revision(client, TARGET),
        }

    original = recovery.daily(database, vault, backups, day=date(2026, 12, 1))
    saved_archive = original.read_bytes()
    worker = subprocess.run(
        [sys.executable, "-c", CRASH_PUT, str(source), "retry", json.dumps(req)],
        capture_output=True, text=True, encoding="utf-8", timeout=60, check=False,
    )
    assert worker.returncode == 91, worker.stderr
    marker = vault / journal_recovery.PENDING
    pending = marker.read_bytes()
    for backup in (
        lambda: recovery.daily(database, vault, backups, day=date(2026, 12, 1)),
        lambda: recovery.daily(database, vault, backups, day=date(2026, 12, 2)),
        lambda: recovery.before_update(database, vault, backups),
    ):
        with pytest.raises(recovery.RecoveryError, match="일지 복구가 필요"):
            backup()
    assert list(backups.iterdir()) == [original]
    assert original.read_bytes() == saved_archive and marker.read_bytes() == pending

    with TestClient(create_app(database, vault)):
        assert not marker.exists()
    archive = recovery.daily(database, vault, backups, day=date(2026, 12, 2))
    with ZipFile(archive) as contents:
        assert f"vault/{journal_recovery.PENDING}" not in contents.namelist()
    dest = recovery.restore(archive, tmp_path / "restored")
    with TestClient(create_app(dest / recovery.DATABASE, dest / "vault")) as restored:
        saved_task = restored.get(f"/api/todos/{task['id']}").json()
        assert saved_task["planned_date"] == SOURCE
        source_days = restored.get("/api/journal/2026-11").json()["days"]
        assert f"→ 할일 #{task['id']}" in source_days[SOURCE]
        assert restored.get("/api/journal/2026-12").json()["days"] == {}
