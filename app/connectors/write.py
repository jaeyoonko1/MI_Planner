"""Preview/commit contract exercised through explicitly injected synthetic adapters."""

from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from hashlib import sha256
import json
import logging
from pathlib import Path
from secrets import token_urlsafe
import sqlite3
from time import time
from typing import Literal, Protocol

log = logging.getLogger(__name__)
APPROVAL_SECONDS = 300


class WriteError(ValueError):
    """Closed failure without adapter details."""


@dataclass(frozen=True)
class Intent:
    effect: str
    target: str
    body: str
    expected_version: str


@dataclass(frozen=True)
class Approval:
    id: str
    expires_at: float
    intent: Intent


@dataclass(frozen=True)
class WriteOutcome:
    status: Literal["applied", "denied", "conflict"]
    version: str | None = None


@dataclass(frozen=True)
class Receipt:
    key: str
    status: str
    version: str | None


class WriteAdapter(Protocol):
    @property
    def identity(self) -> str: ...

    def authorized(self, actor: str, effect: str, target: str) -> bool: ...

    def current_version(self, target: str) -> str: ...

    def execute(self, actor: str, intent: Intent, key: str) -> WriteOutcome:
        """Recheck permission and atomically compare the expected version before applying."""
        ...


class WriteFlow:
    def __init__(self, ledger: Path, adapter: WriteAdapter, *, clock: Callable[[], float] = time) -> None:
        self.ledger = ledger
        self.adapter = adapter
        self.identity = adapter.identity
        self.clock = clock
        with closing(sqlite3.connect(self.ledger)) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS approvals (
                    id TEXT PRIMARY KEY, binding TEXT NOT NULL, expires REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS receipts (
                    key TEXT PRIMARY KEY, adapter TEXT NOT NULL, actor TEXT NOT NULL, effect TEXT NOT NULL,
                    target TEXT NOT NULL, status TEXT NOT NULL, version TEXT
                );
                CREATE UNIQUE INDEX IF NOT EXISTS unresolved_target
                    ON receipts(adapter, target) WHERE status = 'unknown';
            """)

    def _authorize(self, actor: str, effect: str, target: str) -> None:
        if not actor or not target or effect != "replace":
            raise WriteError("denied")
        try:
            if self.adapter.authorized(actor, effect, target):
                return
        except Exception:
            log.warning("Connector write authorization lookup unavailable")
        raise WriteError("denied")

    def _key(self, actor: str, intent: Intent) -> str:
        digest = sha256(intent.body.encode("utf-8")).hexdigest()
        binding = [self.identity, actor, intent.effect, intent.target, digest, intent.expected_version]
        return sha256(json.dumps(binding, separators=(",", ":")).encode("utf-8")).hexdigest()

    def preview(self, actor: str, intent: Intent) -> Approval:
        self._authorize(actor, intent.effect, intent.target)
        try:
            current_version = self.adapter.current_version(intent.target)
        except Exception:
            log.warning("Connector write version lookup unavailable")
            current_version = None
        if current_version is None or current_version != intent.expected_version:
            raise WriteError("conflict")
        approval = Approval(token_urlsafe(24), self.clock() + APPROVAL_SECONDS, intent)
        try:
            with closing(sqlite3.connect(self.ledger)) as db, db:
                db.execute("INSERT INTO approvals VALUES (?, ?, ?)", (approval.id, self._key(actor, intent), approval.expires_at))
        except sqlite3.Error:
            log.warning("Connector approval ledger unavailable during preview")
        else:
            return approval
        raise WriteError("approval mismatch")

    def commit(self, actor: str, intent: Intent, approval_id: str) -> Receipt:
        self._authorize(actor, intent.effect, intent.target)
        key = self._key(actor, intent)
        try:
            existing = self._reserve(actor, intent, approval_id, key)
        except sqlite3.Error:
            log.warning("Connector approval ledger unavailable before execution")
        else:
            return existing if existing is not None else self._execute(actor, intent, key)
        raise WriteError("approval mismatch")

    def _execute(self, actor: str, intent: Intent, key: str) -> Receipt:
        # Once reserved, every ambiguous result (including process death) leaves an unknown receipt.
        try:
            outcome = self.adapter.execute(actor, intent, key)
        except Exception:
            log.warning("Connector write result unavailable after reservation")
            return Receipt(key, "unknown", None)

        if not isinstance(outcome, WriteOutcome) or not (
            (outcome.status == "applied" and isinstance(outcome.version, str) and outcome.version)
            or (outcome.status in ("denied", "conflict") and outcome.version is None)
        ):
            log.warning("Connector write result invalid after reservation")
            return Receipt(key, "unknown", None)

        try:
            with closing(sqlite3.connect(self.ledger)) as db, db:
                db.execute("UPDATE receipts SET status = ?, version = ? WHERE key = ?", (outcome.status, outcome.version, key))
        except sqlite3.Error:
            log.warning("Connector receipt update failed after execution")
            return Receipt(key, "unknown", None)
        return Receipt(key, outcome.status, outcome.version)

    def _reserve(self, actor: str, intent: Intent, approval_id: str, key: str) -> Receipt | None:
        with closing(sqlite3.connect(self.ledger)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            approval = db.execute("SELECT binding, expires FROM approvals WHERE id = ?", (approval_id,)).fetchone()
            if approval is None or approval[0] != key:
                raise WriteError("approval mismatch")
            if approval[1] <= self.clock():
                raise WriteError("approval expired")
            existing = db.execute("SELECT key, status, version FROM receipts WHERE key = ?", (key,)).fetchone()
            if existing is not None:
                return Receipt(*existing)
            if db.execute(
                "SELECT 1 FROM receipts WHERE adapter = ? AND target = ? AND status = 'unknown'",
                (self.identity, intent.target),
            ).fetchone():
                raise WriteError("reconcile before retry")
            db.execute(
                "INSERT INTO receipts VALUES (?, ?, ?, ?, ?, 'unknown', NULL)",
                (key, self.identity, actor, intent.effect, intent.target),
            )
        return None

    def receipt(self, actor: str, key: str) -> Receipt:
        try:
            with closing(sqlite3.connect(self.ledger)) as db:
                entry = db.execute(
                    "SELECT effect, target, status, version FROM receipts WHERE key = ? AND adapter = ? AND actor = ?",
                    (key, self.identity, actor),
                ).fetchone()
        except sqlite3.Error:
            log.warning("Connector receipt ledger unavailable during lookup")
            entry = None
        if entry is None:
            raise WriteError("receipt missing")
        effect, target, status, version = entry
        self._authorize(actor, effect, target)
        return Receipt(key, status, version)
