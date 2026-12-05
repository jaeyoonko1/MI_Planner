"""V-044: opening a shortcut brings an already-open window forward instead of starting a second copy."""
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import launcher_store, launcher_windows
from app.main import create_app

ORIGIN = "http://127.0.0.1:9876"
GET = {"x-mi-launcher": "1", "sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin"}
WRITE = {**GET, "origin": ORIGIN, "content-type": "application/json"}
ROOT = "/api/launcher"
EXE = r"C:\Program Files\Fixture\MiFake.exe"
DOC = r"C:\Users\Someone\Desktop\plan.dcurl"
EDITOR = r"C:\Program Files\Fixture\Editor.exe"


@pytest.fixture
def api(tmp_path):
    config = tmp_path / "local.json"
    config.write_text(json.dumps({"launcher": {
        "enabled": True, "apps_enabled": True, "files_enabled": True, "file_extensions": [".dcurl"],
        "entries": [{"id": "tool", "label": "도구", "kind": "app", "exe": EXE},
                    {"id": "doc", "label": "계획", "kind": "file", "path": DOC}]}}), encoding="utf-8")
    app = create_app(tmp_path / "d.db", tmp_path / "v")
    app.state.launcher_config = config
    app.state.launcher_target = lambda raw: Path(raw) if raw == EXE else None
    app.state.launcher_file_target = lambda raw: Path(raw) if raw == DOC else None
    app.state.launcher_hold_file = lambda target: (lambda: None)
    calls = {"spawn": [], "open": [], "focus": [], "assoc": []}
    app.state.launcher_spawn = calls["spawn"].append
    app.state.launcher_open_file = calls["open"].append
    app.state.launcher_associated_exe = lambda ext: calls["assoc"].append(ext) or Path(EDITOR)
    with TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 52111), raise_server_exceptions=False) as client:
        yield app, client, calls


def launch(client, kind, key):
    headers = {**WRITE, "x-mi-launcher-version": launcher_store.version(client.app.state.launcher_config)}
    ticket = client.post(f"{ROOT}/{kind}/{key}/ticket", headers=headers, content="{}")
    assert ticket.status_code == 200
    return client.post(f"{ROOT}/{kind}/{key}/open", content="{}",
                       headers={**headers, "x-mi-launch-ticket": ticket.json()["ticket"]})


def test_an_open_program_is_brought_forward_and_not_started_again(api):
    app, client, calls = api
    app.state.launcher_focus = lambda exe, title: calls["focus"].append((exe, title)) or "focused"
    got = launch(client, "apps", "tool")
    assert got.status_code == 200 and got.json() == {"accepted": True, "activated": "focused"}
    assert calls["focus"] == [(Path(EXE), None)] and calls["spawn"] == []
    assert EXE not in got.text


def test_a_program_with_no_window_is_started_as_before(api):
    app, client, calls = api
    app.state.launcher_focus = lambda exe, title: None
    got = launch(client, "apps", "tool")
    assert got.status_code == 200 and got.json() == {"accepted": True} and calls["spawn"] == [Path(EXE)]


def test_a_flashed_window_is_reported_and_nothing_is_started(api):
    app, client, calls = api
    app.state.launcher_focus = lambda exe, title: "flashed"
    assert launch(client, "apps", "tool").json()["activated"] == "flashed" and calls["spawn"] == []


def enable_file_focus(app):
    data = json.loads(app.state.launcher_config.read_text("utf-8"))
    data["launcher"]["focus_file_windows"] = True
    app.state.launcher_config.write_text(json.dumps(data), encoding="utf-8")


def test_file_windows_are_not_looked_for_unless_the_person_turns_it_on(api):
    app, client, calls = api
    app.state.launcher_focus = lambda exe, title: pytest.fail("a same-named file elsewhere could match")
    got = launch(client, "files", "doc")
    assert got.json() == {"accepted": True} and calls["open"] == [Path(DOC)] and calls["assoc"] == []


def test_a_file_looks_for_a_window_of_its_associated_program_titled_with_the_file_name(api):
    app, client, calls = api
    enable_file_focus(app)
    app.state.launcher_focus = lambda exe, title: calls["focus"].append((exe, title)) or "focused"
    got = launch(client, "files", "doc")
    assert got.json() == {"accepted": True, "activated": "focused"}
    assert calls["assoc"] == [".dcurl"] and calls["focus"] == [(Path(EDITOR), "plan.dcurl")] and calls["open"] == []
    assert DOC not in got.text


def test_a_file_with_no_matching_window_is_opened_as_before(api):
    app, client, calls = api
    enable_file_focus(app)
    app.state.launcher_focus = lambda exe, title: None
    got = launch(client, "files", "doc")
    assert got.json() == {"accepted": True} and calls["open"] == [Path(DOC)]


def test_a_file_whose_program_is_unknown_is_just_opened(api):
    app, client, calls = api
    enable_file_focus(app)
    app.state.launcher_associated_exe = lambda ext: None
    app.state.launcher_focus = lambda exe, title: pytest.fail("no program, so nothing to look for")
    assert launch(client, "files", "doc").status_code == 200 and calls["open"] == [Path(DOC)]


def test_there_is_no_endpoint_that_names_a_process_or_a_window(api):
    app, _, _ = api
    paths = {path for path in app.openapi()["paths"] if path.startswith(ROOT)}
    assert paths == {ROOT, ROOT + "/apps/{program_id}/ticket", ROOT + "/apps/{program_id}/open",
                     ROOT + "/files/{program_id}/ticket", ROOT + "/files/{program_id}/open",
                     ROOT + "/entries", ROOT + "/entries/{entry_id}", ROOT + "/entries/{entry_id}/icon",
                     ROOT + "/browse", ROOT + "/resolve-lnk", ROOT + "/running", ROOT + "/icons/refresh"}


@pytest.mark.parametrize("header,value", [("origin", "http://evil.example.invalid"), ("sec-fetch-site", "cross-site")])
def test_the_guards_still_apply_before_any_window_is_touched(api, header, value):
    app, client, calls = api
    app.state.launcher_focus = lambda exe, title: pytest.fail("window lookup before the guards")
    assert client.post(f"{ROOT}/apps/tool/ticket", headers={**WRITE, header: value}, content="{}").status_code == 403


def test_the_module_does_not_log_or_print():
    source = Path(launcher_windows.__file__).read_text("utf-8")
    assert "print(" not in source and "logging" not in source and "logger" not in source


# ---- real windows: a real process, a real top-level window -----------------------------------------------

SCRIPT = """
import sys, tkinter
root = tkinter.Tk()
root.title(sys.argv[1])
root.geometry("300x120+60+60")
root.mainloop()
"""


def base_gui():
    base = Path(sys._base_executable).with_name("pythonw.exe")
    return base if base.exists() else None


@pytest.fixture
def window():
    if os.name != "nt" or base_gui() is None:
        pytest.skip("needs Windows and a GUI Python")
    exe = base_gui()
    procs = []

    def make(title):
        proc = subprocess.Popen([str(exe), "-c", SCRIPT, title])
        procs.append(proc)
        for _ in range(60):
            found = launcher_windows.windows_of(exe, title)
            if found:
                return found[0]
            time.sleep(0.2)
        pytest.skip("no desktop window could be created in this session")

    yield exe, make
    for proc in procs:
        proc.kill()


def iconic(hwnd):
    import ctypes
    return bool(ctypes.windll.user32.IsIconic(hwnd))


def minimize(hwnd):
    import ctypes
    ctypes.windll.user32.ShowWindow(hwnd, 6)
    for _ in range(20):
        if iconic(hwnd):
            return
        time.sleep(0.05)


def test_real_window_is_found_by_program_and_title_only(window):
    exe, make = window
    title = "mi-probe-" + uuid.uuid4().hex[:8]
    hwnd = make(title)
    assert launcher_windows.windows_of(exe, title.upper()) == [hwnd]          # case-insensitive
    assert launcher_windows.windows_of(exe, "no-such-" + title) == []
    assert launcher_windows.windows_of(Path(r"C:\Windows\System32\cmd.exe"), title) == []  # another program
    assert launcher_windows.windows_of(exe.with_name("python.exe"), title) == []


def test_real_minimized_window_is_restored_and_brought_forward(window):
    import ctypes
    exe, make = window
    title = "mi-probe-" + uuid.uuid4().hex[:8]
    hwnd = make(title)
    minimize(hwnd)
    assert iconic(hwnd)
    result = launcher_windows.focus_existing(exe, title)
    assert result in (launcher_windows.FOCUSED, launcher_windows.FLASHED)
    assert not iconic(hwnd)                                                     # restored
    if result == launcher_windows.FOCUSED:
        assert ctypes.windll.user32.GetForegroundWindow() == hwnd


def test_real_no_window_means_nothing_is_done(window):
    exe, _ = window
    assert launcher_windows.focus_existing(exe, "never-" + uuid.uuid4().hex) is None
    assert launcher_windows.focus_existing(None) is None
    assert launcher_windows.focus_existing(Path(r"C:\does\not\exist.exe")) is None


def test_real_most_recent_window_is_the_one_used(window, monkeypatch):
    exe, make = window
    tag = "mi-probe-" + uuid.uuid4().hex[:8]
    older = make(tag + " one")
    newer = make(tag + " two")                                                    # created later, so on top
    assert launcher_windows.windows_of(exe, tag)[0] == newer                    # Z-order: topmost first
    used = []
    monkeypatch.setattr(launcher_windows, "activate", lambda hwnd: used.append(hwnd) or launcher_windows.FOCUSED)
    assert launcher_windows.focus_existing(exe, tag) == launcher_windows.FOCUSED
    assert used == [newer] and older not in used


def test_real_end_to_end_running_then_not_running(window, api):
    app, client, calls = api
    exe, make = window
    title = "plan.dcurl - probe " + uuid.uuid4().hex[:6]
    hwnd = make(title)
    app.state.launcher_target = lambda raw: exe if raw == EXE else None       # the registered program is this exe
    app.state.launcher_associated_exe = lambda ext: exe
    enable_file_focus(app)
    minimize(hwnd)
    # app: this program already has a window
    got = launch(client, "apps", "tool")
    assert got.json().get("activated") in ("focused", "flashed") and calls["spawn"] == [] and not iconic(hwnd)
    # file: that program has a window titled with the file name
    minimize(hwnd)
    client.app.state.launcher_tickets._recent.clear()
    got = launch(client, "files", "doc")
    assert got.json().get("activated") in ("focused", "flashed") and calls["open"] == []
    # the window goes away: both start things as before
    app.state.launcher_focus = launcher_windows.focus_existing
    app.state.launcher_associated_exe = lambda ext: exe
    client.app.state.launcher_tickets._recent.clear()
    other = api[2]
    app.state.launcher_target = lambda raw: Path(r"C:\Windows\System32\cmd.exe") if raw == EXE else None
    got = launch(client, "apps", "tool")
    assert "activated" not in got.json() and len(other["spawn"]) == 1


def test_a_file_name_must_match_as_a_whole_word_in_the_title():
    pattern = launcher_windows._name("plan.dcurl")
    for title in ("plan.dcurl.bak - Editor", "my-plan.dcurl - Editor", "C:\other\plan.dcurl - Editor",
                  "plan.dcurl2 - Editor", "D:/x/plan.dcurl"):
        assert not pattern.search(title), title
    for title in ("plan.dcurl - Editor", "*Plan.DCURL - Editor", "계획 plan.dcurl", "Editor - [plan.dcurl]",
                  "plan.dcurl (read only)"):
        assert pattern.search(title), title


def test_link_tab_reuse_is_off_unless_the_person_turns_it_on(tmp_path):
    from app.launcher import catalog_from_config
    assert catalog_from_config({"launcher": {"enabled": True}}).reuse_link_tabs is False
    assert catalog_from_config({"launcher": {"enabled": True, "reuse_link_tabs": "yes"}}).reuse_link_tabs is False
    assert catalog_from_config({"launcher": {"enabled": True, "reuse_link_tabs": True}}).reuse_link_tabs is True
    assert catalog_from_config({"launcher": {"enabled": True}}).focus_file_windows is False
    assert catalog_from_config({"launcher": {"enabled": True, "focus_file_windows": 1}}).focus_file_windows is False
    assert catalog_from_config({"launcher": {"enabled": True, "focus_file_windows": True}}).focus_file_windows is True


def test_the_catalog_tells_the_page_whether_tabs_are_reused(api):
    app, client, _ = api
    assert "reuse_link_tabs" not in client.get(ROOT, headers=GET).json()
    section = json.loads(app.state.launcher_config.read_text("utf-8"))
    section["launcher"]["reuse_link_tabs"] = True
    app.state.launcher_config.write_text(json.dumps(section), encoding="utf-8")
    assert client.get(ROOT, headers=GET).json()["reuse_link_tabs"] is True


def test_running_lists_only_registered_entries_that_have_a_window(api):
    app, client, calls = api
    app.state.launcher_snapshot = lambda: [(os.path.normcase(EXE), "도구", 1), (os.path.normcase(EDITOR), "x.txt - editor", 2)]
    got = client.get(f"{ROOT}/running", headers=GET)
    assert got.status_code == 200 and got.json() == {"ids": ["tool"]} and EXE not in got.text
    app.state.launcher_snapshot = lambda: [(os.path.normcase(EDITOR), "plan.dcurl - editor", 2)]
    assert client.get(f"{ROOT}/running", headers=GET).json() == {"ids": []}  # files only count when the person opted in
    enable_file_focus(app)
    assert client.get(f"{ROOT}/running", headers=GET).json() == {"ids": ["doc"]}
    app.state.launcher_snapshot = lambda: []
    assert client.get(f"{ROOT}/running", headers=GET).json() == {"ids": []}


def test_running_keeps_the_read_guards(api):
    app, client, _ = api
    assert client.get(f"{ROOT}/running", headers={**GET, "sec-fetch-site": "cross-site"}).status_code == 403
    assert client.get(f"{ROOT}/running?pid=1", headers=GET).status_code == 403
    assert client.get(f"{ROOT}/running", headers={"sec-fetch-site": "same-origin"}).status_code == 403
    with TestClient(app, base_url=ORIGIN, client=("192.168.1.5", 4000), raise_server_exceptions=False) as remote:
        assert remote.get(f"{ROOT}/running", headers=GET).status_code == 403


def test_running_survives_a_failing_window_lookup(api):
    app, client, _ = api
    app.state.launcher_snapshot = lambda: (_ for _ in ()).throw(OSError("boom"))
    assert client.get(f"{ROOT}/running", headers=GET).json() == {"ids": []}
