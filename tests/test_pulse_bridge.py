from datetime import timedelta
from secrets import token_urlsafe
from time import time

import pytest

from app.eval_wait import now_seoul
from app.pulse_bridge import BrowserBridge
from app.vault import VaultError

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


def test_windows_open_offer_is_bound_and_claimed_once(tmp_path):
    with pulse_client(tmp_path) as client:
        scope = source(tmp_path)
        profile = token_urlsafe(32)
        binding = {"source": scope, "profile": profile}

        def make():
            response = client.post("/api/pulse/open", json={**binding, "target": {"kind": "today"}, "reuse": True})
            assert response.status_code == 200
            return response.json()["ticket"]

        token = make()
        assert client.post("/api/pulse/offer", headers=WEB, json=binding).json()["token"] == token
        assert client.post("/api/pulse/claim", json={**binding, "token": token}).status_code == 403
        assert client.post("/api/pulse/claim", headers=WEB, json={**binding, "profile": token_urlsafe(32),
                                                                 "token": token}).json() == {"result": "gone"}
        for expected in ("accepted", "gone"):
            assert client.post("/api/pulse/claim", headers=WEB, json={**binding, "token": token}).json() == {"result": expected}
        assert client.post("/api/pulse/fallback", json={**binding, "token": token}).json() == {"result": "accepted"}
        completed = {**binding, "token": token, "result": "background"}
        assert client.post("/api/pulse/complete", json=completed).status_code == 403
        assert client.post("/api/pulse/complete", headers=WEB, json=completed).json() == {"result": "gone"}
        assert redeem(client, token, profile).json()["target"] == {"kind": "today", "label": "오늘 일지"}
        assert redeem(client, token, profile).status_code == 404
        assert client.post("/api/pulse/complete", headers=WEB, json=completed).json() == {"result": "background"}
        assert client.post("/api/pulse/fallback", json={**binding, "token": token}).json() == {"result": "background"}

        token = make()
        assert client.post("/api/pulse/claim", headers=WEB,
                           json={**binding, "token": token, "busy": True}).json() == {"result": "busy"}
        assert client.post("/api/pulse/fallback", json={**binding, "token": token}).json() == {"result": "busy"}
        token = make()
        assert client.post("/api/pulse/fallback", json={**binding, "token": token}).json() == {"result": "launch"}
        assert client.post("/api/pulse/claim", headers=WEB, json={**binding, "token": token}).json() == {"result": "gone"}


def test_silent_browser_launch_expires_at_ticket_deadline(monkeypatch):
    clock = 0
    monkeypatch.setattr("app.pulse_bridge.monotonic", lambda: clock)
    bridge = BrowserBridge()
    source, profile = "source", "profile"
    first = bridge.issue(source, profile, {"kind": "home"}, reuse=True)
    assert bridge.fallback(source, profile, first, allow_launch=False) == "waiting"
    assert bridge.fallback(source, profile, first) == "launch"
    clock = 59.999
    target = {"kind": "today"}
    repeat = bridge.issue(source, profile, target, reuse=True)
    assert bridge.issue(source, profile, target, reuse=True) == repeat
    assert bridge.fallback(source, profile, repeat) == "already_requested"
    clock = 60
    assert bridge.fallback(source, profile, repeat) == "retry_required"
    with pytest.raises(VaultError) as expired:
        bridge.redeem(source, profile, first)
    assert expired.value.status == 404
    clock = 60.001
    retry = bridge.issue(source, profile, target, reuse=True)
    assert bridge.fallback(source, profile, retry) == "launch"
    assert bridge.claim(source, profile, repeat) == "gone"
    clock = 100_000
    latest = bridge.issue(source, profile, target, reuse=True)
    assert bridge.fallback(source, profile, latest) == "launch"
    assert bridge.fallback(source, profile, latest) == "already_requested"
    assert bridge.claim(source, profile, repeat) == "gone"
    assert bridge.redeem(source, profile, latest).command == target


@pytest.mark.parametrize("busy", [False, True])
def test_existing_tab_claim_of_latest_offer_revokes_late_launch(busy):
    bridge = BrowserBridge()
    source, profile = "source", "profile"
    first = bridge.issue(source, profile, {"kind": "home"}, reuse=True)
    assert bridge.fallback(source, profile, first) == "launch"
    latest = bridge.issue(source, profile, {"kind": "today"}, reuse=True)
    assert bridge.fallback(source, profile, latest) == "already_requested"
    assert bridge.offer(source, profile)[0] == latest
    assert bridge.claim(source, "other", latest) == "gone"
    assert bridge.claim(source, profile, latest, busy=busy) == ("busy" if busy else "accepted")
    with pytest.raises(VaultError) as superseded:
        bridge.redeem(source, profile, first)
    assert superseded.value.status == 404
    if not busy:
        assert bridge.redeem(source, profile, latest).command == {"kind": "today"}
        assert bridge.complete(source, profile, latest, "foreground") == "foreground"


def test_late_launch_redeems_latest_offer_only_for_its_own_profile():
    bridge = BrowserBridge()
    source, profile = "source", "profile"
    first = bridge.issue(source, profile, {"kind": "home"}, reuse=True)
    assert bridge.fallback(source, profile, first) == "launch"
    latest = bridge.issue(source, profile, {"kind": "today"}, reuse=True)
    other = bridge.issue(source, "other", {"kind": "structure"}, reuse=True)
    assert bridge.fallback(source, "other", other) == "launch"
    for origin, browser, status in (("other", profile, 404), (source, "other", 403)):
        with pytest.raises(VaultError) as error:
            bridge.redeem(origin, browser, first)
        assert error.value.status == status
    assert bridge.redeem(source, profile, first).command == {"kind": "today"}
    assert bridge.claim(source, profile, latest) == "gone"
    assert bridge.redeem(source, "other", other).command == {"kind": "structure"}


def test_late_launch_cannot_gain_pairing_rights_from_new_offer():
    bridge = BrowserBridge()
    source, profile = "source", "profile"
    first = bridge.issue(source, profile, {"kind": "today"}, reuse=True)
    assert bridge.fallback(source, profile, first) == "launch"
    pairing = bridge.issue(source, profile, {"kind": "connect"}, reuse=True)
    assert bridge.fallback(source, profile, pairing) == "already_requested"
    with pytest.raises(VaultError) as forbidden:
        bridge.redeem(source, None, first)
    assert forbidden.value.status == 403
    assert bridge.redeem(source, profile, first).command == {"kind": "home"}
    assert bridge.claim(source, profile, pairing) == "gone"


def test_known_shell_failure_only_releases_its_own_launch(tmp_path):
    with pulse_client(tmp_path) as client:
        binding = {"source": source(tmp_path), "profile": token_urlsafe(32)}

        def select():
            return client.post("/api/pulse/open", json={
                **binding, "target": {"kind": "today"}, "reuse": True,
            }).json()["ticket"]

        def fallback(token, **options):
            return client.post("/api/pulse/fallback", json={**binding, "token": token, **options}).json()["result"]

        first = select()
        assert fallback(first) == "launch"
        assert fallback(first, profile=token_urlsafe(32), launch_failed=True) == "gone"
        assert fallback(first, launch_failed=True) == "launch_failed"
        assert redeem(client, first, binding["profile"]).status_code == 404
        retry = select()
        assert fallback(retry) == "launch"
        assert fallback(first, launch_failed=True) == "gone"
        assert fallback(retry) == "already_requested"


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
