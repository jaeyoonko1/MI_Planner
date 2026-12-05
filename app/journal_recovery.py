"""Recover an interrupted journal day PUT across SQLite and monthly files."""
from __future__ import annotations

import json
import sqlite3
from base64 import b64decode, b64encode
from collections.abc import Iterator
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from app import db
from app.journal import draft_source
from app.journal_paths import is_month_path, journal_parts
from app.vault import META, Vault, VaultError
from app.vault_content import JOURNAL_DAY_PENDING, replace_content

PENDING = JOURNAL_DAY_PENDING
COMMIT_PREFIX = "_journal_day_commit:"


def _recovery_path(vault: Vault, name: str) -> Path:
    rel = Path(name)
    path = vault.root / rel
    if (rel.is_absolute() or not is_month_path(journal_parts(rel.parent))
            or rel.name not in {META, "index.md"} or path.resolve() != vault.root.resolve() / rel):
        raise VaultError("일지 복구 기록의 경로가 올바르지 않아요.", 503)
    return path


def recover(vault: Vault, db_path: Path) -> None:
    """Caller holds the vault lock. Restore only bytes attributable to the interrupted PUT."""
    marker = vault.root / PENDING
    try:
        record = json.loads(marker.read_bytes())
        source, tx_id, files = record["source"], record["id"], record["files"]
        if not isinstance(source, str) or not isinstance(tx_id, str) or not isinstance(files, dict):
            raise ValueError("invalid journal recovery record")
    except FileNotFoundError:
        return
    except (TypeError, KeyError, ValueError) as error:
        raise VaultError("일지 복구 기록을 읽을 수 없어요.", 503) from error

    scope = draft_source(vault, db_path)
    if source != scope:
        raise VaultError("일지 복구에 저장 당시의 데이터베이스와 vault가 필요해요.", 503)
    conn = db.connect(db_path)
    try:
        witness = conn.execute("SELECT value FROM settings WHERE key = ?", (COMMIT_PREFIX + scope,)).fetchone()
    finally:
        conn.close()

    if witness is None or witness["value"] != tx_id:
        restores = []
        for name, entry in files.items():
            path = _recovery_path(vault, name)
            try:
                encoded, after = entry["before"], entry["after"]
                before = None if encoded is None else b64decode(encoded, validate=True)
                if not isinstance(after, list):
                    raise ValueError("invalid file digests")
            except (TypeError, KeyError, ValueError) as error:
                raise VaultError("일지 복구 기록의 파일 정보를 읽을 수 없어요.", 503) from error
            current = path.read_bytes() if path.exists() else None
            if current == before:
                continue
            if current is None or sha256(current).hexdigest() not in after:
                raise VaultError("중단된 일지 저장 이후 파일이 바뀌었어요. 원본과 복구 기록을 보관해 확인해 주세요.", 503)
            restores.append((path, before))
        for path, before in restores:
            if before is None:
                path.unlink()
            else:
                replace_content(path, before)
    marker.unlink()


@contextmanager
def day_save(vault: Vault, db_path: Path, conn: sqlite3.Connection) -> Iterator[None]:
    """Publish each undo entry before its file write, then commit a witness with the task rows."""
    scope = draft_source(vault, db_path)
    record = {"id": uuid4().hex, "source": scope, "files": {}}
    marker = vault.root / PENDING

    def remember(path: Path, before: bytes | None, after: bytes) -> None:
        name = path.relative_to(vault.root).as_posix()
        _recovery_path(vault, name)
        files = record["files"]
        if name not in files:
            files[name] = {"before": None if before is None else b64encode(before).decode("ascii"), "after": []}
        files[name]["after"].append(sha256(after).hexdigest())
        replace_content(marker, json.dumps(record, separators=(",", ":")).encode("utf-8"))

    try:
        with vault.record_journal_files(remember), conn:
            conn.execute("BEGIN IMMEDIATE")
            yield
            if record["files"]:
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (COMMIT_PREFIX + scope, record["id"]),
                )
    finally:
        recover(vault, db_path)
