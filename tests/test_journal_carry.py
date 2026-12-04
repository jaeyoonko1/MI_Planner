"""V-041: unfinished lines of earlier days are offered on today and can be brought over."""
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

TODAY, Y1, Y2 = "2026-12-04", "2026-12-03", "2026-12-02"


@pytest.fixture()
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as c:
        yield c


def put(client, day: str, text: str) -> None:
    assert client.put(f"/api/journal/{day[:7]}/{int(day[8:])}", json={"content": text}).status_code == 200


def body(client, day: str) -> str:
    return client.get(f"/api/journal/{day[:7]}").json()["days"].get(day, "")


def cands(client, date: str = TODAY) -> list[dict]:
    r = client.get("/api/journal/carry", params={"date": date})
    assert r.status_code == 200, r.text
    return r.json()["items"]


def carry(client, items: list[dict], date: str = TODAY) -> dict:
    r = client.post("/api/journal/carry", json={"date": date, "items": items})
    assert r.status_code == 200, r.text
    return r.json()


def test_only_open_unheld_lines_before_today_are_listed(client) -> None:
    put(client, Y1, "- [ ] 합성 A\n- [x] 합성 끝\n- [*] 합성 별\n- [!] 합성 급\n메모 줄\n- [ ] 합성 B · 보류 → 12/3")
    put(client, Y2, "- [ ] 합성 옛날")
    put(client, TODAY, "- [ ] 오늘 줄")
    got = cands(client)
    assert [(i["day"], i["title"], i["sym"]) for i in got] == [
        (Y1, "합성 A", " "), (Y1, "합성 별", "*"), (Y1, "합성 급", "!"), (Y2, "합성 옛날", " ")]
    assert cands(client, Y2) == []  # nothing before the 2nd that is open
    assert body(client, Y1).count("\n") == 5  # listing wrote nothing


def test_lines_already_on_today_are_not_offered(client) -> None:
    put(client, Y1, "- [ ] 같은 제목\n- [ ] 다른 제목")
    put(client, TODAY, "- [ ] 같은 제목")
    assert [i["title"] for i in cands(client)] == ["다른 제목"]


def test_plain_line_is_copied_and_original_is_held(client) -> None:
    put(client, Y1, "- [ ] 합성 A\n- [!] 합성 급")
    res = carry(client, [{"day": Y1, "index": 0}, {"day": Y1, "index": 1}])
    assert [c["title"] for c in res["carried"]] == ["합성 A", "합성 급"] and res["skipped"] == []
    assert body(client, TODAY) == "- [ ] 합성 A\n- [!] 합성 급"
    assert body(client, Y1) == "- [ ] 합성 A · 보류 → 12/4\n- [!] 합성 급 · 보류 → 12/4"
    assert cands(client) == []  # held lines are not offered again
    assert carry(client, [{"day": Y1, "index": 0}])["skipped"][0]["reason"] == "줄이 바뀌었어요"
    assert body(client, TODAY).count("합성 A") == 1  # no duplicate


def test_linked_issue_is_moved_not_duplicated(client) -> None:
    t = client.post("/api/todos", json={"title": "합성 이슈", "planned_date": Y1}).json()
    assert body(client, Y1) == f"- [ ] 합성 이슈 → 할일 #{t['id']}"
    got = cands(client)
    assert got[0]["id"] == t["id"]
    res = carry(client, [{"day": Y1, "index": got[0]["index"]}])
    assert res["carried"][0]["moved"] is True
    assert client.get(f"/api/todos/{t['id']}").json()["planned_date"] == TODAY
    assert body(client, TODAY) == f"- [ ] 합성 이슈 → 할일 #{t['id']}"
    assert body(client, Y1) == ""
    assert res["days"][TODAY] == body(client, TODAY) and str(t["id"]) in res["tasks"]
    assert cands(client) == []


def test_bad_picks_are_skipped_not_applied(client) -> None:
    put(client, Y1, "- [ ] 합성 A\n- [x] 끝")
    res = carry(client, [{"day": Y1, "index": 1}, {"day": Y1, "index": 9}, {"day": TODAY, "index": 0},
                         {"day": "2026-01-01", "index": 0}, {"day": "nope", "index": 0}])
    assert res["carried"] == [] and len(res["skipped"]) == 5
    assert body(client, Y1) == "- [ ] 합성 A\n- [x] 끝" and body(client, TODAY) == ""
    assert client.get("/api/journal/carry", params={"date": "bad"}).status_code in (400, 422)


def test_import_all_and_duplicate_picks_once(client) -> None:
    put(client, Y1, "- [ ] 하나\n- [ ] 둘")
    items = [{"day": Y1, "index": 0}, {"day": Y1, "index": 0}, {"day": Y1, "index": 1}]
    res = carry(client, items)
    assert len(res["carried"]) == 2
    assert body(client, TODAY) == "- [ ] 하나\n- [ ] 둘"
