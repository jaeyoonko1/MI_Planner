"""Opt-in search ownership uses the same read-only identity check as the page route."""

from pathlib import Path

from app import db, search
from app.cli import run
from test_journal_pulse import pulse_client, source


def test_search_default_page_ownership_is_verified_in_one_task_read(tmp_path: Path) -> None:
    with pulse_client(tmp_path) as client:
        vault = client.app.state.vault
        task = client.post("/api/todos", json={"title": "fixture owner"}).json()
        path = client.post(f"/api/todos/{task['id']}/page", json={}).json()["path"]
        current = vault.read(path)["meta"]
        # These notes model a reused issue ID, a different page claiming the current issue,
        # an unknown ID, and a legacy marker which a search must never adopt.
        cases = {
            "fixture reused": {"task_id": task["id"], "task_uid": "old-uid", "page_uid": current["page_uid"]},
            "fixture other": {"task_id": task["id"], "task_uid": current["task_uid"], "page_uid": "other-uid"},
            "fixture orphan": {"task_id": 999, "task_uid": "unknown", "page_uid": "orphan-uid"},
            "fixture legacy": {"task_id": task["id"]},
        }
        for title, metadata in cases.items():
            vault.create("", title, extra_meta=metadata)
        before = {title: vault.read(title) for title in cases}
        conn = db.connect(tmp_path / "test.db")
        statements = []
        try:
            conn.set_trace_callback(statements.append)
            results = search.search(vault, conn, "fixture", 30, include_task_identity=True)
            assert conn.total_changes == 0
        finally:
            conn.close()
        assert sum("FROM TASKS" in sql.upper() for sql in statements) == 1
        assert {hit["path"]: hit["task_id"] for hit in results["pages"]} == {
            path: task["id"], **dict.fromkeys(cases),
        }
        assert results["tasks"][0]["path"] == path
        assert all(vault.read(title) == old for title, old in before.items())


def test_only_palette_opt_in_changes_the_search_contract(tmp_path: Path) -> None:
    with pulse_client(tmp_path) as client:
        client.post("/api/pages", json={"title": "contract example"}).raise_for_status()
        query = {"q": "contract"}
        legacy = client.get("/api/search", params=query).json()
        keys = {"path", "title", "type", "snippet"}
        assert set(legacy["pages"][0]) == keys
        for identity in (False, True):
            params = {**query, "include_journal": True, "include_attachments": True, "include_page_identity": identity}
            original = client.get("/api/search", params=params).json()
            expected = keys | ({"page_uid", "created"} if identity else set())
            assert set(original["pages"][0]) == expected
            enriched = client.get("/api/search", params={**params, "include_task_identity": True}).json()
            assert enriched["pages"][0].pop("task_id") is None
            assert enriched == original
        cli = run(["--db", str(tmp_path / "test.db"), "--vault", str(tmp_path / "vault"), "search", "contract"])
        assert cli == legacy
        pulse = client.get("/api/pulse/search", params={**query, "source": source(tmp_path)}).json()
        assert set(pulse["items"][0]) == keys | {"kind", "label", "page_uid", "created"}
