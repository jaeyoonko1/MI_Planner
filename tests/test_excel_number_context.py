import json

import pytest
from fastapi.testclient import TestClient

from app.excel_table_search import project
from app.main import create_app


def document(context=None):
    table = {"version": 1, "id": "numbers", "columns": ["a"], "rows": [{"id": "r", "cells": [
        {"displayText": "1900-02-29", "value": {"type": "number", "raw": "60"}, "numberFormat": "yyyy-mm-dd"}
    ]}]}
    source = "앞\r\n\r\n```mi-excel-table\r\n" + json.dumps(table) + "\r\n```\r\n\r\n뒤"
    if context is not None:
        source += "\r\n\r\n```mi-excel-number-context\r\n" + json.dumps(context) + "\r\n```"
    return source


VALID = {"version": 1, "tableId": "numbers", "dateSystem": 1900}


def test_product_search_keeps_display_and_excludes_only_supported_number_metadata():
    text = project(document(VALID))
    assert "1900-02-29" in text and "앞" in text and "뒤" in text
    assert "dateSystem" not in text


@pytest.mark.parametrize("value", [
    {**VALID, "version": 9}, {**VALID, "version": True}, {**VALID, "dateSystem": True},
    {**VALID, "dateSystem": "1900"}, {**VALID, "dateSystem": None}, {**VALID, "extra": 1},
    {**VALID, "tableId": "missing"},
])
def test_search_preserves_future_invalid_and_unbound_records(value):
    assert "dateSystem" in project(document(value))


def test_duplicates_malformed_records_and_code_examples_are_never_hidden():
    source = document(VALID)
    fence = source[source.index("```mi-excel-number-context"):]
    assert "dateSystem" in project(source + "\n\n" + fence)
    assert "broken" in project(source.replace('"dateSystem": 1900', 'broken'))
    assert fence in project("````md\n" + fence + "\n````\n" + document())
    assert fence in project("<!--\n" + fence + "\n-->\n" + document())
    duplicate_keys = source.replace('"dateSystem": 1900', '"dateSystem": 1900, "dateSystem": 1904')
    assert "dateSystem" in project(duplicate_keys)


def test_real_storage_restart_and_http409_keep_number_context_source(tmp_path):
    db, vault = tmp_path / "synthetic.db", tmp_path / "vault"
    source = document(VALID)
    with TestClient(create_app(db, vault)) as client:
        path = client.post("/api/pages", json={"title": "합성 날짜"}).json()["path"]
        response = client.put("/api/pages", params={"path": path}, json={"content": source})
        response.raise_for_status()
        before = client.get("/api/pages", params={"path": path}).json()
        remote = source + "\n다른 합성 변경"
        client.put("/api/pages", params={"path": path}, json={"content": remote, "content_revision": before["content_revision"]}).raise_for_status()
        assert client.put("/api/pages", params={"path": path}, json={"content": source, "content_revision": before["content_revision"]}).status_code == 409
    with TestClient(create_app(db, vault)) as client:
        assert client.get("/api/pages", params={"path": path}).json()["content"] == remote
        assert client.get("/api/search", params={"q": "dateSystem"}).json() == {"pages": [], "tasks": []}
