"""Opt-in Windows regression for the real Pulse WebView2 HWND and its clipping.

The only other window is a test-owned backdrop. A guarded click can activate it.
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import socket
import subprocess
import sys
import time
import tkinter as tk
from ctypes import wintypes
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from app import pulse_windows as native

SERVER = """
import sys
from pathlib import Path
import uvicorn
from app.main import create_app
root = Path(sys.argv[1])
uvicorn.run(create_app(root / 'test.db', root / 'vault'),
            host='127.0.0.1', port=int(sys.argv[2]), log_level='warning')
"""

AUTOMATION = """
param([long]$Window, [string]$Name)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$element = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Window)
$condition = [Windows.Automation.Condition]::TrueCondition
$children = $element.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)
if (!$Name) {
    $children | ForEach-Object { $_.Current.Name }
    exit
}
$child = $children | Where-Object {
    $_.Current.Name -eq $Name -and $_.Current.ControlType.ProgrammaticName -match 'Button|CheckBox'
} | Select-Object -First 1
if (!$child) { throw "Missing control $Name" }
$toggle = $null
$invoke = $null
if ($child.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
    $toggle.Toggle()
} elseif ($child.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
    $invoke.Invoke()
} else {
    # UI Automation identifiers for the expand/collapse pattern and its state.
    $pattern = [Windows.Automation.AutomationPattern]::LookupById(10005)
    $stateProperty = [Windows.Automation.AutomationProperty]::LookupById(30070)
    $expand = $child.GetCurrentPattern($pattern)
    if ($child.GetCurrentPropertyValue($stateProperty) -eq 'Expanded') {
        $expand.Collapse()
    } else {
        $expand.Expand()
    }
}
"""

MARGIN = 12


def wait(root, check, description, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        root.update()
        if result := check():
            return result
        time.sleep(0.012)
    raise AssertionError(description)


def rect(hwnd):
    bounds = wintypes.RECT()
    if not native.user.GetWindowRect(hwnd, ctypes.byref(bounds)):
        raise ctypes.WinError()
    return bounds.left, bounds.top, bounds.right, bounds.bottom


def root_at(x, y):
    return native.ancestor(native.user.WindowFromPoint(wintypes.POINT(x, y)), 2)


def topmost(hwnd):
    return bool(native.user.GetWindowLongW(hwnd, -20) & 8)


def region_midline(hwnd, width, height):
    gdi = ctypes.windll.gdi32
    region = gdi.CreateRectRgn(0, 0, 0, 0)
    try:
        assert native.user.GetWindowRgn(hwnd, region), "Pulse HWND has no shape"
        bounds = wintypes.RECT()
        gdi.GetRgnBox(region, ctypes.byref(bounds))
        if bounds.right not in {width, width + 1} or bounds.bottom not in {height, height + 1}:
            return False  # The host was between setting size and region on this sample.
        gdi.PtInRegion.argtypes = [wintypes.HRGN, ctypes.c_int, ctypes.c_int]
        for x in (0, width - 1):
            assert gdi.PtInRegion(region, x, height // 2), (width, height, "clipped end", x)
        assert not gdi.PtInRegion(region, 0, 0), "rounded corner is missing"
        return True
    finally:
        gdi.DeleteObject(region)


def capture(hwnd, backdrop, name, evidence, *, visible=True):
    left, top, right, bottom = rect(hwnd)
    client = wintypes.RECT()
    assert native.user.GetClientRect(hwnd, ctypes.byref(client))
    assert (client.right, client.bottom) == (right - left, bottom - top)
    box = left - MARGIN, top - MARGIN, right + MARGIN, bottom + MARGIN
    x0, y0, x1, y1 = box
    for x, y in ((x0, y0), (x0, y1 - 1), (x1 - 1, y0), (x1 - 1, y1 - 1)):
        assert root_at(x, y) == backdrop, "The test window must cover the whole capture margin"
    assert root_at((left + right) // 2, (top + bottom) // 2) == (hwnd if visible else backdrop)
    # Guard against another application's pixels entering the evidence.
    def inspect(other, _):
        if other == backdrop:
            return 0
        if other != hwnd and native.user.IsWindowVisible(other) and not native.user.IsIconic(other):
            a, b, c, d = rect(other)
            cloaked = wintypes.DWORD()
            ctypes.windll.dwmapi.DwmGetWindowAttribute(other, 14, ctypes.byref(cloaked), ctypes.sizeof(cloaked))
            if not cloaked.value and a < x1 and b < y1 and c > x0 and d > y0:
                overlapping.append(other)
        return 1

    overlapping = []
    native.user.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_int, wintypes.HWND, wintypes.LPARAM)(inspect), 0)
    assert not overlapping, "Another window intersects the test capture"
    if evidence:
        from PIL import ImageGrab

        ImageGrab.grab(bbox=box).save(evidence / f"{name}.png")
    return [right - left, bottom - top]


def run(root, stage, renderer, evidence):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    log_dir = evidence or stage
    automation = stage / "automation.ps1"
    automation.write_text(AUTOMATION, encoding="utf-8-sig")
    environment = {**os.environ, "BROWSER": "false"}
    processes = []

    def spawn(args, log, **options):
        with (log_dir / log).open("wb") as stream:
            process = subprocess.Popen(args, stdout=stream, stderr=stream, env=environment, **options)
        processes.append(process)
        return process

    def health():
        try:
            with urlopen(origin + "/api/dashboard/today", timeout=0.4) as response:
                return json.load(response)
        except OSError:
            return None

    def focus_backdrop():
        root.deiconify()
        root.lift()
        if native.foreground() != backdrop and not native.user.SetForegroundWindow(backdrop):
            # Windows may reject an idle command-line process's foreground request.
            # One click at a verified test-owned point establishes foreground consent.
            root.attributes("-topmost", True)
            root.update()
            x, y, _, _ = rect(backdrop)
            x, y = x + 100, y + 140
            try:
                assert root_at(x, y) == backdrop
                pointer = wintypes.POINT()
                native.user.GetCursorPos(ctypes.byref(pointer))
                native.user.SetCursorPos(x, y)
                if root_at(x, y) == backdrop:
                    native.user.mouse_event(0x0002 | 0x0004, 0, 0, 0, 0)
                native.user.SetCursorPos(pointer.x, pointer.y)
                wait(root, lambda: native.foreground() == backdrop, "Test backdrop click did not activate Windows")
            finally:
                root.attributes("-topmost", False)
                root.update()
        wait(root, lambda: native.foreground() == backdrop, "Windows denied activation of the test backdrop")

    def action(name="", *, background=False):
        args = ["powershell", "-NoProfile", "-File", str(automation), "-Window", str(hwnd), "-Name", name]
        if background:
            return spawn(args, "motion-automation.log", creationflags=subprocess.CREATE_NO_WINDOW)
        result = subprocess.run(args, capture_output=True, encoding="utf-8", timeout=15,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        if result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout

    def start(log):
        focus_backdrop()
        proc = spawn([str(Path(sys.executable).with_name("pythonw.exe")), "-m", "app.pulse",
                      "--db", str(stage / "test.db"), "--vault", str(stage / "vault"), "--port", str(port),
                      "--draft-dir", str(stage / "draft"), "--renderer-dir", str(renderer)], log)
        return proc, wait(root, lambda: owned_host_window(proc.pid), "No WebView2 host HWND")

    def motion(name, target):
        process = action("접기 또는 펼치기", background=True)
        seen = {}

        def sample():
            left, top, right, bottom = rect(hwnd)
            width, height = right - left, bottom - top
            if width not in seen:
                if not region_midline(hwnd, width, height):
                    return False
                seen[width] = height
                capture(hwnd, backdrop, f"{name}-{len(seen):02}-{width}", evidence)
            return width == target

        wait(root, sample, f"{name} did not reach {target}px")
        assert process.wait(timeout=5) == 0
        assert len(seen) >= 3, (name, seen)
        return list(seen.items())

    root.state("zoomed")
    root.update()
    backdrop = native.ancestor(root.winfo_id(), 2)
    try:
        spawn([sys.executable, "-c", SERVER, str(stage), str(port)], "webview-server.log",
              creationflags=subprocess.CREATE_NO_WINDOW)
        data = wait(root, health, "Synthetic server did not start")
        process, hwnd = start("webview-product.log")
        dpi = native.user.GetDpiForWindow(hwnd)
        expanded, collapsed = round(330 * dpi / 96), round(258 * dpi / 96)
        wait(root, lambda: "접기 또는 펼치기" in action() and topmost(hwnd), "Default window did not fit as topmost")
        assert native.foreground() == backdrop
        findings = {"dpi": dpi, "default_exstyle": hex(native.user.GetWindowLongW(hwnd, -20)),
                    "default_foreground_unchanged": True,
                    "expanded": capture(hwnd, backdrop, "expanded-other-window-foreground", evidence)}
        findings["collapse"] = motion("collapse", collapsed)
        findings["collapsed"] = capture(hwnd, backdrop, "collapsed-other-window-foreground", evidence)
        findings["expand"] = motion("expand", expanded)

        for name, control in (("memo", "빠른 메모"), ("search", "검색"), ("recent", "최근"), ("settings", "설정")):
            action(control)
            time.sleep(0.35)
            findings[name] = capture(hwnd, backdrop, name, evidence)
            if name == "memo":
                action("취소")
        action("창과 알림 설정")
        time.sleep(0.35)
        findings["options"] = capture(hwnd, backdrop, "options", evidence)
        action("항상 위")
        wait(root, lambda: not topmost(hwnd), "Always-on-top false did not apply")
        findings["off_exstyle"] = hex(native.user.GetWindowLongW(hwnd, -20))
        focus_backdrop()
        capture(hwnd, backdrop, "always-on-top-off", evidence, visible=False)
        native.user.PostMessageW(hwnd, 0x10, 0, 0)  # WM_CLOSE, test-owned renderer only.
        process.wait(timeout=10)
        source = data["draft_source"]
        prefs = stage / "draft" / source / "preferences.json"
        assert json.loads(prefs.read_bytes())["topmost"] is False

        process, hwnd = start("webview-restart-off.log")
        wait(root, lambda: "접기 또는 펼치기" in action() and not topmost(hwnd), "Restart did not preserve false")
        findings["restart_off_exstyle"] = hex(native.user.GetWindowLongW(hwnd, -20))
        assert native.foreground() == backdrop
        focus_backdrop()
        capture(hwnd, backdrop, "restart-off", evidence, visible=False)
        action("설정")
        action("창과 알림 설정")
        action("항상 위")
        wait(root, lambda: topmost(hwnd), "Always-on-top true did not apply")
        findings["on_exstyle"] = hex(native.user.GetWindowLongW(hwnd, -20))
        focus_backdrop()
        assert native.foreground() == backdrop
        capture(hwnd, backdrop, "always-on-top-on", evidence)
        native.user.PostMessageW(hwnd, 0x10, 0, 0)
        process.wait(timeout=10)
        process, hwnd = start("webview-restart-on.log")
        wait(root, lambda: "접기 또는 펼치기" in action() and topmost(hwnd), "Restart did not preserve true")
        findings["restart_on_exstyle"] = hex(native.user.GetWindowLongW(hwnd, -20))
        assert native.foreground() == backdrop
        findings["restart_on"] = capture(hwnd, backdrop, "restart-on", evidence)
        print(json.dumps({**findings, "preferences": [True, False, False, True, True]}, indent=2))
        native.user.PostMessageW(hwnd, 0x10, 0, 0)
        process.wait(timeout=10)
    finally:
        for process in reversed(processes):
            if process.poll() is None:
                if hwnd := owned_host_window(process.pid):
                    native.user.PostMessageW(hwnd, 0x10, 0, 0)
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        pass
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)


def owned_host_window(pid):
    handles = []

    def collect(hwnd, _):
        if native.user.IsWindowVisible(hwnd):
            title = ctypes.create_unicode_buffer(64)
            native.user.GetWindowTextW(hwnd, title, len(title))
            if title.value == "MI Pulse":
                identity = native.window_identity(hwnd)
                if identity and parent_pid(identity.pid) == pid:
                    handles.append(hwnd)
        return 1

    native.user.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_int, wintypes.HWND, wintypes.LPARAM)(collect), 0)
    assert len(handles) <= 1, "Multiple product HWNDs"
    return handles[0] if handles else None


def parent_pid(pid):
    result = subprocess.run(["powershell", "-NoProfile", "-Command",
                             f"(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').ParentProcessId"],
                            capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW, timeout=5, check=True)
    return int(result.stdout) if result.stdout.strip() else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--renderer", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, help="Optional PNGs and logs (requires Pillow)")
    options = parser.parse_args()
    if os.name != "nt" or not (options.renderer / "runtime/msedgewebview2.exe").is_file():
        parser.error("Windows and the isolated Fixed Version renderer are required")
    if options.evidence:
        options.evidence.mkdir(parents=True, exist_ok=True)
    native.user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    native.user.WindowFromPoint.argtypes = [wintypes.POINT]
    native.user.WindowFromPoint.restype = wintypes.HWND
    root = tk.Tk()
    root.title("MI Pulse isolated regression backdrop")
    root.configure(bg="#19283a")
    tk.Label(root, text="MI Pulse Windows test backdrop", bg="#19283a", fg="white").pack(anchor="nw", padx=24, pady=32)
    try:
        with TemporaryDirectory(prefix="mi-pulse-webview-", ignore_cleanup_errors=True) as path:
            run(root, Path(path), options.renderer.resolve(), options.evidence)
    finally:
        root.destroy()


if __name__ == "__main__":
    main()
