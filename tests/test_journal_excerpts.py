from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from journal_api import put_day

from app import journal_excerpts
from app.main import create_app
from app.vault import Vault, VaultError


@pytest.fixture()
def app_client(tmp_path):
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, app.state.vault


def put(client, day, content):
    response = put_day(client, f"/api/journal/{day[:7]}/{day[-2:]}", json={"content": content})
    assert response.status_code == 200, response.text


def pick(client, day, start, end):
    saved = client.get(f"/api/journal/excerpts/day/{day}")
    assert saved.status_code == 200, saved.text
    return {"date": day, "startLine": start, "endLine": end, "dayRevision": saved.json()["dayRevision"]}


def request(*picks, title="합성 발췌", parent=""):
    return {"requestId": str(uuid4()), "picks": list(picks), "title": title, "parent": parent}


def create(client, payload):
    return client.post("/api/journal/excerpts", json=payload)


def source(client, day, payload, index=0):
    response = client.get(f"/api/journal/excerpts/source/{day}/{payload['requestId']}/{index}")
    assert response.status_code == 200, response.text
    return response.json()


def test_copy_exact_picks_in_day_and_line_order_without_mutation(app_client):
    client, vault = app_client
    earlier, later = "2026-11-30", "2026-12-01"
    left = "- 다른 문단\n- **굵게**  \n  - <mark>하위</mark>"
    right = "건너뛰기\n![합성](files/photo.png){width=480}\n`![예시](files/example.png)`"
    put(client, earlier, left)
    put(client, later, right)
    first = pick(client, earlier, 1, 3)
    second = pick(client, later, 1, 2)
    third = pick(client, later, 2, 3)
    payload = request(third, second, first, second, parent="일지")
    before = {p: p.read_bytes() for p in vault.root.glob("일지/*/*/index.md")}
    response = create(client, payload)
    assert response.status_code == 200, response.text
    page = client.get("/api/pages", params={"path": response.json()["path"]}).json()
    assert page["meta"]["type"] == "note" and page["linked_issues"] == []
    assert "다른 문단" not in page["content"] and "건너뛰기" not in page["content"]
    assert page["content"].count("원문 보기") == 3
    assert page["content"].index(earlier) < page["content"].index(later)
    assert "\n- **굵게**  \n  - <mark>하위</mark>\n\n" in page["content"]
    assert page["content"].index("files/.journal-2026-12/photo.png") < page["content"].index("files/example.png")
    assert "{width=480}" in page["content"]
    assert all(p.read_bytes() == body for p, body in before.items())


def test_receipt_handles_concurrency_reordering_edit_move_and_delete(app_client):
    client, vault = app_client
    day = "2026-11-30"
    put(client, day, "하나\n둘")
    a, b = pick(client, day, 0, 1), pick(client, day, 1, 2)
    payload = request(a, b)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: create(client, payload).json(), range(2)))
    assert sorted(r["created"] for r in results) == [False, True]
    assert {r["path"] for r in results} == {"합성 발췌"}
    put(client, day, "새 내용")
    assert create(client, {**payload, "picks": [b, a, b]}).json() == {"created": False, "path": "합성 발췌"}
    assert create(client, {**payload, "title": "값 변경"}).status_code == 409
    assert client.patch("/api/pages", params={"path": "합성 발췌"}, json={"title": "이동된 발췌"}).status_code == 200
    assert create(client, payload).json() == {"created": False, "path": "이동된 발췌"}
    assert client.delete("/api/pages", params={"path": "이동된 발췌"}).status_code == 200
    assert create(client, payload).status_code == 409
    assert not vault.exists("합성 발췌")


def test_stale_selection_bad_destination_and_empty_date_do_not_create_pages(app_client):
    client, vault = app_client
    assert client.get("/api/journal/excerpts/day/2026-10-01").json()["content"] == ""
    assert not vault.exists("일지/2026/2026-10")
    put(client, "2026-11-30", "제목")
    selected = pick(client, "2026-11-30", 0, 1)
    for parent in ("/../../outside", r"C:\temp", "없는 페이지"):
        assert create(client, request(selected, parent=parent)).status_code == 400
    invalid = {**selected, "endLine": 2}
    assert create(client, request(invalid)).status_code == 400
    put(client, "2026-11-30", "수정")
    assert create(client, request(selected)).status_code == 409
    assert not vault.exists("합성 발췌")


def test_future_month_is_reserved_after_name_normalization(app_client):
    client, vault = app_client
    day = "2026-11-30"
    put(client, day, "**일지 원문**")
    parent = "일지/2026"
    selected = pick(client, day, 0, 1)
    for title in ("2026-12", " 2026-12 "):
        assert create(client, request(selected, title=title, parent=parent)).status_code == 409
    assert client.post("/api/pages", json={"parent": parent, "title": "2026-1:2."}).status_code == 409
    assert not vault.exists(f"{parent}/2026-12")
    assert client.get("/api/journal/2026-12").json()["days"] == {}
    put(client, "2026-12-01", "분리된 다음 달")
    # A populated month still permits a distinct note with the usual duplicate suffix.
    saved = create(client, request(selected, title="2026-12", parent=parent))
    assert saved.json()["path"] == f"{parent}/2026-12 (2)"
    assert "**일지 원문**" in vault.read(saved.json()["path"])["content"]
    assert client.get("/api/journal/2026-12").json()["days"] == {"2026-12-01": "분리된 다음 달"}
    assert client.get("/api/journal/2026-11").json()["days"] == {day: "**일지 원문**"}


def test_legacy_note_at_month_path_is_never_read_or_overwritten_as_journal(app_client):
    client, vault = app_client
    put(client, "2026-11-30", "원래 일지")
    old = vault.create("일지/2026", "기존 일반 노트", content="## 2026-12-01\n일지와 무관한 본문")
    actual = vault.root / "일지" / "2026" / "2026-12"
    (vault.root / old["path"]).rename(actual)
    before = (actual / "index.md").read_bytes()
    assert client.get("/api/journal/2026-12").status_code == 409
    assert client.get("/api/journal/excerpts/day/2026-12-01").status_code == 409
    assert put_day(client, "/api/journal/2026-12/01", json={"content": "덮어쓰기 금지"}).status_code == 409
    assert (actual / "index.md").read_bytes() == before


def test_move_or_restore_cannot_publish_note_into_future_month(app_client):
    client, vault = app_client
    put(client, "2026-11-30", "원래 일지")
    leaf = vault.create("일지/2026", "옮길 노트", content="보존할 내용")
    with pytest.raises(VaultError, match="예약 경로"):
        vault.update(leaf["path"], title="2026-12")
    assert vault.read(leaf["path"])["content"] == "보존할 내용"
    trashed = vault.delete(leaf["path"])
    with pytest.raises(VaultError, match="예약 경로"):
        vault.restore_page(trashed, "일지/2026/2026-12")
    assert vault.restore_page(trashed, leaf["path"]) == leaf["path"]

    vault.create("일지", "다른 분류")
    vault.create("일지/다른 분류", "2027-01")
    with pytest.raises(VaultError, match="예약 경로"):
        vault.update("일지/다른 분류", title="2027")
    assert vault.exists("일지/다른 분류/2027-01")


def test_source_relocates_only_a_unique_original_context(app_client):
    client, _ = app_client
    day = "2026-11-30"
    put(client, day, "머리글\n앞 문맥\n**같은 말**\n뒤 문맥\n다른 앞\n**같은 말**\n다른 뒤")
    payload = request(pick(client, day, 2, 3))
    assert create(client, payload).status_code == 200
    assert source(client, day, payload)["startLine"] == 2
    put(client, day, "새 줄\n머리글\n앞 문맥\n**같은 말**\n뒤 문맥\n다른 앞\n**같은 말**\n다른 뒤")
    matched = source(client, day, payload)
    assert (matched["startLine"], matched["endLine"]) == (3, 4)
    put(client, day, "앞 문맥\n**새 문장**\n뒤 문맥\n다른 앞\n**같은 말**\n다른 뒤")
    assert source(client, day, payload)["startLine"] is None
    put(client, day, "앞 문맥\n**같은 말**\n뒤 문맥\n앞 문맥\n**같은 말**\n뒤 문맥")
    assert source(client, day, payload)["startLine"] is None
    assert source(client, "2026-12-01", payload)["startLine"] is None


def test_failed_write_is_invisible_and_confirmation_failure_can_be_retried(app_client, monkeypatch):
    client, vault = app_client
    day = "2026-11-30"
    put(client, day, "본문")
    payload = request(pick(client, day, 0, 1))
    write_meta = Vault._write_meta

    def fail_page(self, folder, meta):
        if meta.get("journal_excerpt_id"):
            raise OSError("synthetic page failure")
        write_meta(self, folder, meta)

    with monkeypatch.context() as patch:
        patch.setattr(Vault, "_write_meta", fail_page)
        assert create(client, payload).status_code == 500
        assert not vault.exists("합성 발췌")

    save_receipt = journal_excerpts._save_receipt

    def fail_confirmation(path: Path, receipt: dict):
        if "path" in receipt:
            raise OSError("synthetic receipt failure")
        save_receipt(path, receipt)

    with monkeypatch.context() as patch:
        patch.setattr(journal_excerpts, "_save_receipt", fail_confirmation)
        assert create(client, payload).status_code == 500
    assert "본문" in vault.read("합성 발췌")["content"]
    assert create(client, payload).json() == {"created": False, "path": "합성 발췌"}
    assert not vault.exists("합성 발췌 (2)")
