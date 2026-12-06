"""Opt-in Windows smoke using test-owned windows and a temporary loopback app.

Run from the repository with `python -m scripts.smoke_pulse_windows --evidence <folder>`.
Pillow is optional and is only used to capture the widget window.
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import time
import tkinter as tk
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from tkinter import ttk
from unittest.mock import patch
from urllib.request import Request, urlopen

from app import journal, pulse_windows as native
from app.eval_wait import now_seoul
from app.pulse import QuickMemo
from app.pulse_capsule import Capsule
from app.pulse_client import DraftStore, PulseClient
from app.pulse_preferences import Preferences

SERVER = """
import sys
from pathlib import Path
import uvicorn
from fastapi.responses import JSONResponse
from app.main import create_app
root, port = Path(sys.argv[1]), int(sys.argv[2])
app = create_app(root / 'test.db', root / 'vault')
@app.middleware('http')
async def drop_confirmation(request, call_next):
    response = await call_next(request)
    if request.method == 'POST' and request.url.path == '/api/journal/pulse' and response.status_code == 200:
        if (root / 'drop-confirmation').exists():
            return JSONResponse({'error': 'Synthetic lost response'}, status_code=503)
    return response
uvicorn.run(app, host='127.0.0.1', port=port, log_level='warning')
"""


def wait(root: tk.Tk, test, message: str, timeout=6) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        root.update()
        if test():
            return
        time.sleep(0.025)
    raise AssertionError(message)


def activate(root: tk.Tk, window) -> int:
    window.update_idletasks()
    hwnd = native.ancestor(window.winfo_id(), 2)
    window.focus_force()
    native._activate(hwnd)
    wait(root, lambda: native.foreground() == hwnd, "Windows did not activate the synthetic test window")
    return hwnd


def check_capsule_delta(root, store, client, origin, evidence, record) -> None:
    from PIL import ImageGrab

    def api(path, method="GET", data=None):
        body = json.dumps(data).encode() if data is not None else None
        with urlopen(Request(origin + path, data=body, method=method, headers={"Content-Type": "application/json"}),
                     timeout=4) as response:
            return json.load(response)

    def widgets(parent, kind):
        return [w for child in parent.winfo_children() for w in
                ([child] if isinstance(child, kind) else widgets(child, kind))]

    def capture(window, name):
        root.update()
        ImageGrab.grab(window=native.ancestor(window.winfo_id(), 2)).save(evidence / name)

    for label in ("Synthetic Delta Alpha", "Synthetic Delta Beta"):
        api("/api/pages", "POST", {"type": "note", "title": label})
    store.path.parent.mkdir(parents=True)
    store.path.with_name("preferences.json").write_text('{"custom":{"note-x":"str"},"unknown":1}', encoding="utf-8")
    activate(root, root)
    window = tk.Toplevel(root)
    capsule = Capsule(window, store, client, native.FocusReturn())
    activate(root, window)
    wait(root, lambda: capsule.catalog_active, "capsule catalog did not load")
    assert capsule.toast is None

    with patch("app.pulse_capsule.webbrowser.open", return_value=True) as launch:
        capsule.catalog["paired"] = True
        capsule.switch("search")
        entry, = widgets(capsule.panel, tk.Entry)
        results, = widgets(capsule.panel, tk.Listbox)
        entry.insert(0, "오늘")
        assert results.get(0) == "오늘 일지"
        capture(window, "delta-search-command.png")
        entry.event_generate("<Return>")
        wait(root, lambda: launch.call_count == 1 and "open" not in capsule.pending, "partial command failed")
        assert launch.call_args.args[0].startswith(origin + "/#/pulse/")
        entry.delete(0, "end")
        entry.insert(0, "Synthetic Delta")
        wait(root, lambda: results.size() == 2, "note search did not return two choices")
        entry.event_generate("<Down>")
        root.update()
        index, = results.curselection()
        assert index == 1
        chosen = results.get(index).removeprefix("노트 · ")
        capture(window, "delta-search-note.png")
        with patch.object(client, "browser_target", wraps=client.browser_target) as target:
            entry.event_generate("<Return>")
            wait(root, lambda: launch.call_count == 2 and "open" not in capsule.pending, "selected note did not open")
            note = target.call_args.args[2]
            assert note["label"] == chosen
        entry.delete(0, "end")
        entry.insert(0, "Lot Watch")
        wait(root, lambda: any(w["text"] == "일치하는 명령이나 노트가 없어요." for w in widgets(capsule.panel, tk.Label)),
             "unsupported command appeared")
        assert results.size() == 0
        record("Windows palette rendered partial command and selected a second saved note by keyboard; local tickets issued")

        capsule.catalog["recent"] = [note]
        capsule.open_preferences()
        combo, = [widget for widget in widgets(capsule.preferences, ttk.Combobox)
                  if widget.get() == "최근 노트를 바로가기로 추가"]
        combo.current(0)
        combo.event_generate("<<ComboboxSelected>>")
        root.update()
        stored = Preferences.load(capsule.settings_path)
        key, = stored.custom.keys()
        assert stored.custom[key] == note and key in stored.defaults
        capture(capsule.preferences, "delta-note-pin.png")
        capsule.preferences.destroy()
        capsule.run_shortcut(key)
        wait(root, lambda: launch.call_count == 3 and "open" not in capsule.pending, "persisted note pin failed")
        record("Windows preferences added verified note pin, persisted it and issued an actual local open ticket")

    capsule.switch("alerts")
    wait(root, lambda: "catalog" not in capsule.pending, "initial alert snapshot did not finish")
    evaluation = api("/api/evaluations", "POST", {
        "name": "Synthetic Delta Evaluation", "template_id": 1, "equipment": [{"name": "Synthetic equipment"}],
        "lots": [{"lot_no": "SYNTH-DELTA", "wafers": ["01", "02"]}],
    })["evaluation"]
    route = f"/api/evaluations/{evaluation['id']}"
    cells = api(route + "/board")["cells"]
    stage = evaluation["stages"][0]["key"]
    api(route + "/warn-hours", "PUT", {"warn_hours": {stage: 2}})
    api(route + "/cells/stage", "POST", {"moves": [
        {"cell_id": cell["id"], "stage_key": stage, "at": (now_seoul() - timedelta(hours=hours)).isoformat()}
        for cell, hours in zip(cells, (3, 5))
    ]})
    capsule_hwnd = activate(root, window)
    caller = activate(root, root)
    capsule.refresh()
    wait(root, lambda: capsule.toast is not None, "non-activating toast did not appear")
    assert native.foreground() == caller
    toast = capsule.toast
    capture(toast, "delta-alert-toast.png")
    assert toast.winfo_viewable() and native.foreground() == caller
    capture(window, "delta-alerts.png")
    labels = [w["text"] for w in widgets(capsule.panel, tk.Label)]
    assert any("전체 2" in label and "조치 필요 1" in label and "대기 확인 1" in label for label in labels)
    assert any("SYNTH-DELTA" in label and "웨이퍼 01" in label and "Synthetic equipment" in label for label in labels)
    assert any("SYNTH-DELTA" in label and "웨이퍼 02" in label for label in labels)
    capsule.refresh()
    wait(root, lambda: "catalog" not in capsule.pending, "alert poll did not finish")
    assert capsule.toast is toast and native.foreground() == caller
    wait(root, lambda: capsule.toast is not None and capsule.toast is not toast, "second warning toast did not appear")
    assert not capsule.alert_queue and native.foreground() == caller
    capture(capsule.toast, "delta-alert-toast-second.png")
    capsule.prefs.alerts = False
    capsule.apply_preferences()
    capsule.render_panel()
    assert capsule.toast is None and not capsule.alert_button.winfo_manager()
    capsule.refresh()
    wait(root, lambda: "catalog" not in capsule.pending, "disabled alert poll did not finish")
    assert not capsule.catalog["alerts"]
    record("real evaluation warnings show both cell identities and counts; toast is visible once without HWND activation")

    capsule.capture(native.FocusReturn())  # Explicit click path captures the current test caller.
    activate(root, window)
    other = tk.Toplevel(root)
    other_hwnd = activate(root, other)
    assert capsule.invoker is None
    activate(root, window)  # Simulates reactivation without a mouse capture using Windows.
    with patch.object(native, "_activate", wraps=native._activate) as restore:
        capsule.escape()
        assert not restore.called and native.foreground() == capsule_hwnd
    activate(root, other)
    capsule.capture(native.FocusReturn())
    activate(root, window)
    capsule.escape()
    assert native.foreground() == other_hwnd
    record("native capsule deactivation discarded older HWND; new explicit capture restored the new test caller once")
    other.destroy()
    capsule.close()


def run(root_path: Path, evidence: Path, edge: Path | None = None, *, review_delta=False) -> None:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    server_log = (evidence / "server.log").open("wb")
    origin = f"http://127.0.0.1:{port}"
    server = subprocess.Popen([sys.executable, "-c", SERVER, str(root_path), str(port)],
                              creationflags=subprocess.CREATE_NO_WINDOW, stdout=server_log, stderr=server_log)
    root = tk.Tk()
    root.title("Pulse test caller")
    root.geometry("360x180+120+120")
    tk.Label(root, text="Synthetic caller").pack()
    results = []
    focus = None

    def record(name: str) -> None:
        print(f"PASS {name}", flush=True)
        results.append(name)

    def healthy() -> bool:
        try:
            with urlopen(origin + "/api/health", timeout=0.25) as response:
                return response.status == 200
        except OSError:
            return False

    try:
        wait(root, healthy, "isolated MI server did not start", timeout=20)
        source = journal.source_identity(root_path / "vault", root_path / "test.db")
        store = DraftStore(root_path / "profile", source)
        client = PulseClient(port)
        if review_delta:
            check_capsule_delta(root, store, client, origin, evidence, record)
            if edge:
                check_edge(edge, origin, evidence, record)
            return
        start = datetime.fromisoformat("2024-12-31T23:59:59+09:00")
        next_day = datetime.fromisoformat("2025-01-01T00:01:00+09:00")

        def open_widget(caller, clock, transport=client):
            nonlocal focus
            caller_hwnd = activate(root, caller)
            if focus:
                focus.close()
            focus = native.FocusReturn()
            assert focus.target and focus.target.hwnd == caller_hwnd and not focus.invalid
            window = tk.Toplevel(root)
            widget = QuickMemo(window, focus, store, transport, store.load(clock))
            activate(root, window)
            wait(root, lambda: not widget.busy, "widget did not finish opening")
            return window, widget, caller_hwnd

        window, widget, caller_hwnd = open_widget(root, start)
        widget.editor.insert("1.0", "Synthetic quick memo")
        root.update()
        assert store.load(next_day).text == "Synthetic quick memo"
        try:
            from PIL import ImageGrab

            ImageGrab.grab(window=widget.hwnd).save(evidence / "quick-memo.png")
        except ImportError:
            print("SKIP screenshot (Pillow unavailable)", flush=True)
        widget.editor.event_generate("<Control-Return>")
        wait(root, lambda: not window.winfo_exists(), "Ctrl+Enter did not confirm and close")
        assert widget.saved and native.foreground() == caller_hwnd and not store.path.exists()
        assert client.preview(widget.draft)["content"] == "23:59 · Synthetic quick memo"
        record("native window foreground return after synthesized Ctrl+Enter and real HTTP save")

        (root_path / "drop-confirmation").touch()
        window, widget, _ = open_widget(root, start)
        widget.editor.insert("1.0", "Lost confirmation")
        widget.action()
        wait(root, lambda: not widget.busy, "lost confirmation did not settle")
        assert not widget.saved and store.load(next_day).pending
        window.event_generate("<Escape>")
        wait(root, lambda: not window.winfo_exists(), "Esc did not close after lost confirmation")
        window, widget, _ = open_widget(root, next_day)
        assert widget.draft.day == "2024-12-31" and widget.draft.text == "Lost confirmation"
        widget.action()
        wait(root, lambda: not window.winfo_exists(), "receipt confirmation did not close")
        assert client.preview(widget.draft)["content"].count("Lost confirmation") == 1
        assert not store.path.exists()
        record("lost HTTP confirmation and reopen after Seoul midnight resolved by receipt only")
        (root_path / "drop-confirmation").unlink()

        caller = tk.Toplevel(root)
        caller.geometry("325x165+160+165")
        window, widget, _ = open_widget(caller, start)
        caller.destroy()
        root.update()
        assert focus.invalid
        window.event_generate("<Escape>")
        root.update()
        assert window.winfo_exists() and "돌아갈 수 없어요" in widget.status["text"]
        widget.dismiss()
        assert not window.winfo_exists()
        record("closed native HWND was invalidated and no foreground request was made")

        window, widget, _ = open_widget(root, start)
        other = tk.Toplevel(root)
        other.geometry("310x155+180+180")
        other_hwnd = activate(root, other)
        widget.dismiss()
        assert native.foreground() == other_hwnd and not focus.attempted
        other.destroy()
        record("foreground change to another native test window was respected")

        window, widget, _ = open_widget(root, start)
        attempted = []
        activate_original = native._activate
        try:
            native._activate = lambda target: attempted.append(target) or False
            widget.dismiss()
            assert window.winfo_exists() and len(attempted) == 1 and native.foreground() == widget.hwnd
            widget.dismiss()
            assert len(attempted) == 1 and not window.winfo_exists()
        finally:
            native._activate = activate_original
        record("simulated OS refusal was surfaced with one native adapter attempt")

        if edge:
            check_edge(edge, origin, evidence, record)

        capsule_window = tk.Toplevel(root)
        capsule = Capsule(capsule_window, store, client, native.FocusReturn())
        activate(root, capsule_window)
        wait(root, lambda: capsule.catalog_active, "capsule catalog did not load")
        assert [button["text"] for button in capsule.pins.winfo_children()] == [
            "돌아가기", "오늘 일지", "구조", "MI Planner 열기",
        ]
        try:
            from PIL import ImageGrab

            ImageGrab.grab(window=capsule.hwnd).save(evidence / "capsule.png")
        except ImportError:
            pass
        capsule.open_preferences()
        root.update()
        assert capsule.preferences is not None
        capsule.prefs.position, capsule.prefs.opacity, capsule.prefs.topmost = "bottom-left", 85, False
        capsule.prefs.defaults.reverse()
        capsule.prefs.limit = 3
        capsule.prefs.save(capsule.settings_path)
        stored = Preferences.load(capsule.settings_path)
        assert stored.limit == 3 and stored.defaults[0] == "home"
        capsule.apply_preferences()
        capsule.preferences.destroy()
        assert abs(capsule.root.attributes("-alpha") - 0.85) < 0.01 and not capsule.root.attributes("-topmost")
        assert len(capsule.pins.winfo_children()) == 3
        other_window = tk.Toplevel(root)
        other_window.update_idletasks()
        other_events = native.CapsuleEvents(native.ancestor(other_window.winfo_id(), 2), lambda previous: previous.close(),
                                            lambda previous: previous and previous.close())
        try:
            reserved_test_key = (0x0007, 0x87)  # Ctrl+Alt+Shift+F24; never synthesized by the smoke.
            assert capsule.events.configure_key(reserved_test_key)
            assert not other_events.configure_key(reserved_test_key)
            capsule.events.configure_key(None)
            assert other_events.configure_key(reserved_test_key)
        finally:
            other_events.close()
            other_window.destroy()
        record("Windows registered a test-only chord and refused duplicate registration")
        register = native._register_key
        try:
            native._register_key = lambda *_: False
            capsule.prefs.hotkey = True
            capsule.apply_preferences()
            assert not capsule.events.registered and "등록할 수 없어요" in capsule.status["text"]
        finally:
            native._register_key = register
        capsule.close()
        record("native capsule rendered four default shortcuts and applied persisted appearance; simulated key refusal shown")

        server.terminate()
        server.wait(timeout=10)
        window, widget, _ = open_widget(root, start)
        widget.editor.insert("1.0", "Offline draft")
        window.event_generate("<Escape>")
        wait(root, lambda: not window.winfo_exists(), "offline draft could not close")
        window, widget, _ = open_widget(root, next_day)
        assert widget.draft.text == "Offline draft" and widget.draft.day == "2024-12-31"
        assert not widget.draft.pending and widget.preview is None
        widget.dismiss()
        record("offline memo survived window close and reopening with original date")
    finally:
        if focus:
            focus.close()
        root.destroy()
        if server.poll() is None:
            server.terminate()
            server.wait(timeout=10)
        server_log.close()
        (evidence / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")


def check_edge(edge: Path, origin: str, evidence: Path, record) -> None:
    browser_check = subprocess.run(["node", "web/test/check_pulse_bridge.mjs", str(edge), origin, str(evidence)],
                                   capture_output=True, encoding="utf-8", timeout=60, check=False,
                                   creationflags=subprocess.CREATE_NO_WINDOW)
    (evidence / "browser.log").write_text(browser_check.stdout + browser_check.stderr, encoding="utf-8")
    assert browser_check.returncode == 0, browser_check.stdout + browser_check.stderr
    record("isolated Edge note, Structure, warning cell, browser 409 draft, and profile refusal")


if __name__ == "__main__":
    if os.name != "nt":
        raise SystemExit("Windows required")
    parser = argparse.ArgumentParser()
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--edge", type=Path)
    parser.add_argument("--review-delta", action="store_true")
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="mi-pulse-smoke-") as temporary:
        run(Path(temporary), args.evidence, args.edge, review_delta=args.review_delta)
