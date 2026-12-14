"""Change tokens for an already-open search body. None requests content validation."""

import os
import stat

if os.name == "nt":
    import ctypes
    import msvcrt
    from ctypes import wintypes

    class _FileBasicInfo(ctypes.Structure):
        _fields_ = [
            ("creation", ctypes.c_int64), ("access", ctypes.c_int64),
            ("write", ctypes.c_int64), ("change", ctypes.c_int64),
            ("attributes", wintypes.DWORD),
        ]

    _kernel = ctypes.WinDLL("kernel32")
    _basic_info = _kernel.GetFileInformationByHandleEx
    _basic_info.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
    _basic_info.restype = wintypes.BOOL
    _final_path = _kernel.GetFinalPathNameByHandleW
    _final_path.argtypes = (wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD)
    _final_path.restype = wintypes.DWORD
    _volume_info = _kernel.GetVolumeInformationByHandleW
    _volume_info.argtypes = (wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.LPDWORD,
                             wintypes.LPDWORD, wintypes.LPDWORD, wintypes.LPWSTR, wintypes.DWORD)
    _volume_info.restype = wintypes.BOOL

    def _local_change_time(fd: int) -> int | None:
        handle = msvcrt.get_osfhandle(fd)  # Borrowed; the Python stream owns the handle.
        # VOLUME_NAME_GUID identifies a local volume even through a junction.
        name = ctypes.create_unicode_buffer(1024)
        length = _final_path(handle, name, len(name), 1)
        if not 0 < length < len(name) or not name.value.startswith("\\\\?\\Volume{"):
            return None
        fs = ctypes.create_unicode_buffer(32)
        if not _volume_info(handle, None, 0, None, None, None, fs, len(fs)) or fs.value != "NTFS":
            return None
        info = _FileBasicInfo()
        if not _basic_info(handle, 0, ctypes.byref(info), ctypes.sizeof(info)):  # FileBasicInfo
            return None
        return info.change or None


def change_token(fd: int) -> tuple[int, ...] | None:
    try:
        info = os.fstat(fd)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode) or not info.st_ino:
        return None
    if os.name == "nt":
        change = _local_change_time(fd)
    elif os.name == "posix" and info.st_ctime_ns % 1_000_000_000:
        change = info.st_ctime_ns
    else:
        change = None
    if not change:
        return None
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, change
