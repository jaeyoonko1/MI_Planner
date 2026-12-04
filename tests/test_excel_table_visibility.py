import json

import pytest
from fastapi.testclient import TestClient

from app.excel_table_visibility import exclude_excel_visibility
from app.main import create_app
from app.excel_table_search import project


def table():
    data = {"version": 1, "id": "grid", "columns": ["a", "b"],
            "rows": [{"id": key, "cells": [None, None]} for key in ("r", "s")]}
    return "```mi-excel-table\n" + json.dumps(data) + "\n```"


VALID = '<!-- mi-excel-visibility grid [1,["r"],["b"]] -->'


def test_product_search_excludes_only_unique_supported_metadata():
    assert "mi-excel-visibility" not in project(VALID + "\n" + table())
    future = VALID.replace("[1,", "[99,")
    assert future in project(future + "\n" + table())
    assert VALID in project(VALID + "\n" + VALID + "\n" + table())
    assert "일반 본문" in project("일반 본문\n" + VALID + "\n" + table())


def test_search_preserves_display_text_and_excludes_both_metadata_types():
    context = '```mi-excel-number-context\n{"version":1,"tableId":"grid","dateSystem":1904}\n```'
    source = "Visible text\n\n" + context + "\n\n" + VALID + "\n" + table()
    projected = project(source)
    assert "Visible text" in projected
    assert "mi-excel-visibility" not in projected
    assert "mi-excel-number-context" not in projected


def test_search_projection_keeps_text_and_skips_code_examples():
    sample = "\r\n".join(("앞", "```md", VALID, "```", "<!-- 일반 -->", "뒤"))
    source = sample + "\r\n" + VALID + "\r\n" + table()
    assert exclude_excel_visibility(source) == sample + "\r\n\r\n" + table()


@pytest.mark.parametrize("comment", [
    VALID.replace("[1,", "[2,"), VALID.replace('"r"', '"없는행"'),
    VALID.replace('"r"', '"r","r"'), VALID.replace('"r"', '"r","s"'),
    VALID.replace("[1,", "[true,"), VALID.replace("[1,", "broken"),
    VALID + "\n" + VALID, VALID + "\n" + table(),
])
def test_search_preserves_unrecognized_metadata(comment):
    source = comment + "\n" + table()
    assert exclude_excel_visibility(source) == source


@pytest.mark.parametrize("axis", ["rowSpan", "colSpan"])
def test_search_keeps_support_for_integral_float_spans_after_hide(tmp_path, axis):
    with TestClient(create_app(tmp_path / "synthetic.db", tmp_path / "vault")) as client:
        params = {"path": client.post("/api/pages", json={"title": "Span test"}).json()["path"]}
        data = json.loads(table().splitlines()[1])
        data["rows"][0]["cells"][0] = {"displayText": "Span needle", "value": None, axis: 1.0}
        opening, _, closing = table().splitlines()
        base = "\n".join((opening, json.dumps(data), closing))
        for source in (base, VALID + "\n" + base):
            client.put("/api/pages", params=params, json={"content": source}).raise_for_status()
            assert client.get("/api/pages", params=params).json()["content"] == source
            client.get("/api/search", params={"q": "needle"}).raise_for_status()


def test_visibility_persists_after_restart_and_stale_save_keeps_first_writer(tmp_path):
    db, vault = tmp_path / "synthetic.db", tmp_path / "vault"
    with TestClient(create_app(db, vault)) as client:
        params = {"path": client.post("/api/pages", json={"title": "합성 표"}).json()["path"]}
        base = table()
        client.put("/api/pages", params=params, json={"content": base}).raise_for_status()
        revision = client.get("/api/pages", params=params).json()["content_revision"]
        source = VALID + "\n" + base
        client.put("/api/pages", params=params, json={"content": source, "content_revision": revision}).raise_for_status()
        stale = client.put("/api/pages", params=params, json={"content": base + "\n초안", "content_revision": revision})
        assert stale.status_code == 409
    with TestClient(create_app(db, vault)) as restarted:
        assert restarted.get("/api/pages", params=params).json()["content"] == source
