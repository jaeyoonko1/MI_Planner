import json
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from journal_api import put_day

from app.cli import run
from app.main import create_app


def _page(client: TestClient, title: str, body: str = "", *, parent: str = "", kind: str = "note") -> str:
    response = client.post("/api/pages", json={"title": title, "parent": parent, "type": kind})
    assert response.status_code == 200, response.text
    path = response.json()["path"]
    response = client.put("/api/pages", params={"path": path}, json={"content": body})
    assert response.status_code == 200, response.text
    return path


def test_search_titles_live_bodies_and_tasks(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "db.sqlite", vault)) as client:
        _page(client, "Needle")
        body = _page(client, "기록", '접두사 nee<span style="font-size:4pt"><span style="color:#d93025">dle</span></span> 접미사')
        _page(client, "HTML 자료", "<p>NEEdle 엔진</p><script>var hiddenNeedle = 1</script>", kind="html")
        deleted = _page(client, "삭제 예정", "needle")
        assert client.delete("/api/pages", params={"path": deleted}).status_code == 200
        task = client.post("/api/todos", json={"title": "이슈 제목", "note": "옛 값"}).json()
        linked = client.post(f"/api/todos/{task['id']}/page", json={}).json()["path"]
        path = vault / linked / "index.md"
        contents = b"needle live\r\n"
        path.write_bytes(contents)
        standalone = client.post("/api/todos", json={"title": "다른 이슈", "note": "needle memo"}).json()

        response = client.get("/api/search", params={"q": " needle "})
        assert response.status_code == 200
        results = response.json()
        assert results["pages"][0]["title"] == "Needle"
        assert any(p["path"] == body and p["snippet"] == "접두사 needle 접미사" for p in results["pages"])
        assert any(t["id"] == task["id"] and t["path"] == linked and "live" in t["snippet"] for t in results["tasks"])
        assert any(t["id"] == standalone["id"] and t["path"] is None for t in results["tasks"])
        assert all(p["path"] != deleted for p in results["pages"])
        assert client.get("/api/search", params={"q": "hiddenNeedle"}).json() == {"pages": [], "tasks": []}
        assert client.get("/api/search", params={"q": "NEEDLE", "limit": 1}).json()["pages"][0]["title"] == "Needle"
        assert client.get("/api/search", params={"q": "  "}).json() == {"pages": [], "tasks": []}
        assert path.read_bytes() == contents


def test_search_journal_returns_distinct_saved_days_and_keeps_legacy_shape(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "db.sqlite", vault)) as client:
        path = "일지/2026/2026-12"
        marker = "측정 점검"
        for day in (5, 6):
            response = put_day(client, f"/api/journal/2026-12/{day}", json={"content": f"시작 **{marker}**"})
            assert response.status_code == 200

        month = vault / path / "index.md"
        before = month.read_text(encoding="utf-8") + (
            f"\n## 2026-12-32\n{marker}\n\n## 2026-11-30\n{marker}\n"
        )
        month.write_text(before, encoding="utf-8")
        meta = client.get("/api/pages", params={"path": path}).json()["meta"]

        def find(query: str, limit: int = 30) -> dict:
            response = client.get("/api/search", params={"q": query, "include_journal": True, "limit": limit})
            assert response.status_code == 200
            return response.json()

        hits = find(marker)["journal"]
        assert [hit["date"] for hit in hits] == ["2026-12-06", "2026-12-05"]
        assert all(hit["path"] == path and hit["snippet"] == f"시작 {marker}" for hit in hits)
        assert all(hit["created"] == meta["created"] and hit["page_uid"] == meta.get("page_uid") for hit in hits)
        assert find(marker, limit=1)["journal"] == hits[:1]
        assert [hit["date"] for hit in find("2026-12-05")["journal"]][:1] == ["2026-12-05"]
        assert find(" ") == {"pages": [], "tasks": [], "journal": []}
        assert set(client.get("/api/search", params={"q": marker}).json()) == {"pages", "tasks"}
        assert month.read_text(encoding="utf-8") == before


def test_search_and_tree_opt_in_to_page_identity_without_writing_legacy_metadata(tmp_path: Path) -> None:
    app = create_app(tmp_path / "db.sqlite", tmp_path / "vault")
    with TestClient(app) as client:
        path = _page(client, "동일 경로 노트", "이전 원문")
        original = client.get("/api/pages", params={"path": path}).json()["meta"]
        legacy = app.state.vault.create("", "기존 식별 노트")["path"]
        legacy_before = (tmp_path / "vault" / legacy / "_page.json").read_bytes()

        def hit(title: str, identity: bool) -> dict:
            response = client.get("/api/search", params={"q": title, "include_page_identity": identity})
            assert response.is_success
            return response.json()["pages"][0]

        def tree_node(title: str, identity: bool) -> dict:
            response = client.get("/api/pages/tree", params={"include_page_identity": identity})
            assert response.is_success
            return next(node for node in response.json()["tree"] if node["title"] == title)

        result = hit(path, True)
        assert result["page_uid"] == tree_node(path, True)["page_uid"] == original["page_uid"]
        assert result["created"] == original["created"]
        assert "page_uid" not in hit(path, False) and "created" not in hit(path, False)
        assert "page_uid" not in tree_node(path, False)
        legacy_hit = hit(legacy, True)
        assert legacy_hit["page_uid"] is None
        assert legacy_hit["created"] == tree_node(legacy, True)["created"]
        assert (tmp_path / "vault" / legacy / "_page.json").read_bytes() == legacy_before

        assert client.delete("/api/pages", params={"path": path}).is_success
        assert _page(client, path, "새 원문") == path
        replacement = client.get("/api/pages", params={"path": path}).json()["meta"]
        assert result["page_uid"] != replacement["page_uid"]
        assert hit(path, True)["page_uid"] == tree_node(path, True)["page_uid"] == replacement["page_uid"]


def test_search_attachments_uses_managed_page_files_and_registered_names(tmp_path: Path, monkeypatch) -> None:
    from app.ppt_attach import PptStore

    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "db.sqlite", vault)) as client:
        first = _page(client, "첫 노트", "원문 그대로")
        second = _page(client, "둘째 노트", "독립 원문")
        archived = _page(client, "삭제 노트")
        filename = "합성 검사 결과.pptx"
        for page in (first, second, archived):
            uploaded = client.post("/api/ppt/upload", params={"path": page, "name": filename}, content=b"ppt-fixture")
            assert uploaded.status_code == 201, uploaded.text
        assert client.delete("/api/pages", params={"path": archived}).status_code == 200
        folder = vault / first / "files"
        (vault / second / "files" / filename).unlink()
        (folder / "합성 검사 사진.png").write_bytes(b"image-fixture")
        (folder / "합성 검사 미등록.pptx").write_bytes(b"unregistered")
        (folder / "ppt-bad0file.json").write_text("{", encoding="utf-8")
        (folder / "ppt-50abcdef.json").write_text(json.dumps({
            "id": "50abcdef", "mode": "link", "name": "합성 검사 \ud800.pptx",
            "link": "unused-fixture",
        }), encoding="utf-8")
        (folder / "ppt-40abcdef.json").write_text(json.dumps({
            "id": "40abcdef", "mode": "link", "name": "합성 검사 링크.pptx",
            "link": r"\\fixture.invalid\share\synthetic.pptx",
        }), encoding="utf-8")
        (vault / "합성 검사 외부.png").write_bytes(b"outside-page")

        def no_target(*_args):
            raise AssertionError("Name search must not resolve attachment targets")

        monkeypatch.setattr(PptStore, "target", no_target)
        files = [vault / first / "index.md", *folder.iterdir(), vault / second / "index.md"]
        before = {path: path.read_bytes() for path in files}

        def find(q: str, **params) -> dict:
            response = client.get("/api/search", params={"q": q, "include_attachments": True, **params})
            assert response.is_success, response.text
            return response.json()

        assert find(filename)["attachments"] == [
            {"name": filename, "path": second, "status": "missing"},
            {"name": filename, "path": first, "status": "available"},
        ]
        assert find("합성 검사", limit=2)["attachments"] == find("합성 검사")["attachments"][:2]
        assert {hit["name"]: hit["status"] for hit in find("합성 검사")["attachments"]} == {
            filename: "available", "합성 검사 링크.pptx": "linked", "합성 검사 사진.png": "available",
        }
        assert set(find(" ", include_journal=True)) == {"pages", "tasks", "journal", "attachments"}
        assert client.get("/api/search", params={"q": filename}).json() == {"pages": [], "tasks": []}
        assert {path: path.read_bytes() for path in files} == before


def test_backlinks_resolve_title_or_full_path_and_skip_literal_examples(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "db.sqlite", tmp_path / "vault")) as client:
        group = _page(client, "문서")
        one = _page(client, "첫째", parent=group)
        _page(client, "둘째", parent=group)
        duplicated_title = _page(client, "중복", parent=one)
        second = _page(client, "중복", parent="문서/둘째")
        unique = _page(client, "고유 제목", parent=one)
        _page(client, "제목만", "[[중복]]")
        _page(client, "예시", r"\[[고유 제목]]" + "\n`[[고유 제목]]`\n~~~md\n[[고유 제목]]\n~~~\n"
              "<!--\n```\n[[고유 제목]]\n-->\n")
        real = _page(client, "실제", "[[ 고유 제목 ]] · [[문서/첫째/중복]]\n[[고유 제목]]")
        after_comment = _page(client, "주석 뒤", "<!--\n```\n--> [[고유 제목]]")
        _page(client, "HTML", "<p>[[고유 제목]]</p>", kind="html")

        def sources(path: str) -> set[str]:
            response = client.get("/api/search/backlinks", params={"path": path})
            assert response.status_code == 200
            return {page["path"] for page in response.json()["pages"]}

        assert sources(unique) == {real, after_comment}
        assert sources(duplicated_title) == {real}
        assert sources(second) == set()
        assert client.get("/api/search/backlinks", params={"path": "없는 곳"}).status_code == 404


def test_bracketed_wiki_targets(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "db", tmp_path / "vault")) as client:
        source = _page(client, "source", "[[[기획] 연결확인]][[제목 [X]]][[[제목]]]\n"
                       "[[[연결확인]] [[[%:]a%5D%5Db]] [[[%]목표]]\n"
                       r"\[[[제외]]] \[[[[제외]] [[a\]b]] " + "`[[[제외]]]`")
        for title in ("[기획] 연결확인", "제목 [X]", "[제목]", "a]]b", "[%]목표", "목표", "연결확인", "[제외]", "제외", "a]b"):
            path = _page(client, title)
            pages = client.get("/api/search/backlinks", params={"path": path}).json()["pages"]
            assert [page["path"] for page in pages] == ([] if title in ("목표", "연결확인", "[제외]", "제외", "a]b") else [source])
            params = {"path": path}
            refs = client.get("/api/search/references", params=params).json()["pages"]
            graph = client.get("/api/search/page-graph", params=params).json()["incoming"]
            impact = client.get("/api/pages/rename-impact", params={**params, "title": "changed"}).json()
            assert [row["path"] for row in refs] == [row["path"] for row in pages]
            assert [row["path"] for row in graph] == [row["path"] for row in pages]
            assert impact["links"] == len(pages)


def test_large_page_graph_limits_results_and_incoming_body_reads(tmp_path: Path, monkeypatch) -> None:
    from app import search
    from app.vault import Vault

    vault = Vault(tmp_path / "vault")
    hub = vault.create("", "Hub")["path"]
    leaves = [vault.create("", f"Leaf {n:02}")["path"] for n in range(12)]
    vault.write(hub, "\n".join(f"[[{leaf}]]" for leaf in leaves))
    for leaf in leaves:
        vault.write(leaf, "[[Hub]]")
    monkeypatch.setattr(search, "GRAPH_NEIGHBOR_LIMIT", 3)
    monkeypatch.setattr(search, "GRAPH_BODY_SCAN_LIMIT", 5)
    body = search._body
    reads = []
    def observed(vault, path):
        reads.append(path)
        return body(vault, path)
    monkeypatch.setattr(search, "_body", observed)

    graph = search.page_graph(vault, hub, None)
    assert graph["incomplete"] is True
    assert [entry["path"] for entry in graph["incoming"]] == leaves[:3]
    assert [entry["path"] for entry in graph["outgoing"]] == leaves[:3]
    assert reads == leaves[:4]

    reads.clear()
    for leaf in leaves:
        vault.write(leaf, "")
    graph = search.page_graph(vault, hub, None)
    assert graph["incomplete"] is True and graph["incoming"] == []
    assert reads == leaves[:5]


def test_page_graph_uses_current_saved_wiki_links(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "db.sqlite", tmp_path / "vault")) as client:
        origin = _page(client, "기준")
        uid = client.get("/api/pages", params={"path": origin}).json()["meta"]["page_uid"]
        folder = _page(client, "자료")
        duplicate = _page(client, "결과", parent=folder)
        _page(client, "결과", parent=_page(client, "보관"))
        target = _page(client, "요약", "[[기준]]")
        _page(client, "코드", "`[[기준]]`")
        _page(client, "인용", "> [[기준]]")
        removed = _page(client, "삭제", "[[기준]]")
        html = _page(client, "첨부 설명", "<p>[[기준]]</p>", kind="html")
        assert client.delete("/api/pages", params={"path": removed}).status_code == 200
        assert put_day(client, "/api/journal/2026-12/05", json={"content": "[[기준]] 일지"}).status_code == 200
        body = f"[[{origin}]] [[결과]] [[{duplicate}]] [[요약]] [[요약]] [[{html}]] [[삭제]]\n"
        assert client.put("/api/pages", params={"path": origin}, json={"content": body}).status_code == 200

        def graph(path, **params):
            return client.get("/api/search/page-graph", params={"path": path, **params})

        response = graph(origin, page_uid=uid)
        assert response.status_code == 200
        result = response.json()
        assert result["center"] == {"path": origin, "title": "기준"}
        assert {node["path"] for node in result["incoming"]} == {target, "일지/2026/2026-12"}
        assert {node["path"] for node in result["outgoing"]} == {duplicate, target, html}
        assert len(result["outgoing"]) == 3
        assert graph(origin, page_uid="stale").status_code == 404
        assert graph(removed).status_code == 404
        assert graph(folder).json() == {"center": {"path": folder, "title": "자료"}, "incoming": [], "outgoing": []}
        assert graph("일지/2026/2026-12").json()["outgoing"] == [{"path": origin, "title": "기준"}]
        assert client.get("/api/pages", params={"path": origin}).json()["content"] == body


def test_references_resolve_saved_sources_and_live_issue_relationships(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    with TestClient(create_app(tmp_path / "db.sqlite", vault)) as client:
        group = _page(client, "문서")
        target = _page(client, "공유", parent=group)
        uid = client.get("/api/pages", params={"path": target}).json()["meta"]["page_uid"]
        relation = {"path": target, "page_uid": uid}
        issue = client.post("/api/todos", json={"title": "이슈", "page_links": [relation]}).json()
        source = _page(client, "출처", f"첫 줄\n다음 [[{target}]] 문장")
        _page(client, "예시", f"<!-- [[{target}]] -->\n\\[[{target}]]")
        title_only = _page(client, "제목", "[[공유]]")
        assert put_day(client, "/api/journal/2026-12/05", json={"content": "첫 줄\n[[공유]] 일지"}).status_code == 200
        month = vault / "일지" / "2026" / "2026-12" / "index.md"
        before = month.read_bytes()

        def references(path, **params):
            return client.get("/api/search/references", params={"path": path, **params})

        response = references(target)
        assert response.status_code == 200
        got = response.json()
        assert [(r["id"], r["title"]) for r in got["issues"]] == [(issue["id"], "이슈")]
        assert {r["path"] for r in got["pages"]} == {source, title_only}
        journal = got["journal"][0]
        assert (journal["date"], journal["line"], journal["snippet"]) == ("2026-12-05", 1, "[[공유]] 일지")
        assert month.read_bytes() == before
        assert {r["path"] for r in client.get("/api/search/backlinks", params={"path": target}).json()["pages"]} == {
            source, title_only, "일지/2026/2026-12",
        }

        _page(client, "공유", parent=_page(client, "다른 폴더"))
        got = references(target).json()
        assert [r["path"] for r in got["pages"]] == [source]
        assert got["journal"] == []
        renamed = client.patch("/api/pages", params={"path": target}, json={"title": "바뀐 이름"}).json()["path"]
        assert references(target).status_code == 404
        client.patch(f"/api/todos/{issue['id']}", json={"title": "새 이슈 이름"})
        got = references(renamed, page_uid=uid).json()
        assert got["issues"][0]["title"] == "새 이슈 이름"
        assert got["pages"] == []
        client.delete(f"/api/todos/{issue['id']}")
        assert references(renamed).json()["issues"] == []
        client.delete("/api/pages", params={"path": renamed})
        replacement = _page(client, "바뀐 이름", parent=group)
        assert replacement == renamed
        assert references(replacement, page_uid=uid).status_code == 404


def test_references_source_recheck_uses_current_text_and_never_initializes_legacy_pages(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    db_path = tmp_path / "db.sqlite"
    with TestClient(create_app(db_path, vault)) as client:
        target = _page(client, "원문")
        line = "중복 [[원문]] 문장"
        source = _page(client, "출처", f"{line}\n{line}\n`[[원문]]`")

        def snapshot():
            return {p.relative_to(vault): p.read_bytes() for p in vault.rglob("*") if p.is_file()}

        def recheck():
            response = client.get("/api/search/references", params={"path": target, "source": source})
            assert response.status_code == 200
            return response.json()["pages"]

        before = snapshot()
        with sqlite3.connect(db_path) as conn:
            db_before = list(conn.iterdump())
            duplicate = recheck()
            assert [row["line"] for row in duplicate] == [0, 1]
            assert all(row["quote"] is None and row["page_uid"] is None for row in duplicate)
            assert duplicate[0]["line_key"] == duplicate[1]["line_key"]
            assert snapshot() == before
            assert list(conn.iterdump()) == db_before

        client.put("/api/pages", params={"path": source}, json={"content": f"한 줄 추가\n{line}"})
        moved, = recheck()
        assert moved["line"] == 1 and moved["quote"] == line and moved["line_key"] == duplicate[0]["line_key"]
        client.delete("/api/pages", params={"path": source})
        assert recheck() == []
        assert _page(client, "출처", line) == source
        replacement, = recheck()
        assert replacement["created"] != moved["created"]


def test_references_match_editable_note_blocks_and_keep_journal_line_links(tmp_path: Path) -> None:
    with TestClient(create_app(tmp_path / "db.sqlite", tmp_path / "vault")) as client:
        target = _page(client, "Target")
        _page(client, "Raw note", "\n".join([
            "> [[Target]] quote", "   > [[Target]] next quote", "",
            "Heading [[Target]] | Value", "--- | :---:", "[[Target]] | Two", "",
            "| [[Target]] bare pipe |", "", "#### [[Target]] deep heading",
            "<!-- note comment\n--> [[Target]] still raw",
        ]))
        active = _page(client, "Editable note", "\n".join([
            "# [[Target]] heading", "- [[Target]] item", "1. **[[Target]]** ordered",
            "plain \\| [[Target]]", "Name | [[Target]] without delimiter", "    > [[Target]] paragraph",
        ]))
        assert put_day(client, "/api/journal/2026-12/05", json={
            "content": "> [[Target]] journal line\n| [[Target]] journal line |",
        }).status_code == 200
        result = client.get("/api/search/references", params={"path": target}).json()
        assert [(p["path"], p["line"]) for p in result["pages"]] == [(active, index) for index in range(6)]
        assert [p["line"] for p in result["journal"]] == [0, 1]


def _excel_table(table_id: str, display: str, *, version: int = 1, **cell: object) -> str:
    payload = {
        "version": version, "id": table_id, "columns": ["excel-column-meta"],
        "rows": [{"id": "excel-row-meta", "cells": [{
            "displayText": display, "value": {"type": "number", "raw": "987654321.0123"},
            "numberFormat": "excel-format-meta", **cell,
        }]}],
    }
    return "```mi-excel-table\n" + json.dumps(payload, ensure_ascii=False) + "\n```"


def test_excel_display_search_uses_live_page_and_preserves_stored_memos(tmp_path: Path) -> None:
    vault, db_path = tmp_path / "vault", tmp_path / "db.sqlite"
    display = '가짜 "측정값" *표시* 😀 12.5%'
    plain_table = _excel_table("page-block-meta", display)
    linked_table = _excel_table("linked-block-meta", display)
    standalone_table = _excel_table("standalone-block-meta", display)
    with TestClient(create_app(db_path, vault)) as client:
        plain_path = _page(client, "별도 문서", "앞 문단\n" + plain_table + "\n뒤 문단")
        task = client.post("/api/todos", json={"title": "Linked", "note": "stale-mirror-only"}).json()
        linked = client.post(f"/api/todos/{task['id']}/page", json={}).json()["path"]
        live_path = vault / linked / "index.md"
        live = linked_table.replace("\n", "\r\n").encode()
        live_path.write_bytes(live)
        solo = client.post("/api/todos", json={"title": "Standalone", "note": standalone_table}).json()

        ids = {task["id"], solo["id"]}
        results = client.get("/api/search", params={"q": display}).json()
        assert {item["path"] for item in results["pages"]} == {plain_path, linked}
        assert {item["id"] for item in results["tasks"]} == ids
        assert all(display in item["snippet"] for item in results["pages"] + results["tasks"])
        assert all("block-meta" not in item["snippet"] for item in results["pages"] + results["tasks"])
        assert {item["id"] for item in client.get("/api/todos", params={"q": display}).json()["items"]} == ids
        assert [item["id"] for item in client.get("/api/todos", params={"q": display, "ids": solo["id"]}).json()["items"]] == [solo["id"]]

        for hidden in ("mi-excel-table", "block-meta", "excel-row-meta", "excel-format-meta", "987654321.0123", "stale-mirror-only"):
            assert client.get("/api/search", params={"q": hidden}).json() == {"pages": [], "tasks": []}
            assert client.get("/api/todos", params={"q": hidden}).json()["items"] == []
        assert client.get("/api/search", params={"q": "뒤 문단"}).json()["pages"][0]["path"] == plain_path
        assert {item["id"] for item in run([
            "--db", str(db_path), "--vault", str(vault), "task", "list", "--q", display,
        ])["items"]} == ids
        assert live_path.read_bytes() == live
        with sqlite3.connect(db_path) as conn:
            assert dict(conn.execute("SELECT id, note FROM tasks")) == {
                task["id"]: "stale-mirror-only", solo["id"]: standalone_table,
            }


def test_excel_search_skips_invalid_unsupported_and_ambiguous_tables(tmp_path: Path) -> None:
    malformed = "```mi-excel-table\ninvalid-json-token\n```"
    unclosed = "```mi-excel-table\nunfinished-token"
    target = "링크 대상"
    visible = _excel_table("valid", f"merged anchor [[{target}]]").replace("`", "~")
    cases = [
        visible,
        _excel_table("duplicate", "duplicated-display"),
        _excel_table("duplicate", "future-duplicate-display", version=2),
        _excel_table("future", "future-display", version=2),
        _excel_table("invalid-grid", "invalid-span-display", rowSpan=2),
        malformed,
        "<!--\n" + _excel_table("valid", "comment-example") + "\n-->",
        "````md\n" + _excel_table("valid", "fence-example") + "\n````",
        "| GFM 열 |\n| --- |\n| ordinary-gfm |",
        unclosed,
    ]
    body = "\n\n".join(cases)
    with TestClient(create_app(tmp_path / "db.sqlite", tmp_path / "vault")) as client:
        path = _page(client, "표 자료", body)
        target_path = _page(client, target)
        task = client.post("/api/todos", json={"title": "표 메모", "note": body}).json()
        for marker in ("duplicated-display", "future-duplicate-display", "future-display",
                       "invalid-span-display", "invalid-json-token", "unfinished-token"):
            assert client.get("/api/search", params={"q": marker}).json() == {"pages": [], "tasks": []}
            assert client.get("/api/todos", params={"q": marker}).json()["items"] == []
        for marker in ("merged anchor", "ordinary-gfm"):
            result = client.get("/api/search", params={"q": marker}).json()
            assert [item["path"] for item in result["pages"]] == [path]
            assert [item["id"] for item in result["tasks"]] == [task["id"]]
            assert [item["id"] for item in client.get("/api/todos", params={"q": marker}).json()["items"]] == [task["id"]]
        assert client.get("/api/search/backlinks", params={"path": target_path}).json() == {"pages": []}


def test_journal_day_with_wiki_link_is_a_backlink_and_recent_links_rank_pages(tmp_path: Path) -> None:
    """V-023: a `[[page]]` typed in a journal day shows up in the page's backlinks and in the recent-links list."""
    from datetime import date, timedelta

    today = date.today()
    old = today - timedelta(days=40)
    with TestClient(create_app(tmp_path / "db.sqlite", tmp_path / "vault")) as client:
        target = _page(client, "평가A")
        other = _page(client, "평가B")
        stale = _page(client, "오래된 문서")
        for day, text in ((today, "- 계획 [[평가A]]"), (old, "- 예전 [[오래된 문서]]")):
            month, dd = day.isoformat()[:7], day.day
            assert put_day(client, f"/api/journal/{month}/{dd}", json={"content": text}).status_code == 200
        backlinks = client.get("/api/search/backlinks", params={"path": target}).json()["pages"]
        assert [p["path"] for p in backlinks] == [f"일지/{today.year}/{today.isoformat()[:7]}"]
        recent = client.get("/api/search/recent-links").json()["pages"]
        assert recent[target] == today.isoformat()
        assert other in recent  # edited today
        # the 40-day-old journal link does not count, and the page itself was only created a moment ago
        assert recent[stale] == today.isoformat() and not any(p.startswith("일지/") for p in recent)
