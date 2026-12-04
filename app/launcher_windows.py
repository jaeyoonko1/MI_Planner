"""Bring an already-open window of a registered program or file to the front (V-044).

Only ever called with a path the catalog already validated (an app's exe, or the program Windows associates with a
registered file's extension). Nothing here takes a process id, a window handle or a name from the browser, and
nothing is logged. Any failure means "no window found" and the caller starts the program as before.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

FOCUSED, FLASHED = "focused", "flashed"


def _api():
    import ctypes
    from ctypes import wintypes

    user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetWindow.restype = wintypes.HWND
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.BringWindowToTop.argtypes = [wintypes.HWND]
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                                    ctypes.POINTER(wintypes.DWORD)]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.GetCurrentThreadId.restype = wintypes.DWORD
    return ctypes, wintypes, user32, kernel32


def _image(pid: int) -> str | None:
    ctypes, wintypes, _, kernel32 = _api()
    handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return None
    try:
        buffer = ctypes.create_unicode_buffer(1040)
        size = wintypes.DWORD(len(buffer))
        return buffer.value if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)) else None
    finally:
        kernel32.CloseHandle(handle)


def _cloaked(hwnd) -> bool:
    import ctypes
    flag = ctypes.c_int(0)
    try:
        ctypes.windll.dwmapi.DwmGetWindowAttribute(ctypes.c_void_p(hwnd), 14, ctypes.byref(flag), 4)
    except OSError:
        return False
    return bool(flag.value)


def snapshot() -> list[tuple[str, str, int]]:
    """(normalized exe path, title, handle) of every visible, titled, ownerless top-level window, topmost first.

    EnumWindows walks the Z-order from the top, so earlier entries were used more recently.
    """
    if sys.platform != "win32":
        return []
    ctypes, wintypes, user32, _ = _api()
    found: list[tuple[str, str, int]] = []
    images: dict[int, str | None] = {}

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _):
        try:
            if (not user32.IsWindowVisible(hwnd) or user32.GetWindow(hwnd, 4)  # GW_OWNER
                    or user32.GetWindowLongW(hwnd, -20) & 0x80  # WS_EX_TOOLWINDOW
                    or not user32.GetWindowTextLengthW(hwnd) or _cloaked(hwnd)):
                return True
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value not in images:
                images[pid.value] = _image(pid.value)
            image = images[pid.value]
            if not image:
                return True
            title = ctypes.create_unicode_buffer(user32.GetWindowTextLengthW(hwnd) + 1)
            user32.GetWindowTextW(hwnd, title, len(title))
            found.append((os.path.normcase(image), title.value, int(hwnd)))
        except OSError:
            pass
        return True

    user32.EnumWindows(visit, 0)
    return found


def _name(text: str):
    r"""The file name as a whole word in a title: "plan.dcurl - Editor" and "*plan.dcurl" match, but "plan.dcurl.bak",
    "my-plan.dcurl" and "C:\other\plan.dcurl" (another file) do not."""
    import re
    return re.compile(r"(?<![\w.\\/-])" + re.escape(text) + r"(?![\w.-])", re.IGNORECASE)


def matching(windows, exe: Path, title_part: str | None = None) -> list[int]:
    wanted = os.path.normcase(str(exe))
    pattern = _name(title_part) if title_part else None
    return [hwnd for image, title, hwnd in windows if image == wanted and (not pattern or pattern.search(title))]


def windows_of(exe: Path, title_part: str | None = None) -> list[int]:
    """Windows of processes running exactly this executable, topmost first; with title_part only those whose title
    contains it (case-insensitive)."""
    return matching(snapshot(), exe, title_part)


def activate(hwnd: int) -> str | None:
    """Restore if minimized and make it the foreground window; flash its taskbar button when Windows refuses."""
    if sys.platform != "win32":
        return None
    ctypes, wintypes, user32, kernel32 = _api()
    target = wintypes.HWND(hwnd)
    if user32.IsIconic(target):
        user32.ShowWindow(target, 9)  # SW_RESTORE
    # Windows only lets the process that has the input focus change it. Borrowing the foreground thread's input
    # state for a moment is the standard way to be allowed to (the person just clicked in the planner).
    current = kernel32.GetCurrentThreadId()
    front = user32.GetForegroundWindow()
    other = user32.GetWindowThreadProcessId(front, None) if front else 0
    attached = bool(other and other != current and user32.AttachThreadInput(current, other, True))
    try:
        user32.BringWindowToTop(target)
        user32.SetForegroundWindow(target)
    finally:
        if attached:
            user32.AttachThreadInput(current, other, False)
    if user32.GetForegroundWindow() == hwnd:
        return FOCUSED

    class FLASHWINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("hwnd", wintypes.HWND), ("dwFlags", wintypes.DWORD),
                    ("uCount", wintypes.UINT), ("dwTimeout", wintypes.DWORD)]

    info = FLASHWINFO(ctypes.sizeof(FLASHWINFO), target, 0x3 | 0xC, 3, 0)  # ALL | TIMERNOFG
    user32.FlashWindowEx(ctypes.byref(info))
    return FLASHED


def focus_existing(exe: Path | None, title_part: str | None = None) -> str | None:
    """"focused" or "flashed" when a matching window already existed, else None (caller launches as usual)."""
    if exe is None:
        return None
    try:
        for hwnd in windows_of(exe, title_part):
            result = activate(hwnd)
            if result:
                return result
    except Exception:  # noqa: BLE001 - never let a window lookup block the launch itself
        return None
    return None


def associated_exe(extension: str) -> Path | None:
    """The program Windows runs for this extension (what "open" would start), or None."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        shlwapi = ctypes.windll.shlwapi
        shlwapi.AssocQueryStringW.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR,
                                              wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
        buffer = ctypes.create_unicode_buffer(1040)
        size = wintypes.DWORD(len(buffer))
        # ASSOCF_NOTRUNCATE | ASSOCF_NOFIXUPS, ASSOCSTR_EXECUTABLE
        if shlwapi.AssocQueryStringW(0x20 | 0x40, 2, extension, "open", buffer, ctypes.byref(size)) != 0:
            return None
        path = Path(buffer.value)
        return path if path.is_absolute() and path.suffix.lower() == ".exe" else None
    except Exception:  # noqa: BLE001
        return None
