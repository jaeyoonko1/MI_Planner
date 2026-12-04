import json
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import launcher
from app.main import create_app

ORIGIN = "http://127.0.0.1:9876"
HEADERS = {
    "x-mi-launcher": "1",
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "same-origin",
}
POST_HEADERS = {**HEADERS, "origin": ORIGIN, "content-type": "application/json"}
EXE = r"C:\Program Files\Fixture\MiFake.exe"
ROOT = "/api/launcher"
TICKET = f"{ROOT}/apps/tool/ticket"
OPEN = f"{ROOT}/apps/tool/open"


def without_version(data: dict) -> dict:
    return {key: value for key, value in data.items() if key != "version"}


def example() -> dict:
    return {
        "enabled": True,
        "apps_enabled": True,
        "link_origins": ["https://demo.example.invalid:9443"],
        "entries": [
            {"id": "portal", "label": "Example portal", "kind": "link", "aliases": ["portal"],
             "url": "https://DEMO.example.invalid:9443/launch?view=demo"},
            {"id": "tool", "label": "Example tool", "kind": "app", "exe": EXE},
        ],
    }


@pytest.fixture
def fixture(tmp_path):
    config = tmp_path / "local.json"

    def save(settings):
        config.write_text(json.dumps({"launcher": settings}), encoding="utf-8")

    save(example())
    app = create_app(tmp_path / "data.db", tmp_path / "vault")
    app.state.launcher_config = config
    app.state.launcher_target = lambda raw: Path(raw) if raw == EXE else None
    launches = []
    app.state.launcher_spawn = launches.append
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 52111), raise_server_exceptions=False) as client:
        yield app, client, config, save, launches


def ticket(client, endpoint=TICKET):
    response = client.post(endpoint, headers=POST_HEADERS, content="{}")
    assert response.status_code == 200, response.json()
    assert response.headers["cache-control"] == "no-store"
    return response.json()["ticket"]


def launch(client, token, endpoint=OPEN, **kwargs):
    return client.post(endpoint, headers={**POST_HEADERS, "x-mi-launch-ticket": token, **kwargs}, content="{}")


def test_local_catalog_and_single_use(fixture):
    _, client, _, _, launches = fixture
    data = client.get(ROOT, headers=HEADERS)
    assert data.status_code == 200
    assert data.headers["cache-control"] == "no-store"
    entries = data.json()["items"]
    assert entries[0]["url"] == "https://demo.example.invalid:9443/launch?view=demo"
    assert entries[1] == {"id": "tool", "label": "Example tool", "kind": "app", "aliases": [], "ready": True}
    token = ticket(client)
    assert launch(client, token).json() == {"accepted": True}
    assert launch(client, token).status_code == 403
    assert launch(client, ticket(client)).status_code == 429
    assert launches == [Path(EXE)]
    assert client.get("/").headers["x-frame-options"] == "DENY"


@pytest.mark.parametrize("header,value", [
    ("host", "localhost:9876"),
    ("host", "127.0.0.1:8765"),
    ("origin", "http://127.0.0.1:8765"),
    ("origin", "null"),
    ("sec-fetch-site", "cross-site"),
    ("sec-fetch-mode", "navigate"),
    ("x-mi-launcher", "0"),
    ("x-forwarded-for", "127.0.0.1"),
    ("forwarded", "for=127.0.0.1"),
])
def test_reject_mismatched_boundary(fixture, header, value):
    _, client, _, _, launches = fixture
    token = ticket(client)
    assert launch(client, token, **{header: value}).status_code == 403
    assert not launches


def test_no_origin_no_remote_peer_no_args(fixture):
    app, client, _, _, launches = fixture
    token = ticket(client)
    headers = {**HEADERS, "content-type": "application/json", "x-mi-launch-ticket": token}
    assert client.post(OPEN, headers=headers, content="{}").status_code == 403
    assert client.post(OPEN, headers={**headers, "origin": ORIGIN}, json={"args": ["any"]}).status_code == 403
    assert launch(client, token, endpoint=OPEN + "?args=any").status_code == 403
    remote = TestClient(app, base_url=ORIGIN, client=("192.0.2.22", 20004))
    assert launch(remote, token).status_code == 403
    assert client.get(ROOT).status_code == 403
    assert not launches


def test_default_off_bad_config_and_safe_errors(fixture):
    app, client, config, save, launches = fixture
    token = ticket(client)
    app.state.launcher_spawn = lambda _: (_ for _ in ()).throw(OSError(EXE))
    failed = launch(client, token)
    assert failed.status_code == 409 and "MiFake.exe" not in failed.text
    assert launch(client, token).status_code == 403
    assert client.post(f"{ROOT}/apps/unregistered/ticket", headers=POST_HEADERS, content="{}").status_code == 404
    settings = example()
    del settings["apps_enabled"]
    save(settings)
    assert not client.get(ROOT, headers=HEADERS).json()["items"][1]["ready"]
    assert client.post(TICKET, headers=POST_HEADERS, content="{}").status_code == 403
    config.write_text("{", encoding="utf-8")
    assert without_version(client.get(ROOT, headers=HEADERS).json()) == {"items": [], "invalid": 1}
    config.unlink()
    assert without_version(client.get(ROOT, headers=HEADERS).json()) == {"items": [], "invalid": 0}
    assert not launches


def test_ticket_expires_and_bound_to_registration(fixture, monkeypatch):
    _, client, _, save, launches = fixture
    clock = [1.0]
    monkeypatch.setattr(launcher.time, "monotonic", lambda: clock[0])
    token = ticket(client)
    clock[0] += launcher.TICKET_LIFETIME + 1
    assert launch(client, token).status_code == 403
    token = ticket(client)
    settings = example()
    settings["entries"][1]["label"] = "Changed label"
    save(settings)
    assert launch(client, token).status_code == 403
    assert not launches


@pytest.mark.parametrize("value", [
    "http://demo.example.invalid:9443/",
    "https://demo.example.invalid/",
    "https://demo.example.invalid:9443@external.example.invalid/",
    "https://someone@demo.example.invalid:9443/",
    "https://demo.example.invalid:9443/%0a",
    "https://demo.example.invalid:9443/\tpath",
    "https://demo.example.invalid:9443\\@other.example.invalid/",
    "https://demo.example.invalid:9443/?session_token=fake",
    "https://demo.example.invalid:9443/#access_token=fake",
    "javascript:alert(1)",
    "file:///dummy",
])
def test_reject_link_outside_policy(fixture, value):
    _, client, _, save, _ = fixture
    settings = example()
    settings["entries"][0]["url"] = value
    save(settings)
    data = client.get(ROOT, headers=HEADERS).json()
    assert data["invalid"] == 1
    assert [item["id"] for item in data["items"]] == ["tool"]


def test_loopback_http_requires_explicit_policy(fixture):
    _, client, _, save, _ = fixture
    settings = example()
    settings["link_origins"] = ["http://127.0.0.1:4567"]
    settings["entries"][0]["url"] = "http://127.0.0.1:4567/demo"
    save(settings)
    assert without_version(client.get(ROOT, headers=HEADERS).json()) == {"items": [], "invalid": 1}
    settings["allow_http"] = True
    save(settings)
    assert client.get(ROOT, headers=HEADERS).json()["items"][0]["url"].endswith("/demo")


@pytest.mark.parametrize("value", [
    r"\\server\share\app.exe", r"\\?\C:\Program Files\Fixture\app.exe",
    r"C:relative.exe", r"app.exe", r"C:\a\..\b.exe", r"C:\a\demo.lnk",
    r"C:\a\bad.exe:alternate", r"C:\a\cmd.exe", r"C:\a\PowerShell.exe",
])
def test_reject_unsafe_executable_syntax(value):
    assert launcher._exe_syntax(value) is None


def test_process_receives_only_registered_executable(monkeypatch):
    calls = []

    def record(argv, **kwargs):
        calls.append((argv, kwargs))

    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    monkeypatch.setenv("MI_PRIVATE_FIXTURE", "private")
    monkeypatch.setattr(launcher.subprocess, "Popen", record)
    launcher.spawn_program(Path(EXE))
    argv, options = calls[0]
    assert argv == [EXE]
    assert options["shell"] is False and options["cwd"] == Path(EXE).parent
    assert "MI_PRIVATE_FIXTURE" not in options["env"]


@pytest.mark.skipif(os.name != "nt", reason="Windows canonical paths and drive attributes")
def test_canonical_installed_root(tmp_path, monkeypatch):
    trusted = tmp_path / "Program Files Fixture"
    trusted.mkdir()
    exe = trusted / "Analyzer.exe"
    exe.touch()
    other = tmp_path / "Elsewhere.exe"
    other.touch()
    for name in ("ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"):
        monkeypatch.setenv(name, str(trusted))
    assert launcher.windows_target(str(exe)) == exe
    assert launcher.windows_target(str(other)) is None
    assert launcher.windows_target(str(trusted / "Missing.exe")) is None
