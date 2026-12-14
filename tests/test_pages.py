from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture()
def client(tmp_path: Path):
    with TestClient(create_app(tmp_path / "t.db", tmp_path / "vault")) as c:
        c.vault_dir = tmp_path / "vault"  # type: ignore[attr-defined]
        yield c


def test_create_and_tree(client) -> None:
    a = client.post("/api/pages", json={"parent": "", "title": "일지"}).json()
    assert a["path"] == "일지"
    client.post("/api/pages", json={"parent": "일지", "title": "2026-11", "type": "journal"})
    client.post("/api/pages", json={"parent": "", "title": "스터디", "type": "html"})
    tree = client.get("/api/pages/tree").json()["tree"]
    assert [n["title"] for n in tree] == ["일지", "스터디"]
    assert tree[0]["children"][0]["path"] == "일지/2026-11"
    assert tree[0]["children"][0]["type"] == "journal"


def test_duplicate_title_gets_suffix(client) -> None:
    client.post("/api/pages", json={"title": "상위"})
    client.post("/api/pages", json={"parent": "상위", "title": "메모"})
    b = client.post("/api/pages", json={"parent": "상위", "title": "메모"}).json()
    assert b["path"] == "상위/메모 (2)"
    # a top-level tree name may not repeat (V-025)
    assert client.post("/api/pages", json={"title": "상위"}).status_code == 400


def test_read_write_content(client) -> None:
    client.post("/api/pages", json={"title": "n"})
    r = client.put("/api/pages", params={"path": "n"}, json={"content": "# hi"})
    assert r.json()["content"] == "# hi"
    assert (client.vault_dir / "n" / "index.md").read_text(encoding="utf-8") == "# hi"
    client.post("/api/pages", json={"title": "h", "type": "html"})
    client.put("/api/pages", params={"path": "h"}, json={"content": "<p>x</p>"})
    assert (client.vault_dir / "h" / "index.html").is_file()


@pytest.mark.parametrize("change", ["replace_page", "edit_body", "link_issue"])
def test_guarded_page_write_rejects_replaced_identity_or_revision_before_writes(client, monkeypatch, change):
    from app import memo

    client.post("/api/pages", json={"title": "Keep this tree"}).raise_for_status()
    params = {"path": "Draft target"}
    client.post("/api/pages", json={"title": params["path"]}).raise_for_status()
    original = client.get("/api/pages", params=params).json()
    if change == "replace_page":
        client.delete("/api/pages", params=params).raise_for_status()
        client.post("/api/pages", json={"title": params["path"]}).raise_for_status()
    elif change == "edit_body":
        client.put("/api/pages", params=params, json={"content": "New content"}).raise_for_status()
    else:
        issue = client.post("/api/todos", json={"title": "New issue link"}).json()
        client.post(f"/api/todos/{issue['id']}/pages", json=[
            {"path": params["path"], "page_uid": original["meta"]["page_uid"]},
        ]).raise_for_status()
    latest = client.get("/api/pages", params=params).json()
    if change == "link_issue":
        assert latest["content_revision"] == original["content_revision"]
        assert latest["meta"]["page_uid"] == original["meta"]["page_uid"]
        assert latest["linked_issues"]
    if change == "replace_page":
        assert latest["content_revision"] == original["content_revision"]
        assert latest["meta"]["page_uid"] != original["meta"]["page_uid"]
    calls = []
    monkeypatch.setattr(memo, "before_page_write", lambda *_: calls.append("write"))
    response = client.put("/api/pages", params=params, json={
        "content": "Reviewed draft",
        "content_revision": original["content_revision"],
        "expected_page_uid": original["meta"]["page_uid"],
    })
    assert response.status_code == 409
    assert calls == []
    assert client.get("/api/pages", params=params).json() == latest


def test_guarded_page_write_accepts_current_identity_and_revision(client):
    params = {"path": "Draft target"}
    client.post("/api/pages", json={"title": params["path"]}).raise_for_status()
    original = client.get("/api/pages", params=params).json()
    response = client.put("/api/pages", params=params, json={
        "content": "Reviewed draft",
        "content_revision": original["content_revision"],
        "expected_page_uid": original["meta"]["page_uid"],
    })
    response.raise_for_status()
    assert response.json()["content"] == "Reviewed draft"


def test_photo_note_delete_conflict_reopen_and_undo_keep_attachment(client) -> None:
    """A cut or deletion edits references. Another occurrence and an unsaved Undo still own the bytes."""
    page = {"path": "LOT-TEST-001"}
    client.post("/api/pages", json={"title": page["path"]}).raise_for_status()
    data = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGTsAAAAASUVORK5CYII=")
    uploaded = client.post("/api/pages/files", params={**page, "name": "image.png"}, content=data)
    uploaded.raise_for_status()
    rel = uploaded.json()["file"]
    picture = f"![EQ-A01]({rel}){{size=small}}"
    original = f"- LOT-TEST-001\r\n  - {picture}\r\n    - EQ-A01\r\n- {picture}\r\n"

    def save(content: str, revision: str | None = None):
        return client.put("/api/pages", params=page, json={"content": content, "content_revision": revision})

    initial = save(original).json()["content_revision"]
    once = original.replace(picture, "", 1)
    second = save(once, initial).json()["content_revision"]
    assert save("", initial).status_code == 409
    assert client.get("/api/pages", params=page).json()["content"] == once
    empty = save("", second).json()["content_revision"]
    assert (client.vault_dir / page["path"] / "index.md").read_bytes() == b""
    assert (client.vault_dir / page["path"] / rel).read_bytes() == data
    save(original, empty).raise_for_status()
    assert client.get("/api/pages", params=page).json()["content"] == original
    assert client.get("/api/pages/file", params={**page, "name": Path(rel).name}).content == data


def test_note_preserves_mixed_line_endings(client) -> None:
    client.post("/api/pages", json={"title": "line-endings"})
    content = "# 제목\r\n\r\n```\n한글\r```\n"
    path = {"path": "line-endings"}
    stored = client.vault_dir / "line-endings" / "index.md"
    stored.write_bytes(content.encode("utf-8"))
    assert client.get("/api/pages", params=path).json()["content"] == content
    updated = content.replace("제목", "수정")
    assert client.put("/api/pages", params=path, json={"content": updated}).json()["content"] == updated
    assert stored.read_bytes() == updated.encode("utf-8")


def test_note_layout_round_trip_without_rewriting_markdown(client) -> None:
    path = {"path": "columns"}
    client.post("/api/pages", json={"title": "columns"})
    content = "# 왼쪽\r\n\r\n<!-- column -->\r\n\r\n# 오른쪽\r\n"
    client.put("/api/pages", params=path, json={"content": content})
    assert "note_layout" not in client.get("/api/pages", params=path).json()["meta"]
    layout = {"mode": "scroll", "widths": [30, 70]}
    saved = client.put("/api/pages/layout", params=path, json=layout)
    assert saved.json() == {"note_layout": layout}
    assert (client.vault_dir / "columns" / "index.md").read_bytes() == content.encode("utf-8")
    client.put("/api/pages", params=path, json={"content": content.replace("오른쪽", "수정")})
    page = client.patch("/api/pages", params=path, json={"title": "renamed"}).json()
    assert client.get("/api/pages", params={"path": page["path"]}).json()["meta"]["note_layout"] == layout


def test_note_layout_rows_round_trip_and_validation(client) -> None:
    client.post("/api/pages", json={"title": "grid"})
    path = {"path": "grid"}
    content = "A\n<!-- column -->\nB\n<!-- row -->\nC\n"
    client.put("/api/pages", params=path, json={"content": content})
    layout = {"mode": "fit", "rows": [[40, 60], [100]]}
    assert client.put("/api/pages/layout", params=path, json=layout).json() == {"note_layout": layout}
    assert client.get("/api/pages", params=path).json()["meta"]["note_layout"] == layout
    assert (client.vault_dir / "grid" / "index.md").read_bytes() == content.encode("utf-8")
    for bad in ([[40, 50], [100]], [[100]], [[40, 60], []], [[20] * 5, [100]], [[100]] * 7):
        assert client.put("/api/pages/layout", params=path, json={"mode": "fit", "rows": bad}).status_code == 422
    assert client.get("/api/pages", params=path).json()["meta"]["note_layout"] == layout


@pytest.mark.parametrize("layout", [
    {"mode": "invalid", "widths": [50, 50]},
    {"mode": "fit", "widths": [30, 60]},
    {"mode": "fit", "widths": [0, 100]},
    {"mode": "fit", "widths": [100]},
    {"mode": "fit", "widths": [20, 20, 20, 20, 20]},
    {"mode": "fit", "widths": ["50", 50]},
])
def test_note_layout_rejects_invalid_values(client, layout) -> None:
    client.post("/api/pages", json={"title": "columns"})
    path = {"path": "columns"}
    assert client.put("/api/pages/layout", params=path, json=layout).status_code == 422
    assert "note_layout" not in client.get("/api/pages", params=path).json()["meta"]


def test_note_layout_rejects_other_page_types(client) -> None:
    client.post("/api/pages", json={"title": "html", "type": "html"})
    layout = {"mode": "fit"}
    assert client.put("/api/pages/layout", params={"path": "html"}, json=layout).status_code == 400
    assert client.put("/api/pages/layout", params={"path": "missing"}, json=layout).status_code == 404


def test_rename_move_order(client) -> None:
    client.post("/api/pages", json={"title": "a"})
    client.post("/api/pages", json={"title": "b"})
    r = client.patch("/api/pages", params={"path": "a"}, json={"title": "renamed", "parent": "b"})
    assert r.json()["path"] == "b/renamed"
    assert r.json()["meta"]["title"] == "renamed"
    r = client.patch("/api/pages", params={"path": "b"}, json={"order": 9})
    assert r.json()["meta"]["order"] == 9


def test_cannot_move_into_self(client) -> None:
    client.post("/api/pages", json={"title": "a"})
    client.post("/api/pages", json={"parent": "a", "title": "c"})
    r = client.patch("/api/pages", params={"path": "a"}, json={"parent": "a/c"})
    assert r.status_code == 400 and "error" in r.json()


def test_delete_goes_to_trash(client) -> None:
    client.post("/api/pages", json={"title": "keep"})  # the last top-level tree cannot be deleted (V-025)
    client.post("/api/pages", json={"title": "gone"})
    r = client.delete("/api/pages", params={"path": "gone"})
    trashed = r.json()["trashed"]
    assert trashed.startswith(".trash/")
    assert (client.vault_dir / trashed / "_page.json").is_file()
    assert [n["path"] for n in client.get("/api/pages/tree").json()["tree"]] == ["keep"]
    assert client.get("/api/pages", params={"path": "gone"}).status_code == 404


@pytest.mark.parametrize("bad", ["../x", "..", ".trash/x", "a/../../x", "files"])
def test_path_traversal_rejected(client, bad) -> None:
    r = client.get("/api/pages", params={"path": bad})
    assert r.status_code in (400, 404)
    assert "error" in r.json()


def test_bad_title_and_type(client) -> None:
    assert client.post("/api/pages", json={"title": "///"}).status_code == 400
    assert client.post("/api/pages", json={"title": "x", "type": "zzz"}).status_code == 400


def test_icon_edits_merge_and_guard_identity(client):
    path = "Icon sample"
    params = {"path": path}
    client.post("/api/pages", json={"title": path}).raise_for_status()
    uid = client.get("/api/pages", params=params).json()["meta"]["page_uid"]

    def edit(field, previous, value):
        return client.patch("/api/pages/icon", params=params, json={
            "field": field, "previous": previous, "value": value, "page_uid": uid,
        })

    vault = client.app.state.vault
    vault.set_meta(path, custom={"keep": True})
    edit("icon_color", None, "blue").raise_for_status()
    edit("icon_shape", None, "flag").raise_for_status()
    assert edit("icon_shape", None, "doc").status_code == 409
    for field, value in [("icon_color", "url(x)"), ("icon_shape", "<svg>"), ("title", "doc")]:
        assert edit(field, None, value).status_code == 422
    edit("icon_color", "blue", None).raise_for_status()
    meta = vault.read(path)["meta"]
    assert meta["custom"] == {"keep": True} and meta["icon_shape"] == "flag"
    assert "icon_color" not in meta
    client.patch("/api/pages", params=params, json={"title": "Renamed"}).raise_for_status()
    client.post("/api/pages", json={"title": path}).raise_for_status()
    assert edit("icon_shape", None, "flag").status_code == 409
    assert "icon_shape" not in vault.read(path)["meta"]


def test_concurrent_icon_edits_from_independent_vaults(client):
    from app.vault import Vault

    path = "Concurrent sample"
    client.post("/api/pages", json={"title": path}).raise_for_status()
    uid = client.get("/api/pages", params={"path": path}).json()["meta"]["page_uid"]
    start = Barrier(2)

    def edit(field, value):
        vault = Vault(client.vault_dir)
        start.wait(timeout=5)
        vault.set_page_icon(path, uid, field, None, value)

    with ThreadPoolExecutor(max_workers=2) as workers:
        shape = workers.submit(edit, "icon_shape", "book")
        color = workers.submit(edit, "icon_color", "red")
        shape.result(timeout=10)
        color.result(timeout=10)
    meta = client.app.state.vault.read(path)["meta"]
    assert (meta["icon_shape"], meta["icon_color"]) == ("book", "red")
