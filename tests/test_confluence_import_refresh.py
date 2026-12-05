import pytest
from fastapi.testclient import TestClient

from app.confluence_import import ConfluencePreview, SourcePage
from app.issue_pages import identity
from app.vault import content_revision
from test_confluence_import import ROOT, SyntheticMcp
from test_confluence_import_save import HEADERS, SELECTED, app_and_reader


class UpdatedMcp(SyntheticMcp):
    versions = {"100": 3, "200": 2, "210": 4}

    @classmethod
    def updated(cls, page):
        return SourcePage(page.id, page.parent_id, page.title, page.url, cls.versions.get(page.id, page.version))

    def read_page(self, page_id):
        return self.updated(super().read_page(page_id))

    def iter_children(self, page_id):
        for page in super().iter_children(page_id):
            yield self.updated(page)


def _fixture(client, app, mode):
    request = {"url": ROOT, "mode": mode, "pages": SELECTED}
    if mode == "merge":
        vault = app.state.vault
        target = vault.create("", "개인 메모", content="원래 노트\r\n\r\n보존")
        uid = identity(vault, target["path"])["meta"]["page_uid"]
        request["target"] = {"path": target["path"], "page_uid": uid, "revision": content_revision(target["content"])}
    result = client.post("/api/confluence-import/save", json=request).json()
    return request, result


@pytest.mark.parametrize("mode", ["tree", "merge"])
def test_returns_child_paths_and_refresh_preserves_local_memos(tmp_path, mode):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        request, result = _fixture(client, app, mode)
        root = result["path"]
        middle = root + "/검증 문서 200"
        leaf = middle + "/검증 문서 210"
        assert result["child_paths"] == [middle, leaf]
        retry = client.post("/api/confluence-import/save", json=request).json()
        assert retry == {"path": root, "created": False, "child_paths": [middle, leaf]}
        vault = app.state.vault
        for path in (root, middle, leaf):
            page = vault.read(path)
            vault.write(path, page["content"] + "\r\n내 메모\r\n줄 끝 유지")
        snapshots = {path: vault.read(path) for path in (root, middle, leaf)}
        if mode == "merge":
            request["target"]["revision"] = content_revision(snapshots[root]["content"])

        app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
        request["pages"] = [{**page, "version": UpdatedMcp.versions[page["id"]]} for page in SELECTED]
        fetched = client.post("/api/confluence-import/refresh", json=request)
        assert fetched.json() == {"path": root, "child_paths": [middle, leaf], "updated": True}
        for path, version in ((root, 3), (middle, 2), (leaf, 4)):
            updated = client.get("/api/pages", params={"path": path}).json()
            assert updated["content"] == snapshots[path]["content"].replace(
                "[Confluence 원문 · v2]", f"[Confluence 원문 · v{version}]"
            )
            assert updated["meta"].get("confluence_publish") == snapshots[path]["meta"].get("confluence_publish")
            provenance = updated["meta"].get("confluence_import")
            if path == root and mode == "merge":
                provenance = next(iter(updated["meta"]["confluence_import_sections"].values()))["source"]
            assert provenance["version"] == version
        assert client.post("/api/confluence-import/refresh", json=request).json()["updated"] is False
        assert client.post("/api/confluence-import/save", json=request).json()["created"] is False


@pytest.mark.parametrize("edited", ["merged_root", "leaf"])
def test_refresh_refuses_changed_selection_or_edited_source_region_without_writing(tmp_path, edited):
    app, _ = app_and_reader(tmp_path)
    with TestClient(app, headers=HEADERS) as client:
        request, result = _fixture(client, app, "merge")
        app.state.confluence_preview = ConfluencePreview(UpdatedMcp(), {ROOT: "100"})
        current = [{**page, "version": UpdatedMcp.versions[page["id"]]} for page in SELECTED]
        assert client.post("/api/confluence-import/refresh", json={**request, "pages": current[:2]}).status_code == 409
        vault = app.state.vault
        root = result["path"]
        path = root if edited == "merged_root" else result["child_paths"][-1]
        page = vault.read(path)
        previous_line = "## Confluence 원문" if edited == "merged_root" else "[Confluence 원문 · v2]"
        vault.write(path, page["content"].replace(previous_line, "독립 수정한 원문 설명"))
        request["target"]["revision"] = content_revision(vault.read(root)["content"])
        before = {path: vault.read(path) for path in [root, *result["child_paths"]]}
        assert client.post("/api/confluence-import/refresh", json={**request, "pages": current}).status_code == 409
        assert {path: vault.read(path) for path in before} == before
