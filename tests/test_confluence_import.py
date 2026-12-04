from collections.abc import Iterator

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.confluence_import import ConfluencePreview, ReadError, SourcePage
from app.main import create_app
from app.routers.confluence_import import router

ROOT = "https://wiki.example.invalid/pages/100"


def page(id_: str, parent: str | None, *, url: str | None = None) -> SourcePage:
    return SourcePage(id_, parent, f"검증 문서 {id_}", url or f"https://wiki.example.invalid/pages/{id_}", 2)


class SyntheticMcp:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def read_page(self, page_id: str) -> SourcePage:
        self.calls.append(f"page:{page_id}")
        return page(page_id, None)

    def iter_children(self, page_id: str) -> Iterator[SourcePage]:
        self.calls.append(f"children:{page_id}")
        if page_id == "100":
            yield page("200", "100")
            yield page("300", "100")
            yield page("400", "999")
            yield page("500", "100", url="https://other.example.invalid/pages/500")
        elif page_id == "200":
            yield page("210", "200")
            raise ReadError("private-message")
        elif page_id == "300":
            yield page("100", "300")


def client_for(service: ConfluencePreview | None) -> TestClient:
    app = FastAPI()
    app.state.confluence_preview = service
    app.include_router(router)
    return TestClient(app, headers={"X-MI-Confluence-Preview": "1"})


def test_preview_recurses_and_keeps_available_branches_on_partial_failure():
    mcp = SyntheticMcp()
    response = client_for(ConfluencePreview(mcp, {ROOT: "100"})).post(
        "/api/confluence-import/preview", json={"url": ROOT}
    )
    assert response.status_code == 200
    root = response.json()["root"]
    assert root["source"] == {"id": "100", "url": ROOT, "version": 2, "title": "검증 문서 100"}
    left, right = root["children"]
    assert left["children"][0]["source"]["id"] == "210"
    assert left["issues"] == ["unavailable"]
    assert right["issues"] == ["invalid_child"]
    assert root["issues"] == ["invalid_child"]
    assert "private-message" not in response.text
    assert mcp.calls == ["page:100", "children:100", "children:200", "children:210", "children:300"]


def test_only_exact_approved_links_reach_mcp():
    mcp = SyntheticMcp()
    client = client_for(ConfluencePreview(mcp, {ROOT: "100"}))
    for url in (ROOT + "?q=1", ROOT + "#other", ROOT.replace("100", "200"), "http://localhost:1234/"):
        assert client.post("/api/confluence-import/preview", json={"url": url}).status_code == 403
    assert mcp.calls == []


def test_cross_site_preview_never_reaches_mcp():
    mcp = SyntheticMcp()
    response = client_for(ConfluencePreview(mcp, {ROOT: "100"})).post(
        "/api/confluence-import/preview", json={"url": ROOT}, headers={"Sec-Fetch-Site": "cross-site"}
    )
    assert response.status_code == 403
    assert mcp.calls == []


def test_disconnected_or_unavailable_root_has_actionable_error():
    assert client_for(None).post("/api/confluence-import/preview", json={"url": ROOT}).status_code == 503

    class BrokenMcp(SyntheticMcp):
        def read_page(self, page_id: str) -> SourcePage:
            raise ReadError("private-message")

    response = client_for(ConfluencePreview(BrokenMcp(), {ROOT: "100"})).post(
        "/api/confluence-import/preview", json={"url": ROOT}
    )
    assert response.status_code == 502
    assert "private-message" not in response.text


def test_preview_limit_is_explicit_and_does_not_walk_omitted_pages(monkeypatch):
    monkeypatch.setattr("app.confluence_import.MAX_PAGES", 2)
    mcp = SyntheticMcp()
    root = ConfluencePreview(mcp, {ROOT: "100"}).preview(ROOT)
    assert root.issues == ["limit"]
    assert root.children[0].issues == ["limit"]
    assert mcp.calls == ["page:100", "children:100", "children:200"]


def test_application_preview_starts_disconnected_without_a_synthetic_tree(tmp_path):
    with TestClient(create_app(tmp_path / "app.db", tmp_path / "vault")) as client:
        shell = client.get("/")
        assert shell.status_code == 200
        assert 'id="btn-confluence-import"' in shell.text
        response = client.post(
            "/api/confluence-import/preview", json={"url": ROOT},
            headers={"X-MI-Confluence-Preview": "1"},
        )
        assert response.status_code == 503
        assert set(response.json()) == {"error"}
