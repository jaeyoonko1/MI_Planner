from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def test_saved_views_restore_across_app_instances_and_keep_structure(tmp_path: Path) -> None:
    db, vault = tmp_path / "app.db", tmp_path / "vault"
    url = "/api/structure/saved-views"
    with TestClient(create_app(db, vault)) as client:
        assert client.put("/api/structure/view", json={"mode": "fields", "levels": ["type"]}).status_code == 200
        before = client.get("/api/structure/view").json()
        assert client.get(url).json() == {"items": []}
        shared = {"sort": "priority", "filters": {"status": ["doing"], "fields": {"type": ["sample"]}}}
        created = [client.post(url, json={**shared, "name": f"합성 {layout}", "layout": layout})
                   for layout in ("list", "table", "board")]
        assert all(item.status_code == 201 for item in created)
        items = [item.json() for item in created]
        assert client.get("/api/structure/view").json() == before
    with TestClient(create_app(db, vault)) as client:
        restored = client.get(url).json()["items"]
        assert {item["id"] for item in restored} == {item["id"] for item in items}
        assert {item["layout"] for item in restored} == {"list", "table", "board"}
        assert all(item["filters"]["fields"] == {"type": ["sample"]} and item["sort"] == "priority"
                   for item in restored)
        assert client.get("/api/structure/view").json() == before


def test_rename_delete_and_stale_writes(tmp_path: Path) -> None:
    url = "/api/structure/saved-views"
    with TestClient(create_app(tmp_path / "app.db", tmp_path / "vault")) as client:
        first = client.post(url, json={"name": " QA ", "layout": "list"}).json()
        second = client.post(url, json={"name": "출고", "layout": "table"}).json()
        assert client.post(url, json={"name": "qa", "layout": "board"}).status_code == 409
        assert client.post(url, json={"name": " ", "layout": "board"}).status_code == 422
        assert client.post(url, json={"name": "잘못된 조건", "filters": {"fields": {"bad": ["a,b"]}}}).status_code == 422
        path = f"{url}/{first['id']}"
        data = {"revision": first["revision"], "name": "다른 보기", "layout": "board"}
        changed = client.put(path, json=data)
        assert changed.status_code == 200
        assert changed.json()["revision"] == first["revision"] + 1
        assert client.put(path, json=data).status_code == 409
        assert client.delete(path, params={"revision": first["revision"]}).status_code == 409
        assert client.delete(path, params={"revision": changed.json()["revision"]}).status_code == 200
        assert client.get(url).json()["items"] == [second]
        assert client.get("/api/structure/view").json()["mode"] == "issues"


def test_saved_view_preserves_field_values_accepted_by_task_filters(tmp_path: Path) -> None:
    db, vault = tmp_path / "app.db", tmp_path / "vault"
    url = "/api/structure/saved-views"
    value = "option" + "x" * 115
    filters = {"fields": {"review_kind": [value]}}
    with TestClient(create_app(db, vault)) as client:
        client.post("/api/todos/fields", json={
            "key": "review_kind", "label": "Synthetic choice", "type": "choice",
            "options": [{"value": value, "label": "Long choice"}],
        }).raise_for_status()
        task = client.post("/api/todos", json={
            "title": "Synthetic issue", "props": {"review_kind": value},
        })
        task.raise_for_status()
        matching = client.get("/api/todos", params={"field_review_kind": value})
        matching.raise_for_status()
        assert [row["id"] for row in matching.json()["items"]] == [task.json()["id"]]
        response = client.post(url, json={"name": "Long choice view", "filters": filters})
        response.raise_for_status()
        created = response.json()
    with TestClient(create_app(db, vault)) as client:
        view = client.get(url).json()["items"][0]
        assert view["id"] == created["id"]
        assert view["filters"]["fields"] == filters["fields"]
