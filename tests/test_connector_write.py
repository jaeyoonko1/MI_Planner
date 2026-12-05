from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, replace
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
from threading import Event, Thread
from traceback import format_exception

import pytest

from app.connectors.write import Intent, WriteError, WriteFlow, WriteOutcome


class LocalAdapter:
    identity = "sample"

    def __init__(self) -> None:
        self.version = "v1"
        self.allowed = True
        self.calls = []

    def authorized(self, actor, effect, target):
        return self.allowed and actor in {"A", "B"} and effect == "replace" and target in {"target", "other"}

    def current_version(self, target):
        return self.version

    def execute(self, actor, intent, key):
        self.calls.append((actor, intent, key))
        if not self.authorized(actor, intent.effect, intent.target):
            return WriteOutcome("denied")
        if self.version != intent.expected_version:
            return WriteOutcome("conflict")
        self.version = "v2"
        return WriteOutcome("applied", self.version)


INTENT = Intent("replace", "target", "sample text", "v1")
DIAGNOSTIC = "synthetic-diagnostic-marker"


@pytest.mark.parametrize(("operation", "method", "code"), [
    ("preview", "authorized", "denied"),
    ("preview", "current_version", "conflict"),
    ("commit", "authorized", "denied"),
    ("receipt", "authorized", "denied"),
])
def test_adapter_lookup_errors_do_not_expose_diagnostics(tmp_path, monkeypatch, caplog, operation, method, code):
    adapter = LocalAdapter()
    flow = WriteFlow(tmp_path / "ledger.db", adapter)
    args = ("A", INTENT)
    if operation != "preview":
        approval = flow.preview(*args)
        args = (*args, approval.id) if operation == "commit" else ("A", flow.commit(*args, approval.id).key)
    before = len(adapter.calls)

    def unavailable(*_):
        raise OSError(DIAGNOSTIC)

    monkeypatch.setattr(adapter, method, unavailable)
    with pytest.raises(WriteError, match=f"^{code}$") as failure:
        getattr(flow, operation)(*args)
    assert failure.value.__context__ is None
    assert DIAGNOSTIC not in "".join(format_exception(failure.value))
    assert DIAGNOSTIC not in caplog.text
    assert len(adapter.calls) == before


@pytest.mark.parametrize(("operation", "code"), [
    ("preview", "approval mismatch"), ("commit", "approval mismatch"), ("receipt", "receipt missing"),
])
def test_ledger_errors_do_not_expose_diagnostics(tmp_path, monkeypatch, caplog, operation, code):
    adapter = LocalAdapter()
    flow = WriteFlow(tmp_path / "ledger.db", adapter)
    approval = flow.preview("A", INTENT)
    args = {"preview": ("A", INTENT), "commit": ("A", INTENT, approval.id), "receipt": ("A", "unused")}

    def unavailable(*_):
        raise sqlite3.OperationalError(DIAGNOSTIC)

    monkeypatch.setattr(sqlite3, "connect", unavailable)
    with pytest.raises(WriteError, match=f"^{code}$") as failure:
        getattr(flow, operation)(*args[operation])
    assert failure.value.__context__ is None
    assert DIAGNOSTIC not in "".join(format_exception(failure.value))
    assert DIAGNOSTIC not in caplog.text
    assert adapter.calls == []


def test_approval_binds_actor_effect_target_body_version_and_expiry(tmp_path: Path) -> None:
    adapter = LocalAdapter()
    now = [10.0]
    flow = WriteFlow(tmp_path / "ledger.db", adapter, clock=lambda: now[0])
    approval = flow.preview("A", INTENT)
    assert approval.intent == INTENT
    for actor, intent in [
        ("B", INTENT), ("A", replace(INTENT, target="other")), ("A", replace(INTENT, body="changed")),
        ("A", replace(INTENT, expected_version="v0")), ("A", replace(INTENT, effect="delete")),
    ]:
        with pytest.raises(WriteError):
            flow.commit(actor, intent, approval.id)
    adapter.allowed = False
    with pytest.raises(WriteError, match="denied"):
        flow.commit("A", INTENT, approval.id)
    adapter.allowed = True
    now[0] = approval.expires_at
    with pytest.raises(WriteError, match="expired"):
        flow.commit("A", INTENT, approval.id)
    assert adapter.calls == []


def test_commit_duplicate_and_receipt_after_service_restart(tmp_path: Path) -> None:
    adapter = LocalAdapter()
    ledger = tmp_path / "ledger.db"
    flow = WriteFlow(ledger, adapter)
    first, second = [flow.preview("A", INTENT) for _ in range(2)]
    receipt = flow.commit("A", INTENT, first.id)
    assert receipt.status == "applied" and receipt.version == "v2"
    restarted = WriteFlow(ledger, adapter)
    assert restarted.commit("A", INTENT, second.id) == receipt
    assert restarted.receipt("A", receipt.key) == receipt
    assert len(adapter.calls) == 1
    assert b"sample text" not in ledger.read_bytes()
    for actor in ("B", "unknown"):
        with pytest.raises(WriteError, match="missing"):
            restarted.receipt(actor, receipt.key)
    adapter.allowed = False
    with pytest.raises(WriteError, match="denied"):
        restarted.receipt("A", receipt.key)


def test_version_changes_and_execution_permission_are_checked_by_adapter(tmp_path: Path) -> None:
    adapter = LocalAdapter()
    flow = WriteFlow(tmp_path / "ledger.db", adapter)
    approval = flow.preview("A", INTENT)
    adapter.version = "changed"
    result = flow.commit("A", INTENT, approval.id)
    assert result.status == "conflict"
    assert flow.commit("A", INTENT, approval.id) == result
    assert len(adapter.calls) == 1
    with pytest.raises(WriteError, match="conflict"):
        flow.preview("A", INTENT)


def test_concurrent_duplicate_claims_before_outbound_call(tmp_path: Path) -> None:
    entered, release = Event(), Event()

    class BlockingAdapter(LocalAdapter):
        def execute(self, actor, intent, key):
            entered.set()
            assert release.wait(5)
            return super().execute(actor, intent, key)

    adapter = BlockingAdapter()
    ledger = tmp_path / "ledger.db"
    flow = WriteFlow(ledger, adapter)
    approval = flow.preview("A", INTENT)
    with ThreadPoolExecutor(max_workers=1) as executor:
        first = executor.submit(flow.commit, "A", INTENT, approval.id)
        try:
            assert entered.wait(5)
            concurrent = WriteFlow(ledger, adapter).commit("A", INTENT, approval.id)
            assert concurrent.status == "unknown"
        finally:
            release.set()
        assert first.result(timeout=5).status == "applied"
    assert len(adapter.calls) == 1


def test_lost_response_blocks_same_and_changed_request_after_replacement(tmp_path: Path) -> None:
    class LostResponse(LocalAdapter):
        def execute(self, actor, intent, key):
            super().execute(actor, intent, key)
            raise OSError("synthetic response loss")

    ledger = tmp_path / "ledger.db"
    adapter = LostResponse()
    flow = WriteFlow(ledger, adapter)
    first = flow.preview("A", INTENT)
    assert (lost := flow.commit("A", INTENT, first.id)).status == "unknown"
    assert adapter.version == "v2"

    replacement = LocalAdapter()
    replacement.version = adapter.version
    restarted = WriteFlow(ledger, replacement)
    assert restarted.receipt("A", lost.key) == lost
    assert restarted.commit("A", INTENT, first.id) == lost
    changed = replace(INTENT, body="next", expected_version="v2")
    for actor in ("A", "B"):
        another = restarted.preview(actor, changed)
        with pytest.raises(WriteError, match="reconcile"):
            restarted.commit(actor, changed, another.id)
    assert replacement.calls == []


def test_ledger_survives_local_to_fake_http_adapter_exchange(tmp_path: Path) -> None:
    remote = LocalAdapter()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            result = remote.execute(data["actor"], Intent(**data["intent"]), data["key"])
            payload = json.dumps(asdict(result)).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    class FakeHttpAdapter(LocalAdapter):
        def execute(self, actor, intent, key):
            conn = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            try:
                conn.request("POST", "/replace", json.dumps({"actor": actor, "intent": asdict(intent), "key": key}))
                return WriteOutcome(**json.loads(conn.getresponse().read()))
            finally:
                conn.close()

    ledger = tmp_path / "ledger.db"
    local = LocalAdapter()
    approval = WriteFlow(ledger, local).preview("A", INTENT)
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            result = WriteFlow(ledger, FakeHttpAdapter()).commit("A", INTENT, approval.id)
        finally:
            server.shutdown()
            thread.join(5)
    assert result.status == "applied"
    assert remote.calls == [("A", INTENT, result.key)]
    restored = WriteFlow(ledger, local)
    assert restored.receipt("A", result.key) == result
    assert restored.commit("A", INTENT, approval.id) == result
    assert local.calls == []
