from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.confluence_publish import Policy, initial_meta, read_policy, resolve_policy
from app.confluence_publish_executor import ApprovedMcpWriteAdapter, McpBinding
from app.main import create_app


@pytest.fixture
def app_client(tmp_path: Path):
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    assert "/api/pages/confluence-publish" in app.openapi()["paths"]
    app.state.confluence_config = tmp_path / "config.json"
    app.state.confluence_run_worker = False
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


def defaults(client, **changes):
    url = "/api/pages/confluence-publish/defaults"
    headers = {"X-MI-Publish-Policy": "1", "Sec-Fetch-Site": "same-origin"}
    if not changes:
        return client.get(url, headers=headers)
    headers["Origin"] = "http://127.0.0.1:8765"
    return client.put(url, json=changes, headers=headers)


def submit_publish(client, page, action, body):
    return client.post(
        f"/api/pages/confluence-publish/{action}", params={"path": page["path"], "page_uid": page["meta"]["page_uid"]},
        headers={"X-MI-Publish-Policy": "1", "Sec-Fetch-Site": "same-origin", "Origin": "http://127.0.0.1:8765"},
        json=body,
    )


def prepare_publish(client, page, state, revision=None):
    if revision is None:
        revision = client.get("/api/pages", params={"path": page["path"]}).json()["content_revision"]
    return submit_publish(client, page, "prepare", {"expected": state["policy"], "target": state["target"],
                                                   "binding_revision": state["binding_revision"],
                                                   "content_revision": revision})


def confirm_publish(client, page, approval):
    return submit_publish(client, page, "now", {"approval": approval})


def publish(client, page, state):
    prepared = prepare_publish(client, page, state)
    if not prepared.is_success:
        return prepared
    return confirm_publish(client, page, prepared.json()["approval"])


class SyntheticMcp:
    def __init__(self):
        self.calls = []
        self.operations = {}
        self.pages = {}
        self.lookups = []
        self.denied = False
        self.lose_response = False
        self.fail_before_write = False

    def call(self, tool, args):
        assert args["destination"] == "synthetic-space"
        if tool == "synthetic-lookup":
            self.lookups.append(args)
            return self.operations.get(args["idempotency_key"], {"status": "missing"})
        assert tool == "synthetic-write"
        self.calls.append(args)
        if self.fail_before_write:
            self.fail_before_write = False
            raise RuntimeError("private diagnostic")
        if self.denied:
            return {"status": "denied", "error": "private diagnostic"}
        key = args["idempotency_key"]
        source = args["source_key"]
        if key in self.operations:
            return self.operations[key]
        page = self.pages.get(source)
        if page is None and args["expected_version"] is None:
            result = {"remote_id": "synthetic-page", "version": 1}
        elif (page is not None and args["remote_id"] == page["remote_id"]
              and args["expected_version"] == page["version"]):
            result = {"remote_id": page["remote_id"], "version": page["version"] + 1}
        else:
            return {"status": "conflict", "error": "private diagnostic"}
        self.operations[key] = response = {"status": "ok", "receipt": result}
        self.pages[source] = {**result, "markdown": args["markdown"]}
        if self.lose_response:
            self.lose_response = False
            raise RuntimeError("private diagnostic")
        return response


def enable_write(app, *, lookup=True):
    app.state.confluence_config.write_text('{"confluence_publish":{"targets":{"example":{}}}}', encoding="utf-8")
    mcp = SyntheticMcp()
    binding = McpBinding("synthetic-binding", "synthetic-write", "synthetic-space",
                         lookup_tool="synthetic-lookup" if lookup else None)
    app.state.confluence_write_adapter = ApprovedMcpWriteAdapter({"example": binding}, mcp.call)
    return mcp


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
    assert policy(client, note).json()["enabled"] is False
    state = policy(client, create_note(client, title="New after change")).json()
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


def test_edit_defaults_only_applies_to_new_notes_and_preserves_overrides(app_client):
    app, client = app_client
    enable_write(app)
    existing = create_note(client, title="Previously created")
    initial = defaults(client).json()["defaults"]
    updated = {"enabled": True, "target": "example", "schedule": "daily", "daily_time": "14:25"}
    assert defaults(client, expected=initial, defaults=updated).json()["defaults"] == updated
    assert defaults(client, expected=initial, defaults=updated).status_code == 409
    assert policy(client, existing).json()["enabled"] is False
    new = create_note(client, title="Created after settings save")
    state = policy(client, new).json()
    assert (state["enabled"], state["target"], state["schedule"]) == (True, "example", "daily")
    off = policy(client, new, expected=state["policy"], policy={"mode": "off"}).json()
    assert defaults(client, expected=updated, defaults=initial).is_success
    assert off["inherit_target"] == "example"
    assert policy(client, new).json() == {**off, "inherit_target": initial["target"]}
    assert policy(client, create_note(client, title="Created after switch off")).json()["enabled"] is False


def test_manual_create_replay_update_and_remote_conflict(app_client):
    app, client = app_client
    mcp = enable_write(app)
    note = create_note(client, title="Synthetic publication")
    inherited = policy(client, note).json()
    state = policy(client, note, expected=inherited["policy"], policy={"mode": "on", "target": "example"}).json()
    assert state["can_publish"]
    vault = app.state.vault
    vault.write(note["path"], "First revision")
    mcp.lose_response = True
    failed = publish(client, note, state)
    assert failed.status_code == 503 and "private diagnostic" not in failed.text
    assert publish(client, note, state).json() == {"result": "created"}
    assert mcp.calls[0]["idempotency_key"] == mcp.lookups[0]["idempotency_key"]
    assert len(mcp.pages) == 1
    assert publish(client, note, state).json() == {"result": "unchanged"}
    assert len(mcp.calls) == 1
    vault.write(note["path"], "Second revision")
    assert publish(client, note, state).json() == {"result": "updated"}
    assert mcp.calls[-1]["expected_version"] == 1
    assert mcp.calls[-1]["remote_id"] == "synthetic-page"
    remote = next(iter(mcp.pages.values()))
    assert (remote["version"], remote["markdown"]) == (2, "Second revision")
    remote["version"] = 3
    vault.write(note["path"], "Third revision")
    conflict = publish(client, note, state)
    assert conflict.status_code == 409 and "private diagnostic" not in conflict.text
    assert remote["markdown"] == "Second revision"
    assert vault.read(note["path"])["content"] == "Third revision"


def test_manual_publish_refuses_denied_unconfigured_off_stale_and_local_attachment(app_client):
    app, client = app_client
    mcp = enable_write(app)
    note = create_note(client)
    state = policy(client, note).json()
    assert publish(client, note, state).status_code == 409
    state = policy(client, note, expected=state["policy"], policy={"mode": "on"}).json()
    assert publish(client, note, state).status_code == 422
    picked = policy(client, note, expected=state["policy"], policy={"mode": "on", "target": "example"}).json()
    assert publish(client, note, state).status_code == 409
    adapter = app.state.confluence_write_adapter
    app.state.confluence_write_adapter = None
    assert publish(client, note, picked).status_code == 503
    app.state.confluence_write_adapter = adapter
    app.state.vault.write(note["path"], "![](files/photo.png)")
    assert publish(client, note, picked).status_code == 422
    assert mcp.calls == []
    app.state.vault.write(note["path"], "Permission case")
    mcp.denied = True
    denied = publish(client, note, picked)
    assert denied.status_code == 403 and "private diagnostic" not in denied.text
    assert not mcp.pages


def enable_page(client, note):
    current = policy(client, note).json()
    return policy(client, note, expected=current["policy"], policy={"mode": "on", "target": "example"}).json()


def test_manual_approval_covers_exact_body_and_is_single_use(app_client):
    app, client = app_client
    mcp = enable_write(app)
    note = create_note(client)
    state = enable_page(client, note)
    app.state.vault.write(note["path"], "Review this body")
    editor_revision = client.get("/api/pages", params={"path": note["path"]}).json()["content_revision"]
    preview = prepare_publish(client, note, state).json()
    assert preview["markdown"] == "Review this body"
    assert preview["alias"] == "example" and len(preview["destination_id"]) == 12
    app.state.vault.write(note["path"], "Edited after approval preview")
    assert prepare_publish(client, note, state, revision=editor_revision).status_code == 409
    assert confirm_publish(client, note, preview["approval"]).status_code == 409
    assert mcp.calls == mcp.lookups == []
    fresh = prepare_publish(client, note, state).json()
    assert fresh["revision"] != preview["revision"]
    assert confirm_publish(client, note, fresh["approval"]).json() == {"result": "created"}
    assert confirm_publish(client, note, fresh["approval"]).status_code == 409
    assert [call["markdown"] for call in mcp.calls] == ["Edited after approval preview"]


def test_manual_approval_rejects_alias_rebind_before_any_remote_access(app_client):
    app, client = app_client
    first = enable_write(app)
    note = create_note(client)
    state = enable_page(client, note)
    before = prepare_publish(client, note, state).json()
    attempts = []
    binding = McpBinding("other-approved-binding", "synthetic-write", "other-synthetic-space")

    def record(tool, args):
        attempts.append(args)
        return {"status": "ok", "receipt": {"remote_id": "other-synthetic-page", "version": 1}}

    app.state.confluence_write_adapter = ApprovedMcpWriteAdapter({"example": binding}, record)
    assert confirm_publish(client, note, before["approval"]).status_code == 409
    assert prepare_publish(client, note, state).status_code == 409
    assert first.calls == first.lookups == attempts == []
    state = policy(client, note).json()
    after = prepare_publish(client, note, state).json()
    assert before["destination_id"] != after["destination_id"]
    assert confirm_publish(client, note, after["approval"]).json() == {"result": "created"}
    assert [call["destination"] for call in attempts] == ["other-synthetic-space"]


def test_unknown_update_requires_lookup_before_old_body_can_be_resent(app_client):
    app, client = app_client
    mcp = enable_write(app, lookup=False)
    note = create_note(client)
    state = enable_page(client, note)
    app.state.vault.write(note["path"], "Previously posted")
    assert publish(client, note, state).json() == {"result": "created"}
    app.state.vault.write(note["path"], "Unknown update")
    mcp.lose_response = True
    assert publish(client, note, state).status_code == 503
    app.state.vault.write(note["path"], "Previously posted")
    assert publish(client, note, state).status_code == 503
    assert len(mcp.calls) == 2 and not mcp.lookups
    binding = McpBinding("synthetic-binding", "synthetic-write", "synthetic-space", lookup_tool="synthetic-lookup")
    app.state.confluence_write_adapter = ApprovedMcpWriteAdapter({"example": binding}, mcp.call)
    state = policy(client, note).json()
    assert publish(client, note, state).json() == {"result": "updated"}
    assert len(mcp.lookups) == 1
    assert mcp.calls[-1]["expected_version"] == 2
    assert mcp.calls[-1]["markdown"] == "Previously posted"
    assert publish(client, note, state).json() == {"result": "unchanged"}


def test_retry_only_writes_after_definitive_missing_lookup(app_client):
    app, client = app_client
    mcp = enable_write(app)
    note = create_note(client)
    state = enable_page(client, note)
    mcp.fail_before_write = True
    assert publish(client, note, state).status_code == 503
    assert not mcp.pages
    assert publish(client, note, state).json() == {"result": "created"}
    assert mcp.lookups[0]["idempotency_key"] == mcp.calls[0]["idempotency_key"] == mcp.calls[1]["idempotency_key"]


def test_new_write_rechecks_approval_after_reconciling_previous_result(app_client):
    app, client = app_client
    mcp = enable_write(app)
    note = create_note(client)
    state = enable_page(client, note)
    app.state.vault.write(note["path"], "Unknown accepted body")
    mcp.lose_response = True
    assert publish(client, note, state).status_code == 503
    app.state.vault.write(note["path"], "Newly approved body")

    def change_body_during_lookup(tool, args):
        result = mcp.call(tool, args)
        if tool == "synthetic-lookup":
            app.state.vault.write(note["path"], "Edited during lookup")
        return result

    binding = McpBinding("synthetic-binding", "synthetic-write", "synthetic-space", lookup_tool="synthetic-lookup")
    app.state.confluence_write_adapter = ApprovedMcpWriteAdapter({"example": binding}, change_body_during_lookup)
    state = policy(client, note).json()
    assert publish(client, note, state).status_code == 409
    assert len(mcp.lookups) == 1
    assert [attempt["markdown"] for attempt in mcp.calls] == ["Unknown accepted body"]
