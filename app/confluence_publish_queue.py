"""Durable publish intents. The queue only holds local intent and scheduling state."""
from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import datetime, time, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from time import time as epoch
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError

from app.vault import VaultError
from app.vault_content import content_write_lock, replace_content

log = logging.getLogger(__name__)
SEOUL = timezone(timedelta(hours=9), "Asia/Seoul")
JobStatus = Literal["waiting", "offline", "unconfirmed", "conflict", "blocked", "cancelled", "done", "reconciled"]


def due_at(schedule: str, daily_time: str, saved: float) -> float:
    if schedule == "idle_5m":
        return saved + 300
    if schedule == "daily":
        local = datetime.fromtimestamp(saved, SEOUL)
        cutoff = datetime.combine(local.date(), time.fromisoformat(daily_time), tzinfo=SEOUL)
        return (cutoff if local <= cutoff else cutoff + timedelta(days=1)).timestamp()
    return saved


class Job(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_uid: str
    path: str
    target: str
    revision: str
    schedule: str
    daily_time: str
    due: float
    issued_at: float = 0
    binding: str | None = None
    policy: str | None = None
    status: JobStatus = "waiting"
    attempts: int = 0


class PublishQueue:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.folder = root / ".confluence-publish-jobs"

    def _file(self, page_uid: str) -> Path:
        return self.folder / (sha256(page_uid.encode("utf-8")).hexdigest() + ".json")

    @staticmethod
    def _read(file: Path) -> Job | None:
        try:
            return Job.model_validate_json(file.read_bytes())
        except FileNotFoundError:
            return None
        except ValidationError:
            log.error("Invalid local Confluence publish job state")
            return None

    @staticmethod
    def _write(file: Path, job: Job) -> None:
        replace_content(file, job.model_dump_json().encode("utf-8"))

    def _ensure(self) -> None:
        self.folder.mkdir(exist_ok=True)
        if self.folder.resolve().parent != self.root.resolve():
            raise OSError("Publish queue points outside the vault")

    def job(self, page_uid: str) -> Job | None:
        if not self.folder.is_dir():
            return None
        self._ensure()
        return self._read(self._file(page_uid))

    def status(self, page_uid: str) -> dict | None:
        job = self.job(page_uid)
        return {"status": job.status, "due": job.due, "target": job.target} if job else None

    def enqueue(self, job: Job) -> None:
        self._ensure()
        file = self._file(job.page_uid)
        with content_write_lock(self.folder):
            current = self._read(file)
            if current is not None and current.issued_at > job.issued_at:
                return
            if current and current.status not in ("cancelled", "blocked") and all(
                getattr(current, field) == getattr(job, field)
                for field in ("target", "revision", "schedule", "daily_time", "binding", "policy")
            ):
                return
            self._write(file, job)

    def cancel(self, page_uid: str) -> None:
        if not self.folder.is_dir():
            return
        self._ensure()
        file = self._file(page_uid)
        with content_write_lock(self.folder):
            job = self._read(file)
            if job and job.status in ("waiting", "offline"):
                self._write(file, job.model_copy(update={"status": "cancelled"}))

    def acknowledge(self, page_uid: str, target: str, revision: str, binding: str) -> None:
        if not self.folder.is_dir():
            return
        self._ensure()
        file = self._file(page_uid)
        with content_write_lock(self.folder):
            job = self._read(file)
            if (job and (job.target, job.revision) == (target, revision)
                    and job.binding in (None, binding)):
                self._write(file, job.model_copy(update={"status": "done"}))

    def run_due(self, execute: Callable[[Job], str], now: float | None = None) -> None:
        if not self.folder.is_dir():
            return
        self._ensure()
        runner = self.folder / ".runner"
        runner.mkdir(exist_ok=True)
        now = epoch() if now is None else now
        # Serialize remote dispatch across local processes, independent of editor and queue writes.
        with content_write_lock(runner):
            for file in sorted(self.folder.glob("*.json")):
                try:
                    job = self._read(file)
                    if job and job.status in ("waiting", "offline") and job.due <= now:
                        self._run(file, job, execute, now)
                except OSError:
                    log.error("Cannot record Confluence publish queue progress")

    def _run(self, file: Path, job: Job, execute: Callable[[Job], str], now: float) -> None:
        update: dict = {"status": "done"}
        try:
            result = execute(job)
            if result in ("cancelled", "unconfirmed", "reconciled"):
                update["status"] = result
        except VaultError as exc:
            if exc.status in (502, 503):
                update = {"status": "offline", "attempts": job.attempts + 1,
                          "due": now + min(300, 15 * (2 ** min(job.attempts, 5)))}
            else:
                update["status"] = {409: "conflict", 404: "cancelled"}.get(exc.status, "blocked")
        except ValueError:
            log.error("Invalid local Confluence publish source data")
            update["status"] = "blocked"
        with content_write_lock(self.folder):
            if self._read(file) == job:
                self._write(file, job.model_copy(update=update))
