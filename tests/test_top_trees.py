"""V-025: top-level trees can be added, renamed, reordered and trashed; the system trees keep their folders."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture()
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path / "db.sqlite", tmp_path / "vault")) as c:
        yield c


def make(client: TestClient, title: str, parent: str = "", body: str = "") -> str:
    r = client.post("/api/pages", json={"title": title, "parent": parent, "type": "note"})
    assert r.status_code == 200, r.text
    path = r.json()["path"]
    if body:
        assert client.put("/api/pages", params={"path": path}, json={"content": body}).status_code == 200
    return path


def roots(client: TestClient) -> list[str]:
    return [n["path"] for n in client.get("/api/pages/tree").json()["tree"]]


def test_add_rename_reorder_trash_and_restore_a_tree(client: TestClient) -> None:
    make(client, "일지")
    make(client, "MI 공정업무")
    new = make(client, "연구 개발")
    make(client, "하위", parent=new)
    assert roots(client) == ["일지", "MI 공정업무", "연구 개발"]
    renamed = client.patch("/api/pages", params={"path": new}, json={"title": "R&D 자료"})
    assert renamed.status_code == 200 and renamed.json()["path"] == "R&D 자료"
    assert (client.get("/api/pages", params={"path": "R&D 자료/하위"}).status_code) == 200
    # reorder: move the new tree to the front
    assert client.patch("/api/pages", params={"path": "R&D 자료"}, json={"order": -1}).status_code == 200
    assert roots(client)[0] == "R&D 자료"
    trashed = client.delete("/api/pages", params={"path": "R&D 자료"})
    assert trashed.status_code == 200 and "R&D 자료" not in roots(client)
    back = client.post("/api/pages/restore", json={"trashed": trashed.json()["trashed"], "original": "R&D 자료"})
    assert back.status_code == 200 and "R&D 자료" in roots(client)
    assert client.get("/api/pages", params={"path": "R&D 자료/하위"}).status_code == 200


@pytest.mark.parametrize("name,why", [
    ("", "이름을 입력"), ("   ", "이름을 입력"), ("a/b", "사용할 수 없는 문자"), ('a"b', "사용할 수 없는 문자"),
    (".숨김", "점"), ("끝점.", "점"), ("con", "예약"), ("가" * 41, "40자"),
])
def test_bad_tree_names_are_refused_on_add_and_rename(client: TestClient, name: str, why: str) -> None:
    make(client, "일지")
    make(client, "스터디")
    added = client.post("/api/pages", json={"title": name, "parent": "", "type": "note"})
    assert added.status_code == 400 and why in added.json()["error"]
    renamed = client.patch("/api/pages", params={"path": "스터디"}, json={"title": name})
    assert renamed.status_code == 400 and why in renamed.json()["error"]
    assert roots(client) == ["일지", "스터디"]


def test_duplicate_tree_names_are_refused_including_case_and_display_names(client: TestClient) -> None:
    make(client, "일지")
    make(client, "스터디")
    make(client, "Notes")
    assert client.post("/api/pages", json={"title": "스터디", "parent": "", "type": "note"}).status_code == 400
    assert client.post("/api/pages", json={"title": "notes", "parent": "", "type": "note"}).status_code == 400
    assert client.patch("/api/pages", params={"path": "Notes"}, json={"title": "스터디"}).status_code == 400
    assert client.patch("/api/pages", params={"path": "Notes"}, json={"title": "NOTES"}).status_code == 200  # itself, other case
    # a system tree's display name takes part: nobody else may use it
    assert client.put("/api/settings/root_titles", json={"value": json.dumps({"일지": "내 기록"})}).status_code == 200
    assert client.post("/api/pages", json={"title": "내 기록", "parent": "", "type": "note"}).status_code == 400


def test_system_trees_cannot_be_renamed_moved_or_trashed_but_may_be_reordered(client: TestClient) -> None:
    make(client, "일지")
    make(client, "MI 공정업무")
    make(client, "스터디")
    for tree in ("일지", "MI 공정업무"):
        assert client.patch("/api/pages", params={"path": tree}, json={"title": "다른 이름"}).status_code == 400
        assert client.patch("/api/pages", params={"path": tree}, json={"parent": "스터디"}).status_code == 400
        gone = client.delete("/api/pages", params={"path": tree})
        assert gone.status_code == 400 and "시스템 트리" in gone.json()["error"]
    assert client.patch("/api/pages", params={"path": "일지"}, json={"order": 9}).status_code == 200
    assert roots(client)[-1] == "일지"
    # a system tree cannot be tucked under another page either
    assert client.patch("/api/pages", params={"path": "MI 공정업무"}, json={"parent": "스터디"}).status_code == 400


def test_at_least_one_top_level_tree_stays(client: TestClient) -> None:
    make(client, "스터디")
    refused = client.delete("/api/pages", params={"path": "스터디"})
    assert refused.status_code == 400 and "최소 1개" in refused.json()["error"]
    make(client, "성과")
    assert client.delete("/api/pages", params={"path": "스터디"}).status_code == 200


def test_rename_impact_counts_path_links_and_rules_without_rewriting(client: TestClient) -> None:
    make(client, "일지")
    tree = make(client, "연구 개발")
    leaf = make(client, "계획", parent=tree)
    make(client, "메모", body="[[연구 개발/계획]] · [[계획]] · [[연구 개발]] · `[[연구 개발/계획]]`")
    month = client.get("/api/journal/2026-11").json()["path"]
    client.put("/api/journal/2026-11/30", json={"content": "- 참고 [[연구 개발/계획]]"})
    client.put("/api/settings/page_rules", json={"value": "[]"})
    body_before = client.get("/api/pages", params={"path": "메모"}).json()["content"]
    impact = client.get("/api/pages/rename-impact", params={"path": tree, "title": "R&D"}).json()
    # 메모: path link + tree title link = 2, 일지 month page: 1; the plain [[계획]] link keeps working
    assert impact["links"] == 3
    assert {p["path"]: p["count"] for p in impact["pages"]} == {"메모": 2, month: 1}
    assert impact["descendants"] == 1 and impact["rules"] == 0
    renamed = client.patch("/api/pages", params={"path": tree}, json={"title": "R&D"})
    assert renamed.status_code == 200
    assert client.get("/api/pages", params={"path": "메모"}).json()["content"] == body_before  # no bulk rewriting
    assert leaf and client.get("/api/pages", params={"path": "R&D/계획"}).status_code == 200
    assert client.get("/api/pages/rename-impact", params={"path": "일지/2026", "title": "x"}).status_code == 400
    assert client.get("/api/pages/rename-impact", params={"path": "R&D", "title": "일지"}).status_code == 400


def test_rename_impact_counts_placement_rules(client: TestClient) -> None:
    make(client, "일지")
    make(client, "연구 개발")
    rules = [{"conditions": [], "path": "연구 개발/{유형}"}]
    from app import db  # noqa: PLC0415
    db_path = client.app.state.db_path
    conn = db.connect(db_path)
    conn.execute("INSERT INTO settings (key, value) VALUES ('page_rules', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                 (json.dumps(rules, ensure_ascii=False),))
    conn.commit()
    conn.close()
    impact = client.get("/api/pages/rename-impact", params={"path": "연구 개발", "title": "R&D"}).json()
    assert impact["rules"] == 1


def test_display_names_only_change_the_sidebar_name_and_system_features_keep_working(client: TestClient) -> None:
    make(client, "스터디")
    shown = {"일지": "내 기록", "MI 공정업무": "공정"}
    assert client.put("/api/settings/root_titles", json={"value": json.dumps(shown)}).status_code == 200
    assert json.loads(client.get("/api/settings").json()["settings"]["root_titles"]) == shown
    # journal auto-creation still builds 일지/{연}/{연}-{월}; todo pages still land in MI 공정업무/...
    month = client.get("/api/journal/2026-12").json()
    assert month["path"] == "일지/2026/2026-12"
    assert client.put("/api/todos/page-rules", json={"rules": [], "fallback": "inbox"}).status_code == 200
    task = client.post("/api/todos", json={"title": "위치 확인"}).json()
    made = client.post(f"/api/todos/{task['id']}/page", json={})
    assert made.status_code in (200, 201), made.text
    assert made.json()["path"].startswith("MI 공정업무/할일"), made.json()["path"]
    assert roots(client).count("일지") == 1 and "내 기록" not in roots(client)
    for bad in ({"스터디": "x"}, {"일지": "a/b"}, {"일지": "스터디"}, {"일지": "공정", "MI 공정업무": "공정"}):
        assert client.put("/api/settings/root_titles", json={"value": json.dumps(bad)}).status_code == 400
    # empty or the real name resets the display name
    assert client.put("/api/settings/root_titles", json={"value": json.dumps({"일지": "일지", "MI 공정업무": ""})}).status_code == 200
    assert json.loads(client.get("/api/settings").json()["settings"]["root_titles"]) == {}


def _db_paths(client: TestClient) -> dict[str, list]:
    from app import db  # noqa: PLC0415

    conn = db.connect(client.app.state.db_path)
    try:
        return {
            "tasks": [(r["id"], r["page_path"]) for r in conn.execute("SELECT id, page_path FROM tasks ORDER BY id")],
            "evaluations": [(r["id"], r["page_path"]) for r in conn.execute("SELECT id, page_path FROM evaluations ORDER BY id")],
        }
    finally:
        conn.close()


def _evaluation(client: TestClient, parent: str) -> dict:
    res = client.post("/api/evaluations", json={
        "name": "합성 평가", "template_id": 1, "parent": parent,
        "equipment": [{"name": "EQ-A01"}], "lots": [{"lot_no": "LOT-TEST-001", "wafers": ["01"]}], "excluded": [],
    })
    assert res.status_code == 201, res.text
    return res.json()["evaluation"]


def test_trashing_and_restoring_a_tree_reconnects_database_page_paths(client: TestClient) -> None:
    """V-025 review: issue pages and evaluation boards keep their page_path through trash and restore (and follow renames)."""
    make(client, "일지")
    tree = make(client, "연구 개발")
    sub = make(client, "평가 모음", parent=tree)
    task = client.post("/api/todos", json={"title": "이슈 하나"}).json()
    made = client.post(f"/api/todos/{task['id']}/page", json={"override": {"kind": "folder", "path": sub}}).json()
    evaluation = _evaluation(client, sub)
    before = _db_paths(client)
    assert before["tasks"][0][1] == made["path"] and before["evaluations"][0][1] == evaluation["page_path"]
    assert made["path"].startswith(sub + "/") and evaluation["page_path"].startswith(sub + "/")
    # rename: the references follow the folder
    assert client.patch("/api/pages", params={"path": tree}, json={"title": "R&D"}).status_code == 200
    renamed = _db_paths(client)
    assert renamed["tasks"][0][1] == made["path"].replace("연구 개발", "R&D", 1)
    assert renamed["evaluations"][0][1] == evaluation["page_path"].replace("연구 개발", "R&D", 1)
    # trash: cleared; restore: reconnected to the very same paths
    trashed = client.delete("/api/pages", params={"path": "R&D"}).json()["trashed"]
    assert _db_paths(client) == {"tasks": [(task["id"], None)], "evaluations": [(evaluation["id"], None)]}
    back = client.post("/api/pages/restore", json={"trashed": trashed, "original": "R&D"})
    assert back.status_code == 200
    assert _db_paths(client) == renamed


def test_restore_under_a_new_name_points_the_references_at_the_new_path(client: TestClient) -> None:
    make(client, "일지")
    tree = make(client, "메모 트리")
    task = client.post("/api/todos", json={"title": "이슈"}).json()
    made = client.post(f"/api/todos/{task['id']}/page", json={"override": {"kind": "folder", "path": tree}}).json()
    trashed = client.delete("/api/pages", params={"path": tree}).json()["trashed"]
    make(client, "메모 트리")  # the name is taken again while the old one is in the trash
    back = client.post("/api/pages/restore", json={"trashed": trashed, "original": "메모 트리"}).json()
    assert back["path"] == "메모 트리 (2)"
    assert _db_paths(client)["tasks"] == [(task["id"], made["path"].replace("메모 트리", "메모 트리 (2)", 1))]


def test_rename_only_by_case_keeps_the_name_without_a_suffix(client: TestClient) -> None:
    make(client, "일지")
    make(client, "Notes")
    res = client.patch("/api/pages", params={"path": "Notes"}, json={"title": "NOTES"})
    assert res.status_code == 200 and res.json()["path"] == "NOTES"
    assert roots(client) == ["일지", "NOTES"]
    assert client.patch("/api/pages", params={"path": "NOTES"}, json={"title": "일지"}).status_code == 400  # another tree, any case
    assert client.patch("/api/pages", params={"path": "NOTES"}, json={"title": "notes"}).json()["path"] == "notes"


def test_rename_impact_counts_only_links_that_really_break(client: TestClient) -> None:
    """V-025 review: dangling, ambiguous, code, escaped and plain-title links are not counted; every real occurrence is."""
    make(client, "일지")
    tree = make(client, "연구 개발")
    make(client, "계획", parent=tree)
    make(client, "고유", parent=tree)
    make(client, "다른 곳")
    make(client, "계획", parent="다른 곳")  # two pages titled 계획: [[계획]] is ambiguous either way
    body = "\n".join([
        "[[연구 개발/계획]]",            # breaks (path link)
        "[[연구 개발/계획]] 또 한 번",    # breaks, counted again (each occurrence)
        "[[연구 개발]]",                 # breaks (the tree's own title)
        "[[고유]]",                      # still resolves by its unique title: not counted
        "[[계획]]",                      # ambiguous before and after: not counted
        "[[연구 개발/없는 페이지]]",       # already dangling: not counted
        "`[[연구 개발/계획]]`",           # code
        "\\[[연구 개발/계획]]",          # escaped
        "~~~md\n[[연구 개발/계획]]\n~~~", # fence
    ])
    make(client, "링크 모음", body=body)
    impact = client.get("/api/pages/rename-impact", params={"path": tree, "title": "R&D"}).json()
    assert impact["links"] == 3 and impact["pages_count"] == 1
    assert impact["pages"] == [{"path": "링크 모음", "title": "링크 모음", "count": 3, "retargeted": 0}]
    assert impact["retargeted"] == 0
    # a tree nobody links to reports nothing
    other = make(client, "스터디")
    assert client.get("/api/pages/rename-impact", params={"path": other, "title": "스터디2"}).json()["links"] == 0


def test_fold_state_follows_a_tree_rename(client: TestClient) -> None:
    make(client, "일지")
    tree = make(client, "연구 개발")
    leaf = make(client, "계획", parent=tree)
    client.put("/api/settings/memo_folds", json={"value": json.dumps({"p:" + leaf: ["h1|a|0"], "t:5": ["x"]})})
    assert client.patch("/api/pages", params={"path": tree}, json={"title": "R&D"}).status_code == 200
    folds = json.loads(client.get("/api/settings").json()["settings"]["memo_folds"])
    assert folds == {"p:R&D/계획": ["h1|a|0"], "t:5": ["x"]}


def test_rename_impact_also_reports_links_elsewhere_that_change_their_target(client: TestClient) -> None:
    """V-025 review: [[R&D]] in another tree points at 스터디/R&D today; after the rename the tree's folder 'R&D' wins."""
    make(client, "일지")
    tree = make(client, "연구 개발")
    make(client, "스터디")
    make(client, "R&D", parent="스터디")  # unique title "R&D": that is where [[R&D]] resolves today
    make(client, "읽기 노트", parent="스터디", body="[[R&D]] 와 [[연구 개발]] 그리고 [[스터디/R&D]]")
    impact = client.get("/api/pages/rename-impact", params={"path": tree, "title": "R&D"}).json()
    assert impact["links"] == 1          # [[연구 개발]] no longer resolves
    assert impact["retargeted"] == 1     # [[R&D]] silently points at the renamed tree now; [[스터디/R&D]] is a path: unchanged
    assert impact["pages"] == [{"path": "스터디/읽기 노트", "title": "읽기 노트", "count": 1, "retargeted": 1}]
    assert impact["pages_count"] == 1


def test_restore_does_not_attach_a_page_to_a_new_row_that_reused_the_id(client: TestClient) -> None:
    """V-025 review: the id of a deleted issue is handed to a new one; the old page must not become that new issue's page."""
    from app import db  # noqa: PLC0415

    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    old = client.post("/api/todos", json={"title": "옛 이슈"}).json()
    page = client.post(f"/api/todos/{old['id']}/page", json={"override": {"kind": "folder", "path": tree}}).json()["path"]
    trashed = client.delete("/api/pages", params={"path": tree}).json()["trashed"]
    conn = db.connect(client.app.state.db_path)  # the old issue is deleted, the next one takes its id (no AUTOINCREMENT)
    conn.execute("DELETE FROM tasks WHERE id = ?", (old["id"],))
    conn.execute("INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?, '새 이슈', '2030-01-01T00:00:00', '2030-01-01T00:00:00')",
                 (old["id"],))
    conn.commit()
    conn.close()
    back = client.post("/api/pages/restore", json={"trashed": trashed, "original": tree}).json()
    assert back["refs"]["reconnected"] == 0
    assert [(r["table"], r["id"]) for r in back["refs"]["skipped"]] == [("tasks", old["id"])]
    assert _db_paths(client)["tasks"] == [(old["id"], None)]   # the new issue got no page
    assert client.get("/api/pages", params={"path": page}).status_code == 200  # the page itself is back, unattached


def test_restore_reconnects_only_rows_that_are_still_the_same_and_empty(client: TestClient) -> None:
    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    a = client.post("/api/todos", json={"title": "하나"}).json()
    b = client.post("/api/todos", json={"title": "둘"}).json()
    pa = client.post(f"/api/todos/{a['id']}/page", json={"override": {"kind": "folder", "path": tree}}).json()["path"]
    pb = client.post(f"/api/todos/{b['id']}/page", json={"override": {"kind": "folder", "path": tree}}).json()["path"]
    trashed = client.delete("/api/pages", params={"path": tree}).json()["trashed"]
    other = make(client, "다른 곳")
    client.post(f"/api/todos/{b['id']}/page", json={"override": {"kind": "folder", "path": other}})  # b got a page of its own meanwhile
    back = client.post("/api/pages/restore", json={"trashed": trashed, "original": tree}).json()
    assert back["refs"]["reconnected"] == 1 and [r["id"] for r in back["refs"]["skipped"]] == [b["id"]]
    paths = dict(_db_paths(client)["tasks"])
    assert paths[a["id"]] == pa and paths[b["id"]].startswith(other + "/") and pb
