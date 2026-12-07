"""Windows window identity and a single, conditional foreground request."""
from __future__ import annotations

import ctypes
from ctypes import wintypes as w
from dataclasses import dataclass
from itertools import count
from time import monotonic, sleep

user = ctypes.WinDLL("user32", use_last_error=True)
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
WinEventProc = ctypes.WINFUNCTYPE(None, w.HANDLE, w.DWORD, w.HWND, w.LONG, w.LONG, w.DWORD, w.DWORD)


def _bind(dll, name, result, *args):
    function = getattr(dll, name)
    function.restype, function.argtypes = result, args
    return function


foreground = _bind(user, "GetForegroundWindow", w.HWND)
ancestor = _bind(user, "GetAncestor", w.HWND, w.HWND, w.UINT)
_window_thread = _bind(user, "GetWindowThreadProcessId", w.DWORD, w.HWND, ctypes.POINTER(w.DWORD))
_open_process = _bind(kernel, "OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
_close_handle = _bind(kernel, "CloseHandle", w.BOOL, w.HANDLE)
_process_times = _bind(kernel, "GetProcessTimes", w.BOOL, w.HANDLE, *([ctypes.POINTER(w.FILETIME)] * 4))
_process_session = _bind(kernel, "ProcessIdToSessionId", w.BOOL, w.DWORD, ctypes.POINTER(w.DWORD))
_enabled = _bind(user, "IsWindowEnabled", w.BOOL, w.HWND)
_visible = _bind(user, "IsWindowVisible", w.BOOL, w.HWND)
_minimized = _bind(user, "IsIconic", w.BOOL, w.HWND)
_popup = _bind(user, "GetLastActivePopup", w.HWND, w.HWND)
_activate = _bind(user, "SetForegroundWindow", w.BOOL, w.HWND)
_hook = _bind(user, "SetWinEventHook", w.HANDLE,
              w.DWORD, w.DWORD, w.HMODULE, WinEventProc, w.DWORD, w.DWORD, w.DWORD)
_unhook = _bind(user, "UnhookWinEvent", w.BOOL, w.HANDLE)
_peek = _bind(user, "PeekMessageW", w.BOOL, ctypes.POINTER(w.MSG), w.HWND, w.UINT, w.UINT, w.UINT)
_dispatch_message = _bind(user, "DispatchMessageW", ctypes.c_ssize_t, ctypes.POINTER(w.MSG))
_message_box = _bind(user, "MessageBoxW", ctypes.c_int, w.HWND, w.LPCWSTR, w.LPCWSTR, w.UINT)
_register_key = _bind(user, "RegisterHotKey", w.BOOL, w.HWND, ctypes.c_int, w.UINT, w.UINT)
_unregister_key = _bind(user, "UnregisterHotKey", w.BOOL, w.HWND, ctypes.c_int)
_LResult = ctypes.c_ssize_t
_WndProc = ctypes.WINFUNCTYPE(_LResult, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
_set_proc = _bind(user, "SetWindowLongPtrW" if ctypes.sizeof(ctypes.c_void_p) == 8 else "SetWindowLongW",
                  ctypes.c_void_p, w.HWND, ctypes.c_int, ctypes.c_void_p)
_call_proc = _bind(user, "CallWindowProcW", _LResult, ctypes.c_void_p, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
_get_style = _bind(user, "GetWindowLongW", w.LONG, w.HWND, ctypes.c_int)
_set_style = _bind(user, "SetWindowLongW", w.LONG, w.HWND, ctypes.c_int, w.LONG)

_OBJECT_DESTROY = 0x8001
_SYSTEM_FOREGROUND = 0x0003


class PulseLoop:
    """Run local timers and WinEvent hooks without a visible Python window."""

    def __init__(self) -> None:
        self.running = False
        self.ids = count()
        self.timers = {}

    def after(self, milliseconds, callback):
        ticket = next(self.ids)
        self.timers[ticket] = monotonic() + milliseconds / 1000, callback
        return ticket

    def after_cancel(self, ticket) -> None:
        self.timers.pop(ticket, None)

    def mainloop(self) -> None:
        self.running = True
        event = w.MSG()
        while self.running:
            while _peek(ctypes.byref(event), None, 0, 0, 1):
                _dispatch_message(ctypes.byref(event))
            now = monotonic()
            for ticket, (at, callback) in sorted(self.timers.items(), key=lambda pair: pair[1][0]):
                if self.running and at <= now and self.timers.pop(ticket, None):
                    callback()
            sleep(0.01)

    def quit(self) -> None:
        self.running = False


def notify_start_failure(text: str, *, error=True) -> None:
    _message_box(None, text, "MI Pulse", 0x10 if error else 0x40)


@dataclass(frozen=True)
class WindowIdentity:
    hwnd: int
    pid: int
    thread: int
    session: int
    started: int


def window_identity(hwnd: int | None) -> WindowIdentity | None:
    if not hwnd:
        return None
    pid, session = w.DWORD(), w.DWORD()
    thread = _window_thread(hwnd, ctypes.byref(pid))
    if not thread or not _process_session(pid, ctypes.byref(session)):
        return None
    process = _open_process(0x1000, False, pid)
    if not process:
        return None
    try:
        started, exited, system, user_time = (w.FILETIME() for _ in range(4))
        if not _process_times(process, *map(ctypes.byref, (started, exited, system, user_time))):
            return None
        return WindowIdentity(hwnd, pid.value, thread, session.value,
                              (started.dwHighDateTime << 32) | started.dwLowDateTime)
    finally:
        _close_handle(process)


def in_overlay(hwnd: int | None, overlay: int, browser_pid: int | None) -> bool:
    if not hwnd:
        return False
    if hwnd == overlay or ancestor(hwnd, 3) == overlay:  # GA_ROOTOWNER
        return True
    if browser_pid:
        owner = w.DWORD()
        _window_thread(hwnd, ctypes.byref(owner))
        return owner.value == browser_pid
    return False


class FocusReturn:
    def __init__(self, captured_hwnd: int | None = None) -> None:
        self.target = window_identity(captured_hwnd if captured_hwnd is not None else foreground())
        self.invalid = False
        self.attempted = False
        self.pulse_window = None
        self.browser_pid = None
        self.owned_foreground = False
        self.lost_foreground = False
        self.callback = WinEventProc(self._observe)
        self.foreground_hook = None
        self.hook = None
        if self.target:
            self.hook = _hook(_OBJECT_DESTROY, _OBJECT_DESTROY, None, self.callback,
                              self.target.pid, self.target.thread, 0)
            self.invalid = not self.hook or (captured_hwnd is None and window_identity(foreground()) != self.target)

    def monitor(self, pulse_window: int, browser_pid: int | None = None) -> None:
        self.pulse_window = pulse_window
        self.browser_pid = browser_pid
        self.owned_foreground = in_overlay(foreground(), pulse_window, browser_pid)
        self.foreground_hook = _hook(_SYSTEM_FOREGROUND, _SYSTEM_FOREGROUND, None, self.callback, 0, 0, 0)
        if not self.foreground_hook:
            self.invalid = True

    def _observe(self, _hook_handle, event, hwnd, obj, child, _thread, _time) -> None:
        if event == _OBJECT_DESTROY and self.target and hwnd == self.target.hwnd and obj == 0 and child == 0:
            self.invalid = True
        if event == _SYSTEM_FOREGROUND and self.pulse_window:
            if in_overlay(hwnd, self.pulse_window, self.browser_pid):
                self.owned_foreground = True
            elif self.owned_foreground:
                self.lost_foreground = True

    def restoration_window(self, pulse_window: int) -> int | None:
        if self.attempted or not pulse_window or foreground() != pulse_window:
            return None
        # Deliver queued native event callbacks before trusting the saved handle.
        message = w.MSG()
        _peek(ctypes.byref(message), None, 0, 0, 0)
        if self.lost_foreground:
            return None
        self.attempted = True
        target = self.target
        if not target or self.invalid or window_identity(target.hwnd) != target:
            return 0
        hwnd = target.hwnd
        popup = _popup(hwnd)
        if not _enabled(hwnd) or not _visible(hwnd) or _minimized(hwnd) or (popup != hwnd and _visible(popup)):
            return 0
        if foreground() != pulse_window:
            return None
        return hwnd

    def restore(self, pulse_window: int) -> bool | None:
        hwnd = self.restoration_window(pulse_window)
        return None if hwnd is None else bool(hwnd and _activate(hwnd))

    def close(self) -> None:
        if self.hook:
            _unhook(self.hook)
            self.hook = None
        if self.foreground_hook:
            _unhook(self.foreground_hook)
            self.foreground_hook = None


class ForegroundWatch:
    """Observe the previous foreground even when the WebView child handles mouse activation."""

    def __init__(self, hwnd: int, browser_pid: int, capture, release) -> None:
        self.hwnd = hwnd
        self.browser_pid = browser_pid
        self.previous = self._identity(foreground())
        self.capture = capture
        self.release = release
        self.callback = WinEventProc(self._observe)
        self.hook = _hook(_SYSTEM_FOREGROUND, _SYSTEM_FOREGROUND, None, self.callback, 0, 0, 0)

    def _identity(self, hwnd) -> WindowIdentity | None:
        return window_identity(self.hwnd if in_overlay(hwnd, self.hwnd, self.browser_pid) else hwnd)

    def _observe(self, _handle, _event, hwnd, _object, _child, _thread, _time) -> None:
        previous = self.previous
        self.previous = self._identity(hwnd)
        if self.previous and self.previous.hwnd == self.hwnd:
            if previous and previous.hwnd != self.hwnd and window_identity(previous.hwnd) == previous:
                self.capture(previous.hwnd)
        elif previous and previous.hwnd == self.hwnd:
            self.release()

    def close(self) -> None:
        if self.hook:
            _unhook(self.hook)
            self.hook = None


class CapsuleEvents:
    """Capture the pre-activation foreground window and dispatch an opt-in shortcut."""

    def __init__(self, hwnd: int, on_capture, on_hotkey, on_deactivate=None) -> None:
        self.hwnd = hwnd
        self.on_capture = on_capture
        self.on_hotkey = on_hotkey
        self.on_deactivate = on_deactivate
        self.registered = False
        self.key = None
        self.callback = _WndProc(self._dispatch)
        self.previous = _set_proc(hwnd, -4, ctypes.cast(self.callback, ctypes.c_void_p))
        if not self.previous:
            raise ctypes.WinError(ctypes.get_last_error())

    def _dispatch(self, hwnd, message, wparam, lparam):
        if message == 0x0021 and foreground() != hwnd:  # WM_MOUSEACTIVATE
            self.on_capture(FocusReturn())
        if message == 0x0006 and not (wparam & 0xFFFF) and self.on_deactivate:  # WM_ACTIVATE / WA_INACTIVE
            self.on_deactivate()
        if message == 0x0312 and wparam == 1 and self.registered:  # WM_HOTKEY
            self.on_hotkey(FocusReturn() if foreground() != hwnd else None)
            return 0
        return _call_proc(self.previous, hwnd, message, wparam, lparam)

    def configure_key(self, key: tuple[int, int] | None) -> bool:
        if self.registered and key != self.key:
            _unregister_key(self.hwnd, 1)
            self.registered = False
        if key and not self.registered:
            modifier, virtual_key = key
            self.registered = bool(_register_key(self.hwnd, 1, modifier | 0x4000, virtual_key))  # MOD_NOREPEAT
        self.key = key
        return self.registered

    def close(self) -> None:
        self.configure_key(None)
        if self.previous:
            _set_proc(self.hwnd, -4, self.previous)
            self.previous = None


def style_capsule(hwnd: int) -> None:
    dwm = ctypes.WinDLL("dwmapi")
    apply = _bind(dwm, "DwmSetWindowAttribute", w.LONG, w.HWND, w.DWORD, ctypes.c_void_p, w.DWORD)
    # Windows 11: rounded frame, blue-gray border, dark caption, pale caption text.
    for attribute, value in ((33, 2), (34, 0x856951), (35, 0x4C3422), (36, 0xFFF8F6)):
        data = w.DWORD(value)
        apply(hwnd, attribute, ctypes.byref(data), ctypes.sizeof(data))


def prevent_activation(hwnd: int) -> bool:
    # WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, applied before the toast becomes visible.
    style = _get_style(hwnd, -20) | 0x08000080
    _set_style(hwnd, -20, style)
    return (_get_style(hwnd, -20) & 0x08000080) == 0x08000080
