from pathlib import Path

from fastapi.testclient import TestClient

from app.connectors import SyntheticAccess
from app.connectors.read import Document, SyntheticReadScope
from app.main import create_app
from app.routers.connectors import synthetic_access, synthetic_read_scope

PATH = "/api/connectors/v1/discover"
READ_PATH = "/api/connectors/v1/read"


def test_local_discovery_ignores_client_actor_and_never_claims_remote_access(tmp_path: Path) -> None:
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    with TestClient(app) as client:
        response = client.request("GET", PATH + "?actor=reader&mode=synthetic", json={"actor": "reader"},
                                  headers={"X-Actor": "reader", "Cookie": "actor=reader"})
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        catalog = response.json()
        assert catalog["version"] == 1
        assert catalog["mode"] == "local"
        local, remote = catalog["connectors"]
        assert local["source"] == "built_in"
        assert local["capabilities"][0]["status"] == "available"
        assert remote["source"] == "catalog"
        assert remote["configuration"] == "unconfigured"
        assert {item["status"] for item in remote["capabilities"]} == {"unverified"}
        assert client.post(PATH).status_code == 405


def test_synthetic_discovery_evaluates_each_actor_and_does_not_reuse_results(tmp_path: Path) -> None:
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    actor = "reader"
    grants = {"reader": frozenset({("sample_documents", "read")}), "other": frozenset()}
    app.dependency_overrides[synthetic_access] = lambda: SyntheticAccess(actor, grants)
    with TestClient(app) as client:
        for actor, expected in [("reader", "available"), ("other", "denied"),
                                (None, "unverified"), ("unknown", "unverified"), ("reader", "available")]:
            response = client.get(PATH + "?actor=reader", headers={"X-Actor": "reader", "If-None-Match": "*"})
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            assert "etag" not in response.headers
            assert response.json()["mode"] == "synthetic"
            item, missing = response.json()["connectors"]
            assert item["source"] == "fixture"
            assert item["configuration"] == "configured"
            assert [cap["status"] for cap in item["capabilities"]] == [
                expected, "denied" if actor in grants else "unverified",
            ]
            assert missing["configuration"] == "unconfigured"
            assert missing["capabilities"][0]["status"] == "unverified"
            assert "actor" not in response.json()
            assert set(item) == {"id", "source", "configuration", "capabilities"}


def test_local_read_and_citation_are_closed_to_client_supplied_profiles(tmp_path: Path) -> None:
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    with TestClient(app) as client:
        for path in [READ_PATH, READ_PATH + "/sample/doc-a/citation"]:
            response = client.request("GET", path + "?actor=A&mode=synthetic", json={"actor": "A"},
                                      headers={"X-Actor": "A", "Cookie": "actor=A"})
            assert response.status_code == 403
            assert response.json() == {"error": "읽기 권한을 확인할 수 없습니다."}
            assert response.headers["cache-control"] == "no-store"


def test_records_scope_requires_its_own_adapter_grant(tmp_path: Path) -> None:
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    capability = "sample_documents"
    records = {("sample", "row-a"): Document("Record", "12 units", "12 units", "https://example.invalid/row-a", "v1")}
    grants = {"A": frozenset({("read", "sample", "row-a")})}
    app.dependency_overrides[synthetic_access] = lambda: SyntheticAccess("A", {"A": frozenset({(capability, "read")})})
    app.dependency_overrides[synthetic_read_scope] = lambda: SyntheticReadScope(records, grants, adapter="sample_records")
    with TestClient(app) as client:
        assert client.get(READ_PATH + "?adapter=sample_documents").status_code == 403
        capability = "sample_records"
        response = client.get(READ_PATH + "?adapter=sample_documents")
        item, = response.json()["items"]
        assert item["source"]["adapter"] == "sample_records"
        assert client.get(PATH).json()["connectors"][1]["capabilities"] == [{"id": "read", "status": "available"}]


def test_read_and_citation_recheck_target_grants_after_revocation(tmp_path: Path) -> None:
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    actor = "A"
    coarse = {profile: frozenset({("sample_documents", "read")}) for profile in ("A", "B")}
    grants = {
        "A": frozenset({("read", "sample", "doc-a"), ("cite", "sample", "doc-a")}),
        "B": frozenset({("read", "second", "doc-a")}),
    }
    records = {
        ("sample", "doc-a"): Document("Alpha title", "Alpha snippet", "Alpha quote", "https://example.invalid/a", "v2"),
        ("second", "doc-a"): Document("Beta title", "Beta snippet", "Beta quote", "https://example.invalid/b", "v1"),
    }
    app.dependency_overrides[synthetic_access] = lambda: SyntheticAccess(actor, coarse)
    app.dependency_overrides[synthetic_read_scope] = lambda: SyntheticReadScope(records, grants)
    alpha = READ_PATH + "/sample/doc-a/citation"
    beta = READ_PATH + "/second/doc-a/citation"
    with TestClient(app) as client:
        allowed = client.get(READ_PATH)
        assert allowed.status_code == 200
        assert allowed.headers["cache-control"] == "no-store"
        assert allowed.json()["count"] == 1
        item, = allowed.json()["items"]
        assert item["title"] == "Alpha title"
        assert item["snippet"] == "Alpha snippet"
        assert "Beta" not in allowed.text
        source = item["source"]
        assert source == {"adapter": "sample_documents", "instance": "sample", "source_id": "doc-a",
                          "link": "https://example.invalid/a", "version": "v2", "retrieved_at": source["retrieved_at"]}
        assert source["retrieved_at"].endswith("+09:00")

        citation = client.get(alpha)
        assert citation.status_code == 200
        assert citation.headers["cache-control"] == "no-store"
        assert citation.json()["quote"] == "Alpha quote"
        assert citation.json()["source"]["version"] == "v2"

        actor = "B"
        current = client.get(READ_PATH + "?actor=A", headers={"X-Actor": "A", "If-None-Match": "*"})
        assert current.status_code == 200
        assert current.headers["cache-control"] == "no-store"
        assert current.json()["count"] == 1
        assert current.json()["items"][0]["title"] == "Beta title"
        assert "Alpha" not in current.text
        missing = client.get(READ_PATH + "/sample/missing/citation")
        for target in (alpha, beta):
            denied = client.get(target, headers={"If-None-Match": "*"})
            assert denied.status_code == missing.status_code == 404
            assert denied.json() == missing.json()
            assert denied.headers["cache-control"] == "no-store"

        actor = "A"
        grants["A"] = frozenset({("cite", "sample", "doc-a")})
        assert client.get(PATH).json()["connectors"][0]["capabilities"][0]["status"] == "available"
        revoked = client.get(READ_PATH, headers={"If-None-Match": "*"})
        assert revoked.status_code == 200
        assert revoked.json() == {"mode": "synthetic", "count": 0, "items": []}
        for response in (revoked, client.get(alpha, headers={"If-None-Match": "*"})):
            assert response.headers["cache-control"] == "no-store"
            assert "etag" not in response.headers
            assert all(value not in response.text for value in ("Alpha", "doc-a", "example.invalid"))
        assert client.get(alpha).status_code == 404

        actor = "B"
        assert client.get(READ_PATH).json()["count"] == 1
        actor = "unknown"
        for target in (READ_PATH, alpha):
            response = client.get(target)
            assert response.status_code == 403
            assert response.headers["cache-control"] == "no-store"
