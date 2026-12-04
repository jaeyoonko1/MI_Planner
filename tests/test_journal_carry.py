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


def test_mixed_pick_touches_only_the_selected_lines(client) -> None:
    t = client.post("/api/todos", json={"title": "합성 이슈", "planned_date": Y1}).json()
    put(client, Y1, f"- [ ] 합성 이슈 → 할일 #{t['id']}\n- [ ] 합성 B\n- [ ] 합성 C")
    res = carry(client, [{"day": Y1, "index": 0}, {"day": Y1, "index": 1}])
    assert sorted(c["title"] for c in res["carried"]) == ["합성 B", "합성 이슈"] and res["skipped"] == []
    assert body(client, Y1) == "- [ ] 합성 B · 보류 → 12/4\n- [ ] 합성 C"  # C was not selected: untouched
    assert "합성 C" not in body(client, TODAY)


def test_failed_today_write_leaves_no_hold_and_can_be_retried(tmp_path: Path, monkeypatch) -> None:
    from app.vault import Vault
    today, prev = "2026-12-01", "2026-11-30"  # two month files: the original is written in another file
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault"), raise_server_exceptions=False) as c:
        put(c, prev, "- [ ] 합성 A")
        real = Vault.write
        state = {"fail": True}

        def flaky(self, path, text, *a, **k):
            if state["fail"] and path.endswith("2026-12"):
                raise OSError("synthetic write failure")
            return real(self, path, text, *a, **k)

        monkeypatch.setattr(Vault, "write", flaky)
        r = c.post("/api/journal/carry", json={"date": today, "items": [{"day": prev, "index": 0}]})
        assert r.status_code >= 400
        assert body(c, prev) == "- [ ] 합성 A" and body(c, today) == ""  # no half state
        assert [i["title"] for i in cands(c, today)] == ["합성 A"]  # still offered
        state["fail"] = False
        assert carry(c, [{"day": prev, "index": 0}], today)["carried"][0]["title"] == "합성 A"
        assert body(c, today) == "- [ ] 합성 A"


def test_failed_original_mark_rolls_today_back(tmp_path: Path, monkeypatch) -> None:
    from app.vault import Vault
    today, prev = "2026-12-01", "2026-11-30"
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault"), raise_server_exceptions=False) as c:
        put(c, prev, "- [ ] 합성 A")
        real = Vault.write

        def flaky(self, path, text, *a, **k):
            if path.endswith("2026-11") and "보류" in text:
                raise OSError("synthetic write failure")
            return real(self, path, text, *a, **k)

        monkeypatch.setattr(Vault, "write", flaky)
        r = c.post("/api/journal/carry", json={"date": today, "items": [{"day": prev, "index": 0}]})
        assert r.status_code >= 400
        assert body(c, today) == "" and body(c, prev) == "- [ ] 합성 A"


def test_hold_note_only_appends_to_the_line(client) -> None:
    put(client, Y1, "  - [ ] 합성 A  \n    - 하위 줄\n\t- [!] 합성 B")
    before = body(client, Y1).split("\n")
    carry(client, [{"day": Y1, "index": 0}, {"day": Y1, "index": 2}])
    after = body(client, Y1).split("\n")
    assert after[0].startswith(before[0]) and after[0][len(before[0]):] == " · 보류 → 12/4"
    assert after[1] == before[1]
    assert after[2].startswith(before[2]) and after[2][len(before[2]):] == " · 보류 → 12/4"


# ---- one carry is one unit of work -------------------------------------------------------------
def vault_bytes(tmp_path: Path) -> dict[str, bytes]:
    root = tmp_path / "vault"
    return {str(p.relative_to(root)): p.read_bytes() for p in sorted(root.rglob("*"))
            if p.is_file() and not p.name.startswith(".content-write")}


def planned(c, task_id: int):
    return c.get(f"/api/todos/{task_id}").json()["planned_date"]


@pytest.mark.parametrize("fail_at", [1, 2, 3])
def test_any_failed_file_write_restores_every_file_and_the_db(tmp_path: Path, monkeypatch, fail_at: int) -> None:
    from app.vault import Vault
    today, prev = "2026-12-01", "2026-11-30"  # originals in November, today in December
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault"), raise_server_exceptions=False) as c:
        t = c.post("/api/todos", json={"title": "합성 이슈", "planned_date": prev}).json()
        put(c, prev, body(c, prev) + "\n- [ ] 합성 B\n  - 하위")
        put(c, today, "- [ ] 오늘 줄")
        before_files, before_planned = vault_bytes(tmp_path), planned(c, t["id"])
        real, calls = Vault.write, {"n": 0, "on": True}

        def flaky(self, path, text, *a, **k):
            if calls["on"]:
                calls["n"] += 1
                if calls["n"] == fail_at:
                    raise OSError("synthetic write failure")
            return real(self, path, text, *a, **k)

        monkeypatch.setattr(Vault, "write", flaky)
        items = [{"day": prev, "index": 0}, {"day": prev, "index": 1}]
        r = c.post("/api/journal/carry", json={"date": today, "items": items})
        assert r.status_code >= 400
        assert vault_bytes(tmp_path) == before_files  # every file is back to its original bytes
        assert planned(c, t["id"]) == before_planned == prev  # and the DB too
        assert len(cands(c, today)) == 2  # both lines are still offered
        calls["on"] = False
        res = carry(c, items, today)  # retry works
        assert len(res["carried"]) == 2 and planned(c, t["id"]) == today
        assert body(c, today).count("합성 B") == 1 and "합성 이슈" in body(c, today)


def test_db_failure_leaves_files_and_db_untouched(tmp_path: Path, monkeypatch) -> None:
    from app.repositories import tasks as repo
    today, prev = "2026-12-01", "2026-11-30"
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault"), raise_server_exceptions=False) as c:
        ids = [c.post("/api/todos", json={"title": f"합성 이슈 {n}", "planned_date": prev}).json()["id"] for n in (1, 2)]
        put(c, today, "- [ ] 오늘 줄")
        before_files = vault_bytes(tmp_path)
        real, calls = repo._prepare, {"n": 0, "on": True}

        def flaky(conn, data, current):
            if calls["on"] and current is not None:
                calls["n"] += 1
                if calls["n"] == 2:
                    raise repo.TaskError("synthetic db failure")
            return real(conn, data, current)

        monkeypatch.setattr(repo, "_prepare", flaky)
        items = [{"day": prev, "index": 0}, {"day": prev, "index": 1}]
        assert c.post("/api/journal/carry", json={"date": today, "items": items}).status_code >= 400
        assert vault_bytes(tmp_path) == before_files
        assert [planned(c, i) for i in ids] == [prev, prev]  # the first issue's move was rolled back too
        calls["on"] = False
        assert len(carry(c, items, today)["carried"]) == 2 and [planned(c, i) for i in ids] == [today, today]
