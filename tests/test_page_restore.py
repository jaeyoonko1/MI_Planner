"""V-010: sidebar "휴지통으로 이동" can be undone through POST /api/pages/restore."""
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app


@pytest.fixture()
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as c:
        yield c


def test_trash_then_restore_keeps_children_and_place(client) -> None:
    client.post("/api/pages", json={"parent": "", "title": "남는 트리", "type": "note"})  # a tree always stays (V-025)
    parent = client.post("/api/pages", json={"parent": "", "title": "상위", "type": "note"}).json()
    child = client.post("/api/pages", json={"parent": parent["path"], "title": "하위", "type": "note"}).json()
    client.put("/api/pages", params={"path": child["path"]}, json={"content": "본문 TEST"})
    trashed = client.delete("/api/pages", params={"path": parent["path"]}).json()["trashed"]
    assert [n["title"] for n in client.get("/api/pages/tree").json()["tree"]] == ["남는 트리"]
    back = client.post("/api/pages/restore", json={"trashed": trashed, "original": parent["path"]})
    assert back.status_code == 200 and back.json()["path"] == parent["path"]
    tree = client.get("/api/pages/tree").json()["tree"]
    shown = {n["title"]: n for n in tree}
    assert set(shown) == {"남는 트리", "상위"} and [c["title"] for c in shown["상위"]["children"]] == ["하위"]
    assert client.get("/api/pages", params={"path": child["path"]}).json()["content"] == "본문 TEST"


def test_restore_rejects_paths_outside_the_trash(client) -> None:
    page = client.post("/api/pages", json={"parent": "", "title": "그대로", "type": "note"}).json()
    res = client.post("/api/pages/restore", json={"trashed": page["path"], "original": "x"})
    assert res.status_code == 404


@pytest.mark.parametrize("first_access", ["read", "write"])
def test_restored_page_cannot_change_memo_of_issue_with_a_different_page(client, first_access) -> None:
    def checked(response):
        assert response.is_success, response.text
        return response.json()

    tree = checked(client.post("/api/pages", json={"title": "테스트 트리"}))["path"]
    folder = checked(client.post("/api/pages", json={"parent": tree, "title": "옛 폴더"}))["path"]
    old_issue = checked(client.post("/api/todos", json={"title": "같은 제목", "note": "옛 메모"}))
    todo = f"/api/todos/{old_issue['id']}"
    old_page = checked(client.post(f"{todo}/page", json={
        "override": {"kind": "folder", "path": folder},
    }))["path"]
    # A legacy page without the marker also tries to merge on its first GET.
    client.app.state.vault.set_meta(old_page, memo_unified=None)
    trashed = checked(client.delete("/api/pages", params={"path": folder}))["trashed"]
    checked(client.delete(todo))
    new_issue = checked(client.post("/api/todos", json={"title": "같은 제목", "note": "새 메모"}))
    assert new_issue["id"] == old_issue["id"]
    new_page = checked(client.post(f"{todo}/page", json={
        "override": {"kind": "folder", "path": tree},
    }))["path"]
    checked(client.post("/api/pages/restore", json={"trashed": trashed, "original": folder}))

    assert new_issue["issue_uid"] != old_issue["issue_uid"]
    current = checked(client.get("/api/pages", params={"path": new_page}))
    shared = {"path": new_page, "page_uid": current["meta"]["page_uid"]}
    other = checked(client.post("/api/todos", json={"title": "Observer", "note": "Independent", "page_links": [shared]}))
    restored = checked(client.get("/api/todos/page-candidates", params={"q": old_page}))["items"][0]
    checked(client.post(f"{todo}/pages", json=[restored]))

    params = {"path": old_page.replace("/", "\\")}
    if first_access == "write":
        checked(client.put("/api/pages", params=params, json={"content": "옛 페이지 편집"}))
    page = checked(client.get("/api/pages", params=params))
    assert page["content"] == ("옛 페이지 편집" if first_access == "write" else "옛 메모")
    with closing(db.connect(client.app.state.db_path)) as conn:
        stored = conn.execute("SELECT page_path, note FROM tasks WHERE id = ?", (new_issue["id"],)).fetchone()
        assert (stored["page_path"], stored["note"]) == (new_page, "새 메모")
    assert checked(client.get("/api/pages", params={"path": new_page}))["content"] == "새 메모"

    # The real page still writes through when requested using a path alias.
    checked(client.put("/api/pages", params={"path": new_page.replace("/", "\\")},
                       json={"content": "새 페이지 편집"}))
    with closing(db.connect(client.app.state.db_path)) as conn:
        stored_note = conn.execute("SELECT note FROM tasks WHERE id = ?", (new_issue["id"],)).fetchone()
        assert stored_note["note"] == "새 페이지 편집"
        observer = conn.execute("SELECT page_path, note FROM tasks WHERE id = ?", (other["id"],)).fetchone()
        assert tuple(observer) == (None, "Independent")
