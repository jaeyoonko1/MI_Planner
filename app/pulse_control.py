"""One local controller per listening Planner server."""
from __future__ import annotations

import logging
import os
import subprocess
import sys
from pathlib import Path
from threading import Lock, Thread
from time import monotonic, sleep
from uuid import uuid4

from app import journal

log = logging.getLogger(__name__)
WAIT = 8
UNSUPPORTED = "Windows 로컬 실행 배치에서 MI Planner를 시작해 주세요."
MESSAGES = {
    "permission": "Windows 또는 로컬 설정 폴더의 접근 권한을 확인해 주세요.",
    "runtime": "MI Pulse 실행 환경이 누락되었거나 손상됐어요. 오프라인 설치는 배포 파일을 복구하고, Git 설치는 WebView2 Runtime을 확인해 주세요.",
    "renderer_missing": "MI Pulse 실행 파일이 빠져 있어요. Git 설치는 최신 버전으로 업데이트하고, 오프라인 설치는 같은 버전의 배포 파일을 복구해 주세요.",
    "evergreen_missing": "설치된 Microsoft Edge WebView2 Runtime을 찾을 수 없어요. 승인된 Evergreen Runtime 설치 또는 MI Planner용 오프라인 Pulse 패키지를 요청해 주세요.",
    "busy": "같은 보관함의 다른 Pulse가 사용 중이에요. 해당 창을 확인해 주세요.",
    "start_failed": "MI Pulse가 시작되기 전에 종료됐어요. 다시 시도해 주세요.",
    "start_timeout": "제한 시간 안에 MI Pulse 창의 준비를 확인하지 못했어요. renderer.log와 열린 창을 확인한 뒤 다시 켜 주세요.",
    "draft_unwritable": "초안을 보관할 수 없어 MI Pulse가 열려 있어요. 로컬 폴더를 확인한 뒤 다시 꺼 주세요.",
    "flush_timeout": "메모 화면이 응답하지 않아 MI Pulse가 열려 있어요. 입력을 마친 뒤 다시 꺼 주세요.",
    "receipt_unconfirmed": "일지 저장을 확인하지 못해 MI Pulse가 열려 있어요. 저장을 확인하거나 Pulse 창에서 직접 종료해 주세요.",
    "stop_timeout": "MI Pulse의 정상 종료를 확인하지 못했어요. 창을 확인한 뒤 다시 시도해 주세요.",
    "reopened": "종료 중에 새 MI Pulse가 열렸어요. 현재 창을 확인해 주세요.",
    "dead": "MI Pulse가 종료됐어요. 다시 켤 수 있어요.",
    "source_changed": "서버의 DB 또는 보관함이 변경됐어요. MI Planner를 다시 시작해 주세요.",
    "control": "MI Pulse의 로컬 제어 상태를 읽거나 저장할 수 없어요.",
}
START_FAILURES = {
    2: "busy", 3: "runtime", 4: "permission", 5: "start_timeout",
    6: "renderer_missing", 7: "evergreen_missing",
}


class PulseControl:
    def __init__(self, db: Path, vault: Path) -> None:
        self.db, self.vault = db.resolve(), vault.resolve()
        self.lock = Lock()
        self.generation = uuid4().hex
        self.revision = 0
        self.port = None
        self.site = None
        self.scope = None
        self.server_handle = None
        self.process = None
        self.instance = None
        self.desired = False
        self.reason = None
        self.closed = False
        self._observation_failed = False
        self.previous_windows = 0
        self.previous_source_in_use = False
        self.confirm_install = False

    def start(self, port: int, site: Path | None = None, handoff_error: str | None = None) -> None:
        """The bootstrap supplies the bound port. Browsers cannot enable a controller."""
        if os.name != "nt":
            return
        with self.lock:
            if self.port is not None or self.closed:
                return
            self.port, self.site = port, site
            try:
                from app import pulse_rendezvous as ipc

                if ipc.windows.identity()[1] == 0:
                    return
                scope = ipc.Scope(self.db, self.vault, port)
                self.desired = ipc.read(scope.preference).get("enabled") is True
                self.server_handle = ipc.windows.hold(scope.event("server", self.generation))
                ipc.write(scope.path / "server.json", generation=self.generation)
                self.scope = scope
                self.reason = handoff_error
                if self.desired:
                    Thread(target=self._restore, name="pulse-autostart", daemon=True).start()
            except Exception as exc:
                # A local widget failure must leave Planner available, with a visible Pulse reason.
                self.scope = None
                self._observation_failed = True
                self._error(exc)
                if self.server_handle:
                    ipc.windows.close_handle(self.server_handle)
                    self.server_handle = None

    def _restore(self) -> None:
        with self.lock:
            if self.desired and not self.closed and self.revision == 0:
                try:
                    self._check_lineage()
                    if not self.confirm_install:
                        self._apply(True)
                except (OSError, ValueError) as exc:
                    self._error(exc)

    def _check_lineage(self) -> None:
        from app import pulse_rendezvous as ipc

        entries = self.scope.predecessors()
        active, legacy = self.scope.predecessor_activity(entries)
        confirmation = ipc.read(self.scope.lineage).get("confirm") is True
        if (active or legacy) and not confirmation:
            ipc.write(self.scope.lineage, predecessors=entries, confirm=True)
            confirmation = True
        self.previous_windows, self.previous_source_in_use, self.confirm_install = active, legacy, confirmation

    def _error(self, exc: Exception) -> None:
        log.warning("Pulse local control failed (%s, errno=%s)", type(exc).__name__, getattr(exc, "errno", None))
        self.reason = failure_reason(exc)

    def _observe(self) -> dict:
        from app import pulse_rendezvous as ipc

        record = ipc.read(self.scope.path / "widget.json")
        if record.get("generation") != self.generation:
            record = {}
        token = record.get("instance")
        instance = token if self.scope.live("widget", token) else None
        if self.instance != instance:
            if self.instance and not instance and self.desired:
                self.reason = "dead"
            elif self.instance and not instance and record.get("state") == "exited":
                self.reason = None
            elif instance:
                self.reason = None
            self.instance = instance
            self.revision += 1
        return record

    def _reconcile(self) -> None:
        if not self.scope or self.closed:
            return
        try:
            self._observe()
            self._check_lineage()
            if self._observation_failed or self.reason == "source_changed":
                self.reason = None
            self._observation_failed = False
            try:
                same_source = journal.source_identity(self.vault, self.db) == self.scope.source
            except FileNotFoundError:
                same_source = False
            if not same_source:
                self.reason = "source_changed"
        except (OSError, ValueError) as exc:
            if not self._observation_failed:
                self.revision += 1
            self._observation_failed = True
            self._error(exc)

    def _state(self) -> dict:
        supported = bool(self.scope and not self.closed and not self._observation_failed
                         and self.reason != "source_changed")
        return {"running": None if not self.scope or self._observation_failed else bool(self.instance),
                "enabled": self.desired, "available": supported,
                "previous_windows": self.previous_windows,
                "previous_source_in_use": self.previous_source_in_use,
                "confirm_install": self.confirm_install,
                "version": self._version(), "reason": self.reason,
                "message": MESSAGES.get(self.reason) or (None if supported else UNSUPPORTED)}

    def _version(self) -> str:
        return f"{self.generation}.{self.revision}"

    def status(self) -> dict:
        with self.lock:
            self._reconcile()
            return self._state()

    def set_enabled(self, enabled: bool, version: str) -> tuple[int, dict]:
        with self.lock:
            self._reconcile()
            state = self._state()
            if version != self._version():
                if (version.startswith(self.generation + ".") and state["running"] is enabled
                        and self.desired is enabled and not self.reason
                        and not (enabled and self.confirm_install)):
                    return 200, state
                return 409, state
            if not state["available"] or self._observation_failed:
                return 503, state
            from app import pulse_rendezvous as ipc

            try:
                if enabled != self.desired:
                    ipc.write(self.scope.preference, enabled=enabled)
                    self.desired = enabled
                self.revision += 1
                if enabled and (self.previous_windows or self.previous_source_in_use):
                    self.reason = "busy"
                else:
                    if enabled and self.confirm_install:
                        ipc.write(self.scope.lineage, predecessors=self.scope.predecessors(), confirm=False)
                        self.confirm_install = False
                    self._apply(enabled)
            except (OSError, ValueError) as exc:
                self._error(exc)
            return (503 if self.reason else 200), self._state()

    def _apply(self, enabled: bool) -> None:
        self.reason = None
        try:
            if enabled:
                self._launch()
            else:
                self._stop()
        except FileNotFoundError:
            self.reason = "runtime"
            log.warning("Pulse runtime is missing")
        except (OSError, ValueError) as exc:
            self._error(exc)

    def _launch(self) -> None:
        from app.pulse_rendezvous import ROOT

        python = Path(sys.executable).with_name("pythonw.exe")
        if self.instance:
            return
        deadline = monotonic() + WAIT
        if self.process is None or self.process.poll() is not None:
            while self.scope.occupied():
                self._observe()
                if self.instance:
                    return
                if monotonic() >= deadline:
                    self.reason = "busy"
                    return
                sleep(0.05)
            if not python.is_file():
                raise FileNotFoundError("Python GUI runtime")
            # Same isolated import layout as Windows bootstrap. No browser input reaches argv.
            entry = """
import runpy
import sys
root, site = sys.argv[1:3]
del sys.argv[1:3]
sys.path.insert(0, root)
if site:
    sys.path.insert(1, site)
try:
    runpy.run_module('app.pulse', run_name='__main__')
except ImportError:
    sys.exit(3)
"""
            self.process = subprocess.Popen(
                [str(python), "-I", "-B", "-X", "utf8", "-c", entry, str(ROOT), str(self.site or ""),
                 "--db", str(self.db), "--vault", str(self.vault), "--port", str(self.port),
                 "--managed-generation", self.generation],
                cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        while monotonic() < deadline:
            self._observe()
            if self.instance:
                return
            code = self.process.poll()
            if code is not None:
                self.reason = START_FAILURES.get(code, "start_failed")
                return
            sleep(0.05)
        self.reason = "start_timeout"

    def _stop(self) -> None:
        from app import pulse_rendezvous as ipc

        deadline = monotonic() + WAIT
        while not self.instance and (self.scope.occupied() or (self.process and self.process.poll() is None)):
            if monotonic() >= deadline:
                self.reason = "stop_timeout"
                return
            sleep(0.05)
            self._observe()
        if not self.instance:
            return
        instance, ticket = self.instance, uuid4().hex
        path = self.scope.path / "stop.json"
        ipc.write(path, generation=self.generation, instance=instance, ticket=ticket)
        acknowledged = False
        try:
            while monotonic() < deadline:
                record = self._observe()
                if self.instance and self.instance != instance:
                    self.reason = "reopened"
                    return
                if record.get("instance") == instance:
                    if record.get("state") in ipc.STOP_REFUSALS and record.get("ticket") == ticket:
                        self.reason = record["state"]
                        return
                    if not acknowledged and record.get("state") == "closing" and record.get("ticket") == ticket:
                        # The draft is durable; confirm normal host and child exit within a separate bound.
                        deadline = max(deadline, monotonic() + WAIT)
                        acknowledged = True
                    if (record.get("state") == "exited" and not self.scope.live("widget", instance)
                            and not self.scope.occupied()):
                        if record.get("managed") and self.process:
                            exit_code = self.process.poll()
                            if exit_code is None:
                                sleep(0.05)
                                continue
                            self.reason = "dead" if exit_code else None
                        return
                if not self.instance and record.get("state") != "exited":
                    self.reason = "dead"
                    return
                sleep(0.05)
            self.reason = "stop_timeout"
        finally:
            try:
                ipc.remove(path)
            except OSError:
                log.warning("Pulse stop request cleanup failed", exc_info=True)

    def close(self) -> None:
        with self.lock:
            self.closed = True
            if self.scope:
                from app import pulse_rendezvous as ipc

                try:
                    record = self._observe()
                    if self.instance and record.get("managed") is True:
                        self._stop()
                except (OSError, ValueError) as exc:
                    self._error(exc)
                finally:
                    ipc.windows.close_handle(self.server_handle)
                    self.server_handle = None


def failure_reason(exc: Exception) -> str:
    if isinstance(exc, PermissionError):
        return "permission"
    if isinstance(exc, ImportError):
        return "runtime"
    return "control"
