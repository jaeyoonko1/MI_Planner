"""Conditional title changes and compatibility with existing page PATCH clients."""

from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def test_rename_conditions(tmp_path: Path) -> None:
    app = create_app(tmp_path / "db.sqlite", tmp_path / "vault")
    with TestClient(app) as client:
        vault = app.state.vault
        vault.create("", "root", "note")
        source = vault.create("root", "old", "note")["path"]
        target = vault.create("root", "taken", "note")["path"]
        params = {"path": source}

        def patch(data: dict):
            return client.patch("/api/pages", params=params, json=data)

        # A legacy row cannot safely identify a page by its path, title or creation time.
        assert not vault.read(source)["meta"].get("page_uid")
        assert patch({"title": "new", "expected_title": "old"}).status_code == 422
        page = client.get("/api/pages", params=params).json()
        uid = page["meta"]["page_uid"]
        guard = {"expected_page_uid": uid, "expected_title": "old"}
        assert patch({"title": "new", "expected_page_uid": uid}).status_code == 422
        assert patch({**guard, "title": "new", "order": 0}).status_code == 422

        vault.set_meta(source, title="changed")
        assert patch({**guard, "title": "new"}).status_code == 409
        assert vault.read(source)["meta"]["title"] == "changed"
        vault.set_meta(source, title="old")
        vault.set_meta(target, title="Display")
        for conflict in ("dIsPlAy", "TAKEN", "taken?"):
            assert patch({**guard, "title": conflict}).status_code == 409
        assert patch({**guard, "title": "OLD"}).json()["meta"]["page_uid"] == uid
        params["path"] = "root/OLD"
        assert patch({"title": "taken"}).json()["path"] == "root/taken (2)"

        vault.create("", "other", "note")
        root = client.get("/api/pages", params={"path": "root"}).json()
        root_guard = {"expected_page_uid": root["meta"]["page_uid"], "expected_title": "root"}
        params["path"] = "root"
        assert patch({**root_guard, "title": "other"}).status_code == 409
        assert patch({"title": "other"}).status_code == 400
