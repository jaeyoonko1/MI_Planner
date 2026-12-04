"""Exercise the issue and page stores with Markdown emitted by the character editor."""
import json
from pathlib import Path
import subprocess

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.excel_table_search import read_grids


@pytest.mark.parametrize("linked", [False, True])
def test_formatted_issue_copy_and_restart(tmp_path: Path, linked: bool) -> None:
    generator = r"""
        import { formatCharacters } from './web/js/excel-richtext-edit.js';
        import { serializeExcelTable } from './web/js/excel-table-block.js';
        const cell = {displayText:'12.5%', value:{type:'number',raw:'0.125'}, numberFormat:'0.0%',
          richText:[[{text:'12.5%',styles:{},script:'sub',href:'https://example.invalid/keep'}]]};
        const table = {version:1,id:'sample',columns:['c'],rows:[{id:'r',cells:[cell]}]};
        table.rows[0].cells[0] = formatCharacters(cell, 0, 2, 'bold');
        console.log(JSON.stringify('Left\n<!-- column -->\n\n' + serializeExcelTable(table) + '\n\n<!-- row -->\nBelow\n'));
    """
    generated = subprocess.run(
        ["node", "--input-type=module", "-e", generator], check=True, capture_output=True,
        encoding="utf-8", cwd=Path(__file__).resolve().parents[1],
    )
    markdown = json.loads(generated.stdout)
    stored_cell = read_grids(markdown)["sample"]["rows"][0]["cells"][0]
    assert stored_cell["value"] == {"type": "number", "raw": "0.125"}
    assert stored_cell["richText"][0][0]["script"] == "sub"
    assert stored_cell["richText"][0][0]["href"] == "https://example.invalid/keep"
    db, vault = tmp_path / "test.db", tmp_path / "vault"
    with TestClient(create_app(db, vault)) as client:
        issue = client.post("/api/todos", json={"title": "시험", "note": "초기"}).raise_for_status().json()
        route = f"/api/todos/{issue['id']}"
        if linked:
            page = client.post(route + "/page", json={}).raise_for_status().json()["path"]
        revision = client.get(route).raise_for_status().json()["note_revision"]
        client.patch(route, json={"note": markdown, "note_revision": revision}).raise_for_status()
        assert client.patch(route, json={"note": "다른 초안", "note_revision": revision}).status_code == 409
        if linked:
            assert (vault / page / "index.md").read_bytes() == markdown.encode()
        copy = client.post("/api/structure/copy", json={"kind": "issue", "task_id": issue["id"]})
        copied = copy.raise_for_status().json()["created"][0]
    with TestClient(create_app(db, vault)) as reopened:
        for task_id in [issue["id"], copied]:
            assert reopened.get(f"/api/todos/{task_id}").raise_for_status().json()["note"] == markdown
