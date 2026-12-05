from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def _page(client, name, parent=""):
    created = client.post("/api/pages", json={"title": name, "parent": parent}).json()
    return client.get("/api/pages", params={"path": created["path"]}).json()


def test_canvas_retains_reference_identity_and_never_edits_origins(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "app.db", vault)) as client:
        host = _page(client, "보드")
        origin = _page(client, "참조 자료")
        edit = client.put("/api/pages", params={"path": origin["path"]}, json={"content": "원본 본문"})
        assert edit.status_code == 200
        image = b"\x89PNG\r\n\x1a\nsynthetic"
        upload = client.post("/api/pages/files", params={"path": origin["path"], "name": "picture.png"}, content=image)
        assert upload.status_code == 200
        file = upload.json()["file"].split("/")[-1]
        host_params = {"path": host["path"], "page_uid": host["meta"]["page_uid"]}
        source = {"path": origin["path"], "page_uid": origin["meta"]["page_uid"]}
        item = {"id": "doc", "kind": "page", **source, "x": 25, "y": 36}
        data = {"cards": [item, {"id": "image", "kind": "image", "name": file, **source, "x": 300, "y": 30},
                          {"id": "text", "kind": "text", "text": "메모", "x": 15, "y": 200}],
                "edges": [{"source": "doc", "target": "text"}]}
        url = "/api/pages/canvas"
        revision = client.get(url, params=host_params).json()["revision"]
        saved = client.put(url, params=host_params, json={"revision": revision, "canvas": data})
        assert saved.status_code == 200, saved.text
        assert client.put(url, params=host_params, json={"revision": revision, "canvas": data}).status_code == 200
        assert client.get(url + "/image", params={**source, "name": file}).content == image
        before = (vault / origin["path"] / "_page.json").read_bytes()
        assert client.get(url, params=host_params).json()["canvas"]["cards"][2]["text"] == "메모"
        data["cards"][0]["x"] = 155
        assert client.put(url, params=host_params, json={"revision": revision, "canvas": data}).status_code == 409
        moved = client.put(url, params=host_params, json={"revision": saved.json()["revision"], "canvas": data})
        assert moved.status_code == 200
        assert client.get(url, params=host_params).json()["canvas"]["cards"][0]["x"] == 155
        assert (vault / origin["path"] / "_page.json").read_bytes() == before
        assert client.patch("/api/pages", params={"path": origin["path"]}, json={"title": "이동 자료"}).status_code == 200
        _page(client, origin["path"])
        current = client.get(url, params=host_params).json()
        assert current["sources"][source["page_uid"]]["path"] == "이동 자료"
        assert client.get(url + "/image", params={**source, "name": file}).status_code == 404
        del data["cards"][:2]
        data["edges"] = []
        assert client.put(url, params=host_params, json={"revision": current["revision"], "canvas": data}).status_code == 200
        assert (vault / "이동 자료" / "index.md").read_text(encoding="utf-8") == "원본 본문"
        assert (vault / "이동 자료" / "files" / file).read_bytes() == image
        assert (vault / host["path"] / "index.md").read_bytes() == b""
    with TestClient(create_app(tmp_path / "app.db", vault)) as client:
        assert client.get(url, params=host_params).json()["canvas"]["cards"] == data["cards"]


def test_canvas_rejects_stale_owner_and_invalid_edges(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "app.db", tmp_path / "vault")) as client:
        root = _page(client, "상위")
        page = _page(client, "보드", root["path"])
        params = {"path": page["path"], "page_uid": page["meta"]["page_uid"]}
        url = "/api/pages/canvas"
        revision = client.get(url, params=params).json()["revision"]
        canvas = {"cards": [], "edges": [{"source": "missing", "target": "also-missing"}]}
        assert client.put(url, params=params, json={"revision": revision, "canvas": canvas}).status_code == 422
        assert client.delete("/api/pages", params={"path": page["path"]}).status_code == 200
        _page(client, "보드", root["path"])
        assert client.put(url, params=params, json={"revision": revision, "canvas": {}}).status_code == 404


def test_canvas_checks_selected_source_before_any_write(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "app.db", vault)) as client:
        root = _page(client, "자료")
        host = _page(client, "캔버스 노트")
        origin = _page(client, "동일 이름", root["path"])
        owner = {"path": host["path"], "page_uid": host["meta"]["page_uid"]}
        candidates = client.get("/api/todos/page-candidates").json()["items"]
        selected = next(item for item in candidates if item["path"] == origin["path"])
        source = {"path": selected["path"], "page_uid": selected["page_uid"]}
        url = "/api/pages/canvas"
        revision = client.get(url, params=owner).json()["revision"]
        card = {"id": "reference", "kind": "page", "x": 10, "y": 20, **source}
        assert client.get(url + "/source", params=source).status_code == 200
        assert client.delete("/api/pages", params={"path": source["path"]}).status_code == 200
        replacement = _page(client, "동일 이름", root["path"])
        assert replacement["path"] == source["path"] and replacement["meta"]["page_uid"] != source["page_uid"]
        replacement_meta = vault / replacement["path"] / "_page.json"
        before = replacement_meta.read_bytes()
        assert client.get(url + "/source", params=source).status_code == 404
        draft = {"revision": revision, "canvas": {"cards": [card]}}
        assert client.put(url, params=owner, json=draft).status_code == 409
        assert not (vault / host["path"] / "_canvas.json").exists()
        assert replacement_meta.read_bytes() == before

        card["page_uid"] = replacement["meta"]["page_uid"]
        saved = client.put(url, params=owner, json=draft)
        assert saved.status_code == 200
        assert client.delete("/api/pages", params={"path": source["path"]}).status_code == 200
        card["x"] = 100
        draft["revision"] = saved.json()["revision"]
        stale_image = {**card, "id": "image", "kind": "image", "name": "photo.png"}
        state_file = vault / host["path"] / "_canvas.json"
        before = state_file.read_bytes()
        draft["canvas"]["cards"].append(stale_image)
        assert client.put(url, params=owner, json=draft).status_code == 409
        assert state_file.read_bytes() == before
        draft["canvas"]["cards"].pop()
        assert client.put(url, params=owner, json=draft).status_code == 200
        assert client.get(url, params=owner).json()["sources"] == {}
