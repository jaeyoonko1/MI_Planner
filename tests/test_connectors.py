from pathlib import Path

from fastapi.testclient import TestClient

from app.connectors import SyntheticAccess
from app.main import create_app
from app.routers.connectors import synthetic_access

PATH = "/api/connectors/v1/discover"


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
