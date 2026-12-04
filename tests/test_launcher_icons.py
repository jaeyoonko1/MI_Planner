"""V-042: shortcut icons (program icon read locally and cached, links drawn as an initial, nothing from the network) and the native file dialog."""
import ctypes
import json
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import launcher_icons
from app.main import create_app

ORIGIN = "http://127.0.0.1:9876"
GET = {"x-mi-launcher": "1", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors"}
POST = {**GET, "origin": ORIGIN, "content-type": "application/json"}
EXE = r"C:\Program Files\Fixture\MiFake.exe"
PNG = launcher_icons._png(1, 1, b"\x10\x20\x30\xff")


@pytest.fixture
def env(tmp_path):
    config = tmp_path / "local.json"
    config.write_text(json.dumps({"launcher": {
        "enabled": True, "apps_enabled": True, "link_origins": ["https://demo.example.invalid:9443"],
        "entries": [{"id": "portal", "label": "포털", "kind": "link", "url": "https://demo.example.invalid:9443/x"},
                    {"id": "tool", "label": "도구", "kind": "app", "exe": EXE}]}}), encoding="utf-8")
    app = create_app(tmp_path / "d.db", tmp_path / "v")
    app.state.launcher_config = config
    app.state.launcher_target = lambda raw: Path(raw) if raw == EXE else None
    app.state.launcher_icons = tmp_path / "icons"
    calls = {"exe": 0}

    def exe_icon(path):
        calls["exe"] += 1
        return PNG

    app.state.launcher_exe_icon = exe_icon
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 52111), raise_server_exceptions=False) as c:
        yield app, c, calls, tmp_path


def test_program_icon_is_served_and_cached_on_disk(env):
    _, c, calls, tmp = env
    for _ in range(2):
        r = c.get("/api/launcher/entries/tool/icon", headers=GET)
        assert r.status_code == 200 and r.content == PNG and r.headers["content-type"] == "image/png"
        assert r.headers["x-content-type-options"] == "nosniff" and "default-src 'none'" in r.headers["content-security-policy"]
    assert calls == {"exe": 1}  # the second request came from the cache folder
    assert len(list((tmp / "icons").glob("*.img"))) == 1
    assert "data/launcher-icons/" in (Path(__file__).resolve().parent.parent / ".gitignore").read_text(encoding="utf-8")


def test_links_have_no_server_icon_they_are_drawn_as_an_initial(env):
    _, c, calls, tmp = env
    r = c.get("/api/launcher/entries/portal/icon", headers=GET)
    assert r.status_code == 404 and calls == {"exe": 0} and not (tmp / "icons").exists()


def test_icon_failure_is_a_404_so_the_screen_shows_an_initial(env):
    app, c, _, _ = env
    app.state.launcher_exe_icon = lambda path: b"<svg onload=alert(1)>"  # not an allowed image type
    assert c.get("/api/launcher/entries/tool/icon", headers=GET).status_code == 404
    app.state.launcher_exe_icon = lambda path: None
    assert c.get("/api/launcher/entries/nope/icon", headers=GET).status_code == 404


def test_the_server_has_no_outbound_request_code():
    """V-042: shortcut icons never come from the network. No launcher module may open a socket or an HTTP client."""
    import re

    root = Path(__file__).resolve().parent.parent / "app"
    files = [*root.glob("launcher*.py"), root / "routers" / "launcher.py"]
    banned = re.compile(r"^\s*(?:import|from)\s+(?:socket|ssl|urllib|http\.client|httpx|requests|aiohttp|ftplib|smtplib)"
                        r"|create_connection|getaddrinfo|urlopen|favicon", re.MULTILINE)
    assert files and not [f.name for f in files if banned.search(f.read_text(encoding="utf-8"))]


def test_icon_endpoint_keeps_the_loopback_guard_and_ignores_client_input(env):
    _, c, calls, _ = env
    assert c.get("/api/launcher/entries/tool/icon").status_code == 403
    assert c.get("/api/launcher/entries/tool/icon", headers={**GET, "sec-fetch-site": "cross-site"}).status_code == 403
    assert c.get("/api/launcher/entries/tool/icon?path=C:/x.exe", headers=GET).status_code == 403
    assert calls == {"exe": 0}


def test_apps_disabled_gives_no_program_icon(env):
    app, c, calls, tmp = env
    cfg = json.loads(app.state.launcher_config.read_text(encoding="utf-8"))
    cfg["launcher"]["apps_enabled"] = False
    app.state.launcher_config.write_text(json.dumps(cfg), encoding="utf-8")
    assert c.get("/api/launcher/entries/tool/icon", headers=GET).status_code == 404 and calls["exe"] == 0


@pytest.mark.skipif(sys.platform != "win32" or not Path(r"C:\Windows\notepad.exe").exists(), reason="Windows icon extraction")
def test_real_exe_icon_is_extracted_locally():
    data = launcher_icons.exe_icon_png(Path(r"C:\Windows\notepad.exe"))
    assert data and data.startswith(b"\x89PNG") and launcher_icons.exe_icon_png(Path(r"C:\Windows\nonexistent.exe")) is None


def _png_size(data: bytes):
    import struct
    return struct.unpack(">II", data[16:24]), data[24], data[25]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows icon extraction")
def test_icons_are_extracted_at_jumbo_size_with_alpha_for_a_sharp_2x_dock():
    exe = launcher_icons.exe_icon_png(Path(sys.executable))
    assert exe and (_png_size(exe)[0] == (256, 256))   # the 256px jumbo image, not the 32px small one
    (size, depth, colour) = _png_size(exe)
    assert depth == 8 and colour == 6                  # 8-bit RGBA: the transparent corners are kept
    kind = launcher_icons.type_icon_png(".txt")
    assert kind and _png_size(kind)[0] == (256, 256)
    import zlib
    raw = b""
    pos, data = 8, exe
    while pos < len(data):
        n = int.from_bytes(data[pos:pos + 4], "big")
        if data[pos + 4:pos + 8] == b"IDAT":
            raw += data[pos + 8:pos + 8 + n]
        pos += 12 + n
    pixels = zlib.decompress(raw)
    assert len(pixels) == 256 * (256 * 4 + 1)
    alphas = {pixels[1 + x * 4 + 3] for x in range(256)}  # first row: not every pixel is opaque, so it has real alpha
    assert alphas != {255}


# ---- native file dialog -----------------------------------------------------------------------
def test_browse_returns_a_checked_path(env):
    app, c, _, _ = env
    app.state.launcher_browse = lambda *a: EXE
    r = c.post("/api/launcher/browse", headers=POST, content="{}")
    assert r.status_code == 200 and r.json() == {"kind": "app", "path": EXE}


def test_browse_cancel_and_forbidden_paths(env):
    app, c, _, _ = env
    app.state.launcher_browse = lambda *a: None
    assert c.post("/api/launcher/browse", headers=POST, content="{}").json() == {"cancelled": True}
    for bad in (r"C:\Windows\System32\cmd.exe", r"C:\Users\Public\x.lnk", r"C:\Temp\run.bat"):
        app.state.launcher_browse = lambda *a, bad=bad: bad
        r = c.post("/api/launcher/browse", headers=POST, content="{}")
        assert r.status_code == 422 and "path" not in r.json()


def test_browse_keeps_the_write_guard(env):
    app, c, _, _ = env
    opened = []
    app.state.launcher_browse = lambda *a: opened.append(1) or EXE
    assert c.post("/api/launcher/browse", headers={**POST, "origin": "http://evil.example.invalid"}, content="{}").status_code == 403
    assert c.post("/api/launcher/browse", headers={k: v for k, v in POST.items() if k != "x-mi-launcher"}, content="{}").status_code == 403
    assert c.post("/api/launcher/browse", headers=POST, content='{"a":1}').status_code == 422
    assert c.get("/api/launcher/browse", headers=GET).status_code in (404, 405)
    assert opened == []  # no dialog was opened for any rejected request


def test_browse_when_no_dialog_is_available(env):
    app, c, _, _ = env
    from app import launcher_browse

    def broken(*args):
        raise launcher_browse.BrowseUnavailable

    app.state.launcher_browse = broken
    assert c.post("/api/launcher/browse", headers=POST, content="{}").status_code == 501

@pytest.mark.skipif(os.name != "nt", reason="Windows local icon resource")
@pytest.mark.parametrize("error", [None, ctypes.ArgumentError, ValueError])
def test_bulk_refresh_mixed_catalog_preserves_manual_and_failed_icons(env, error):
    app, client, calls, tmp = env
    config = app.state.launcher_config
    data = json.loads(config.read_text("utf-8"))
    section = data["launcher"]
    section.update(files_enabled=True, file_extensions=[".txt", ".appref-ms"])
    library = str(Path(os.environ["SystemRoot"]) / "System32" / "shell32.dll")
    manual = {"path": library, "index": 42}
    section["entries"].extend([
        {"id": "custom", "kind": "link", "label": "Manual", "url": section["entries"][0]["url"], "manual_icon": manual},
        {"id": "doc", "kind": "file", "label": "File", "path": str(tmp / "note.txt")},
        {"id": "ref", "kind": "file", "label": "AppRef", "path": str(tmp / "demo.appref-ms")},
        {"id": "shortcut", "kind": "file", "label": "Shortcut", "path": str(tmp / "note.txt"), "shortcut_icon": manual},
    ])
    config.write_text(json.dumps(data), encoding="utf-8")
    (tmp / "note.txt").touch()
    (tmp / "demo.appref-ms").write_text("fixture", encoding="utf-16")
    def icon(key):
        return client.get(f"/api/launcher/entries/{key}/icon", headers=GET).content
    app.state.launcher_type_icon = lambda ext: PNG
    before = {k: icon(k) for k in ("custom", "doc", "ref", "shortcut", "tool")}
    assert before["doc"] == before["ref"] == before["tool"] == PNG
    assert before["custom"] == before["shortcut"] != PNG
    new_icon = launcher_icons._png(2, 2, b"\x11\x30\x90\xff" * 4)
    app.state.launcher_exe_icon = lambda target: new_icon
    def failed_type_icon(extension):
        if error:
            raise error("synthetic extraction failure")
        return None

    app.state.launcher_type_icon = failed_type_icon
    saved_config = config.read_bytes()
    result = client.post("/api/launcher/icons/refresh", headers=POST, json={})
    assert result.json() == {"updated": 2, "kept": 2, "skipped": 2}
    assert config.read_bytes() == saved_config
    assert icon("tool") == new_icon
    app.state.launcher_target = lambda raw: None
    failed = client.post("/api/launcher/icons/refresh", headers=POST, json={"id": "tool"})
    assert failed.json()["kept"] == 1 and icon("tool") == new_icon
    assert all(icon(k) == before[k] for k in ("custom", "doc", "ref", "shortcut"))
    assert client.post("/api/launcher/icons/refresh", json={}).status_code == 403
    version = client.get("/api/launcher", headers=GET).json()["version"]
    saved = client.patch("/api/launcher/entries/custom", headers={**POST, "x-mi-launcher-version": version},
                         json={"manual_icon": None})
    assert saved.status_code == 200
    assert client.get("/api/launcher/entries/custom/icon", headers=GET).status_code == 404
