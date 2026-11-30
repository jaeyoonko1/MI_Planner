"""Runs the pure line-editor logic tests (web/test/run_lineeditor.mjs) when Node.js is available."""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_lineeditor_core_cases():
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_lineeditor.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_memo_core_cases():
    """P2B-10: image width markdown + heading fold plan (web/test/run_memo.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_memo.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_note_column_layout_cases():
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_note_columns.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_note_table_cases():
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_note_tables.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_excel_table_block_storage():
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_excel_table_block.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_excel_chart_data():
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_excel_chart_data.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_paste_table_cases():
    """V-001: Excel / Sheets / TSV clipboard -> note table and cell-range operations (web/test/run_paste_table.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_paste_table.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_note_format_core_cases():
    """P3-04: toolbar presets, size stepping and shortcut mapping (web/test/run_note_format.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_note_format.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_eval_board_model():
    """P4-04: board indexes, progress counts and filters (web/test/run_eval_board.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_eval_board.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_eval_select_model():
    """P4-05: multi-select helpers, next-stage moves and time formatting (web/test/run_eval_select.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_eval_select.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_eval_wait_model():
    """P4-06: wait hours, warning levels and formatting (web/test/run_eval_wait.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_eval_wait.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_mos_paste_model():
    """P4-08: 상태 시스템 paste parsing, mapping, dry-run plan and moves (web/test/run_mos_paste.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_mos_paste.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_eval_template_model():
    """P4-07: template editor drafts, keys, validation and payload (web/test/run_eval_template.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_eval_template.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_plans_model():
    """P5-01: Plan/Step table filtering, columns and import apply state (web/test/run_plans.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_plans.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_doi_model():
    """P5-02: DOI filtering, facets, sorting, grid keys and tags (web/test/run_doi.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_doi.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_rcp_model():
    """P6-02: RCP screen helpers - filter cleanup, labels, recipe search (web/test/run_rcp.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_rcp.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_rcp_compare_model():
    """P6-04: comparison/diff/history helpers - filters, group headers, TSV, basket (web/test/run_rcp_compare.mjs)."""
    result = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_rcp_compare.mjs")],
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_structure_undo_cases():
    """V-004: undo stack + multi-selection model of the structure screen (web/test/run_structure_undo.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_structure_undo.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_lineeditor_format_cases():
    """V-003: inline formatting of the line editor - presets, round trip, toggles, shortcuts (web/test/run_lineeditor_format.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_lineeditor_format.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_lineeditor_paste_cases():
    """V-003: clipboard HTML -> rows in the note markup for the line editor (web/test/run_lineeditor_paste.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_lineeditor_paste.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_journal_suggest_cases():
    """V-023: `[[` trigger, page + issue ranking and the linked issue line (web/test/run_journal_suggest.mjs)."""
    res = subprocess.run(
        ["node", str(ROOT / "web" / "test" / "run_journal_suggest.mjs")],
        capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert res.returncode == 0, res.stdout + res.stderr
