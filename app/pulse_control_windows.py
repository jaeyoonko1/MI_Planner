"""Windows identity and kernel leases used by the local Pulse rendezvous."""
from __future__ import annotations

import ctypes
import os
from contextlib import contextmanager
from ctypes import wintypes as w
from time import monotonic, sleep


def _bind(dll, name, result, *args):
    function = getattr(dll, name)
    function.restype, function.argtypes = result, args
    return function


kernel = ctypes.WinDLL("kernel32", use_last_error=True)
security = ctypes.WinDLL("advapi32", use_last_error=True)
close_handle = _bind(kernel, "CloseHandle", w.BOOL, w.HANDLE)
_current_process = _bind(kernel, "GetCurrentProcess", w.HANDLE)
_session = _bind(kernel, "ProcessIdToSessionId", w.BOOL, w.DWORD, ctypes.POINTER(w.DWORD))
_open_token = _bind(security, "OpenProcessToken", w.BOOL, w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE))
_token_info = _bind(security, "GetTokenInformation", w.BOOL, w.HANDLE, ctypes.c_int,
                    ctypes.c_void_p, w.DWORD, ctypes.POINTER(w.DWORD))
_sid_string = _bind(security, "ConvertSidToStringSidW", w.BOOL, ctypes.c_void_p, ctypes.POINTER(w.LPWSTR))
_free = _bind(kernel, "LocalFree", w.HLOCAL, w.HLOCAL)
_create_event = _bind(kernel, "CreateEventW", w.HANDLE, ctypes.c_void_p, w.BOOL, w.BOOL, w.LPCWSTR)
_open_event = _bind(kernel, "OpenEventW", w.HANDLE, w.DWORD, w.BOOL, w.LPCWSTR)
_create_mutex = _bind(kernel, "CreateMutexW", w.HANDLE, ctypes.c_void_p, w.BOOL, w.LPCWSTR)
_wait = _bind(kernel, "WaitForSingleObject", w.DWORD, w.HANDLE, w.DWORD)
_release_mutex = _bind(kernel, "ReleaseMutex", w.BOOL, w.HANDLE)
_create_job = _bind(kernel, "CreateJobObjectW", w.HANDLE, ctypes.c_void_p, w.LPCWSTR)
_set_job = _bind(kernel, "SetInformationJobObject", w.BOOL, w.HANDLE, ctypes.c_int,
                 ctypes.c_void_p, w.DWORD)
_query_job = _bind(kernel, "QueryInformationJobObject", w.BOOL, w.HANDLE, ctypes.c_int,
                   ctypes.c_void_p, w.DWORD, ctypes.c_void_p)
_assign_job = _bind(kernel, "AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
_terminate_job = _bind(kernel, "TerminateJobObject", w.BOOL, w.HANDLE, w.UINT)
_open_process = _bind(kernel, "OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)


class BasicJobLimits(ctypes.Structure):
    _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64), ("flags", w.DWORD),
                ("min_working_set", ctypes.c_size_t), ("max_working_set", ctypes.c_size_t),
                ("active_limit", w.DWORD), ("affinity", ctypes.c_size_t),
                ("priority", w.DWORD), ("scheduling", w.DWORD)]


class ExtendedJobLimits(ctypes.Structure):
    _fields_ = [("basic", BasicJobLimits), ("io_counters", ctypes.c_uint64 * 6),
                ("memory", ctypes.c_size_t * 4)]


class JobAccounting(ctypes.Structure):
    _fields_ = [("times", ctypes.c_int64 * 4), ("faults", w.DWORD), ("total", w.DWORD),
                ("active", w.DWORD), ("terminated", w.DWORD)]


def _check(result):
    if not result:
        raise ctypes.WinError(ctypes.get_last_error())
    return result


class RendererJob:
    """Contain the host and every descendant before WebView2 can launch."""

    def __init__(self):
        self.handle = _check(_create_job(None, None))
        limits = ExtendedJobLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        try:
            _check(_set_job(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)))
        except OSError:
            self.close()
            raise

    def assign(self, pid):
        process = _check(_open_process(0x0101, False, pid))  # SET_QUOTA | TERMINATE
        try:
            _check(_assign_job(self.handle, process))
        finally:
            close_handle(process)

    def wait_empty(self, seconds):
        deadline = monotonic() + seconds
        accounting = JobAccounting()
        while True:
            _check(_query_job(self.handle, 1, ctypes.byref(accounting), ctypes.sizeof(accounting), None))
            if accounting.active == 0:
                return True
            if monotonic() >= deadline:
                return False
            sleep(0.025)

    def terminate(self):
        _check(_terminate_job(self.handle, 1))

    def close(self):
        close_handle(self.handle)


@contextmanager
def file_access(name: str):
    handle = _create_mutex(None, False, name)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        result = _wait(handle, 400)
        if result == 0x102:  # WAIT_TIMEOUT
            raise TimeoutError("Pulse control file is busy")
        if result not in (0, 0x80):  # WAIT_OBJECT_0 or WAIT_ABANDONED
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            yield
        finally:
            _release_mutex(handle)
    finally:
        close_handle(handle)


def identity() -> tuple[str, int]:
    session, token = w.DWORD(), w.HANDLE()
    if not _session(os.getpid(), ctypes.byref(session)) or not _open_token(_current_process(), 8, ctypes.byref(token)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        size = w.DWORD()
        _token_info(token, 1, None, 0, ctypes.byref(size))  # TokenUser
        data = ctypes.create_string_buffer(size.value)
        if not _token_info(token, 1, data, size, ctypes.byref(size)):
            raise ctypes.WinError(ctypes.get_last_error())
        sid = w.LPWSTR()
        if not _sid_string(ctypes.cast(data, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.byref(sid)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            return sid.value, session.value
        finally:
            _free(ctypes.cast(sid, w.HLOCAL))
    finally:
        close_handle(token)


def hold(name: str) -> int:
    handle = _create_event(None, True, False, name)
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    if error == 183:  # ERROR_ALREADY_EXISTS
        close_handle(handle)
        raise FileExistsError("Pulse lease is already held")
    return handle


def alive(name: str) -> bool:
    handle = _open_event(0x00100000, False, name)  # SYNCHRONIZE, never signal a foreign object
    if handle:
        close_handle(handle)
        return True
    error = ctypes.get_last_error()
    if error != 2:
        raise ctypes.WinError(error)
    return False
