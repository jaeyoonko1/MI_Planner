from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.confluence_publish import Policy, initial_meta, read_policy, resolve_policy
from app.main import create_app


@pytest.fixture
def app_client(tmp_path: Path):
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    assert "/api/pages/confluence-publish" in app.openapi()["paths"]
    app.state.confluence_config = tmp_path / "config.json"
    with TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 12345)) as client:
        yield app, client


def create_note(client, parent="", title="Example"):
    response = client.post("/api/pages", json={"parent": parent, "title": title})
    assert response.is_success
    return client.get("/api/pages", params={"path": response.json()["path"]}).json()


def policy(client, page, **changes):
    params = {"path": page["path"], "page_uid": page["meta"]["page_uid"]}
    url = "/api/pages/confluence-publish"
    headers = {"X-MI-Publish-Policy": "1", "Sec-Fetch-Site": "same-origin"}
    if not changes:
        return client.get(url, params=params, headers=headers)
    headers["Origin"] = "http://127.0.0.1:8765"
    return client.put(url, params=params, json=changes, headers=headers)


def test_only_explicit_ordinary_creation_enrolls_by_default():
    assert initial_meta("Example", "note") == {"confluence_publish": {"mode": "inherit"}}
    assert initial_meta(r"\일지\2026", "note") == {}
    assert initial_meta("Example", "html") == {}
    assert read_policy({}).mode == "off"
    assert read_policy({"confluence_publish": {"mode": "off"}, "confluence_source": {}}).mode == "off"
    assert read_policy({"confluence_publish": {"mode": "on", "schedule": "invalid"}}).mode == "off"


def test_default_must_be_boolean_and_a_target_must_be_registered(tmp_path):
    path = tmp_path / "config.json"
    assert resolve_policy(path, Policy(mode="inherit"))["enabled"] is False
    path.write_text(
        '{"confluence_publish":{"default_enabled":"true","default_target":"example",'
        '"targets":{"example":{"hidden":"fixture-only"},"url.invalid":{}}}}', encoding="utf-8"
    )
    assert resolve_policy(path, Policy(mode="inherit"))["enabled"] is False
    state = resolve_policy(path, Policy(mode="on"))
    assert state["ready"] is True and state["targets"] == ["example"]
    assert "fixture-only" not in str(state)
    assert resolve_policy(path, Policy(mode="on", target="unknown"))["ready"] is False


def test_default_off_and_new_notes_inherit_without_enrolling_existing_pages(app_client):
    app, client = app_client
    old = app.state.vault.create("", "Existing")
    old = client.get("/api/pages", params={"path": old["path"]}).json()
    note = create_note(client)
    assert policy(client, note).json()["policy"]["mode"] == "inherit"
    assert policy(client, note).json()["enabled"] is False
    app.state.confluence_config.write_text(
        '{"confluence_publish":{"default_enabled":true,"default_target":"example",'
        '"default_schedule":"idle_5m","targets":{"example":{}}}}', encoding="utf-8"
    )
    assert policy(client, old).json()["policy"]["mode"] == "off"
    assert policy(client, old).json()["enabled"] is False
    state = policy(client, note).json()
    assert (state["enabled"], state["target"], state["schedule"]) == (True, "example", "idle_5m")
    imported = app.state.vault.create(
        "", "Imported example", extra_meta={"confluence_source": {}, "confluence_publish": {"mode": "off"}}
    )
    imported = client.get("/api/pages", params={"path": imported["path"]}).json()
    assert policy(client, imported).json()["enabled"] is False


def test_explicit_policy_persists_with_page_and_preserves_source(app_client):
    app, client = app_client
    app.state.confluence_config.write_text(
        '{"confluence_publish":{"targets":{"example":{"private":"fixture-only"}}}}', encoding="utf-8"
    )
    note = create_note(client)
    path = note["path"]
    vault = app.state.vault
    original = "Example body\r\n![](files/photo.png)\n"
    vault.write(path, original)
    state = policy(client, note).json()
    assert "fixture-only" not in str(state)
    update = {"expected": state["policy"], "policy": {"mode": "on", "target": "example", "schedule": "daily"}}
    saved = policy(client, note, **update)
    assert saved.is_success
    assert (saved.json()["enabled"], saved.json()["target"], saved.json()["schedule"]) == (True, "example", "daily")
    assert policy(client, note, **update).status_code == 409
    assert vault.read(path)["content"] == original
    moved = client.patch("/api/pages", params={"path": path}, json={"title": "Renamed"}).json()
    assert policy(client, moved).json() == saved.json()
    assert policy(client, {**moved, "meta": {"page_uid": "0" * 32}}).status_code == 404
    off = policy(client, moved, expected=saved.json()["policy"], policy={"mode": "off"})
    assert off.is_success and off.json()["enabled"] is False


def test_personal_notes_remain_excluded_and_unregistered_targets_fail_closed(app_client):
    app, client = app_client
    app.state.confluence_config.write_text(
        '{"confluence_publish":{"default_enabled":true,"default_target":"missing"}}', encoding="utf-8"
    )
    note = create_note(client)
    state = policy(client, note).json()
    assert state["enabled"] is True and state["ready"] is False
    assert policy(client, note, expected=state["policy"], policy={"mode": "on", "target": "missing"}).status_code == 422
    app.state.vault.create("", "일지")
    journal = create_note(client, parent="일지")
    assert policy(client, journal).status_code == 404
    assert "confluence_publish" not in journal["meta"]


def test_policy_requires_same_origin_and_custom_header(app_client):
    _, client = app_client
    page = create_note(client)
    params = {"path": page["path"], "page_uid": page["meta"]["page_uid"]}
    url = "/api/pages/confluence-publish"
    assert client.get(url, params=params).status_code == 403
    assert client.put(
        url, params=params, json={"expected": {"mode": "inherit"}, "policy": {"mode": "off"}},
        headers={"X-MI-Publish-Policy": "1", "Sec-Fetch-Site": "same-origin", "Origin": "http://other.test"},
    ).status_code == 403
    assert policy(client, page).json()["policy"]["mode"] == "inherit"

def test_removed_target_does_not_prevent_disabling_policy(app_client):
    app, client = app_client
    app.state.confluence_config.write_text('{"confluence_publish":{"targets":{"example":{}}}}', encoding="utf8")
    note = create_note(client)
    enabled = {"mode": "on", "target": "example"}
    assert policy(client, note, expected={"mode": "inherit"}, policy=enabled).is_success
    app.state.confluence_config.write_text("{}", encoding="utf8")
    disabled = {"mode": "off", "target": "example"}
    saved = policy(client, note, expected=enabled, policy=disabled)
    assert saved.is_success and saved.json()["enabled"] is False
    assert policy(client, note).json()["policy"] == disabled
    assert policy(client, note, expected=disabled, policy={"mode": "off", "target": "unknown"}).status_code == 422
