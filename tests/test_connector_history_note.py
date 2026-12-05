from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from fastapi import Depends
from fastapi.testclient import TestClient

from app.connectors import SyntheticAccess
from app.connectors.read import Document, SyntheticReadScope
from app.main import create_app
from app.routers import connectors

_PATH = "/api/connectors/v1/review-history-note"
_INSTANCE = "sample-history"


@pytest.fixture()
def setup(tmp_path):
    app = create_app(tmp_path / "temp.db", tmp_path / "vault")
    lookups = []

    class Records(dict):
        def get(self, key, default=None):
            lookups.append(key)
            return super().get(key, default)

    records = Records({(_INSTANCE, f"batch-{version}"): Document(
        "Example", "Arbitrary text", "Not saved", f"https://example.invalid/{version}", version,
    ) for version in ("1", "2")})
    targets = {"reader": frozenset(("read", *key) for key in records)}
    app.dependency_overrides[connectors.synthetic_access] = lambda: SyntheticAccess(
        "reader", {"reader": frozenset({("sample_records", "read")})},
    )
    app.dependency_overrides[connectors.synthetic_read_scope] = lambda: SyntheticReadScope(records, targets, "sample_records")
    revocation_started, revoked = Event(), Event()
    static = app.routes.pop()

    async def signal_attempt():
        revocation_started.set()

    @app.post("/fixture/revoke", dependencies=[Depends(signal_attempt), Depends(connectors.synthetic_approval_boundary)])
    async def revoke():
        targets["reader"] -= {("read", _INSTANCE, "batch-1")}
        revoked.set()

    app.routes.append(static)
    with TestClient(app) as client:
        path = client.post("/api/pages", json={"title": "Target"}).json()["path"]
        client.put("/api/pages", params={"path": path}, json={"content": "Original"}).raise_for_status()
        before = client.get("/api/pages", params={"path": path}).json()
        body = {"path": path, "page_uid": before["meta"]["page_uid"], "content_revision": before["content_revision"],
                "kind": "batch", "previous": {"version": "1", "link": "https://example.invalid/1"},
                "current": {"version": "2", "link": "https://example.invalid/2"}}
        yield client, body, before, lookups, records, revocation_started, revoked


def test_revocation_after_successful_read_never_reads_source_or_writes(setup, monkeypatch):
    client, body, before, lookups, *_ = setup
    assert client.get("/api/connectors/v1/read").status_code == 200
    client.post("/fixture/revoke").raise_for_status()
    lookups.clear()

    def fail(*args):
        pytest.fail("writer invoked after revocation")

    monkeypatch.setattr(connectors, "write_page", fail)
    rejected = client.post(_PATH, json=body)
    assert rejected.status_code == 403
    assert "batch-1" not in rejected.text
    assert lookups == []
    assert client.get("/api/pages", params={"path": body["path"]}).json() == before


def test_approved_save_finishes_before_waiting_revocation(setup, monkeypatch):
    client, body, before, _, _, revocation_started, revoked = setup
    writing, release = Event(), Event()
    writer = connectors.write_page

    def blocked_writer(*args):
        writing.set()
        assert release.wait(5)
        assert not revoked.is_set()
        return writer(*args)

    monkeypatch.setattr(connectors, "write_page", blocked_writer)
    with ThreadPoolExecutor(max_workers=2) as workers:
        save = workers.submit(client.post, _PATH, json=body)
        try:
            assert writing.wait(5)
            revoke = workers.submit(client.post, "/fixture/revoke")
            assert revocation_started.wait(5)
            assert not revoked.is_set()
        finally:
            release.set()
        assert save.result().status_code == 200
        assert revoke.result().status_code == 200
    fresh = client.get("/api/pages", params={"path": body["path"]}).json()
    assert fresh["content"].startswith(before["content"])
    for value in ('"unit": "count"', '"value": 13', '"originalId": "batch-1"', '"queryId": "sample-reading"'):
        assert value in fresh["content"]


def test_history_save_rejects_client_supplied_content(setup):
    client, body, before, lookups, *_ = setup
    assert client.post(_PATH, json={**body, "content": "Untrusted evidence"}).status_code == 422
    assert lookups == []
    assert client.get("/api/pages", params={"path": body["path"]}).json() == before


@pytest.mark.parametrize("failure", ["uid", "revision", "linked", "source", "version"])
def test_history_save_checks_approved_snapshot_and_existing_writer_guards(setup, failure):
    client, body, _, _, records, *_ = setup
    if failure == "uid":
        body["page_uid"] = "unknown"
    elif failure == "revision":
        body["content_revision"] = "0" * 64
    elif failure == "linked":
        client.post("/api/todos", json={"title": "Linked", "page_links": [
            {"path": body["path"], "page_uid": body["page_uid"]},
        ]}).raise_for_status()
    elif failure == "source":
        body["current"]["link"] = "https://example.invalid/elsewhere"
    else:
        records[(_INSTANCE, "batch-2")] = Document("Example", "Unknown", "Unknown", "https://example.invalid/2", "3")
    before = client.get("/api/pages", params={"path": body["path"]}).json()
    assert client.post(_PATH, json=body).status_code == 409
    assert client.get("/api/pages", params={"path": body["path"]}).json() == before
