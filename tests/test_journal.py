import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from journal_api import day_revision, put_day

from app import cli, journal, vault
from app.main import create_app
from app.vault import Vault

SAMPLE = """## 2026-11-24
- [ ] 3곳 평가 Lot2 리뷰 요청
- 설비 A 레시피 문의 회신

## 2026-11-02
- 월요일 메모
"""


def test_parse_and_render_roundtrip() -> None:
    pre, days = journal.parse(SAMPLE)
    assert pre == ""
    assert list(days) == ["2026-11-24", "2026-11-02"]
    assert days["2026-11-02"] == "- 월요일 메모"
    out = journal.render(pre, days)
    assert out.index("2026-11-02") < out.index("2026-11-24")  # sorted by date
    assert journal.parse(out) == (pre, days)


def test_day_image_stages_managed_bytes_before_revision_guarded_body_save(client) -> None:
    day = "2026-11-24"
    url = "/api/journal/2026-11/24"
    pixels = b"\x89PNG\r\n\x1a\n" + b"0" * 16
    revision = day_revision(client, day)
    params = {"name": "합성.png", "expected_revision": revision}
    assert client.post(url + "/images", params=params, content=b"").status_code == 400
    uploaded = client.post(url + "/images", params=params, content=pixels)
    assert uploaded.status_code == 200, uploaded.text
    name = uploaded.json()["file"].split("/")[1]
    assert day_revision(client, day) == revision

    content = f"기록\n![](files/{name})"
    saved = client.put(url, json={"content": content, "expected_revision": revision})
    assert saved.json()["content"] == content
    assert client.get("/api/journal/2026-11").json()["days"][day] == content
    fetched = client.get("/api/pages/file", params={"path": "일지/2026/2026-11", "name": name})
    assert fetched.content == pixels
    assert client.post(url + "/images", params=params, content=pixels).status_code == 409
    assert client.put(url, json={"content": "오래된 초안", "expected_revision": revision}).status_code == 409
    assert client.get("/api/journal/2026-11").json()["days"][day] == content
    folder = client.app.state.vault.root / "일지" / "2026" / "2026-11" / "files"
    assert [p.name for p in folder.iterdir()] == [name]


def test_non_date_headings_and_fences_stay_in_body() -> None:
    text = "intro\n\n## 2026-11-03\n## 메모\n```\n## 2026-11-09\n```\nend\n"
    pre, days = journal.parse(text)
    assert pre == "intro"
    assert list(days) == ["2026-11-03"]
    assert "## 2026-11-09" in days["2026-11-03"] and "## 메모" in days["2026-11-03"]


def test_set_day_replace_insert_remove() -> None:
    text = journal.set_day(SAMPLE, "2026-11-24", "- 바뀐 내용")
    assert "바뀐 내용" in text and "Lot2" not in text
    text = journal.set_day(text, "2026-11-10", "- 새 날")
    assert list(journal.parse(text)[1]) == ["2026-11-02", "2026-11-10", "2026-11-24"]
    text = journal.set_day(text, "2026-11-10", "  \n")
    assert "2026-11-10" not in text
    assert journal.set_day("", "2026-11-01", "") == ""


@pytest.fixture()
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as c:
        c.vault_dir = tmp_path / "vault"  # type: ignore[attr-defined]
        yield c


def test_get_month_auto_creates_pages(client) -> None:
    r = client.get("/api/journal/2026-11").json()
    assert (r["month"], r["path"], r["days"], r["tasks"]) == ("2026-11", "일지/2026/2026-11", {}, {})
    assert len(r["revisions"]) == 30 and len(set(r["revisions"].values())) == 30
    tree = client.get("/api/pages/tree").json()["tree"]
    month = tree[0]["children"][0]["children"][0]
    assert (month["type"], month["title"]) == ("journal", "2026년 11월")


def test_existing_month_read_rejects_deleted_and_replaced_paths_without_writes(client) -> None:
    route = "/api/journal/2026-11/existing"
    path = "일지/2026/2026-11"
    root = client.vault_dir
    assert client.get(route, params={"page_uid": "missing"}).status_code == 404
    assert not (root / "일지").exists()
    put_day(client, "/api/journal/2026-11/24", json={"content": "원본 [[Target]]"})
    meta_file = root / path / "_page.json"
    original = meta_file.read_bytes()
    created = json.loads(original)["created"]
    old = client.get(route, params={"created": created})
    assert old.status_code == 200
    assert old.json()["days"] == {"2026-11-24": "원본 [[Target]]"}
    assert client.get(route).status_code == 404
    assert meta_file.read_bytes() == original
    uid = client.get("/api/pages", params={"path": path}).json()["meta"]["page_uid"]
    assert client.get(route, params={"page_uid": uid}).status_code == 200
    assert client.delete("/api/pages", params={"path": path}).status_code == 200
    assert client.get(route, params={"page_uid": uid}).status_code == 404
    assert not (root / path).exists()
    assert client.get("/api/journal/2026-11").status_code == 200
    replacement = meta_file.read_bytes()
    assert client.get(route, params={"page_uid": uid, "created": json.loads(replacement)["created"]}).status_code == 404
    assert client.get(route, params={"created": created}).status_code == 404
    assert meta_file.read_bytes() == replacement


def test_put_day_writes_file_in_spec_format(client) -> None:
    put_day(client, "/api/journal/2026-11/24", json={"content": "- [ ] 할일\n- 메모"})
    put_day(client, "/api/journal/2026-11/2", json={"content": "- 앞날"})
    r = client.get("/api/journal/2026-11").json()
    assert r["days"] == {"2026-11-24": "- [ ] 할일\n- 메모", "2026-11-02": "- 앞날"}
    file = client.vault_dir / "일지" / "2026" / "2026-11" / "index.md"
    text = file.read_text(encoding="utf-8")
    assert text.startswith("## 2026-11-02\n- 앞날\n\n## 2026-11-24\n")
    put_day(client, "/api/journal/2026-11/24", json={"content": ""})
    assert "2026-11-24" not in client.get("/api/journal/2026-11").json()["days"]


@pytest.mark.parametrize("url", ["/api/journal/2026-13", "/api/journal/abc", "/api/journal/2026-11/31"])
def test_invalid_month_or_day(client, url) -> None:
    r = client.put(url, json={"content": "x"}) if url.count("/") == 4 else client.get(url)
    assert r.status_code == 400 and "error" in r.json()


def test_old_client_stale_write_and_other_date(client) -> None:
    month = "/api/journal/2026-11"
    day = "2026-11-24"
    url = f"{month}/24"
    legacy = client.put(url, json={"content": "구버전 초안"})
    assert legacy.status_code == 428 and not (client.vault_dir / "일지").exists()
    initial = client.get(month).json()["revisions"]
    data = {"expected_revision": initial[day]}
    assert client.put(url, json={**data, "content": "A"}).status_code == 200
    stale = client.put(url, json={**data, "content": "B"})
    assert stale.status_code == 409
    assert stale.json()["latest"] == {
        "date": day, "content": "A", "exists": True, "revision": day_revision(client, day),
    }
    other = client.put(f"{month}/25", json={"content": "다른 날", "expected_revision": initial["2026-11-25"]})
    assert other.status_code == 200 and other.json()["days"][day] == "A"
    assert other.json()["revisions"][day] == stale.json()["latest"]["revision"]
    assert client.put("/api/pages", params={"path": other.json()["path"]}, json={"content": ""}).status_code == 428


def test_aba_and_deleted_month_cannot_accept_previous_revision(client) -> None:
    day, url = "2026-11-24", "/api/journal/2026-11/24"
    empty_revision = day_revision(client, day)
    assert put_day(client, url, json={"content": "재생성할 본문"}).status_code == 200
    original_revision = day_revision(client, day)
    assert put_day(client, url, json={"content": ""}).status_code == 200
    assert client.put(url, json={"content": "오래된 초안", "expected_revision": empty_revision}).status_code == 409
    assert put_day(client, url, json={"content": "재생성할 본문"}).status_code == 200
    assert client.put(url, json={"content": "", "expected_revision": original_revision}).status_code == 409
    latest = day_revision(client, day)
    path = "일지/2026/2026-11"
    assert client.delete("/api/pages", params={"path": path}).status_code == 200
    gone = client.put(url, json={"content": "오래된 초안", "expected_revision": latest})
    assert gone.status_code == 409 and gone.json()["latest"]["revision"] is None
    assert not (client.vault_dir / path).exists()
    assert day_revision(client, day) != latest
    assert put_day(client, url, json={"content": "재생성할 본문"}).status_code == 200
    assert client.put(url, json={"content": "", "expected_revision": latest}).status_code == 409


def test_line_actions_reject_stale_indexes(client) -> None:
    day, url = "2026-11-24", "/api/journal/2026-11/24"
    assert put_day(client, url, json={"content": "- [ ] 첫 줄"}).status_code == 200
    picks = client.get("/api/journal/carry", params={"date": "2026-11-25"}).json()["items"]
    assert put_day(client, url, json={"content": "- [ ] 새 첫 줄\n- [ ] 첫 줄"}).status_code == 200
    stale = client.post("/api/todos/from-line", json={
        "date": day, "line_index": 0, "expected_revision": picks[0]["expected_revision"],
    })
    assert stale.status_code == 409 and client.get("/api/todos").json()["items"] == []
    carry = client.post("/api/journal/carry", json={"date": "2026-11-25", "items": picks}).json()
    assert carry["carried"] == [] and len(carry["skipped"]) == 1
    assert "2026-11-25" not in client.get("/api/journal/2026-11").json()["days"]


def test_restored_month_retains_body_and_invalidates_old_editor(client) -> None:
    day, path = "2026-11-24", "일지/2026/2026-11"
    url = "/api/journal/2026-11/24"
    assert put_day(client, url, json={"content": "휴지통 원문"}).status_code == 200
    revision = day_revision(client, day)
    trashed = client.delete("/api/pages", params={"path": path}).json()["trashed"]
    restored = client.post("/api/pages/restore", json={"trashed": trashed, "original": path})
    assert restored.status_code == 200
    stale = client.put(url, json={"content": "오래된 실행 취소", "expected_revision": revision})
    assert stale.status_code == 409 and stale.json()["latest"]["content"] == "휴지통 원문"


def test_moving_year_back_invalidates_all_child_months_without_stale_writes(client, monkeypatch) -> None:
    days = {"2026-11-24": "11월 원문", "2026-12-01": "12월 원문"}
    urls = {day: f"/api/journal/{day[:7]}/{day[-2:]}" for day in days}
    for day, body in days.items():
        assert put_day(client, urls[day], json={"content": body}).status_code == 200
    revisions = {day: day_revision(client, day) for day in days}

    year = "일지/2026"
    moved = client.patch("/api/pages", params={"path": year}, json={"parent": ""})
    assert moved.status_code == 200 and moved.json()["path"] == "2026"
    returned = client.patch("/api/pages", params={"path": "2026"}, json={"parent": "일지"})
    assert returned.status_code == 200 and returned.json()["path"] == year

    writes = []
    replace_content = vault.replace_content

    def record_write(path, body):
        writes.append(path)
        replace_content(path, body)

    monkeypatch.setattr(vault, "replace_content", record_write)
    for day, body in days.items():
        stale = client.put(urls[day], json={"content": "오래된 초안", "expected_revision": revisions[day]})
        assert stale.status_code == 409
        latest = stale.json()["latest"]
        assert latest["exists"] and latest["content"] == body and latest["revision"] != revisions[day]
        assert client.get(f"/api/journal/{day[:7]}").json()["days"][day] == body
    assert writes == []


def test_cli_task_update_advances_linked_day_revision(client) -> None:
    day = "2026-11-24"
    task = client.post("/api/todos", json={"title": "처음 제목", "planned_date": day}).json()
    revision = day_revision(client, day)
    cli.run([
        "--db", str(client.vault_dir.parent / "t.db"), "--vault", str(client.vault_dir),
        "task", "set", str(task["id"]), "--title", "CLI 제목",
    ])
    stale = client.put("/api/journal/2026-11/24", json={
        "content": f"- [ ] 처음 제목 → 할일 #{task['id']}", "expected_revision": revision,
    })
    assert stale.status_code == 409
    assert "CLI 제목" in stale.json()["latest"]["content"]
    assert client.get(f"/api/todos/{task['id']}").json()["title"] == "CLI 제목"


def test_failed_multimonth_link_move_restores_files_db_and_revision(tmp_path, monkeypatch) -> None:
    app = create_app(tmp_path / "t.db", tmp_path / "vault")
    with TestClient(app, raise_server_exceptions=False) as c:
        day = "2026-12-01"
        task = c.post("/api/todos", json={"title": "합성", "planned_date": "2026-11-30"}).json()
        revision = day_revision(c, day)
        files = {path: path.read_bytes() for path in app.state.vault.root.rglob("*") if path.is_file()}
        write = Vault._write_meta

        def fail_last(self, path, meta):
            if path.name == "2026-12":
                raise OSError("synthetic metadata failure after body replacement")
            write(self, path, meta)

        body = {"content": f"- [ ] 합성 → 할일 #{task['id']}", "expected_revision": revision}
        with monkeypatch.context() as patch:
            patch.setattr(Vault, "_write_meta", fail_last)
            assert c.put("/api/journal/2026-12/01", json=body).status_code == 500
        assert {path: path.read_bytes() for path in files} == files
        assert c.get(f"/api/todos/{task['id']}").json()["planned_date"] == "2026-11-30"
        assert day_revision(c, day) == revision
        assert c.put("/api/journal/2026-12/01", json=body).status_code == 200
        assert c.get(f"/api/todos/{task['id']}").json()["planned_date"] == day
