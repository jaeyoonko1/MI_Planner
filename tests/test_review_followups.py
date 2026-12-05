import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app

_SAMPLE = json.loads((Path(__file__).parents[1] / "web/js/data-review-samples.json").read_text(encoding="utf-8"))[0]
_KEY = ["sample_records", "local-demo", "series-a", "1", "1", "sample-reading"]
_EVIDENCE = f"```sample-evidence-v1\n{json.dumps(_SAMPLE)}\n```\n"
_BODY = "# Original records\n\n" + _EVIDENCE


@pytest.fixture()
def client(tmp_path):
    with TestClient(create_app(tmp_path / "test.db", tmp_path / "vault")) as client:
        yield client


def page(client, content=_BODY):
    path = client.post("/api/pages", json={"title": "Review source"}).json()["path"]
    client.put("/api/pages", params={"path": path}, json={"content": content}).raise_for_status()
    return client.get("/api/pages", params={"path": path}).json()


def request_for(source, **changes):
    return {"path": source["path"], "page_uid": source["meta"]["page_uid"],
            "content_revision": source["content_revision"], "record_key": _KEY,
            "title": "Inspect sample result", **changes}


def test_create_under_selected_parent_and_round_trip_without_changing_source(client):
    source = page(client)
    parent = client.post("/api/todos", json={"title": "Parent"}).json()
    result = client.post("/api/todos/review-followups", json=request_for(source, parent_task_id=parent["id"]))
    assert result.status_code == 201, result.text
    task = result.json()["task"]
    assert task["parent_task_id"] == parent["id"]
    assert task["page_path"] is None
    assert "데이터 버전 1" in task["note"]
    assert "sample_records/local-demo/series-a" in task["note"]
    assert "sample-reading" in task["note"]
    from_task = client.get(f"/api/todos/{task['id']}/pages").json()["items"]
    assert [(item["page_path"], item["page_uid"], item["available"]) for item in from_task] == [
        (source["path"], source["meta"]["page_uid"], True),
    ]
    from_page = client.get("/api/search/references", params={"path": source["path"]}).json()["issues"]
    assert [item["id"] for item in from_page] == [task["id"]]
    fresh = client.get("/api/pages", params={"path": source["path"]}).json()
    assert fresh["content"] == _BODY
    assert fresh["content_revision"] == source["content_revision"]


def test_simultaneous_requests_and_lost_response_return_one_task(client):
    payload = request_for(page(client))
    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(workers.map(lambda _: client.post("/api/todos/review-followups", json=payload), range(2)))
    assert sorted(result.status_code for result in responses) == [200, 201]
    task = responses[0].json()["task"]
    retry = client.post("/api/todos/review-followups", json={**payload, "title": "Late second click"})
    assert retry.status_code == 200
    assert retry.json() == {"task": task, "created": False}
    assert len(client.get("/api/todos").json()["items"]) == 1


def test_content_change_and_identity_mismatch_reject_without_task_or_source_write(client):
    source = page(client)
    changed = _BODY + "\nAnother edit\n"
    client.put("/api/pages", params={"path": source["path"]}, json={"content": changed}).raise_for_status()
    rejected = client.post("/api/todos/review-followups", json=request_for(source))
    assert rejected.status_code == 409
    fresh = client.get("/api/pages", params={"path": source["path"]}).json()
    reused = client.post("/api/todos/review-followups", json=request_for(fresh, page_uid="other-page"))
    assert reused.status_code == 409
    assert client.get("/api/pages", params={"path": source["path"]}).json()["content"] == changed
    assert not client.get("/api/todos").json()["items"]


def test_retry_after_deletion_never_reuses_task_identity(client):
    source = page(client)
    payload = request_for(source)
    task = client.post("/api/todos/review-followups", json=payload).json()["task"]
    client.delete(f"/api/todos/{task['id']}").raise_for_status()
    unrelated = client.post("/api/todos", json={"title": "Unrelated"}).json()
    assert unrelated["issue_uid"] != task["issue_uid"]
    assert client.post("/api/todos/review-followups", json=payload).status_code == 410
    assert [item["id"] for item in client.get("/api/todos").json()["items"]] == [unrelated["id"]]
    assert client.get("/api/pages", params={"path": source["path"]}).json()["content"] == _BODY


@pytest.mark.parametrize("content", [_EVIDENCE * 2, "~~~text\n" + _EVIDENCE + "~~~\n", "<!--\n" + _EVIDENCE + "-->\n"])
def test_unverified_evidence_creates_no_task(client, content):
    source = page(client, content)
    response = client.post("/api/todos/review-followups", json=request_for(source))
    assert response.status_code == 409
    assert not client.get("/api/todos").json()["items"]


@pytest.mark.parametrize(("field", "value"), [
    ("queryId", "unapproved-query"),
    ("adapterId", "sample_documents"),
    ("instanceId", "other-instance"),
    ("originalId", "unapproved-source"),
    ("version", "99"),
    ("dataVersion", "99"),
    ("url", "https://example.invalid/unapproved"),
])
def test_unapproved_source_or_query_has_zero_writes(client, field, value):
    sample = deepcopy(_SAMPLE)
    if field in sample:
        sample[field] = value
    else:
        sample["source"][field] = value
    citation = sample["source"]
    key = [citation[name] for name in ("adapterId", "instanceId", "originalId", "version")]
    key.extend([sample["dataVersion"], sample["queryId"]])
    source = page(client, f"```sample-evidence-v1\n{json.dumps(sample)}\n```\n")
    folder = client.app.state.vault.root / source["path"]
    original = {item.name: item.read_bytes() for item in folder.iterdir()}

    response = client.post("/api/todos/review-followups", json=request_for(source, record_key=key))
    assert response.status_code == 409
    assert {item.name: item.read_bytes() for item in folder.iterdir()} == original
    conn = db.connect(client.app.state.db_path)
    try:
        assert conn.execute("SELECT count(*) FROM tasks").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM issue_page_links").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM settings WHERE key LIKE 'review_followup:%'").fetchone()[0] == 0
    finally:
        conn.close()
