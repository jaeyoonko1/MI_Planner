"""V-042: shortcut icons (program icon / link favicon, cached, never from the browser) and the native file dialog."""
import json
import socket
import sys
import threading
import time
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


class _Site:
    """A tiny raw HTTP server on loopback; the code under test is pointed at it through a fake resolver."""

    def __init__(self, mode="png"):
        self.mode, self.requests, self.sock = mode, [], socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(5)
        self.port = self.sock.getsockname()[1]
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self.handle, args=(conn,), daemon=True).start()

    def handle(self, conn):
        try:
            data = b""
            while b"\r\n\r\n" not in data:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                data += chunk
            self.requests.append(data.decode("latin-1"))
            if self.mode == "redirect":
                conn.sendall(b"HTTP/1.0 302 Found\r\nLocation: http://127.0.0.1:1/favicon.ico\r\n\r\n")
            elif self.mode == "html":
                conn.sendall(b"HTTP/1.0 200 OK\r\nContent-Type: text/html\r\n\r\n<html>no</html>")
            elif self.mode == "big":
                conn.sendall(b"HTTP/1.0 200 OK\r\n\r\n" + b"\x89PNG\r\n\x1a\n" + b"0" * 70000)
            elif self.mode == "slow":  # a byte every 0.3 s: each read is quick, the whole answer never ends
                conn.sendall(b"HTTP/1.0 200 OK\r\n\r\n")
                for byte in PNG * 50:
                    conn.sendall(bytes([byte]))
                    time.sleep(0.3)
            else:
                conn.sendall(b"HTTP/1.0 200 OK\r\nContent-Type: image/png\r\n\r\n" + PNG)
        except OSError:
            pass
        finally:
            conn.close()

    def close(self):
        self.sock.close()


@pytest.fixture
def site(monkeypatch):
    """Resolver says the host is an office address (10.9.8.7); the connection is redirected to the local server."""
    made, seen = [], {"resolved": [], "connected": []}

    def make(mode="png", answers=("10.9.8.7",)):
        server = _Site(mode)
        made.append(server)
        replies = iter([list(answers)])

        def resolve(host, port):
            seen["resolved"].append(host)
            return next(replies, ["127.0.0.1"])  # any second lookup would "rebind" to loopback

        def open_(address, port, timeout):
            seen["connected"].append(address)
            return socket.create_connection(("127.0.0.1", server.port), timeout=timeout)

        monkeypatch.setattr(launcher_icons, "_resolve", resolve)
        monkeypatch.setattr(launcher_icons, "_open", open_)
        return server, seen

    yield make
    for server in made:
        server.close()


@pytest.mark.parametrize("mode,ok", [("png", True), ("redirect", False), ("html", False), ("big", False)])
def test_favicon_fetch_is_limited_to_a_small_real_image_without_redirects(site, mode, ok):
    server, _ = site(mode)
    data = launcher_icons.fetch_favicon("http://portal.example.invalid:8080/some/page")
    assert (data == PNG) is ok and (data is None) is (not ok)
    assert len(server.requests) == 1  # a redirect is never followed


def test_favicon_ignores_non_http_schemes():
    assert launcher_icons.fetch_favicon("file:///C:/x") is None and launcher_icons.fetch_favicon("javascript:alert(1)") is None


@pytest.mark.parametrize("address", ["127.0.0.1", "127.9.9.9", "::1", "169.254.169.254", "fe80::1", "0.0.0.0", "::",
                                     "224.0.0.1", "ff02::1", "255.255.255.255", "::ffff:127.0.0.1",
                                     "::ffff:169.254.169.254", "::ffff:0.0.0.0", "0.1.2.3"])
def test_blocked_ranges(address):
    assert launcher_icons.blocked(address) is True


@pytest.mark.parametrize("address", ["10.1.2.3", "172.16.5.4", "172.31.255.1", "192.168.0.10", "203.0.113.9", "2001:db8::1"])
def test_office_private_ranges_are_allowed(address):
    assert launcher_icons.blocked(address) is False


@pytest.mark.parametrize("answers", [("127.0.0.1",), ("::1",), ("169.254.169.254",), ("::ffff:127.0.0.1",),
                                     ("10.9.8.7", "127.0.0.1")])  # one bad address among good ones still rejects
def test_hosts_that_resolve_into_a_blocked_range_are_refused(site, answers):
    server, seen = site("png", answers)
    assert launcher_icons.fetch_favicon("http://portal.example.invalid/x") is None
    assert seen["connected"] == [] and server.requests == []


def test_dns_is_resolved_once_and_the_checked_ip_is_used(site):
    server, seen = site("png")  # a second lookup would return loopback
    assert launcher_icons.fetch_favicon("http://portal.example.invalid:8080/x") == PNG
    assert seen["resolved"] == ["portal.example.invalid"] and seen["connected"] == ["10.9.8.7"]
    assert server.requests[0].startswith("GET /favicon.ico HTTP/1.0") and "Host: portal.example.invalid:8080" in server.requests[0]


def test_whole_exchange_has_a_deadline(site):
    site("slow")
    started = time.monotonic()
    assert launcher_icons.fetch_favicon("http://portal.example.invalid/x", total=1.0) is None
    assert time.monotonic() - started < 2.0  # each read was quick; the total time is what is limited


def test_a_hung_name_lookup_is_cut_off_too(monkeypatch):
    monkeypatch.setattr(launcher_icons, "_resolve", lambda host, port: time.sleep(5) or ["10.9.8.7"])
    started = time.monotonic()
    assert launcher_icons.fetch_favicon("http://portal.example.invalid/x", total=0.5) is None
    assert time.monotonic() - started < 1.5


def test_https_connects_to_the_pinned_ip_with_the_original_host_name(monkeypatch):
    import ssl as ssl_module

    seen = {}

    class Context:
        def wrap_socket(self, sock, server_hostname=None):
            seen["sni"] = server_hostname
            raise ssl_module.SSLError("stop here")

    monkeypatch.setattr(launcher_icons, "_resolve", lambda host, port: ["10.9.8.7"])
    monkeypatch.setattr(launcher_icons, "_open", lambda address, port, timeout: seen.update(address=address, port=port) or socket.socket())
    monkeypatch.setattr(launcher_icons.ssl, "create_default_context", lambda: Context())
    assert launcher_icons.fetch_favicon("https://portal.example.invalid:9443/x") is None
    assert seen == {"address": "10.9.8.7", "port": 9443, "sni": "portal.example.invalid"}


def test_failures_are_cached_and_not_retried_for_a_while(tmp_path):
    calls = []
    for _ in range(3):
        assert launcher_icons.link_icon(tmp_path, "https://retry-check.example.invalid/x", lambda url: calls.append(url)) is None
    assert len(calls) == 1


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
