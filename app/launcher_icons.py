"""Extract local Windows icons and keep the last successful image on disk."""
from __future__ import annotations

import hashlib
import struct
import sys
import tempfile
import time
import zlib
from pathlib import Path

ICON_DIR = Path(__file__).resolve().parent.parent / "data" / "launcher-icons"
RETRY_AFTER = 600.0
_MAGIC = ((b"\x89PNG\r\n\x1a\n", "image/png"), (b"\x00\x00\x01\x00", "image/x-icon"),
          (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"), (b"\xff\xd8\xff", "image/jpeg"))
_failed: dict[Path, float] = {}


def sniff(data: bytes) -> str | None:
    """Image type by its first bytes only (never SVG, which can carry script)."""
    return next((kind for magic, kind in _MAGIC if data.startswith(magic)), None)


def _png(width: int, height: int, rgba: bytes) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    rows = b"".join(b"\x00" + rgba[y * width * 4:(y + 1) * width * 4] for y in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b""))


def exe_icon_png(path: Path) -> bytes | None:
    """The first icon of a local executable as PNG (Windows only; no network, nothing is executed)."""
    if sys.platform != "win32":
        return None
    try:
        return _extract(str(path))
    except Exception:  # noqa: BLE001 - an icon is decoration: any failure means "use the initial"
        return None


def type_icon_png(extension: str) -> bytes | None:
    """The icon Windows shows for an extension (its associated program), from the extension alone: no file is read."""
    if sys.platform != "win32":
        return None
    try:
        return _extract(extension, by_type=True)
    except Exception:  # noqa: BLE001 - decoration only
        return None


def resource_icon_png(path: Path, index: int) -> bytes | None:
    if sys.platform != "win32":
        return None
    try:
        return _extract(str(path), index=index)
    except OSError:
        return None


def _jumbo(name: str, by_type: bool) -> int | None:
    """A 256 px icon handle (SHIL_JUMBO) for a file or, with by_type, for an extension name alone; None on any failure."""
    import ctypes
    from ctypes import wintypes

    try:
        shell32 = ctypes.WinDLL("shell32")

        class SHFILEINFO(ctypes.Structure):
            _fields_ = [("hIcon", ctypes.c_void_p), ("iIcon", ctypes.c_int), ("dwAttributes", wintypes.DWORD),
                        ("szDisplayName", ctypes.c_wchar * 260), ("szTypeName", ctypes.c_wchar * 80)]

        class GUID(ctypes.Structure):
            _fields_ = [("a", ctypes.c_uint32), ("b", ctypes.c_uint16), ("c", ctypes.c_uint16), ("d", ctypes.c_ubyte * 8)]

        shell32.SHGetFileInfoW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(SHFILEINFO),
                                           wintypes.UINT, wintypes.UINT]
        shell32.SHGetFileInfoW.restype = ctypes.c_void_p
        found = SHFILEINFO()
        flags = 0x4000 | (0x10 if by_type else 0)  # SHGFI_SYSICONINDEX (| USEFILEATTRIBUTES: by name only)
        if not shell32.SHGetFileInfoW(name, 0x80, ctypes.byref(found), ctypes.sizeof(found), flags):
            return None
        iid = GUID(0x46EB5926, 0x582E, 0x4017, (ctypes.c_ubyte * 8)(0x9F, 0xDF, 0xE8, 0x99, 0x8D, 0xAA, 0x09, 0x50))
        image_list = ctypes.c_void_p()
        shell32.SHGetImageList.argtypes = [ctypes.c_int, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
        if shell32.SHGetImageList(4, ctypes.byref(iid), ctypes.byref(image_list)) != 0 or not image_list.value:
            return None
        table = ctypes.cast(ctypes.cast(image_list, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        get_icon = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_int, ctypes.c_uint,
                                      ctypes.POINTER(ctypes.c_void_p))(table[10])  # IImageList::GetIcon
        release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(table[2])
        handle = ctypes.c_void_p()
        try:
            if get_icon(image_list, found.iIcon, 1, ctypes.byref(handle)) != 0:  # ILD_TRANSPARENT
                return None
        finally:
            release(image_list)
        return handle.value or None
    except Exception:  # noqa: BLE001 - decoration only
        return None


def _extract(path: str, by_type: bool = False, index: int | None = None) -> bytes | None:
    import ctypes
    from ctypes import wintypes

    user32, gdi32, shell32 = ctypes.WinDLL("user32"), ctypes.WinDLL("gdi32"), ctypes.WinDLL("shell32")

    class ICONINFO(ctypes.Structure):
        _fields_ = [("fIcon", wintypes.BOOL), ("xHotspot", wintypes.DWORD), ("yHotspot", wintypes.DWORD),
                    ("hbmMask", ctypes.c_void_p), ("hbmColor", ctypes.c_void_p)]

    shell32.ExtractIconExW.argtypes = [wintypes.LPCWSTR, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p),
                                       ctypes.POINTER(ctypes.c_void_p), wintypes.UINT]
    user32.GetIconInfo.argtypes = [ctypes.c_void_p, ctypes.POINTER(ICONINFO)]
    user32.DestroyIcon.argtypes = [ctypes.c_void_p]
    gdi32.DeleteObject.argtypes = [ctypes.c_void_p]

    large = ctypes.c_void_p()
    jumbo = _jumbo(path, by_type) if index is None else None  # 256 px from the system image list; the 32 px icon below is the fallback
    if jumbo:
        large = ctypes.c_void_p(jumbo)
    elif by_type:
        class SHFILEINFO(ctypes.Structure):
            _fields_ = [("hIcon", ctypes.c_void_p), ("iIcon", ctypes.c_int), ("dwAttributes", wintypes.DWORD),
                        ("szDisplayName", ctypes.c_wchar * 260), ("szTypeName", ctypes.c_wchar * 80)]

        shell32.SHGetFileInfoW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(SHFILEINFO),
                                           wintypes.UINT, wintypes.UINT]
        shell32.SHGetFileInfoW.restype = ctypes.c_void_p
        found = SHFILEINFO()
        # SHGFI_ICON | SHGFI_USEFILEATTRIBUTES: look up by name only, never touch a file.
        if not shell32.SHGetFileInfoW(path, 0x80, ctypes.byref(found), ctypes.sizeof(found), 0x100 | 0x10)                 or not found.hIcon:
            return None
        large = ctypes.c_void_p(found.hIcon)
    elif shell32.ExtractIconExW(path, index or 0, ctypes.byref(large), None, 1) < 1 or not large.value:
        return None
    info = ICONINFO()
    try:
        if not user32.GetIconInfo(large, ctypes.byref(info)) or not info.hbmColor:
            return None
        return _bitmap_png(info.hbmColor, info.hbmMask)
    finally:
        if info.hbmColor:
            gdi32.DeleteObject(info.hbmColor)
        if info.hbmMask:
            gdi32.DeleteObject(info.hbmMask)
        user32.DestroyIcon(large)


def _bitmap_png(color_handle, mask_handle=None) -> bytes | None:
    import ctypes
    from ctypes import wintypes

    user32, gdi32 = ctypes.WinDLL("user32"), ctypes.WinDLL("gdi32")

    class BITMAP(ctypes.Structure):
        _fields_ = [("bmType", ctypes.c_long), ("bmWidth", ctypes.c_long), ("bmHeight", ctypes.c_long),
                    ("bmWidthBytes", ctypes.c_long), ("bmPlanes", wintypes.WORD), ("bmBitsPixel", wintypes.WORD),
                    ("bmBits", ctypes.c_void_p)]

    class BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [("biSize", wintypes.DWORD), ("biWidth", ctypes.c_long), ("biHeight", ctypes.c_long),
                    ("biPlanes", wintypes.WORD), ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD),
                    ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", ctypes.c_long),
                    ("biYPelsPerMeter", ctypes.c_long), ("biClrUsed", wintypes.DWORD),
                    ("biClrImportant", wintypes.DWORD)]

    user32.GetDC.restype = ctypes.c_void_p
    user32.GetDC.argtypes = [ctypes.c_void_p]
    user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    gdi32.GetObjectW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
    gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
    gdi32.GetDIBits.argtypes = [ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT, wintypes.UINT, ctypes.c_void_p,
                                ctypes.c_void_p, wintypes.UINT]

    dc = user32.GetDC(None)
    try:
        bmp = BITMAP()
        gdi32.GetObjectW(color_handle, ctypes.sizeof(bmp), ctypes.byref(bmp))
        width, height = bmp.bmWidth, bmp.bmHeight
        if not (0 < width <= 256 and 0 < height <= 256):
            return None

        def pixels(handle) -> bytes:
            head = BITMAPINFOHEADER(ctypes.sizeof(BITMAPINFOHEADER), width, -height, 1, 32, 0)
            buf = ctypes.create_string_buffer(width * height * 4)
            if not gdi32.GetDIBits(dc, handle, 0, height, buf, ctypes.byref(head), 0):
                raise OSError("GetDIBits")
            return buf.raw

        color = bytearray(pixels(color_handle))
        if not any(color[3::4]) and mask_handle:  # old icons keep their shape in the mask instead of alpha
            mask = pixels(mask_handle)
            for i in range(width * height):
                color[i * 4 + 3] = 0 if mask[i * 4] else 255
        if not any(color[3::4]):
            return None
        for i in range(0, len(color), 4):  # BGRA -> RGBA
            color[i], color[i + 2] = color[i + 2], color[i]
        return _png(width, height, bytes(color))
    finally:
        user32.ReleaseDC(None, dc)


def cached_shell_image(path: Path) -> bytes | None:
    """Get the per-item Explorer icon from its existing cache without invoking an icon extractor."""
    import ctypes
    import uuid
    from ctypes import wintypes

    if sys.platform != "win32":
        return None
    ole32, shell32, gdi32 = ctypes.WinDLL("ole32"), ctypes.WinDLL("shell32"), ctypes.WinDLL("gdi32")
    init = ole32.CoInitializeEx(None, 2)
    if init < 0 and init != -2147417850:  # RPC_E_CHANGED_MODE: the caller already initialized COM
        return None
    item = ctypes.c_void_p()
    bitmap = ctypes.c_void_p()
    iid = (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID("bcc18b79-ba16-442f-80c4-8a59c30c463b").bytes_le)
    shell32.SHCreateItemFromParsingName.argtypes = [wintypes.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p,
                                                     ctypes.POINTER(ctypes.c_void_p)]
    try:
        if shell32.SHCreateItemFromParsingName(str(path), None, iid, ctypes.byref(item)) != 0:
            return None
        table = ctypes.cast(item, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
        release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(table[2])
        try:
            get = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, wintypes.SIZE, wintypes.UINT,
                                     ctypes.POINTER(ctypes.c_void_p))(table[3])
            if get(item, wintypes.SIZE(64, 64), 0x14, ctypes.byref(bitmap)) != 0:  # ICONONLY | INCACHEONLY
                return None
            return _bitmap_png(bitmap)
        finally:
            if bitmap.value:
                gdi32.DeleteObject(bitmap)
            release(item)
    finally:
        if init >= 0:
            ole32.CoUninitialize()


def cached(cache_dir: Path, key: str, produce, *, refresh=False, source: Path | None = None) -> tuple[bytes, str] | None:
    """Refresh replaces only a successfully extracted icon, leaving the last good image intact on failure."""
    name = hashlib.sha256(key.encode("utf-8")).hexdigest()[:40]
    file = cache_dir / f"{name}.img"
    previous = None
    if not refresh:
        try:
            data = file.read_bytes()
            kind = sniff(data)
            if kind:
                previous = data, kind
                if not source or source.stat().st_mtime_ns <= file.stat().st_mtime_ns:
                    return previous
        except OSError:
            if previous:
                return previous
        if time.monotonic() - _failed.get(file, -RETRY_AFTER) < RETRY_AFTER:
            return previous
    try:
        data = produce()
    except OSError:
        data = None
    kind = sniff(data) if data else None
    if not kind:
        _failed[file] = time.monotonic()
        return previous
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        handle = tempfile.NamedTemporaryFile(dir=cache_dir, delete=False)
        tmp = Path(handle.name)
        try:
            with handle:
                handle.write(data)
            tmp.replace(file)
        finally:
            tmp.unlink(missing_ok=True)
    except OSError:
        if refresh:
            return None
    _failed.pop(file, None)
    return data, kind
