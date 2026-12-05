"""Scheduling and attachment coverage using the released manual approval endpoints."""
from datetime import datetime

from app.confluence_publish_executor import ApprovedMcpWriteAdapter, McpBinding
from app.confluence_publish_queue import Job, PublishQueue, SEOUL, due_at
from app.main import create_app
from app.routers import confluence_publish as router
from test_confluence_publish import (
    SyntheticMcp, confirm_publish, create_note, enable_page, policy, prepare_publish, publish,
)
from test_confluence_publish import app_client as release_app_client

publish_client = release_app_client


class StagingMcp(SyntheticMcp):
    def __init__(self):
        super().__init__()
        self.stages = []
        self.refs = {}
        self.fail_stage = None
        self.offline = False
        self.lookup_unavailable = False
        self.after_lookup = None

    def call(self, tool, args):
        if self.offline or (tool == "synthetic-lookup" and self.lookup_unavailable):
            raise ConnectionError("Synthetic offline")
        if tool == "synthetic-stage":
            self.stages.append(args)
            ref = self.refs.setdefault(args["idempotency_key"], f"ref-{len(self.refs) + 1}")
            if self.fail_stage == args["name"]:
                self.fail_stage = None
                raise ConnectionError("Synthetic staging response lost")
            return {"status": "ok", "ref": ref}
        result = super().call(tool, args)
        if tool == "synthetic-lookup" and self.after_lookup:
            self.after_lookup()
        return result


def bind(app, mcp=None, *, lookup=True, identity="synthetic-binding"):
    mcp = mcp or StagingMcp()
    app.state.confluence_config.write_text('{"confluence_publish":{"targets":{"example":{}}}}', encoding="utf-8")
    binding = McpBinding(identity, "synthetic-write", "synthetic-space",
                         lookup_tool="synthetic-lookup" if lookup else None, attachment_tool="synthetic-stage")
    app.state.confluence_write_adapter = ApprovedMcpWriteAdapter({"example": binding}, mcp.call)
    return mcp


def restart(app, mcp):
    restarted = create_app(app.state.db_path, app.state.vault.root)
    restarted.state.confluence_config = app.state.confluence_config
    bind(restarted, mcp)
    return restarted


def save_note(client, note, text):
    response = client.put("/api/pages", params={"path": note["path"]}, json={"content": text})
    assert response.is_success


def set_schedule(client, note, schedule, time=None):
    state = policy(client, note).json()
    response = policy(client, note, expected=state["policy"],
                      policy={"mode": "on", "target": "example", "schedule": schedule, "daily_time": time},
                      binding_revision=state["binding_revision"])
    assert response.is_success
    return response.json()


def current_due(client, note):
    return policy(client, note).json()["queue"]["due"]


def test_seoul_deadlines():
    eight = datetime(2026, 1, 3, 8, tzinfo=SEOUL).timestamp()
    assert due_at("daily", "08:15", eight) == eight + 900
    assert due_at("daily", "08:15", eight + 901) == eight + 900 + 86400
    assert due_at("idle_5m", "08:15", eight) == eight + 300


def test_late_manual_failure_cannot_replace_newer_automatic_reservation(tmp_path):
    queue = PublishQueue(tmp_path)
    latest = Job(page_uid="example", path="Note", target="example", revision="latest",
                 schedule="on_save", daily_time="09:00", due=20, issued_at=20)
    queue.enqueue(latest)
    queue.enqueue(latest.model_copy(update={"revision": "older", "schedule": "manual", "issued_at": 10, "due": 25}))
    assert queue.job("example") == latest


def test_duplicate_reservations_and_offline_restart(publish_client, monkeypatch):
    app, client = publish_client
    mcp = bind(app)
    now = 1000
    monkeypatch.setattr(router, "time", lambda: now)
    note = create_note(client)
    assert set_schedule(client, note, "idle_5m")["automatic_ready"]
    assert policy(client, note).json()["queue"] is None
    save_note(client, note, "First body")
    now += 100
    save_note(client, note, "Latest body")
    now += 60
    save_note(client, note, "Latest body")
    due = current_due(client, note)
    assert due == 1400
    router.run_publish_tick(app, due - 1)
    assert not mcp.calls
    mcp.offline = True
    router.run_publish_tick(app, due)
    assert policy(client, note).json()["queue"]["status"] == "offline"
    mcp.offline = False
    resumed = restart(app, mcp)
    router.run_publish_tick(resumed, current_due(client, note))
    router.run_publish_tick(resumed, due + 1000)
    assert [call["markdown"] for call in mcp.calls] == ["Latest body"]
    assert len(mcp.lookups) == 1
    assert policy(client, note).json()["queue"]["status"] == "done"


def test_rebound_alias_cannot_gain_automatic_writes_from_a_new_save(publish_client):
    app, client = publish_client
    first = bind(app)
    note = create_note(client)
    state = set_schedule(client, note, "on_save")
    save_note(client, note, "Before rebind")
    due = current_due(client, note)
    other = bind(app, identity="different-approved-binding")
    stale = policy(client, note, expected=state["policy"], policy=state["policy"],
                   binding_revision=state["binding_revision"])
    assert stale.status_code == 409
    assert policy(client, note, expected=state["policy"], policy=state["policy"]).status_code == 409
    save_note(client, note, "After rebind")
    router.run_publish_tick(app, due)
    assert policy(client, note).json()["queue"]["status"] == "cancelled"
    assert not first.calls and not other.calls
    assert set_schedule(client, note, "on_save")["automatic_ready"]
    save_note(client, note, "After explicit setting")
    router.run_publish_tick(app, current_due(client, note))
    assert [call["markdown"] for call in other.calls] == ["After explicit setting"]


def test_old_receipt_and_partial_attachment_staging_survive_restart(publish_client):
    app, client = publish_client
    mcp = bind(app)
    note = create_note(client)
    state = enable_page(client, note)
    vault = app.state.vault
    vault.write(note["path"], "Initial text")
    assert publish(client, note, state).json() == {"result": "created"}
    first = vault.save_file(note["path"], "one.png", b"one")
    second = vault.save_file(note["path"], "two.png", b"two")
    vault.write(note["path"], f"![first]({first})\n![again]({first})\n  - ![second]({second})")
    prepared = prepare_publish(client, note, state).json()
    assert prepared["attachments"] == [first.split("/")[-1], second.split("/")[-1]]
    mcp.fail_stage = prepared["attachments"][1]
    assert confirm_publish(client, note, prepared["approval"]).status_code == 503
    assert len(mcp.stages) == 2 and len(mcp.calls) == 1
    resumed = restart(app, mcp)
    router.run_publish_tick(resumed, current_due(client, note))
    assert len(mcp.stages) == 3
    assert mcp.stages[1]["idempotency_key"] == mcp.stages[2]["idempotency_key"]
    assert len(mcp.refs) == 2 and len(mcp.calls) == 2
    assert mcp.calls[-1]["expected_version"] == 1
    assert mcp.calls[-1]["remote_id"] == "synthetic-page"
    assert set(mcp.calls[-1]["attachments"]) == set(prepared["attachments"])


def test_existing_unknown_blocks_both_stage_and_body_until_lookup_and_recheck(publish_client):
    app, client = publish_client
    mcp = bind(app)
    note = create_note(client)
    state = enable_page(client, note)
    vault = app.state.vault
    vault.write(note["path"], "Initial text")
    assert publish(client, note, state).json() == {"result": "created"}
    vault.write(note["path"], "Accepted before lost response")
    mcp.lose_response = True
    assert publish(client, note, state).status_code == 503
    marker, = (vault.root / ".confluence-publish").glob("*.unknown")
    marker_before = marker.read_bytes()
    file = vault.save_file(note["path"], "attachment.png", b"approved")
    vault.write(note["path"], f"![]({file})")

    # No approved lookup on a host still leaves the exact released marker intact.
    bind(app, mcp, lookup=False)
    assert publish(client, note, policy(client, note).json()).status_code == 503
    assert marker.read_bytes() == marker_before and len(mcp.calls) == 2 and not mcp.stages
    bind(app, mcp)
    state = policy(client, note).json()
    mcp.lookup_unavailable = True
    assert publish(client, note, state).status_code == 503
    assert marker.read_bytes() == marker_before and len(mcp.calls) == 2 and not mcp.stages
    mcp.lookup_unavailable = False

    # Read-only reconciliation succeeds, then an edit invalidates the approved snapshot.
    mcp.after_lookup = lambda: vault.write(note["path"], f"Changed while looking up\n![]({file})")
    assert publish(client, note, state).status_code == 409
    assert not marker.exists() and len(mcp.calls) == 2 and not mcp.stages
    mcp.after_lookup = None
    assert publish(client, note, state).json() == {"result": "updated"}
    assert len(mcp.stages) == 1 and mcp.calls[-1]["expected_version"] == 2


def test_attachment_bytes_are_bound_to_the_one_time_approval(publish_client):
    app, client = publish_client
    mcp = bind(app)
    note = create_note(client)
    state = enable_page(client, note)
    vault = app.state.vault
    file = vault.save_file(note["path"], "example.png", b"before")
    vault.write(note["path"], f"![]({file})")
    prepared = prepare_publish(client, note, state).json()
    vault.file_path(note["path"], file.split("/")[-1]).write_bytes(b"after")
    assert confirm_publish(client, note, prepared["approval"]).status_code == 409
    assert not mcp.stages and not mcp.calls and not mcp.lookups

def test_policy_response_binds_new_target_selection(publish_client):
    app, client = publish_client
    mcp = bind(app)
    app.state.confluence_config.write_text(
        '{"confluence_publish":{"targets":{"example":{},"second":{}}}}', encoding="utf-8",
    )
    first = McpBinding("one", "synthetic-write", "synthetic-first")
    second = McpBinding("two", "synthetic-write", "synthetic-second")
    app.state.confluence_write_adapter = ApprovedMcpWriteAdapter(
        {"example": first, "second": second}, mcp.call,
    )
    note = create_note(client)
    state = set_schedule(client, note, "on_save")
    change = {"mode": "on", "target": "second", "schedule": "on_save"}
    assert policy(client, note, expected=state["policy"], policy=change).status_code == 409
    token = state["target_binding_revisions"]["second"]
    response = policy(client, note, expected=state["policy"], policy=change, binding_revision=token)
    assert response.is_success
    assert response.json()["automatic_ready"] and response.json()["target"] == "second"
    assert not mcp.calls


def test_linked_memo_reports_queue_failure_after_persisting_note(publish_client):
    app, client = publish_client
    mcp = bind(app)
    note = create_note(client)
    task = client.post("/api/todos", json={"title": "Queue warning fixture", "page_path": note["path"]})
    assert task.is_success
    assert set_schedule(client, note, "on_save")["automatic_ready"]
    queue = app.state.vault.root / ".confluence-publish-jobs"
    queue.write_text("synthetic unavailable queue", encoding="utf8")
    url = f"/api/todos/{task.json()['id']}"
    saved = client.patch(url, json={"note": "Linked memo body"})
    assert saved.is_success and saved.json()["publish_queue_error"]
    assert client.get(url).json()["note"] == "Linked memo body"
    assert client.get("/api/pages", params={"path": note["path"]}).json()["content"] == "Linked memo body"
    assert not mcp.calls
