import json
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.confluence_import import ConfluencePreview
from app.issue_pages import identity
from app.main import create_app
from app.routers.confluence_import import router
from app.vault import VaultError, content_revision
from test_confluence_import import ROOT, SyntheticMcp

HEADERS = {"X-MI-Confluence-Preview": "1"}
SELECTED = [
    {"id": "100", "version": 2, "parent_id": None},
    {"id": "200", "version": 2, "parent_id": "100"},
    {"id": "210", "version": 2, "parent_id": "200"},
]


def app_and_reader(tmp_path):
    app = create_app(tmp_path / "test.db", tmp_path / "vault")
    reader = SyntheticMcp()
    if not hasattr(app.state, "confluence_preview"):
        static = app.router.routes.pop()
        app.include_router(router)
        app.router.routes.append(static)
    app.state.confluence_preview = ConfluencePreview(reader, {ROOT: "100"})
    return app, reader


def test_save_default_tree_reopens_and_exact_retry_skips_reader(tmp_path):
    app, reader = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        request = {"url": ROOT, "mode": "tree", "pages": SELECTED}
        first = client.post("/api/confluence-import/save", json=request)
        assert first.status_code == 200
        path = first.json()["path"]
        assert first.json()["created"] is True
        reader.calls.clear()
        second = client.post("/api/confluence-import/save", json={**request, "pages": SELECTED[::-1]})
        assert second.json() == {"path": path, "created": False}
        assert reader.calls == []
        root, = client.get("/api/pages/tree").json()["tree"]
        child, = root["children"]
        grandchild, = child["children"]
        assert [root["path"], child["path"], grandchild["path"]] == [
            path, path + "/검증 문서 200", path + "/검증 문서 200/검증 문서 210",
        ]
        for node, source in zip([root, child, grandchild], SELECTED, strict=True):
            imported = client.get("/api/pages", params={"path": node["path"]}).json()
            assert imported["meta"]["confluence_publish"] == {"mode": "off"}
            assert imported["meta"]["confluence_import"]["id"] == source["id"]
            assert imported["meta"]["confluence_import"]["version"] == 2
            assert f"/pages/{source['id']}" in imported["content"]


def test_merge_preserves_personal_body_and_section_origin_on_retry(tmp_path):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        vault = app.state.vault
        personal = "내 메모\r\n\r\n편집 중인 내용"
        policy = {"mode": "on", "target": "synthetic", "schedule": "daily"}
        target = vault.create("", "개인 노트", content=personal, extra_meta={"confluence_publish": policy})
        vault.create(target["path"], "검증 문서 200", content="사용자 하위 노트")
        uid = identity(vault, target["path"])["meta"]["page_uid"]
        request = {
            "url": ROOT, "mode": "merge", "pages": SELECTED,
            "target": {"path": target["path"], "page_uid": uid, "revision": content_revision(personal)},
        }
        saved = client.post("/api/confluence-import/save", json=request)
        assert saved.json() == {"path": target["path"], "created": True}
        merged = client.get("/api/pages", params={"path": saved.json()["path"]}).json()
        assert merged["content"].startswith(personal + "\r\n\r\n")
        assert ROOT in merged["content"]
        section, = merged["meta"]["confluence_import_sections"].values()
        assert section["source"]["id"] == "100"
        assert section["source"]["url"] == ROOT
        assert section["source"]["version"] == 2
        assert section["section_id"] in merged["content"]
        assert merged["meta"]["confluence_publish"] == policy
        child = next(node for node in vault.tree()[0]["children"] if node["path"].endswith("(2)"))
        assert vault.read(child["path"])["meta"]["confluence_publish"] == {"mode": "off"}
        assert vault.read(target["path"] + "/검증 문서 200")["content"] == "사용자 하위 노트"
        vault.write(target["path"], merged["content"] + "\n새 메모")
        assert client.post("/api/confluence-import/save", json=request).json()["created"] is False
        assert vault.read(target["path"])["content"] == merged["content"] + "\n새 메모"


@pytest.mark.parametrize("intervening_edit", [False, True])
def test_merge_resumes_after_real_process_exit_between_body_and_metadata(tmp_path, intervening_edit):
    app, _ = app_and_reader(tmp_path)
    vault = app.state.vault
    policy = {"mode": "on", "target": "synthetic", "schedule": "idle_5m"}
    path = vault.create("", "Personal note", content="Existing memo\r\n", extra_meta={"confluence_publish": policy})["path"]
    prior = identity(vault, path)
    body = {
        "url": ROOT, "mode": "merge", "pages": SELECTED,
        "target": {"path": path, "page_uid": prior["meta"]["page_uid"], "revision": content_revision(prior["content"])},
    }
    child = subprocess.run(
        [sys.executable, "-c", """
import json
import os
import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, "tests")
from test_confluence_import_save import HEADERS, app_and_reader

app, _ = app_and_reader(Path(sys.argv[1]))
vault = app.state.vault
write_meta = vault._write_meta
def crash_after_merge_body(page_dir, meta):
    content = page_dir / "index.md"
    if "confluence_import_sections" in meta and content.is_file() and b"<!-- confluence-import:" in content.read_bytes():
        os._exit(37)
    write_meta(page_dir, meta)

vault._write_meta = crash_after_merge_body
with TestClient(app, headers=HEADERS) as client:
    response = client.post("/api/confluence-import/save", json=json.load(sys.stdin))
    raise SystemExit(f"Expected a forced exit during save; received {response.status_code}")
""", str(tmp_path)],
        input=json.dumps(body), text=True, capture_output=True,
        cwd=Path(__file__).resolve().parents[1], timeout=30,
    )
    assert child.returncode == 37, child.stderr

    reopened, reader = app_and_reader(tmp_path)
    with TestClient(reopened, headers=HEADERS) as client:
        before = client.get("/api/pages", params={"path": path}).json()
        assert before["content"].count(ROOT) == 1
        pending, = before["meta"]["confluence_import_sections"].values()
        assert pending["pending_revision"] == body["target"]["revision"]
        expected = before["content"]
        if intervening_edit:
            expected = "Colleague update\r\n" + expected + "\r\nMore notes"
            edit = client.put("/api/pages", params={"path": path},
                              json={"content": expected, "content_revision": before["content_revision"]})
            assert edit.status_code == 200
        resumed = client.post("/api/confluence-import/save", json=body)
        assert resumed.json() == {"path": path, "created": True}
        assert reader.calls == []
        after = client.get("/api/pages", params={"path": path}).json()
        assert after["content"] == expected
        assert after["meta"]["confluence_publish"] == policy
        completed, = after["meta"]["confluence_import_sections"].values()
        assert "pending_revision" not in completed
        assert completed["source"]["url"] == ROOT
        assert client.post("/api/confluence-import/save", json=body).json() == {"path": path, "created": False}
        assert len(reopened.state.vault.tree()[0]["children"]) == 1


def test_failure_rolls_back_and_retry_works(tmp_path, monkeypatch):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        vault = app.state.vault
        original = vault.create

        def fail_child(parent, title, *args, **kwargs):
            if title == "검증 문서 210":
                raise VaultError("합성 실패", 503)
            return original(parent, title, *args, **kwargs)

        monkeypatch.setattr(vault, "create", fail_child)
        request = {"url": ROOT, "mode": "tree", "pages": SELECTED}
        assert client.post("/api/confluence-import/save", json=request).status_code == 503
        assert vault.tree() == []
        monkeypatch.setattr(vault, "create", original)
        assert client.post("/api/confluence-import/save", json=request).json()["created"] is True


def test_save_requires_the_current_source_version_ancestry_and_destination(tmp_path):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        vault = app.state.vault
        request = {"url": ROOT, "mode": "tree", "pages": SELECTED}
        for changed in ([{**SELECTED[0], "version": 1}], [SELECTED[0], SELECTED[2]]):
            assert client.post("/api/confluence-import/save", json={**request, "pages": changed}).status_code == 409
        assert vault.tree() == []
        target = vault.create("", "개인 노트", content="원본")
        uid = identity(vault, target["path"])["meta"]["page_uid"]
        stale = {"path": target["path"], "page_uid": uid, "revision": content_revision("변경 전")}
        assert client.post("/api/confluence-import/save", json={**request, "mode": "merge", "target": stale}).status_code == 409
        assert vault.read(target["path"])["content"] == "원본"


def test_merge_metadata_failure_restores_note_and_removes_new_children(tmp_path, monkeypatch):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        vault = app.state.vault
        path = vault.create("", "개인 노트", content="원본")["path"]
        prior = identity(vault, path)
        request = {
            "url": ROOT, "mode": "merge", "pages": SELECTED,
            "target": {"path": path, "page_uid": prior["meta"]["page_uid"], "revision": content_revision("원본")},
        }
        original = vault._write_meta

        def fail_merge(page_dir, meta):
            if ("confluence_import_sections" in meta
                    and b"<!-- confluence-import:" in (page_dir / "index.md").read_bytes()):
                raise OSError("synthetic disk failure")
            original(page_dir, meta)

        monkeypatch.setattr(vault, "_write_meta", fail_merge)
        assert client.post("/api/confluence-import/save", json=request).status_code == 503
        assert vault.read(path) == prior
        assert vault.tree()[0]["children"] == []
        monkeypatch.setattr(vault, "_write_meta", original)
        assert client.post("/api/confluence-import/save", json=request).json() == {"created": True, "path": path}


def test_merge_refuses_a_recreated_destination_even_at_the_same_path(tmp_path):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        vault = app.state.vault
        path = vault.create("", "개인 노트", content="원본")["path"]
        prior = identity(vault, path)
        vault.delete(path)
        assert vault.create("", "개인 노트", content="원본")["path"] == path
        identity(vault, path)
        request = {
            "url": ROOT, "mode": "merge", "pages": SELECTED,
            "target": {"path": path, "page_uid": prior["meta"]["page_uid"], "revision": content_revision("원본")},
        }
        assert client.post("/api/confluence-import/save", json=request).status_code == 409
        assert vault.read(path)["content"] == "원본"
        assert vault.tree()[0]["children"] == []
