import hashlib
import json
import os
from pathlib import Path
from threading import Thread
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.pulse_control import PulseControl


LOCAL = {
    "origin": "http://127.0.0.1:8765",
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "cors",
    "x-mi-pulse-bridge": "1",
}
URL = "/api/pulse/control"


def test_git_install_prefers_packaged_renderer_only_for_fixed_runtime(tmp_path):
    from app.pulse import default_renderer_dir

    tracked = tmp_path / "native/pulse"
    packaged = tmp_path / "vendor/pulse"
    assert default_renderer_dir(tmp_path) == tracked
    packaged.mkdir(parents=True)
    (packaged / "PulseWindow.exe").touch()
    assert default_renderer_dir(tmp_path) == tracked
    runtime = packaged / "runtime"
    runtime.mkdir()
    assert default_renderer_dir(tmp_path) == packaged
    runtime.rmdir()
    (packaged.parent / "offline-package.json").touch()
    assert default_renderer_dir(tmp_path) == packaged


def test_git_renderer_matches_locked_source_and_payload():
    root = Path(__file__).resolve().parents[1]
    manifest = json.loads((root / "pulse-webview.lock.json").read_bytes())["git_renderer"]
    host_source = (root / "scripts/PulseWindow.cs").read_bytes().replace(b"\r\n", b"\n")
    assert hashlib.sha256(host_source).hexdigest() == manifest["host_source_sha256"]
    renderer = root / "native/pulse"
    assert {item.name: hashlib.sha256(item.read_bytes()).hexdigest() for item in renderer.iterdir()} == manifest["files"]


@pytest.mark.skipif(os.name != "nt", reason="requires Windows Pulse scope")
@pytest.mark.parametrize(("exit_code", "reason", "action"), [
    (6, "renderer_missing", "Git 설치는 최신 버전으로 업데이트"),
    (7, "evergreen_missing", "승인된 Evergreen Runtime 설치"),
])
def test_failed_renderer_start_reports_recovery_and_stays_off(tmp_path, monkeypatch, exit_code, reason, action):
    from app import pulse_control

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    failed = type("FailedProcess", (), {"poll": lambda self: exit_code})
    monkeypatch.setattr(pulse_control.subprocess, "Popen", lambda *args, **kwargs: failed())
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    app.state.pulse_start = (8765, None)
    with TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 56789)) as client:
        status = client.post(URL + "/status", headers=LOCAL).json()
        response = client.put(URL, headers=LOCAL, json={"enabled": True, "version": status["version"]})
        assert response.status_code == 503
        failure = response.json()
        assert failure["running"] is False and failure["reason"] == reason
        assert action in failure["message"] == failure["error"]
        assert client.post(URL + "/status", headers=LOCAL).json()["reason"] == reason


def test_pulse_control_requires_direct_browser_request_and_closed_body(tmp_path):
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    options = {"base_url": "http://127.0.0.1:8765"}
    with TestClient(app, client=("127.0.0.1", 56789), **options) as client:
        status = client.post(URL + "/status", headers=LOCAL)
        assert status.status_code == 200
        assert status.json()["running"] is None
        assert status.json()["available"] is False
        for headers in (
            {},
            {**LOCAL, "origin": "http://127.0.0.1:9876"},
            {**LOCAL, "host": "localhost:8765"},
            {**LOCAL, "sec-fetch-site": "cross-site"},
            {**LOCAL, "forwarded": "for=127.0.0.1"},
        ):
            assert client.post(URL + "/status", headers=headers).status_code == 403
            assert client.put(URL, headers=headers, json={}).status_code == 403
        invalid = {"enabled": True, "version": status.json()["version"], "pid": 1}
        assert client.put(URL, headers=LOCAL, json=invalid).status_code == 422
        assert client.put(URL, headers={**LOCAL, "content-type": "text/plain"}, json=invalid).status_code == 415
    with TestClient(app, client=("192.0.2.2", 56789), **options) as client:
        assert client.post(URL + "/status", headers=LOCAL).status_code == 403


@pytest.mark.skipif(os.name != "nt", reason="requires Windows Pulse scope")
def test_memo_activation_only_targets_ready_instance_and_current_generation(tmp_path, monkeypatch):
    from app.pulse_rendezvous import Scope, WidgetLink, take_memo

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    database = tmp_path / "test.db"
    database.touch()
    vault = tmp_path / "vault"
    vault.mkdir()
    scope = Scope(database, vault, 43601)
    widget = WidgetLink(scope, None)
    controller = PulseControl(database, vault)
    try:
        assert not scope.request_memo(None)
        queued = []
        requester = Thread(target=lambda: queued.append(scope.request_memo(None, wait=2)))
        requester.start()
        widget.poll(lambda: False)
        requester.join(timeout=3)
        assert queued == [True]
        assert not take_memo(Scope(database, vault, 43602))
        offline = take_memo(scope)
        assert offline["instance"] == widget.instance and offline["generation"] is None
        controller.start(43601)
        assert not scope.request_memo(None)
        widget.poll(lambda: False)
        assert scope.request_memo(None)
        assert take_memo(scope)["generation"] == controller.generation
    finally:
        widget.finish("exited")
        controller.close()


@pytest.mark.skipif(os.name != "nt", reason="requires Windows Pulse renderer module")
def test_webview_stop_retries_final_input_and_pending_receipt(tmp_path):
    from app.eval_wait import now_seoul
    from app.pulse_client import DraftStore, mark_pending
    from app.pulse_overlay import Overlay, OverlayMemo

    overlay = Overlay.__new__(Overlay)
    overlay.store = DraftStore(tmp_path, "synthetic")
    overlay.root = overlay.client = None
    overlay.render = lambda: None
    overlay.memo_visible = True
    overlay.memo = OverlayMemo(overlay, overlay.store.load(now_seoul()))
    overlay.close_sent = False
    overlay.flush_ticket = None
    messages = []
    overlay.send = lambda kind, **data: messages.append((kind, data))
    assert overlay.flush_for_close() is None
    stale = overlay.flush_ticket
    overlay.flush_deadline = monotonic() - 1
    assert overlay.flush_for_close() == "flush_timeout"
    assert messages[-1] == ("resumeDraft", {"ticket": stale})
    assert not overlay.close_sent
    assert overlay.flush_for_close() is None
    overlay.handle({"type": "draftFlushed", "ticket": stale, "text": "stale"})
    assert overlay.flush_text is None
    overlay.handle({"type": "draftFlushed", "ticket": overlay.flush_ticket, "text": "final WebView input"})
    assert overlay.flush_for_close() is True
    assert overlay.store.load(now_seoul()).text == "final WebView input"

    overlay.close_sent = False
    overlay.flush_ticket = None
    overlay.memo.draft = mark_pending(overlay.store, overlay.memo.draft, True)
    overlay.memo.busy = True
    assert overlay.flush_for_close() is None
    overlay.flush_text = overlay.memo.draft.text
    assert overlay.flush_for_close() is None
    overlay.memo.busy = False
    overlay.flush_receipt = False
    assert overlay.flush_for_close() == "receipt_unconfirmed"
    assert overlay.store.load(now_seoul()).pending
    assert overlay.flush_for_close() is None
    overlay.flush_text = overlay.memo.draft.text
    overlay.flush_receipt = True
    assert overlay.flush_for_close() is True
    assert not overlay.store.path.exists()


@pytest.mark.parametrize("intent", ["close", "cancel"])
def test_explicit_webview_exit_preserves_pending_without_receipt(tmp_path, monkeypatch, intent):
    from app.eval_wait import now_seoul
    from app.pulse_client import DraftStore, mark_pending
    from app.pulse_overlay import Overlay, OverlayMemo

    overlay = Overlay.__new__(Overlay)
    overlay.store = DraftStore(tmp_path, "synthetic")
    overlay.close_sent = False
    overlay.flush_ticket = None
    overlay.root = overlay.client = None
    overlay.memo_visible = True
    overlay.memo_only = False
    overlay.memo = OverlayMemo(overlay, overlay.store.load(now_seoul()))
    overlay.memo.text = "pending"
    overlay.render = lambda: None
    overlay.send = lambda *args, **kwargs: None
    overlay.leave_memo = lambda: setattr(overlay, "memo_visible", False)
    assert overlay.memo._persist_edit()
    draft = overlay.memo.draft = mark_pending(overlay.store, overlay.memo.draft, True)

    assert overlay.flush_for_close(intent) is None
    overlay.flush_text = draft.text
    overlay.memo.busy = True
    assert overlay.flush_for_close(intent) is None
    overlay.memo.busy = False
    with monkeypatch.context() as denied:
        def deny(_):
            raise PermissionError

        denied.setattr(overlay.store, "save", deny)
        assert overlay.flush_for_close(intent) == "draft_unwritable"
    assert overlay.memo_visible and not overlay.close_sent
    assert overlay.store.load(now_seoul()) == draft

    assert overlay.flush_for_close(intent) is None
    overlay.flush_text = draft.text
    assert overlay.flush_for_close(intent) is True
    assert overlay.close_sent == (intent == "close")
    assert overlay.memo_visible == (intent == "close")
    assert overlay.store.load(now_seoul()) == draft


def test_webview_ready_timeout_reports_startup_stage():
    from io import StringIO

    from app.pulse_overlay import Overlay

    overlay = Overlay.__new__(Overlay)
    overlay.ready = overlay.exiting = False
    overlay.loaded = True
    overlay.log = StringIO()
    stopped = []
    overlay.root = type("Loop", (), {"quit": lambda _: stopped.append(True)})()
    overlay.check_startup()
    assert stopped == [True]
    assert overlay.exit_code == 5
    assert "첫 화면 응답" in overlay.log.getvalue()

@pytest.mark.skipif(os.name != "nt", reason="requires Windows kernel leases")
def test_manual_widget_can_refuse_stop_and_retry_uses_same_scope(tmp_path, monkeypatch):
    from app.pulse_rendezvous import Scope, WidgetLink

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    database = tmp_path / "test.db"
    database.touch()
    vault = tmp_path / "vault"
    vault.mkdir()
    a = PulseControl(database, vault)
    b = PulseControl(database, vault)
    a.start(43601)
    b.start(43602)
    first = WidgetLink(Scope(database, vault, 43601), None)
    other = WidgetLink(Scope(database, vault, 43602), None)
    try:
        assert not first.poll(lambda: False)
        assert not other.poll(lambda: False)
        assert a.status()["running"] and b.status()["running"]
        with pytest.raises(FileExistsError):
            WidgetLink(Scope(database, vault, 43601), None)

        def put(result):
            result.append(a.set_enabled(False, a._version()))

        reply = []
        thread = Thread(target=put, args=(reply,))
        thread.start()
        while thread.is_alive():
            assert not first.poll(lambda: False)
            sleep(0.01)
        assert reply[0][0] == 503
        assert reply[0][1]["running"] and reply[0][1]["reason"] == "draft_unwritable"

        reply = []
        thread = Thread(target=put, args=(reply,))
        thread.start()
        while thread.is_alive() and not first.poll(lambda: True):
            sleep(0.01)
        first.finish("exited")
        thread.join(timeout=10)
        assert reply[0][0] == 200 and not reply[0][1]["running"]
        assert b.status()["running"]
    finally:
        if first.handle:
            first.finish("exited")
        other.finish("exited")
        a.close()
        b.close()


@pytest.mark.skipif(os.name != "nt", reason="requires Windows kernel leases")
def test_manual_widget_rebinds_after_server_shutdown(tmp_path, monkeypatch):
    from app.pulse_rendezvous import Scope, WidgetLink, write

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    database = tmp_path / "test.db"
    database.touch()
    vault = tmp_path / "vault"
    vault.mkdir()
    first = PulseControl(database, vault)
    second = PulseControl(database, vault)
    first.start(43601)
    widget = WidgetLink(Scope(database, vault, 43601), None)
    closes = []

    def close():
        closes.append(True)
        return True

    try:
        widget.poll(close)
        instance = widget.instance
        assert first.status()["running"] is True
        write(widget.scope.path / "stop.json", generation=first.generation,
              instance=instance, ticket="stale")
        first.close()
        assert not widget.poll(close)
        assert widget.scope.occupied()
        second.start(43601)
        assert not widget.poll(close)
        assert second.status()["running"] is True
        assert second.instance == instance
        assert not closes
    finally:
        widget.finish("exited")
        first.close()
        second.close()


@pytest.mark.skipif(os.name != "nt", reason="requires Windows kernel leases")
def test_pulse_initialization_error_does_not_block_lifespan(tmp_path, monkeypatch):
    from app import pulse_rendezvous as ipc

    def broken(*args):
        raise RuntimeError("synthetic failure")

    monkeypatch.setattr(ipc, "Scope", broken)
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    app.state.pulse_start = (8765, None)
    with TestClient(app, client=("127.0.0.1", 56789), base_url="http://127.0.0.1:8765") as client:
        assert client.get("/api/health").status_code == 200
        status = client.post(URL + "/status", headers=LOCAL).json()
        assert status["reason"] == "control"
        assert status["running"] is None and status["available"] is False


@pytest.mark.skipif(os.name != "nt", reason="requires Windows kernel leases")
def test_ipc_retries_permission_errors_and_releases_widget_on_failed_finish(tmp_path, monkeypatch):
    from pathlib import Path

    from app import pulse_rendezvous as ipc

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    database = tmp_path / "test.db"
    database.touch()
    vault = tmp_path / "vault"
    vault.mkdir()
    controller = PulseControl(database, vault)
    controller.start(43601)
    widget = ipc.WidgetLink(controller.scope, None)
    reads, writes = [], []
    read_bytes, replace_content = Path.read_bytes, ipc.replace_content

    def read_locked(path):
        if path.name == "widget.json":
            reads.append(path)
            if len(reads) < 3:
                raise PermissionError("synthetic read collision")
        return read_bytes(path)

    def write_locked(path, payload):
        writes.append(path)
        if len(writes) < 3:
            raise PermissionError("synthetic replace collision")
        replace_content(path, payload)

    def write_blocked(*_args):
        writes.append(None)
        raise PermissionError("synthetic persistent denial")

    try:
        monkeypatch.setattr(Path, "read_bytes", read_locked)
        monkeypatch.setattr(ipc, "replace_content", write_locked)
        widget.poll(lambda: False)
        assert controller.status()["running"] is True
        assert len(reads) == len(writes) == 3
        monkeypatch.setattr(ipc, "replace_content", write_blocked)
        widget.finish("exited")
        assert len(writes) == 9
        assert not controller.scope.occupied()
        assert not controller.scope.live("widget", widget.instance)
        assert controller.status()["running"] is False
    finally:
        if widget.handle:
            widget.finish("exited")
        controller.close()
