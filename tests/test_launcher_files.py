"""V-043: shortcuts for files opened by their associated program, .lnk originals, and the guards around them."""
import base64
import json
import os
import struct
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import launcher_lnk, launcher_store
from app.launcher import BLOCKED_EXTENSIONS, catalog_from_config, file_syntax, file_target, normalize_extension
from app.main import create_app

ORIGIN = "http://127.0.0.1:9876"
GET = {"x-mi-launcher": "1", "sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin"}
WRITE = {**GET, "origin": ORIGIN, "content-type": "application/json"}
ROOT = "/api/launcher"
EXE = r"C:\Program Files\Fixture\MiFake.exe"
DOC = r"C:\Users\Someone\Desktop\plan.dcurl"
BLOCKED = sorted(BLOCKED_EXTENSIONS)


def lnk(target, arguments=None, wide=False, network=False, id_list=True):
    flags = (0x01 if id_list else 0) | 0x02 | (0x20 if arguments is not None else 0) | (0x80 if wide else 0)
    clsid = bytes.fromhex("0114020000000000c000000000000046")
    head = struct.pack("<I", 0x4C) + clsid + struct.pack("<I", flags) + bytes(76 - 24 - 0)
    head = head[:76]
    ansi = target.encode("cp1252", "replace") + b"\0"
    volume = struct.pack("<IIII", 17, 3, 0, 16) + b"\0"
    header_size = 0x24 if wide else 0x1C
    local = header_size + len(volume)
    suffix = local + len(ansi)
    body = volume + ansi + b"\0"
    uni_at = suffix + 1
    if wide:
        body += target.encode("utf-16-le") + b"\0\0" + b"\0\0"
    info_flags = 2 if network else 1
    fields = struct.pack("<IIIIII", 0, header_size, info_flags, header_size, local, 0) + struct.pack("<I", suffix)
    if wide:
        fields += struct.pack("<II", uni_at, uni_at + len(target) * 2 + 2)
    info = bytearray(fields + body)
    struct.pack_into("<I", info, 0, len(info))
    out = bytes(head)
    if id_list:
        out += struct.pack("<H", 4) + b"\0\0\0\0"
    out += bytes(info)
    if arguments is not None:
        raw = arguments.encode("utf-16-le" if wide else "cp1252")
        out += struct.pack("<H", len(arguments)) + raw
    return out


def b64(data):
    return base64.b64encode(data).decode()


@pytest.fixture
def fixture(tmp_path):
    config = tmp_path / "config" / "local.json"
    config.parent.mkdir()
    app = create_app(tmp_path / "data.db", tmp_path / "vault")
    app.state.launcher_config = config
    app.state.launcher_target = lambda raw: Path(raw) if raw == EXE else None
    good = {DOC, r"C:\Users\Someone\Desktop\notes.txt", r"C:\Users\Someone\Desktop\what.xyz"}
    app.state.launcher_file_target = lambda raw: Path(raw) if raw in good else None
    app.state.launcher_icons = tmp_path / "icons"
    opened = []
    events = []
    app.state.launcher_hold_file = lambda target: events.append("hold") or (lambda: events.append("release"))
    app.state.launcher_open_file = lambda target: events.append("open") or opened.append(target)
    app.state.opened = opened
    app.state.events = events
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 52111), raise_server_exceptions=False) as client:
        yield client, config, app


def send(client, method, path, body=None, headers=None):
    version = client.get(ROOT, headers=GET).json()["version"]
    payload = {"headers": {**WRITE, "x-mi-launcher-version": version, **(headers or {})}}
    if body is not None:
        payload["content"] = body if isinstance(body, (str, bytes)) else json.dumps(body)
    return client.request(method, path, **payload)


def add_file(client, path=DOC, **extra):
    return send(client, "POST", ROOT + "/entries", {"kind": "file", "label": "계획", "path": path, **extra})


def saved(config):
    return json.loads(config.read_text("utf-8")).get("launcher", {})


# ---- extension rules ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("extension", BLOCKED + [e.upper() for e in BLOCKED] + [e[1:] for e in BLOCKED])
def test_blocked_extensions_can_never_be_listed(extension):
    assert normalize_extension(extension) is None


def test_the_blocked_list_is_exactly_the_agreed_one():
    assert BLOCKED_EXTENSIONS == frozenset(
        ".exe .com .bat .cmd .ps1 .psm1 .vbs .vbe .js .jse .wsf .wsh .msi .msp .scr .pif .cpl .hta .lnk .url .reg "
        ".jar .dll .sys .inf".split())


@pytest.mark.parametrize("raw,expected", [(".DCURL", ".dcurl"), ("dcurl", ".dcurl"), (" .txt ", ".txt"),
                                          ("", None), (".", None), ("..a", None), (".a b", None), (".a/b", None),
                                          (".a" * 20, None), (5, None), (None, None)])
def test_extension_normalization(raw, expected):
    assert normalize_extension(raw) == expected


@pytest.mark.parametrize("ext", BLOCKED)
def test_blocked_extension_is_refused_when_registering_and_nothing_is_written(fixture, ext):
    client, config, app = fixture
    path = rf"C:\Users\Someone\Desktop\thing{ext}"
    app.state.launcher_file_target = lambda raw: Path(raw)  # even if the file exists
    response = add_file(client, path, allow_extension=".dcurl", enable_files=True)
    assert response.status_code == 422 and response.json().get("code") == "extension_blocked"
    assert not config.exists() or "entries" not in saved(config)


def test_blocked_extension_in_a_hand_edited_allow_list_is_ignored():
    config = {"launcher": {"enabled": True, "files_enabled": True, "file_extensions": [".bat", ".dcurl", ".EXE"],
                           "entries": [{"id": "a", "label": "a", "kind": "file", "path": r"C:\x\a.bat"},
                                       {"id": "b", "label": "b", "kind": "file", "path": r"C:\x\b.dcurl"}]}}
    catalog = catalog_from_config(config)
    assert catalog.file_extensions == frozenset({".dcurl"}) and list(catalog.entries) == ["b"] and catalog.invalid == 3


def test_file_entry_needs_its_extension_in_the_allow_list():
    config = {"launcher": {"enabled": True, "files_enabled": True, "file_extensions": [".txt"],
                           "entries": [{"id": "a", "label": "a", "kind": "file", "path": r"C:\x\a.dcurl"}]}}
    catalog = catalog_from_config(config)
    assert catalog.entries == {} and catalog.invalid == 1


def test_files_are_off_by_default():
    config = {"launcher": {"enabled": True, "file_extensions": [".txt"],
                           "entries": [{"id": "a", "label": "a", "kind": "file", "path": r"C:\x\a.txt"}]}}
    assert catalog_from_config(config).files_enabled is False


# ---- path syntax and real checks ---------------------------------------------------------------------------

@pytest.mark.parametrize("raw", [
    r"\\server\share\a.dcurl", "//server/share/a.dcurl", r"\\?\C:\a.dcurl", r"\\?\UNC\server\share\a.dcurl",
    r"\\.\C:\a.dcurl", r"\\.\PhysicalDrive0\a.dcurl", r"C:\a.dcurl:stream", r"C:\a.dcurl::$DATA", r"C:\a:b\c.dcurl",
    "C:a.dcurl", "a.dcurl", r"..\a.dcurl", r"C:\a.dcurl.", r"C:\a.dcurl ", r"C:\dir.\a.dcurl", r"C:\\a.dcurl",
    r"C:\CON.dcurl", r"C:\x\NUL", r"C:\x\a", r"C:\x\.dcurl", r"C:\x\a.dcurl.exe", r"C:\x\a.DCURL.BAT",
    r"C:\x\a.ps1", r"C:\x\*.dcurl", r"C:\x\a?.dcurl", "C:\\x\\a\x00.dcurl", "C:\\x\\a\n.dcurl", r"C:\x\%TEMP%.dcurl",
    "C:\\" + "a" * 1100 + ".dcurl", "", None, 5,
])
def test_path_syntax_bypasses_are_refused(raw):
    assert file_syntax(raw) is None


@pytest.mark.parametrize("raw", [r"C:\Users\x\plan.dcurl", r"c:/Users/x/plan.DCURL", r"D:\docs\notes.txt",
                                 r"C:\Program Files\App\data.cfg"])
def test_plain_local_paths_are_accepted_anywhere(raw):
    assert file_syntax(raw) is not None


@pytest.mark.skipif(os.name != "nt", reason="Windows only")
def test_real_checks_exist_directory_junction_and_dotdot(tmp_path):
    real = tmp_path / "real"
    real.mkdir()
    doc = real / "plan.dcurl"
    doc.write_text("x")
    assert file_target(str(doc)) == doc
    assert file_target(str(real / "missing.dcurl")) is None
    folder = real / "folder.dcurl"
    folder.mkdir()
    assert file_target(str(folder)) is None  # a directory is not a file
    junction = tmp_path / "link"
    made = subprocess.run(["cmd", "/c", "mklink", "/J", str(junction), str(real)], capture_output=True)
    if made.returncode == 0:
        assert file_target(str(junction / "plan.dcurl")) is None  # reparse point on the way
    assert file_target(str(real / ".." / "real" / "plan.dcurl")) is None  # not the canonical spelling
    assert file_target(str(doc).upper()) in (doc, Path(str(doc).upper()))  # case differences are fine
    assert file_target(str(doc) + ":hidden") is None


@pytest.mark.skipif(os.name != "nt", reason="Windows only")
def test_a_file_swapped_for_a_junction_is_caught(tmp_path):
    folder = tmp_path / "a"
    folder.mkdir()
    (folder / "plan.dcurl").write_text("x")
    assert file_target(str(folder / "plan.dcurl")) is not None
    other = tmp_path / "other"
    other.mkdir()
    (other / "plan.dcurl").write_text("y")
    (folder / "plan.dcurl").unlink()
    folder.rmdir()
    made = subprocess.run(["cmd", "/c", "mklink", "/J", str(folder), str(other)], capture_output=True)
    if made.returncode == 0:
        assert file_target(str(folder / "plan.dcurl")) is None


# ---- registering through the API ---------------------------------------------------------------------------

def test_registering_asks_once_for_the_extension_then_once_for_enabling(fixture):
    client, config, app = fixture
    first = add_file(client)
    assert first.status_code == 409 and first.json()["code"] == "extension_unlisted" and ".dcurl" in first.json()["error"]
    assert DOC not in first.text and not config.exists()
    second = add_file(client, allow_extension=".dcurl")
    assert second.status_code == 409 and second.json()["code"] == "files_disabled" and DOC not in second.text
    assert not config.exists() or "entries" not in saved(config)  # nothing half-saved
    done = add_file(client, allow_extension=".dcurl", enable_files=True)
    assert done.status_code == 201 and DOC not in done.text
    section = saved(config)
    assert section["file_extensions"] == [".dcurl"] and section["files_enabled"] is True
    assert section["entries"][0]["path"] == DOC and section["entries"][0]["kind"] == "file"
    again = add_file(client, r"C:\Users\Someone\Desktop\notes.txt", allow_extension=".txt")  # files already on
    assert again.status_code == 201 and saved(config)["file_extensions"] == [".dcurl", ".txt"]
    third = add_file(client)  # a known extension needs no question
    assert third.status_code == 201


def test_the_extension_approval_only_covers_the_extension_it_was_given_for(fixture):
    client, config, _ = fixture
    wrong = add_file(client, allow_extension=".txt", enable_files=True)
    assert wrong.status_code == 409 and wrong.json()["code"] == "extension_unlisted" and wrong.json()["extension"] == ".dcurl"
    blocked = add_file(client, allow_extension=".bat", enable_files=True)
    assert blocked.status_code == 409 and not config.exists()
    assert add_file(client, allow_extension=".DCURL", enable_files=True).status_code == 201  # spelling is normalized


def test_catalog_never_contains_the_path_and_reports_readiness(fixture):
    client, config, app = fixture
    add_file(client, allow_extension=".dcurl", enable_files=True)
    listing = client.get(ROOT, headers=GET)
    assert DOC not in listing.text and "Desktop" not in listing.text
    item = listing.json()["items"][0]
    assert item["kind"] == "file" and item["ready"] is True and "path" not in item and "url" not in item
    app.state.launcher_file_target = lambda raw: None  # the file went away
    assert client.get(ROOT, headers=GET).json()["items"][0]["ready"] is False


def test_missing_or_unsafe_files_are_refused_before_any_question(fixture):
    client, config, app = fixture
    for path in (r"C:\Users\Someone\Desktop\gone.dcurl", r"\\server\share\a.dcurl", r"C:\a.dcurl:s", "relative.dcurl"):
        response = add_file(client, path, allow_extension=".dcurl", enable_files=True)
        assert response.status_code == 422 and path not in response.text, path
    assert not config.exists()


def test_surrounding_quotes_from_copy_as_path_are_accepted(fixture):
    client, config, _ = fixture
    assert add_file(client, '"' + DOC + '"', allow_extension=".dcurl", enable_files=True).status_code == 201
    assert saved(config)["entries"][0]["path"] == DOC


def test_edit_a_file_entry_path_and_label(fixture):
    client, config, _ = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    other = r"C:\Users\Someone\Desktop\notes.txt"
    blocked = send(client, "PATCH", f"{ROOT}/entries/{key}", {"path": r"C:\Users\Someone\Desktop\x.bat"})
    assert blocked.status_code == 422
    unknown = send(client, "PATCH", f"{ROOT}/entries/{key}", {"path": other})
    assert unknown.status_code == 409 and unknown.json()["code"] == "extension_unlisted"
    assert send(client, "PATCH", f"{ROOT}/entries/{key}", {"path": other, "allow_extension": ".txt"}).status_code == 200
    assert saved(config)["entries"][0]["path"] == other
    assert send(client, "PATCH", f"{ROOT}/entries/{key}", {"label": "새 이름"}).status_code == 200
    assert send(client, "PATCH", f"{ROOT}/entries/{key}", {"url": "https://x.example.invalid/"}).status_code == 422
    assert send(client, "PATCH", f"{ROOT}/entries/{key}", {"exe": EXE}).status_code == 422


def test_gate_flags_must_be_booleans_and_unknown_fields_are_refused(fixture):
    client, _, _ = fixture
    assert add_file(client, allow_extension=5).status_code == 422
    assert add_file(client, enable_files=1).status_code == 422
    assert add_file(client, shell=True).status_code == 422


def test_existing_app_and_link_registration_still_work(fixture):
    client, config, _ = fixture
    app_entry = send(client, "POST", ROOT + "/entries", {"kind": "app", "label": "도구", "exe": EXE})
    assert app_entry.status_code == 409 and app_entry.json()["code"] == "apps_disabled"
    assert send(client, "POST", ROOT + "/entries", {"kind": "app", "label": "도구", "exe": EXE, "enable_apps": True}).status_code == 201
    link = send(client, "POST", ROOT + "/entries", {"kind": "link", "label": "포털", "url": "https://portal.example.invalid/"})
    assert link.status_code == 201


# ---- opening -----------------------------------------------------------------------------------------------

def program_headers(client):
    return {**WRITE, "x-mi-launcher-version": launcher_store.version(client.app.state.launcher_config)}


def ticket_and_open(client, key, path_kind="files"):
    ticket = client.post(f"{ROOT}/{path_kind}/{key}/ticket", headers=program_headers(client), content="{}")
    if ticket.status_code != 200:
        return ticket, None
    opened = client.post(f"{ROOT}/{path_kind}/{key}/open", content="{}",
                         headers={**program_headers(client), "x-mi-launch-ticket": ticket.json()["ticket"]})
    return ticket, opened


def test_open_hands_the_file_to_windows_and_only_through_a_ticket(fixture):
    client, _, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    bare = client.post(f"{ROOT}/files/{key}/open", content="{}", headers=program_headers(client))
    assert bare.status_code == 403 and app.state.opened == []
    _, opened = ticket_and_open(client, key)
    assert opened.status_code == 200 and app.state.opened == [Path(DOC)]
    assert DOC not in opened.text
    again = client.post(f"{ROOT}/files/{key}/ticket", headers=program_headers(client), content="{}")
    reuse = client.post(f"{ROOT}/files/{key}/open", content="{}",
                        headers={**program_headers(client), "x-mi-launch-ticket": again.json()["ticket"]})
    assert reuse.status_code == 429 and len(app.state.opened) == 1  # the re-launch delay


def test_file_is_checked_again_right_before_opening(fixture):
    client, _, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    real = app.state.launcher_file_target
    for passes in (2, 3):  # the ticket and open checks pass; the re-check or the check with the file held fails
        calls = []
        app.state.events.clear()

        def flaky(raw, passes=passes):
            calls.append(raw)
            return real(raw) if len(calls) <= passes else None

        app.state.launcher_file_target = flaky
        ticket = client.post(f"{ROOT}/files/{key}/ticket", headers=program_headers(client), content="{}")
        opened = client.post(f"{ROOT}/files/{key}/open", content="{}",
                             headers={**program_headers(client), "x-mi-launch-ticket": ticket.json()["ticket"]})
        assert opened.status_code == 409 and app.state.opened == [] and DOC not in opened.text
        assert "open" not in app.state.events
        time.sleep(0.05)
        app.state.launcher_file_target = real
        client.app.state.launcher_tickets._recent.clear()


def test_the_file_is_held_while_it_is_checked_and_opened(fixture):
    client, _, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    _, opened = ticket_and_open(client, key)
    assert opened.status_code == 200 and app.state.events[:2] == ["hold", "open"]


def test_a_file_that_cannot_be_held_is_not_opened(fixture):
    client, _, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    app.state.launcher_hold_file = lambda target: None
    _, opened = ticket_and_open(client, key)
    assert opened.status_code == 409 and app.state.opened == []


@pytest.mark.skipif(os.name != "nt", reason="Windows only")
def test_a_held_file_cannot_be_renamed_deleted_or_have_its_folder_swapped(tmp_path):
    from app.launcher import hold_file

    folder = tmp_path / "docs"
    folder.mkdir()
    doc = folder / "plan.dcurl"
    doc.write_text("x")
    release = hold_file(doc)
    assert release is not None
    with pytest.raises(PermissionError):
        doc.rename(folder / "other.dcurl")
    with pytest.raises(PermissionError):
        doc.unlink()
    with pytest.raises(PermissionError):
        folder.rename(tmp_path / "moved")
    doc.write_text("still writable by the program that opens it")
    with open(doc, "rb") as reader:
        assert reader.read()
    release()
    doc.rename(folder / "other.dcurl")  # free again
    assert hold_file(folder / "missing.dcurl") is None


def test_file_replaced_by_something_else_between_ticket_and_open_is_not_opened(fixture):
    client, _, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    ticket = client.post(f"{ROOT}/files/{key}/ticket", headers=program_headers(client), content="{}")
    app.state.launcher_file_target = lambda raw: None  # junction swapped in, file deleted, drive removed...
    opened = client.post(f"{ROOT}/files/{key}/open", content="{}",
                         headers={**program_headers(client), "x-mi-launch-ticket": ticket.json()["ticket"]})
    assert opened.status_code == 409 and app.state.opened == []


def test_open_is_refused_when_file_opening_is_off_or_the_extension_was_removed(fixture):
    client, config, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    section = saved(config)
    section["file_extensions"] = []
    config.write_text(json.dumps({"launcher": section}), encoding="utf-8")
    ticket, opened = ticket_and_open(client, key)
    assert ticket.status_code == 404 and app.state.opened == []  # the entry no longer exists in the catalog
    section["file_extensions"], section["files_enabled"] = [".dcurl"], False
    config.write_text(json.dumps({"launcher": section}), encoding="utf-8")
    ticket, _ = ticket_and_open(client, key)
    assert ticket.status_code == 403


def test_kinds_do_not_cross_over(fixture):
    client, _, app = fixture
    file_key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    app_key = send(client, "POST", ROOT + "/entries", {"kind": "app", "label": "도구", "exe": EXE, "enable_apps": True}).json()["id"]
    assert ticket_and_open(client, file_key, "apps")[0].status_code == 404
    assert ticket_and_open(client, app_key, "files")[0].status_code == 404
    assert app.state.opened == []


@pytest.mark.parametrize("header,value", [("origin", "http://evil.example.invalid"), ("sec-fetch-site", "cross-site"),
                                          ("x-mi-launcher", "0"), ("host", "evil.example.invalid")])
def test_file_endpoints_keep_the_write_guards(fixture, header, value):
    client, _, app = fixture
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    headers = {**program_headers(client), header: value}
    assert client.post(f"{ROOT}/files/{key}/ticket", headers=headers, content="{}").status_code == 403
    assert client.post(f"{ROOT}/resolve-lnk", headers=headers, content=json.dumps({"lnk": b64(lnk(EXE))})).status_code == 403
    assert client.post(f"{ROOT}/browse", headers=headers, content="{}").status_code == 403


def test_remote_peers_are_refused(fixture):
    client, _, app = fixture
    with TestClient(app, base_url=ORIGIN, client=("192.168.1.5", 4000), raise_server_exceptions=False) as remote:
        assert remote.post(f"{ROOT}/resolve-lnk", headers=WRITE, content=json.dumps({"lnk": b64(lnk(EXE))})).status_code == 403
        assert remote.post(f"{ROOT}/files/x/ticket", headers=WRITE, content="{}").status_code == 403


def test_file_icon_is_the_associated_programs_and_cached_by_extension(fixture):
    client, _, app = fixture
    from app import launcher_icons
    png = launcher_icons._png(1, 1, b"\x10\x20\x30\xff")
    calls = []
    app.state.launcher_type_icon = lambda ext: calls.append(ext) or png
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    got = client.get(f"{ROOT}/entries/{key}/icon", headers=GET)
    assert got.status_code == 200 and got.content == png
    client.get(f"{ROOT}/entries/{key}/icon", headers=GET)
    assert calls == [".dcurl"]
    app.state.launcher_type_icon = lambda ext: None
    other = add_file(client, r"C:\Users\Someone\Desktop\what.xyz", allow_extension=".xyz").json()["id"]
    assert client.get(f"{ROOT}/entries/{other}/icon", headers=GET).status_code == 404


# ---- browse ------------------------------------------------------------------------------------------------

def test_browse_filter_is_the_allowed_extensions_and_the_pick_is_checked(fixture):
    client, _, app = fixture
    add_file(client, allow_extension=".dcurl", enable_files=True)
    seen = []
    app.state.launcher_browse = lambda *args: seen.append(args) or DOC
    got = client.post(f"{ROOT}/browse", headers=WRITE, content=json.dumps({"kind": "file", "name": "plan.dcurl"}))
    assert got.status_code == 200 and got.json() == {"kind": "file", "path": DOC, "extension": ".dcurl"}
    assert seen == [("file", [".dcurl"], "plan.dcurl")]
    app.state.launcher_browse = lambda *args: r"C:\Users\Someone\Desktop\bad.bat"
    bad = client.post(f"{ROOT}/browse", headers=WRITE, content=json.dumps({"kind": "file"}))
    assert bad.status_code == 422 and bad.json()["code"] == "extension_blocked"
    app.state.launcher_browse = lambda *args: r"C:\Users\Someone\Desktop\gone.dcurl"
    assert client.post(f"{ROOT}/browse", headers=WRITE, content="{}").status_code == 422
    app.state.launcher_browse = lambda *args: EXE
    assert client.post(f"{ROOT}/browse", headers=WRITE, content="{}").json() == {"kind": "app", "path": EXE}


@pytest.mark.parametrize("body", [{"kind": "x"}, {"name": "a/b.txt"}, {"name": "a\\b.txt"}, {"name": "a:b"}, {"name": ""},
                                  {"name": "x" * 200}, {"name": 5}, {"other": 1}, [], {"kind": "file", "name": "a\n.txt"}])
def test_browse_rejects_odd_requests(fixture, body):
    client, _, app = fixture
    app.state.launcher_browse = lambda *args: pytest.fail("the dialog must not open")
    assert client.post(f"{ROOT}/browse", headers=WRITE, content=json.dumps(body)).status_code == 422


# ---- .lnk originals ----------------------------------------------------------------------------------------

@pytest.mark.parametrize("wide", [False, True])
@pytest.mark.parametrize("arguments,had", [(None, False), ("", False), ("  ", False), ("--open x", True)])
def test_lnk_parse_reads_the_original_and_notes_arguments(wide, arguments, had):
    parsed = launcher_lnk.parse(lnk(EXE, arguments, wide))
    assert parsed.target == EXE and parsed.had_arguments is had


def test_lnk_without_id_list_and_with_korean_unicode_path():
    path = r"C:\Users\Someone\Desktop\계획서.dcurl"
    assert launcher_lnk.parse(lnk(path, wide=True, id_list=False)).target == path


@pytest.mark.parametrize("data", [b"", b"not a shortcut", b"L" + bytes(200), lnk(EXE)[:60], lnk(EXE)[:90],
                                  lnk(EXE)[:-3] if False else lnk(EXE, "abc")[:-2], lnk(EXE, network=True),
                                  lnk(EXE, id_list=False)[:80] + b"\xff" * 200, bytes(100_000)],
                         ids=lambda data: f"{len(data)}-bytes")
def test_lnk_parse_rejects_bad_input_with_a_reason(data):
    with pytest.raises(launcher_lnk.LnkError) as raised:
        launcher_lnk.parse(data)
    assert str(raised.value)


def test_lnk_parse_never_raises_anything_else_on_corruption():
    good = lnk(EXE, "arg", True)
    for at in range(0, len(good), 3):
        for fill in (0x00, 0xFF):
            broken = bytearray(good)
            broken[at] = fill
            try:
                launcher_lnk.parse(bytes(broken))
            except launcher_lnk.LnkError:
                pass


def resolve(client, data, raw=None):
    body = raw if raw is not None else json.dumps({"lnk": b64(data)})
    return client.post(f"{ROOT}/resolve-lnk", headers=WRITE, content=body)


def test_lnk_to_a_registered_style_program_becomes_an_app(fixture):
    client, _, _ = fixture
    got = resolve(client, lnk(EXE))
    assert got.status_code == 200 and got.json() == {"kind": "app", "path": EXE, "from_shortcut": True, "had_arguments": False}
    assert resolve(client, lnk(EXE, "--flag")).json()["had_arguments"] is True


def test_lnk_to_a_file_becomes_a_file_even_when_its_extension_is_not_listed_yet(fixture):
    client, _, _ = fixture
    got = resolve(client, lnk(DOC, wide=True))
    assert got.json() == {"kind": "file", "path": DOC, "extension": ".dcurl", "from_shortcut": True, "had_arguments": False}
    assert got.status_code == 200


@pytest.mark.parametrize("target", [r"C:\Users\Someone\Desktop\run.bat", r"C:\Users\Someone\Desktop\x.ps1",
                                    r"C:\Users\Someone\Desktop\other.lnk", r"C:\Users\Someone\Desktop\a.vbs"])
def test_lnk_to_a_blocked_extension_is_refused(fixture, target):
    client, _, _ = fixture
    got = resolve(client, lnk(target))
    assert got.status_code == 422 and got.json()["code"] == "extension_blocked" and target not in got.text


@pytest.mark.parametrize("target", [r"\\server\share\plan.dcurl", r"\\?\C:\Users\Someone\Desktop\plan.dcurl",
                                    r"C:\Users\Someone\Desktop\gone.dcurl", r"C:\Users\Someone\Desktop\plan.dcurl:s",
                                    r"C:\Program Files\Other\Missing.exe", r"D:\x\y.exe"])
def test_lnk_to_unsafe_or_missing_targets_is_refused(fixture, target):
    client, _, _ = fixture
    got = resolve(client, lnk(target))
    assert got.status_code == 422 and target not in got.text


def test_lnk_endpoint_input_limits(fixture):
    client, _, _ = fixture
    assert resolve(client, b"", raw='{"lnk": "!!!"}').status_code == 422
    assert resolve(client, b"", raw='{"lnk": ""}').status_code == 422
    assert resolve(client, b"", raw='{"lnk": 5}').status_code == 422
    assert resolve(client, b"", raw='{"lnk": "AAAA", "x": 1}').status_code == 422
    assert resolve(client, b"", raw="[]").status_code == 422
    assert resolve(client, bytes(70_000)).status_code == 422  # over 64KB
    assert resolve(client, b"", raw=json.dumps({"lnk": "A" * 200_000})).status_code == 413
    assert resolve(client, b"not a shortcut").status_code == 422
    assert client.post(f"{ROOT}/resolve-lnk", headers={**WRITE, "content-type": "text/plain"}, content="{}").status_code == 403


def test_the_shortcut_bytes_are_not_stored_anywhere(fixture, tmp_path):
    client, config, _ = fixture
    before = {p for p in tmp_path.rglob("*")}
    resolve(client, lnk(DOC))
    assert {p for p in tmp_path.rglob("*")} == before


def test_browsing_to_a_lnk_follows_it(fixture, tmp_path):
    client, _, app = fixture
    shortcut = tmp_path / "plan.lnk"
    shortcut.write_bytes(lnk(DOC, "--x"))
    app.state.launcher_browse = lambda *args: str(shortcut)
    got = client.post(f"{ROOT}/browse", headers=WRITE, content="{}")
    assert got.status_code == 200 and got.json()["path"] == DOC and got.json()["had_arguments"] is True
    shortcut.write_bytes(b"junk")
    assert client.post(f"{ROOT}/browse", headers=WRITE, content="{}").status_code == 422


def test_the_200_extension_limit_is_refused_instead_of_breaking_the_list(fixture):
    client, config, app = fixture
    add_file(client, allow_extension=".dcurl", enable_files=True)
    section = saved(config)
    section["file_extensions"] = [f".e{n}" for n in range(199)] + [".dcurl"]
    config.write_text(json.dumps({"launcher": section}), encoding="utf-8")
    other = r"C:\Users\Someone\Desktop\what.xyz"
    refused = add_file(client, other, allow_extension=".xyz")
    assert refused.status_code == 422 and "넘었" in refused.json()["error"]
    items = client.get(ROOT, headers=GET).json()["items"]
    assert len(items) == 1 and items[0]["kind"] == "file" and items[0]["ready"] is True  # nothing was lost


def test_hand_edited_list_over_the_limit_fails_closed_without_crashing():
    config = {"launcher": {"enabled": True, "files_enabled": True, "file_extensions": [f".e{n}" for n in range(201)],
                           "entries": [{"id": "a", "label": "a", "kind": "file", "path": r"C:\x\a.e1"}]}}
    catalog = catalog_from_config(config)
    assert catalog.entries == {} and catalog.invalid >= 1


@pytest.mark.parametrize("bad", [r"\\server\share\plan.lnk", r"\\?\C:\x\plan.lnk", r"C:\x\plan.lnk:s", r"C:\x\plan.lnk::$DATA",
                                 r"C:\x\..\plan.lnk", "plan.lnk", r"C:\x\plan.exe", r"C:\nowhere\plan.lnk"])
def test_browsing_to_an_unsafe_lnk_path_reads_nothing(fixture, bad, monkeypatch):
    client, _, app = fixture
    monkeypatch.setattr(launcher_lnk, "parse", lambda data: pytest.fail("parsed bytes of an unvetted path"))
    app.state.launcher_browse = lambda *args: bad
    got = client.post(f"{ROOT}/browse", headers=WRITE, content="{}")
    assert got.status_code == 422 and bad not in got.text


@pytest.mark.skipif(os.name != "nt", reason="Windows only")
def test_a_lnk_behind_a_junction_or_over_64kb_is_not_read(fixture, tmp_path, monkeypatch):
    client, _, app = fixture
    real = tmp_path / "real"
    real.mkdir()
    (real / "plan.lnk").write_bytes(lnk(DOC))
    (real / "big.lnk").write_bytes(bytes(70_000))
    monkeypatch.setattr(launcher_lnk, "parse", lambda data: pytest.fail("parsed"))
    link = tmp_path / "link"
    if subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(real)], capture_output=True).returncode == 0:
        app.state.launcher_browse = lambda *args: str(link / "plan.lnk")
        assert client.post(f"{ROOT}/browse", headers=WRITE, content="{}").status_code == 422
    app.state.launcher_browse = lambda *args: str(real / "big.lnk")
    assert client.post(f"{ROOT}/browse", headers=WRITE, content="{}").status_code == 422


@pytest.mark.parametrize("query", ["v=abc123", "v=none"])
def test_icon_urls_carry_the_list_version_so_a_changed_target_is_not_served_from_the_browser_cache(fixture, query):
    client, _, app = fixture
    from app import launcher_icons
    app.state.launcher_type_icon = lambda ext: launcher_icons._png(1, 1, b"\x10\x20\x30\xff")
    key = add_file(client, allow_extension=".dcurl", enable_files=True).json()["id"]
    assert client.get(f"{ROOT}/entries/{key}/icon?{query}", headers=GET).status_code == 200
    for bad in ("v=", "x=1", "v=1&v=2", "v=../x", "v=" + "a" * 17, "v=A"):
        assert client.get(f"{ROOT}/entries/{key}/icon?{bad}", headers=GET).status_code == 403, bad

@pytest.mark.skipif(os.name != "nt", reason="Windows shell shortcut")
def test_dropped_shortcut_icon_survives_save_and_restart(fixture, tmp_path):
    from app import launcher_icons

    client, config, app = fixture
    doc = tmp_path / "sample.txt"
    doc.write_text("synthetic", encoding="ascii")
    app.state.launcher_file_target = file_target
    shortcut = tmp_path / "sample.lnk"
    library = Path(os.environ["SystemRoot"]) / "System32" / "shell32.dll"
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                    "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:MI_LINK);"
                    "$s.TargetPath=$env:MI_DOC;$s.IconLocation=$env:MI_ICON+',42';$s.Save()"],
                   env={**os.environ, "MI_LINK": str(shortcut), "MI_DOC": str(doc), "MI_ICON": str(library)},
                   check=True)
    regular = add_file(client, str(doc), allow_extension=".txt", enable_files=True).json()["id"]
    endpoint = f"{ROOT}/entries/{regular}/icon"
    default = client.get(endpoint, headers=GET)
    assert default.status_code == 200
    resolved = resolve(client, shortcut.read_bytes()).json()
    assert resolved["shortcut_icon"] == {"path": str(library), "index": 42}
    # Re-drop in the existing item's edit form; preserve its ID and pin.
    assert send(client, "PATCH", f"{ROOT}/entries/{regular}",
                {"path": resolved["path"], "shortcut_icon": resolved["shortcut_icon"]}).status_code == 200
    fresh = create_app(tmp_path / "restarted.db", tmp_path / "vault")
    fresh.state.launcher_config = config
    fresh.state.launcher_icons = tmp_path / "fresh-icons"
    with TestClient(fresh, base_url=ORIGIN, client=("127.0.0.1", 51234)) as restarted:
        actual = restarted.get(endpoint, headers=GET)
        assert actual.status_code == 200 and actual.content != default.content
        assert actual.content == launcher_icons.resource_icon_png(library, 42)
        assert actual.content != launcher_icons.resource_icon_png(library, 0)

@pytest.mark.skipif(os.name != "nt", reason="Windows ClickOnce reference")
def test_appref_uses_original_path_and_survives_restart(fixture, tmp_path, monkeypatch):
    from app import launcher_icons

    client, config, app = fixture
    reference = tmp_path / "Example.appref-ms"
    reference.write_text("fixture", encoding="utf-16")
    app.state.launcher_file_target = file_target
    app.state.launcher_browse = lambda kind, extensions, name: str(reference)
    chosen = client.post(f"{ROOT}/browse", headers=WRITE,
                         json={"kind": "file", "name": reference.name}).json()
    assert chosen == {"kind": "file", "path": str(reference), "extension": ".appref-ms"}
    key = add_file(client, chosen["path"], allow_extension=".appref-ms", enable_files=True).json()["id"]
    endpoint = f"{ROOT}/entries/{key}/icon"
    # Simulate Explorer having a distinct per-item icon; the application's disk cache outlives the process.
    image = launcher_icons._png(2, 2, b"\x10\x70\x90\xff" * 4)
    seen = []
    monkeypatch.setattr(launcher_icons, "cached_shell_image", lambda path: seen.append(path) or image)
    assert client.get(endpoint, headers=GET).content == image and seen == [reference]
    assert app.state.opened == []
    fresh = create_app(tmp_path / "data.db", tmp_path / "vault")
    fresh.state.launcher_config = config
    fresh.state.launcher_icons = app.state.launcher_icons
    fresh.state.launcher_open_file = app.state.opened.append
    with TestClient(fresh, base_url=ORIGIN, client=("127.0.0.1", 51234)) as restarted:
        assert restarted.get(endpoint, headers=GET).content == image and seen == [reference]
        ticket, opened = ticket_and_open(restarted, key)
        assert ticket.status_code == opened.status_code == 200 and app.state.opened == [reference]


@pytest.mark.parametrize("path,index", [(r"\\server\share\icon.ico", 0), ("https://example.invalid/i.ico", 0),
                                        (r"C:\temp\bad.txt", 0), (r"C:\temp\icon.ico", 90000)])
def test_unusable_custom_icon_cannot_be_registered(fixture, path, index):
    client, config, _ = fixture
    result = add_file(client, shortcut_icon={"path": path, "index": index})
    assert result.status_code == 422 and not config.exists()
