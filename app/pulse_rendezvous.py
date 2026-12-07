"""Scope and cooperative UI shutdown protocol for Windows Pulse."""
from __future__ import annotations

import errno
import json
import os
import re
from hashlib import sha256
from logging import getLogger
from pathlib import Path
from time import monotonic, sleep
from uuid import uuid4

from app import journal, pulse_control_windows as windows
from app.vault_content import replace_content

ROOT = Path(__file__).resolve().parent.parent
log = getLogger(__name__)
DIGEST = re.compile("[0-9a-f]{64}")
STOP_REFUSALS = frozenset({"draft_unwritable", "flush_timeout", "receipt_unconfirmed"})


def _retry_permission(operation, *args, **kwargs):
    for delay in (0.005, 0.01, 0.02, 0.04, 0.08):
        try:
            return operation(*args, **kwargs)
        except PermissionError:
            sleep(delay)
    return operation(*args, **kwargs)


def _access(path: Path):
    # Windows replacement can fail while another process holds the old file open.
    key = sha256(os.path.normcase(str(path.absolute())).encode()).hexdigest()
    return windows.file_access(fr"Local\MIPlanner.Pulse.File.{key}")


def read(path: Path) -> dict:
    try:
        with _access(path):
            raw = _retry_permission(path.read_bytes)
    except FileNotFoundError:
        return {}
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("Invalid Pulse control record")
    return data


def write(path: Path, **data) -> None:
    with _access(path):
        _retry_permission(path.parent.mkdir, parents=True, exist_ok=True)
        _retry_permission(replace_content, path, json.dumps(data).encode("utf-8"))


def remove(path: Path) -> None:
    with _access(path):
        _retry_permission(path.unlink, missing_ok=True)


def take_memo(scope: Scope) -> dict:
    path = scope.path / "show-memo.json"
    with _access(path):
        try:
            data = json.loads(_retry_permission(path.read_bytes))
        except FileNotFoundError:
            return {}
        finally:
            _retry_permission(path.unlink, missing_ok=True)
    return data if isinstance(data, dict) else {}


class Scope:
    def __init__(self, db: Path, vault: Path, port: int, *, root: Path | None = None) -> None:
        sid, session = windows.identity()
        self.source = journal.source_identity(vault, db)
        root = ROOT if root is None else root.resolve(strict=True)
        install = (os.path.normcase(str(root)), root.stat().st_ino)
        key = sha256(json.dumps([install, self.source, port, sid]).encode()).hexdigest()
        self.drafts = Path(os.environ["LOCALAPPDATA"]) / "MI Planner" / "Pulse"
        profile = self.drafts / "control" / key
        self.preference = profile / "preference.json"
        self.lineage = profile / "lineage.json"
        self.key, self.session = key, session
        self.path = profile / str(session)
        self.prefix = fr"Local\MIPlanner.Pulse.{key}.{session}."

    def event(self, role: str, token: str) -> str:
        return self.prefix + role + "." + token

    def live(self, role: str, token: object) -> bool:
        return isinstance(token, str) and bool(re.fullmatch("[0-9a-f]{32}", token)) and windows.alive(
            self.event(role, token))

    def server(self) -> str | None:
        generation = read(self.path / "server.json").get("generation")
        return generation if self.live("server", generation) else None

    def occupied(self) -> bool:
        return windows.alive(self.event("owner", "slot"))

    def predecessors(self) -> dict[str, str]:
        entries = read(self.lineage).get("predecessors", {})
        if not isinstance(entries, dict):
            raise ValueError("Invalid Pulse installation lineage")
        return {key: source for key, source in entries.items()
                if DIGEST.fullmatch(key) and isinstance(source, str) and DIGEST.fullmatch(source)
                and key != self.key}

    def predecessor_activity(self, entries: dict[str, str]) -> tuple[int, bool]:
        active = {source for key, source in entries.items()
                  if windows.alive(fr"Local\MIPlanner.Pulse.{key}.{self.session}.owner.slot")}
        # Older renderers hold only the source draft lock and cannot be controlled.
        legacy = any(self._draft_locked(source) for source in set(entries.values()) - active - {self.source})
        return len(active), legacy

    def _draft_locked(self, source: str) -> bool:
        import msvcrt

        try:
            with (self.drafts / source / "memo.lock").open("r+b") as lock:
                try:
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                except OSError as error:
                    if getattr(error, "winerror", None) == 33 or error.errno == errno.EACCES:
                        return True
                    raise
        except FileNotFoundError:
            pass
        return False

    def request_memo(self, caller: dict | None, *, wait: float = 0) -> bool:
        deadline = monotonic() + wait
        while True:
            if self._request_ready_memo(caller):
                return True
            if monotonic() >= deadline:
                return False
            sleep(0.05)

    def _request_ready_memo(self, caller: dict | None) -> bool:
        record = read(self.path / "widget.json")
        instance, generation = record.get("instance"), self.server()
        if record.get("generation") != generation or not self.live("widget", instance):
            return False
        stop = read(self.path / "stop.json")
        if stop.get("instance") == instance and stop.get("generation") == generation:
            return False
        write(self.path / "show-memo.json", instance=instance, generation=generation,
              at=monotonic(), caller=caller)
        return True


class WidgetLink:
    """Register only once the UI is ready. Run poll on the UI thread."""

    def __init__(self, scope: Scope, expected: str | None) -> None:
        self.scope, self.expected = scope, expected
        self.generation = scope.server()
        if expected is not None and self.generation != expected:
            raise RuntimeError("Pulse server generation changed")
        self.instance = uuid4().hex
        self.handle = None
        self.reported_generation = None
        self.registered = False
        self.request = None
        self.closing = False
        self.generation_lost = False
        self.abandoned = False
        self.refused = None
        self.sync_failed = False
        self.slot = windows.hold(scope.event("owner", "slot"))

    def poll(self, close) -> bool:
        try:
            server = self.scope.server()
            if self.generation != server:
                if self.expected is not None:
                    if self.abandoned:
                        return False
                    self.generation_lost = True
                    result = close()
                    if result is not None and result is not True:
                        self.generation_lost = False
                        self.abandoned = True
                    return result is True
                self.generation = server
                self.request = None
                self.closing = False
                self.refused = None
            if not self.handle:
                self.handle = windows.hold(self.scope.event("widget", self.instance))
            if not self.registered or self.reported_generation != server:
                self.report("running")
                self.reported_generation = server
                self.registered = True
            if server is None:
                return False
            if self.refused:
                self.report(self.refused)
                self.refused = None
            request = read(self.scope.path / "stop.json")
            ticket = request.get("ticket")
            if (request.get("generation") == self.generation and request.get("instance") == self.instance
                    and isinstance(ticket, str) and (ticket != self.request or self.closing)):
                self.request, self.closing = ticket, True
                result = close()
                if result is None:
                    return False
                self.closing = False
                if result is True:
                    self.report("closing")
                    return True
                self.refused = result if result in STOP_REFUSALS else "draft_unwritable"
                self.report(self.refused)
                self.refused = None
            else:
                self.closing = False
            self.sync_failed = False
        except (OSError, ValueError) as error:
            if not self.sync_failed:
                log.warning("Pulse control synchronization failed (%s, errno=%s)",
                            type(error).__name__, getattr(error, "errno", None))
            self.sync_failed = True
        return False

    def report(self, state: str) -> None:
        write(self.scope.path / "widget.json", generation=self.generation, instance=self.instance,
              state=state, ticket=self.request, managed=self.expected is not None)

    def finish(self, state: str) -> None:
        try:
            if self.registered and self.reported_generation == self.generation:
                self.report(state)
        except (OSError, ValueError) as error:
            log.warning("Pulse exit record could not be written (%s, errno=%s)",
                        type(error).__name__, getattr(error, "errno", None))
        finally:
            if self.handle:
                windows.close_handle(self.handle)
                self.handle = None
            windows.close_handle(self.slot)
