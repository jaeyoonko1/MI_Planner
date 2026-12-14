import json
import os
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import cli, markdown_transfer
from app.main import create_app
from app.vault import Vault


def _call(tmp_path, capsys, *args):
    code = cli.main(["--vault", str(tmp_path / "vault"), "--db", str(tmp_path / "unused.db"),
                     "markdown", *map(str, args)])
    return code, json.loads(capsys.readouterr().out)


def test_index_pages_import_without_body_collision_and_export_original_paths(tmp_path: Path, capsys) -> None:
    source = tmp_path / "source"
    (source / "nested").mkdir(parents=True)
    root = b"[nested](nested/index.md) [[nested/index]]\r\n"
    nested = b"[root](../index.md)\r\n"
    (source / "index.md").write_bytes(root)
    (source / "nested" / "index.md").write_bytes(nested)
    code, report = _call(tmp_path, capsys, "import", source, "--name", "Imported")
    assert code == 0, report
    assert report["pages"] == 2 and report["warnings"] == []
    vault = Vault(tmp_path / "vault")
    root_node, folder = sorted(vault.tree()[0]["children"], key=lambda node: node["title"])
    nested_node = folder["children"][0]
    root_page = vault.read(root_node["path"])
    nested_page = vault.read(nested_node["path"])
    assert root_page["meta"]["title"] == nested_page["meta"]["title"] == "index"
    assert root_page["meta"]["page_uid"] != nested_page["meta"]["page_uid"]
    assert root_page["content"].count(f"[[{nested_page['path']}]]") == 2
    assert f"[[{root_page['path']}]]" in nested_page["content"]
    destination = tmp_path / "roundtrip"
    assert _call(tmp_path, capsys, "export", "Imported", destination)[0] == 0
    assert (destination / "index.md").read_bytes() == root
    assert (destination / "nested" / "index.md").read_bytes() == nested


def test_bracket_references_preserved_through_transfer(tmp_path: Path, capsys) -> None:
    source = tmp_path / "source"
    source.mkdir()
    (source / "목표.md").write_text("target", encoding="utf8")
    literal = r"[[[목표]]] \[[[목표]]] [[[%]목표]]"
    raw = (literal + " [[목표]]\r\n").encode()
    (source / "Note.md").write_bytes(raw)
    assert _call(tmp_path, capsys, "import", source, "--name", "Imported")[0] == 0
    stored = Vault(tmp_path / "vault").read("Imported/Note.md")["content"]
    assert stored == literal + " [[Imported/목표.md]]\r\n"
    target = tmp_path / "exported"
    assert _call(tmp_path, capsys, "export", "Imported", target)[0] == 0
    assert (target / "Note.md").read_bytes() == raw


def test_indented_code_is_literal_but_adjacent_links_convert(tmp_path: Path, capsys) -> None:
    source = tmp_path / "source"
    source.mkdir()
    (source / "Target.md").write_bytes(b"target\n")
    raw = (
        "    [[Target]] [code](Target.md)\r\n"
        "\t[[missing-code]]\r\n\r\n"
        "[ordinary](Target.md)\r\n"
        "    [[Target]]\r\n\r\n"
        "  \t![missing](image.png)\r\n"
        "    [[missing-again]]\r\n\r\n"
        "[[Target]]\r\n"
    ).encode()
    (source / "Note.md").write_bytes(raw)
    code, report = _call(tmp_path, capsys, "import", source, "--name", "Imported")
    assert code == 0 and report["warnings"] == []
    vault = Vault(tmp_path / "vault")
    current = vault.read("Imported/Note.md")["content"]
    assert current.startswith("    [[Target]] [code](Target.md)\r\n\t[[missing-code]]")
    assert "\r\n  \t![missing](image.png)\r\n    [[missing-again]]\r\n" in current
    assert current.count("[[Imported/Target.md]]") == 3
    vault.write("Imported/Note.md", current + "edited\n")
    destination = tmp_path / "roundtrip"
    assert _call(tmp_path, capsys, "export", "Imported", destination)[0] == 0
    assert (destination / "Note.md").read_bytes() == raw + b"edited\n"


def test_indented_code_directly_after_headings_and_fences_is_not_a_link(tmp_path: Path, capsys) -> None:
    source = tmp_path / "source"
    source.mkdir()
    (source / "Target.md").write_bytes(b"target\n")
    raw = (
        "# [heading link](Target.md)\r\n"
        "    [[missing-after-heading]] [example](Target.md)\r\n"
        "Adjacent [first](Target.md)\r\n\r\n"
        "~~~md\r\n    [[missing-in-fence]]\r\n~~~\r\n"
        "    [[missing-after-fence]] <!-- code, not a comment opener\r\n"
        "Adjacent [[Target]]\r\n\r\n"
        "Setext heading\r\n====\r\n"
        "    [[missing-after-setext]]\r\n"
        "Adjacent [last](Target.md)\r\n"
    ).encode()
    (source / "Note.md").write_bytes(raw)
    code, report = _call(tmp_path, capsys, "import", source, "--name", "Imported")
    assert code == 0 and report["warnings"] == []
    vault = Vault(tmp_path / "vault")
    current = vault.read("Imported/Note.md")["content"]
    assert current.count("[[Imported/Target.md]]") == 4
    for literal in ("[[missing-after-heading]] [example](Target.md)", "[[missing-after-fence]] <!--",
                    "[[missing-after-setext]]"):
        assert literal in current
    vault.write("Imported/Note.md", current + "edited\n")
    destination = tmp_path / "roundtrip"
    code, report = _call(tmp_path, capsys, "export", "Imported", destination)
    assert code == 0 and report["warnings"] == []
    assert (destination / "Note.md").read_bytes() == raw + b"edited\n"


def test_markdown_transfer_round_trip_and_app_page(tmp_path: Path, capsys) -> None:
    source = tmp_path / "source"
    for directory in ("one", "two", "assets"):
        (source / directory).mkdir(parents=True)
    (source / "one" / "Result.md").write_text("첫째", encoding="utf-8")
    (source / "two" / "Result.md").write_text("둘째", encoding="utf-8")
    image = b"\x89PNG\r\n\x1a\nsynthetic-image"
    (source / "assets" / "sample image.png").write_bytes(image)
    (source / "assets" / "readings.csv").write_bytes(b"value\n1\n")
    raw = (
        "---\r\ntags: [sample]\r\n---\r\n"
        "[두 번째](two/Result.md) [[one/Result]] [[Result]] [[Missing]] [다시 보기](two/Result.md)\r\n"
        "![표본](<assets/sample image.png>) [원자료](assets/readings.csv)\r\n"
        "[범위 밖](../outside.md) \x60[[MissingCode]]\x60\r\n"
        "~~~md\r\n[[MissingFence]]\r\n~~~~\r\n"
        "<!--\r\n~~~\r\n[[MissingComment]]\r\n-->\r\n"
    ).encode()
    (source / "Overview.md").write_bytes(raw)

    code, report = _call(tmp_path, capsys, "import", source, "--name", "Imported")
    assert code == 0, report
    assert report["pages"] == 3
    assert {item["reason"] for item in report["warnings"]} == {
        "ambiguous", "unresolved", "attachment-not-inline", "outside-folder",
    }
    assert not (tmp_path / "unused.db").exists()
    page_path = "Imported/Overview.md"
    with TestClient(create_app(tmp_path / "app.db", tmp_path / "vault")) as client:
        page = client.get("/api/pages", params={"path": page_path}).json()
        assert "[[Imported/two/Result.md]] [[Imported/one/Result.md]]" in page["content"]
        assert "tags: [sample]" in page["content"]
        file_name = page["content"].split("![표본](files/")[1].split(")")[0]
        response = client.get("/api/pages/file", params={"path": page_path, "name": file_name})
        assert response.content == image

        first = tmp_path / "first"
        assert _call(tmp_path, capsys, "export", "Imported", first)[0] == 0
        assert (first / "Overview.md").read_bytes() == raw
        assert (first / "assets" / "readings.csv").read_bytes() == b"value\n1\n"
        assert (first / "assets" / "sample image.png").read_bytes() == image
        assert _call(tmp_path, capsys, "export", "Imported", first)[0] == 1

        response = client.put("/api/pages", params={"path": page_path},
                              json={"content": page["content"] + "추가 본문\n"})
        assert response.status_code == 200
        second = tmp_path / "second"
        assert _call(tmp_path, capsys, "export", "Imported", second)[0] == 0
        assert (second / "Overview.md").read_bytes() == raw + "추가 본문\n".encode()
        assert (source / "Overview.md").read_bytes() == raw
    assert _call(tmp_path, capsys, "import", source, "--name", "Imported")[0] == 1


def test_failed_export_is_unpublished_and_can_retry(tmp_path: Path, capsys, monkeypatch) -> None:
    source = tmp_path / "source"
    source.mkdir()
    (source / "note.md").write_text("첫째", encoding="utf-8")
    (source / "image.png").write_bytes(b"synthetic-image-bytes")
    assert _call(tmp_path, capsys, "import", source, "--name", "Imported")[0] == 0
    vault = Vault(tmp_path / "vault")
    vault.write("Imported/note.md", "둘째")
    destination = tmp_path / "exported"
    with monkeypatch.context() as patch:
        def fail(*args):
            raise OSError("synthetic export failure")
        patch.setattr(markdown_transfer, "_export_body", fail)
        assert _call(tmp_path, capsys, "export", "Imported", destination)[0] == 1
        assert not destination.exists()
        assert not list(tmp_path.glob(".markdown-*"))
    assert _call(tmp_path, capsys, "export", "Imported", destination)[0] == 0
    assert (destination / "note.md").read_text(encoding="utf-8") == "둘째"
    assert (source / "note.md").read_text(encoding="utf-8") == "첫째"


def test_failed_import_is_unpublished_and_can_retry(tmp_path: Path, capsys, monkeypatch) -> None:
    source = tmp_path / "source"
    source.mkdir()
    (source / "image.png").write_bytes(b"\x89PNG\r\n\x1a\nsynthetic-image")
    (source / "note.md").write_text("![sample](image.png)", encoding="utf-8")
    with monkeypatch.context() as patch:
        def fail(*args):
            raise OSError("synthetic write failure")
        patch.setattr(Vault, "save_file", fail)
        assert _call(tmp_path, capsys, "import", source, "--name", "Imported")[0] == 1
        assert not (tmp_path / "vault" / "Imported").exists()
        assert not list((tmp_path / "vault").glob(".markdown-*"))
    assert _call(tmp_path, capsys, "import", source, "--name", "Imported")[0] == 0


def test_reparse_point_and_overlapping_roots_are_rejected(tmp_path: Path, capsys) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    (vault / "note.md").write_text("private", encoding="utf-8")
    assert _call(tmp_path, capsys, "import", vault, "--name", "Imported")[0] == 1
    source = tmp_path / "source"
    source.mkdir()
    (source / "note.md").write_text("sample", encoding="utf-8")
    escape = source / "escape"
    if os.name == "nt":
        result = subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(escape), str(vault)],
                                check=False, capture_output=True)
        if result.returncode:
            pytest.skip("junction creation is unavailable")
    else:
        escape.symlink_to(vault, target_is_directory=True)
    code, output = _call(tmp_path, capsys, "import", source, "--name", "Imported")
    assert code == 1
    assert "연결된" in output["error"]
    assert not (vault / "Imported").exists()
