"""Conditional, idempotent capture into the existing journal write boundary."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from sqlite3 import Connection
from uuid import UUID

from app import db, journal, journal_recovery
from app.eval_wait import now_seoul
from app.vault import Vault, VaultError, content_revision

RECEIPT_PREFIX = "_journal_pulse_receipt:"
MAX_MEMO = 8_000
_LITERAL = str.maketrans({ch: "\\" + ch for ch in "\\*`~<>[]!#-.+_)|"})


def require_source(vault: Vault, db_path: Path, source: str) -> None:
    if journal.draft_source(vault, db_path) != source:
        raise VaultError("메모를 시작한 보관함과 연결된 보관함이 달라요.", 412)


def preview(vault: Vault, db_path: Path, source: str, day: date) -> dict:
    key = day.isoformat()
    with vault.content_lock():
        require_source(vault, db_path, source)
        snapshot = journal.saved_snapshot(vault, key[:7])
        return journal.day_state(snapshot, key)


def _get_receipt(conn: Connection, source: str, request_id: UUID) -> dict | None:
    row = conn.execute("SELECT value FROM settings WHERE key = ?",
                       (f"{RECEIPT_PREFIX}{source}:{request_id.hex}",)).fetchone()
    return json.loads(row["value"]) if row else None


def find_receipt(vault: Vault, db_path: Path, source: str, request_id: UUID) -> dict:
    with vault.content_lock():
        require_source(vault, db_path, source)
        conn = db.connect(db_path)
        try:
            return {"receipt": _get_receipt(conn, source, request_id)}
        finally:
            conn.close()


def append(vault: Vault, db_path: Path, source: str, request_id: UUID, captured_at: datetime,
           text: str, expected_revision: str | None) -> dict:
    if captured_at.utcoffset() != timedelta(hours=9) or not text.strip() or any(
        (ord(ch) < 32 and ch not in "\t\r\n") or 0xD800 <= ord(ch) <= 0xDFFF for ch in text
    ):
        raise VaultError("메모와 서울 기준 기록 시각을 확인해 주세요.")
    day = captured_at.date().isoformat()
    month = day[:7]
    stamp = captured_at.isoformat()
    fingerprint = content_revision(json.dumps([source, stamp, text]))
    with vault.content_lock():
        require_source(vault, db_path, source)
        conn = db.connect(db_path)
        try:
            receipt = _get_receipt(conn, source, request_id)
            if receipt:
                if receipt["fingerprint"] != fingerprint:
                    raise VaultError("이 메모의 저장 요청과 내용이 일치하지 않아요.", 422)
                return receipt
            if captured_at > now_seoul() + timedelta(minutes=5):
                raise VaultError("메모 기록 시각이 현재보다 앞서 있어요. 이 PC의 날짜와 시각을 확인해 주세요.")
            snapshot = journal.saved_snapshot(vault, month)
            if (snapshot["revisions"][day] if snapshot else None) != expected_revision:
                raise journal.DayConflict(409, day, snapshot)
            old = snapshot["days"].get(day, "") if snapshot else ""
            lines = text.strip().splitlines()
            memo = "\n".join([f"{captured_at:%H:%M} · {lines[0].translate(_LITERAL)}", *(
                f"│ {line.translate(_LITERAL)}" if line else "│" for line in lines[1:]
            )])
            combined = f"{old}\n\n{memo}" if old else memo
            if snapshot is None:
                journal.ensure_month(vault, month)
            with journal_recovery.day_save(vault, db_path, conn):
                data = journal.put_day(vault, month, captured_at.day, combined)
                receipt = {"request_id": str(request_id), "fingerprint": fingerprint, "captured_at": stamp,
                           "date": day, "revision": data["revisions"][day]}
                conn.execute("INSERT INTO settings(key, value) VALUES (?, ?)",
                             (f"{RECEIPT_PREFIX}{source}:{request_id.hex}", json.dumps(receipt)))
            return receipt
        finally:
            conn.close()
