import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app import confluence_import_refresh
from app.confluence_import import ConfluencePreview, source_link
from app.vault import content_revision
from test_confluence_import import ROOT
from test_confluence_import_refresh import UpdatedMcp, _fixture
from test_confluence_import_save import HEADERS, SELECTED, app_and_reader


def refresh_request(body):
    return {**body, "pages": [{**page, "version": UpdatedMcp.versions[page["id"]]} for page in SELECTED]}


@pytest.mark.parametrize("legacy", [False, True])
def test_refresh_never_rewrites_a_user_code_example(tmp_path, legacy):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        body, saved = _fixture(client, app, "tree")
        vault = app.state.vault
        path = saved["child_paths"][-1]
        page = vault.read(path)
        old = source_link("https://wiki.example.invalid/pages/210", 2)
        block = page["content"].rstrip("\r\n") if not legacy else old
        memo = f"Keep this example.\r\n~~~markdown\r\n{block}\r\n~~~\r\n"
        marker = dict(page["meta"]["confluence_import"])
        if legacy:
            marker.pop("section_id", None)
        vault.write(path, memo, extra_meta={"confluence_import": marker})
        before = {path: vault.read(path) for path in [saved["path"], *saved["child_paths"]]}
        app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
        result = client.post("/api/confluence-import/refresh", json=refresh_request(body))
        assert result.status_code == 409
        assert {path: vault.read(path) for path in before} == before


@pytest.mark.parametrize("mode", ["tree", "merge"])
def test_refresh_rejects_marker_only_in_editor_fence_with_backticks_in_info(tmp_path, monkeypatch, mode):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        body, saved = _fixture(client, app, mode)
        vault = app.state.vault
        leaf = saved["child_paths"][-1]
        managed = vault.read(leaf)["content"]
        vault.write(leaf, f"```markdown `example`\n{managed}```\n")
        before = {path: vault.read(path) for path in [saved["path"], *saved["child_paths"]]}
        if mode == "merge":
            body["target"]["revision"] = content_revision(before[saved["path"]]["content"])
        app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
        note_write = Mock(wraps=vault.write)
        receipt_write = Mock(wraps=confluence_import_refresh.replace_content)
        monkeypatch.setattr(vault, "write", note_write)
        monkeypatch.setattr(confluence_import_refresh, "replace_content", receipt_write)

        result = client.post("/api/confluence-import/refresh", json=refresh_request(body))

        assert result.status_code == 409
        note_write.assert_not_called()
        receipt_write.assert_not_called()
        assert {path: vault.read(path) for path in before} == before


def test_refresh_adopts_only_pristine_legacy_link_pages(tmp_path):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        body, saved = _fixture(client, app, "tree")
        vault = app.state.vault
        for path in [saved["path"], *saved["child_paths"]]:
            page = vault.read(path)
            marker = dict(page["meta"]["confluence_import"])
            marker.pop("section_id", None)
            vault.write(path, source_link(marker["url"], marker["version"]) + "\n",
                        extra_meta={"confluence_import": marker})
        app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
        assert client.post("/api/confluence-import/refresh", json=refresh_request(body)).json()["updated"] is True
        root = vault.read(saved["path"])
        section = root["meta"]["confluence_import"]["section_id"]
        assert f"<!-- confluence-import:{section} -->" in root["content"]


@pytest.mark.parametrize(("opening", "closing"), [
    ("```markdown", "```"), ("```markdown `example`", "```"), ("<pre>", "</pre>"),
])
def test_refresh_updates_managed_region_and_leaves_copied_example_verbatim(tmp_path, opening, closing):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        body, saved = _fixture(client, app, "tree")
        vault = app.state.vault
        leaf = saved["child_paths"][-1]
        managed = vault.read(leaf)["content"]
        example = f"\nKeep this example.\n{opening}\n{managed}{closing}\n"
        vault.write(leaf, managed + example)
        app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
        assert client.post("/api/confluence-import/refresh", json=refresh_request(body)).json()["updated"] is True
        assert vault.read(leaf)["content"] == managed.replace("· v2", "· v4") + example


@pytest.mark.parametrize("mode", ["tree", "merge"])
@pytest.mark.parametrize("interruption", ["body", "metadata", "exception"])
def test_refresh_interruption_retries_without_losing_notes_or_policy(tmp_path, monkeypatch, mode, interruption):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        body, saved = _fixture(client, app, mode)
        vault = app.state.vault
        paths = [saved["path"], *saved["child_paths"]]
        policy = {"mode": "on", "target": "synthetic", "schedule": "daily"}
        before = {}
        for index, path in enumerate(paths):
            original = vault.read(path)
            before[path] = vault.write(path, original["content"] + f"\r\nMemo {index}\r\n",
                                       extra_meta={"confluence_publish": policy})
        body = refresh_request(body)
        if mode == "merge":
            body["target"]["revision"] = content_revision(before[paths[0]]["content"])

        if interruption == "exception":
            original_write = vault._write_meta
            writes = []

            def fail_second(path, meta):
                writes.append(path)
                if len(writes) == 2:
                    raise OSError("synthetic metadata failure")
                original_write(path, meta)

            app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
            with monkeypatch.context() as patch:
                patch.setattr(vault, "_write_meta", fail_second)
                assert client.post("/api/confluence-import/refresh", json=body).status_code == 503
            assert {path: vault.read(path) for path in paths} == before
        else:
            child = subprocess.run(
                [sys.executable, "-c", """
import json
import os
import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, "tests")
from app.confluence_import import ConfluencePreview
from test_confluence_import_refresh import UpdatedMcp
from test_confluence_import import ROOT
from test_confluence_import_save import HEADERS, app_and_reader

app, _ = app_and_reader(Path(sys.argv[1]))
app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
vault = app.state.vault
original = vault._write_meta

def kill_first(path, meta):
    if sys.argv[2] == "metadata":
        original(path, meta)
    os._exit(38)

vault._write_meta = kill_first
with TestClient(app, headers=HEADERS) as client:
    client.post("/api/confluence-import/refresh", json=json.load(sys.stdin))
""", str(tmp_path), interruption],
                input=json.dumps(body), capture_output=True, text=True,
                cwd=Path(__file__).resolve().parents[1], timeout=60,
            )
            assert child.returncode == 38, child.stderr
            assert "· v3" in vault.read(paths[0])["content"]
            assert {path: vault.read(path) for path in paths[1:]} == {path: before[path] for path in paths[1:]}

    resumed, _ = app_and_reader(tmp_path)
    resumed.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
    with TestClient(resumed, headers=HEADERS) as client:
        incompatible = {**body, "pages": body["pages"][:1]}
        assert client.post("/api/confluence-import/refresh", json=incompatible).status_code == 409
        changed_policy = {**policy, "target": "second-synthetic", "schedule": "manual"}
        resumed.state.vault.set_meta(paths[0], confluence_publish=changed_policy)
        for path in (paths[0], paths[-1]):
            page = client.get("/api/pages", params={"path": path}).json()
            edited = "Edits during recovery\r\n\r\n" + page["content"]
            assert client.put("/api/pages", params={"path": path},
                              json={"content": edited, "content_revision": page["content_revision"]}).status_code == 200
        assert client.post("/api/confluence-import/refresh", json=body).json() == {
            "path": paths[0], "child_paths": paths[1:], "updated": True,
        }
        for path, version in zip(paths, [3, 2, 4], strict=True):
            page = client.get("/api/pages", params={"path": path}).json()
            expected = before[path]["content"].replace("원문 · v2", f"원문 · v{version}")
            if path in (paths[0], paths[-1]):
                expected = "Edits during recovery\r\n\r\n" + expected
            assert page["content"] == expected
            assert page["meta"]["confluence_publish"] == (changed_policy if path == paths[0] else policy)
        assert list((resumed.state.vault.root / ".confluence-refresh").glob("*.json")) == []
        assert client.post("/api/confluence-import/refresh", json=body).json()["updated"] is False
