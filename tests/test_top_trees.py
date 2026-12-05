"""V-025: top-level trees can be added, renamed, reordered and trashed; the system trees keep their folders."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from journal_api import put_day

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
    put_day(client, "/api/journal/2026-11/30", json={"content": "- 참고 [[연구 개발/계획]]"})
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


def test_tree_with_issue_or_evaluation_pages_cannot_be_deleted_but_follows_renames(client: TestClient) -> None:
    """V-025 (A): issue pages and evaluation boards inside a tree block its deletion, in the API too; renames keep following."""
    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    sub = make(client, "평가 모음", parent=tree)
    task = client.post("/api/todos", json={"title": "이슈 하나"}).json()
    made = client.post(f"/api/todos/{task['id']}/page", json={"override": {"kind": "folder", "path": sub}}).json()
    evaluation = _evaluation(client, sub)
    # rename: the database references follow the folder
    assert client.patch("/api/pages", params={"path": tree}, json={"title": "R&D"}).status_code == 200
    now = _db_paths(client)
    assert now["tasks"][0][1] == made["path"].replace("연구 개발", "R&D", 1)
    assert now["evaluations"][0][1] == evaluation["page_path"].replace("연구 개발", "R&D", 1)
    # delete: refused with the reason and the titles, nothing moved to the trash
    refused = client.delete("/api/pages", params={"path": "R&D"})
    assert refused.status_code == 409
    message = refused.json()["error"]
    assert "이슈·평가 페이지 2개가 있어 지울 수 없어요. 먼저 옮기세요" in message and "이슈 하나" in message and "합성 평가" in message
    assert "R&D" in roots(client) and _db_paths(client) == now
    # the sidebar learns about it up front
    blocked = client.get("/api/pages/tree-blockers").json()["blocked"]
    assert list(blocked) == ["R&D"] and blocked["R&D"]["count"] == 2 and blocked["R&D"]["message"] == message
    assert {(i["kind"], i["title"]) for i in blocked["R&D"]["items"]} == {("이슈", "이슈 하나"), ("평가", "합성 평가")}


def test_tree_without_such_pages_can_be_deleted_and_restored(client: TestClient) -> None:
    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    make(client, "하위", parent=tree, body="본문")
    assert client.get("/api/pages/tree-blockers").json()["blocked"] == {}
    trashed = client.delete("/api/pages", params={"path": tree})
    assert trashed.status_code == 200 and tree not in roots(client)
    back = client.post("/api/pages/restore", json={"trashed": trashed.json()["trashed"], "original": tree})
    assert back.status_code == 200 and tree in roots(client)
    assert client.get("/api/pages", params={"path": tree + "/하위"}).json()["content"] == "본문"


def test_tree_becomes_deletable_once_its_issue_page_is_moved_out(client: TestClient) -> None:
    make(client, "일지")
    keep = make(client, "남는 트리")
    tree = make(client, "연구 개발")
    task = client.post("/api/todos", json={"title": "옮길 이슈"}).json()
    made = client.post(f"/api/todos/{task['id']}/page", json={"override": {"kind": "folder", "path": tree}}).json()["path"]
    assert client.delete("/api/pages", params={"path": tree}).status_code == 409
    moved = client.patch("/api/pages", params={"path": made}, json={"parent": keep})
    assert moved.status_code == 200
    assert _db_paths(client)["tasks"] == [(task["id"], moved.json()["path"])]
    assert list(client.get("/api/pages/tree-blockers").json()["blocked"]) == [keep]  # it blocks the tree it moved into now
    assert client.delete("/api/pages", params={"path": keep}).status_code == 409
    assert client.delete("/api/pages", params={"path": tree}).status_code == 200


def test_old_trash_refs_setting_is_harmless(client: TestClient) -> None:
    """Trashes made before this rule may have left a settings row `trash_refs`; nothing reads it any more."""
    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    from app import db  # noqa: PLC0415

    conn = db.connect(client.app.state.db_path)
    conn.execute("INSERT INTO settings (key, value) VALUES ('trash_refs', ?)", (json.dumps({".trash/x": {"original": tree, "refs": [{"table": "tasks", "id": 1, "path": tree}]}}),))
    conn.commit()
    conn.close()
    trashed = client.delete("/api/pages", params={"path": tree}).json()["trashed"]
    assert client.post("/api/pages/restore", json={"trashed": trashed, "original": tree}).status_code == 200
    assert "trash_refs" not in client.get("/api/settings").json()["settings"]


def test_tree_delete_check_and_trash_share_the_page_lock(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """V-025 race: an issue page attached right after the check must not be cut loose by the delete that already passed it."""
    import threading  # noqa: PLC0415

    from app import top_trees  # noqa: PLC0415

    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    task = client.post("/api/todos", json={"title": "경쟁 이슈"}).json()
    real = top_trees.blocking_pages
    seen: dict = {}

    def check_then_race(conn, path):
        found = real(conn, path)  # nothing attached yet: the answer a stale check would act on
        if "thread" not in seen:
            def attach() -> None:
                seen["res"] = client.post(f"/api/todos/{task['id']}/page", json={"override": {"kind": "folder", "path": tree}})
            seen["thread"] = threading.Thread(target=attach)
            seen["thread"].start()
            seen["thread"].join(1.5)  # without the shared lock the page is attached right here, between check and trash
        return found

    monkeypatch.setattr(top_trees, "blocking_pages", check_then_race)
    deleted = client.delete("/api/pages", params={"path": tree})
    seen["thread"].join(15)
    assert deleted.status_code in (200, 409)
    assert seen["res"].status_code in (200, 201)
    final = _db_paths(client)["tasks"][0][1]
    # whichever request won, the issue ends up with a page that exists; it is never left pointing at nothing
    assert final is not None, "the delete cut the issue loose from its page"
    assert client.get("/api/pages", params={"path": final}).status_code == 200


def test_task_api_page_path_writes_take_the_page_lock(client: TestClient) -> None:
    """An explicit page_path in the task API is written under the vault lock (the same one the tree delete holds)."""
    import threading  # noqa: PLC0415

    make(client, "일지")
    make(client, "남는 트리")
    page = make(client, "페이지", parent="남는 트리")
    task = client.post("/api/todos", json={"title": "잠금 확인"}).json()
    vault = client.app.state.vault
    result: dict = {}
    with vault.content_lock():
        t = threading.Thread(target=lambda: result.setdefault("r", client.patch(f"/api/todos/{task['id']}", json={"page_path": page})))
        t.start()
        t.join(0.8)
        assert t.is_alive(), "the PATCH did not wait for the lock"
    t.join(10)
    assert result["r"].status_code == 200


def test_waiting_task_request_is_refused_when_the_tree_was_deleted_first(client: TestClient) -> None:
    """V-025 last: POST/PATCH /api/todos with a page_path that no longer exists (deleted while the request waited) is refused."""
    import threading  # noqa: PLC0415

    make(client, "일지")
    make(client, "남는 트리")
    tree = make(client, "연구 개발")
    leaf = make(client, "하위", parent=tree)
    task = client.post("/api/todos", json={"title": "기다리는 이슈"}).json()
    vault = client.app.state.vault
    results: dict = {}

    def patch_it() -> None:
        results["patch"] = client.patch(f"/api/todos/{task['id']}", json={"page_path": leaf})

    def create_it() -> None:
        results["post"] = client.post("/api/todos", json={"title": "기다리는 새 이슈", "page_path": leaf})

    with vault.content_lock():  # both requests queue behind the lock ...
        threads = [threading.Thread(target=patch_it), threading.Thread(target=create_it)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(0.6)
            assert t.is_alive()
        vault.delete(tree)  # ... and the tree is gone before they get it
    for t in threads:
        t.join(10)
    for key in ("patch", "post"):
        assert results[key].status_code == 409 and "페이지가 없어요" in results[key].json()["error"], results[key].text
    assert [row for row in _db_paths(client)["tasks"] if row[1]] == []   # nothing recorded
    # an existing page is still accepted
    ok = client.patch(f"/api/todos/{task['id']}", json={"page_path": "남는 트리"})
    assert ok.status_code == 200 and _db_paths(client)["tasks"][0][1] == "남는 트리"
    # and clearing a page_path never needs the page
    assert client.patch(f"/api/todos/{task['id']}", json={"page_path": None}).status_code == 200
