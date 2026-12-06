from datetime import timedelta
from secrets import token_urlsafe
from time import time

from app.eval_wait import now_seoul

from test_journal_pulse import BASE, pulse_client, source


WEB = {"Origin": BASE, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", "X-MI-Pulse-Bridge": "1"}


def visit(client, scope, profile, entries):
    return client.post("/api/pulse/recent", headers=WEB, json={
        "source": scope, "profile": profile, "visits": [{"at": int(time() * 1000), **entry} for entry in entries],
    })


def issue(client, scope, profile, target):
    return client.post("/api/pulse/open", json={"source": scope, "profile": profile, "target": target})


def redeem(client, ticket, profile):
    return client.post("/api/pulse/redeem", headers=WEB, json={"token": ticket, "profile": profile})


def catalog(client, scope, profile):
    return client.get("/api/pulse/catalog", params={"source": scope, "profile": profile, "alerts": False}).json()


def test_browser_pair_and_recent_isolate_profile_source_and_allowlisted_target(tmp_path):
    with pulse_client(tmp_path) as client:
        scope = source(tmp_path)
        profile, other = token_urlsafe(32), token_urlsafe(32)
        ticket = issue(client, scope, profile, {"kind": "connect"}).json()["ticket"]
        assert redeem(client, ticket, None).json() == {"source": scope, "profile": profile, "target": {"kind": "home"}}
        assert redeem(client, ticket, None).status_code == 404
        assert visit(client, scope, profile, [{"kind": "today"}, {"kind": "structure", "tab": "classes"}]).status_code == 200
        assert [item["kind"] for item in catalog(client, scope, profile)["recent"]] == ["today", "structure"]
        assert not catalog(client, scope, other)["paired"]

        ticket = issue(client, scope, profile, {"kind": "today"}).json()["ticket"]
        assert redeem(client, ticket, other).status_code == 403
        assert redeem(client, ticket, profile).json()["target"]["kind"] == "today"
        assert issue(client, "0" * 64, profile, {"kind": "today"}).status_code == 412
        assert issue(client, scope, profile, {"kind": "url", "path": "https://example.invalid/"}).status_code == 422
        assert issue(client, scope, profile, {"kind": "note", "path": "a/../b", "created": "old"}).status_code == 422


def test_verified_uid_follows_move_and_rejects_recreated_or_deleted_note(tmp_path):
    with pulse_client(tmp_path) as client:
        scope, profile = source(tmp_path), token_urlsafe(32)
        page = client.post("/api/pages", json={"title": "Initial", "type": "note"}).json()
        # Normal page GET supplies the stable page identity for a recent visit.
        page = client.get("/api/pages", params={"path": page["path"]}).json()
        original = {"kind": "note", "path": page["path"], "page_uid": page["meta"].get("page_uid"),
                    "created": page["meta"]["created"]}
        assert original["page_uid"]
        assert visit(client, scope, profile, [original]).status_code == 200
        issued = issue(client, scope, profile, original).json()["ticket"]
        vault = client.app.state.vault
        vault.update(page["path"], title="Moved")
        assert redeem(client, issued, profile).status_code == 404
        vault.create("", "Initial", "note")
        listed = catalog(client, scope, profile)["recent"][0]
        assert listed["path"] == "Moved" and listed["page_uid"] == original["page_uid"]
        vault.delete("Moved")
        assert catalog(client, scope, profile)["recent"][0]["kind"] == "unavailable"
        assert issue(client, scope, profile, original).status_code == 404


def test_legacy_creation_follows_only_confirmed_path_update(tmp_path):
    with pulse_client(tmp_path) as client:
        scope, profile = source(tmp_path), token_urlsafe(32)
        vault = client.app.state.vault
        page = vault.create("", "Legacy", "note")
        entry = {"kind": "note", "path": page["path"], "created": page["meta"]["created"]}
        assert visit(client, scope, profile, [entry]).status_code == 200
        vault.update(page["path"], title="After move")
        assert catalog(client, scope, profile)["recent"][0]["kind"] == "unavailable"
        assert visit(client, scope, profile, [{**entry, "path": "After move"}]).status_code == 200
        assert catalog(client, scope, profile)["recent"][0]["path"] == "After move"
        vault.delete("After move")
        vault.create("", "After move", "note")
        assert catalog(client, scope, profile)["recent"][0]["kind"] == "unavailable"


def test_search_uses_saved_note_identity(tmp_path):
    with pulse_client(tmp_path) as client:
        vault = client.app.state.vault
        vault.create("", "Needle board", "board")
        page = vault.create("", "Needle note", "note")
        response = client.get("/api/pulse/search", params={"source": source(tmp_path), "q": "Needle"})
        assert response.status_code == 200
        result, = response.json()["items"]
        assert result["path"] == page["path"] and result["created"] == page["meta"]["created"]


def test_catalog_lists_every_verified_warning_with_cell_identity(tmp_path):
    with pulse_client(tmp_path) as client:
        scope, profile = source(tmp_path), token_urlsafe(32)
        evaluation = client.post("/api/evaluations", json={
            "name": "Synthetic wait",
            "template_id": 1,
            "equipment": [{"name": "Synthetic equipment"}],
            "lots": [{"lot_no": "SYNTH-LOT", "wafers": [f"{index:02d}" for index in range(9)]}],
        }).json()["evaluation"]
        base = f"/api/evaluations/{evaluation['id']}"
        stage = evaluation["stages"][0]["key"]
        cells = client.get(base + "/board").json()["cells"]
        assert client.put(base + "/warn-hours", json={"warn_hours": {stage: 2}}).status_code == 200
        assert client.post(base + "/cells/stage", json={"moves": [
            {"cell_id": cell["id"], "stage_key": stage,
             "at": (now_seoul() - timedelta(hours=3 if index == 0 else 5)).isoformat()}
            for index, cell in enumerate(cells)
        ]}).status_code == 200
        params = {"source": scope, "profile": profile}
        items = client.get("/api/pulse/catalog", params=params).json()["alerts"]
        assert len(items) == 9 and [item["severity"] for item in items].count(1) == 1
        assert {item["wafer_no"] for item in items} == {f"{index:02d}" for index in range(9)}
        assert all(item["lot_no"] == "SYNTH-LOT" and item["equipment"] == "Synthetic equipment"
                   and item["stage_key"] == stage and item["entered_at"] for item in items)
        assert client.get("/api/pulse/catalog", params={**params, "alerts": False}).json()["alerts"] == []
        assert issue(client, scope, profile, items[0]).status_code == 200
