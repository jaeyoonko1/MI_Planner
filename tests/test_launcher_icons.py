"""V-042: shortcut icons (program icon / link favicon, cached, never from the browser) and the native file dialog."""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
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
    calls = {"exe": 0, "fav": 0}

    def exe_icon(path):
        calls["exe"] += 1
        return PNG

    def favicon(url):
        calls["fav"] += 1
        assert url == "https://demo.example.invalid:9443/x"
        return PNG

    app.state.launcher_exe_icon, app.state.launcher_favicon = exe_icon, favicon
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 52111), raise_server_exceptions=False) as c:
        yield app, c, calls, tmp_path


def test_program_and_link_icons_are_served_and_cached_on_disk(env):
    _, c, calls, tmp = env
    for entry in ("tool", "portal"):
        for _ in range(2):
            r = c.get(f"/api/launcher/entries/{entry}/icon", headers=GET)
            assert r.status_code == 200 and r.content == PNG and r.headers["content-type"] == "image/png"
            assert r.headers["x-content-type-options"] == "nosniff" and "default-src 'none'" in r.headers["content-security-policy"]
    assert calls == {"exe": 1, "fav": 1}  # the second request came from the cache folder
    assert len(list((tmp / "icons").glob("*.img"))) == 2
    assert "data/launcher-icons/" in (Path(__file__).resolve().parent.parent / ".gitignore").read_text(encoding="utf-8")


def test_icon_failure_is_a_404_so_the_screen_shows_an_initial(env):
    app, c, _, _ = env
    app.state.launcher_exe_icon = lambda path: None
    app.state.launcher_favicon = lambda url: b"<svg onload=alert(1)>"  # not an allowed image type
    assert c.get("/api/launcher/entries/tool/icon", headers=GET).status_code == 404
    assert c.get("/api/launcher/entries/portal/icon", headers=GET).status_code == 404
    assert c.get("/api/launcher/entries/nope/icon", headers=GET).status_code == 404


def test_icon_endpoint_keeps_the_loopback_guard_and_ignores_client_input(env):
    _, c, calls, _ = env
    assert c.get("/api/launcher/entries/tool/icon").status_code == 403
    assert c.get("/api/launcher/entries/tool/icon", headers={**GET, "sec-fetch-site": "cross-site"}).status_code == 403
    assert c.get("/api/launcher/entries/tool/icon?path=C:/x.exe", headers=GET).status_code == 403
    assert calls == {"exe": 0, "fav": 0}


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


class _Site(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        route = {"/favicon.ico": (200, PNG, "image/png"), "/big/favicon.ico": (200, b"\x89PNG\r\n\x1a\n" + b"0" * 70000, "image/png")}
        if self.path == "/favicon.ico" and self.server.mode == "redirect":
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:1/favicon.ico")
            self.end_headers()
            return
        status, body, kind = (200, b"<html>no</html>", "text/html") if self.server.mode == "html" else route.get(self.path, (404, b"", "text/plain"))
        if self.server.mode == "big":
            status, body, kind = route["/big/favicon.ico"]
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


@pytest.mark.parametrize("mode,ok", [("png", True), ("redirect", False), ("html", False), ("big", False)])
def test_favicon_fetch_is_limited_to_a_small_real_image_without_redirects(mode, ok):
    server = HTTPServer(("127.0.0.1", 0), _Site)
    server.mode = mode
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        data = launcher_icons.fetch_favicon(f"http://127.0.0.1:{server.server_port}/some/page")
    finally:
        server.shutdown()
    assert (data == PNG) is ok and (data is None) is (not ok)


def test_favicon_ignores_non_http_schemes():
    assert launcher_icons.fetch_favicon("file:///C:/x") is None and launcher_icons.fetch_favicon("javascript:alert(1)") is None


# ---- native file dialog -----------------------------------------------------------------------
def test_browse_returns_a_checked_path(env):
    app, c, _, _ = env
    app.state.launcher_browse = lambda: EXE
    r = c.post("/api/launcher/browse", headers=POST, content="{}")
    assert r.status_code == 200 and r.json() == {"path": EXE}


def test_browse_cancel_and_forbidden_paths(env):
    app, c, _, _ = env
    app.state.launcher_browse = lambda: None
    assert c.post("/api/launcher/browse", headers=POST, content="{}").json() == {"cancelled": True}
    for bad in (r"C:\Windows\System32\cmd.exe", r"C:\Users\Public\x.lnk", r"C:\Temp\run.bat"):
        app.state.launcher_browse = lambda bad=bad: bad
        r = c.post("/api/launcher/browse", headers=POST, content="{}")
        assert r.status_code == 422 and "path" not in r.json()


def test_browse_keeps_the_write_guard(env):
    app, c, _, _ = env
    opened = []
    app.state.launcher_browse = lambda: opened.append(1) or EXE
    assert c.post("/api/launcher/browse", headers={**POST, "origin": "http://evil.example.invalid"}, content="{}").status_code == 403
    assert c.post("/api/launcher/browse", headers={k: v for k, v in POST.items() if k != "x-mi-launcher"}, content="{}").status_code == 403
    assert c.post("/api/launcher/browse", headers=POST, content='{"a":1}').status_code == 422
    assert c.get("/api/launcher/browse", headers=GET).status_code in (404, 405)
    assert opened == []  # no dialog was opened for any rejected request


def test_browse_when_no_dialog_is_available(env):
    app, c, _, _ = env
    from app import launcher_browse

    def broken():
        raise launcher_browse.BrowseUnavailable

    app.state.launcher_browse = broken
    assert c.post("/api/launcher/browse", headers=POST, content="{}").status_code == 501
