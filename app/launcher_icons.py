"""Icons for registered shortcuts (V-042): a program's own icon read locally, a link's favicon from its approved origin.

Nothing here takes a path or address from the browser: callers pass an executable the catalog already
validated, or an origin taken from a registered link. Results are cached as files in a git-excluded folder;
any failure returns None and the screen shows an initial instead.
"""
from __future__ import annotations

import hashlib
import struct
import sys
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from urllib.parse import urlsplit

ICON_DIR = Path(__file__).resolve().parent.parent / "data" / "launcher-icons"
MAX_FAVICON = 65536
FAVICON_TIMEOUT = 3.0
RETRY_AFTER = 600.0
_MAGIC = ((b"\x89PNG\r\n\x1a\n", "image/png"), (b"\x00\x00\x01\x00", "image/x-icon"),
          (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"), (b"\xff\xd8\xff", "image/jpeg"))
_failed: dict[str, float] = {}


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


def _extract(path: str) -> bytes | None:
    import ctypes
    from ctypes import wintypes

    user32, gdi32, shell32 = ctypes.windll.user32, ctypes.windll.gdi32, ctypes.windll.shell32

    class ICONINFO(ctypes.Structure):
        _fields_ = [("fIcon", wintypes.BOOL), ("xHotspot", wintypes.DWORD), ("yHotspot", wintypes.DWORD),
                    ("hbmMask", ctypes.c_void_p), ("hbmColor", ctypes.c_void_p)]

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

    shell32.ExtractIconExW.argtypes = [wintypes.LPCWSTR, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p),
                                       ctypes.POINTER(ctypes.c_void_p), wintypes.UINT]
    user32.GetIconInfo.argtypes = [ctypes.c_void_p, ctypes.POINTER(ICONINFO)]
    user32.DestroyIcon.argtypes = [ctypes.c_void_p]
    user32.GetDC.restype = ctypes.c_void_p
    user32.GetDC.argtypes = [ctypes.c_void_p]
    user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    gdi32.GetObjectW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
    gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
    gdi32.GetDIBits.argtypes = [ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT, wintypes.UINT, ctypes.c_void_p,
                                ctypes.c_void_p, wintypes.UINT]

    large = ctypes.c_void_p()
    if shell32.ExtractIconExW(path, 0, ctypes.byref(large), None, 1) < 1 or not large.value:
        return None
    info = ICONINFO()
    dc = user32.GetDC(None)
    try:
        if not user32.GetIconInfo(large, ctypes.byref(info)) or not info.hbmColor:
            return None
        bmp = BITMAP()
        gdi32.GetObjectW(info.hbmColor, ctypes.sizeof(bmp), ctypes.byref(bmp))
        width, height = bmp.bmWidth, bmp.bmHeight
        if not (0 < width <= 256 and 0 < height <= 256):
            return None

        def pixels(handle) -> bytes:
            head = BITMAPINFOHEADER(ctypes.sizeof(BITMAPINFOHEADER), width, -height, 1, 32, 0)
            buf = ctypes.create_string_buffer(width * height * 4)
            if not gdi32.GetDIBits(dc, handle, 0, height, buf, ctypes.byref(head), 0):
                raise OSError("GetDIBits")
            return buf.raw

        color = bytearray(pixels(info.hbmColor))
        if not any(color[3::4]) and info.hbmMask:  # old icons keep their shape in the mask instead of alpha
            mask = pixels(info.hbmMask)
            for i in range(width * height):
                color[i * 4 + 3] = 0 if mask[i * 4] else 255
        for i in range(0, len(color), 4):  # BGRA -> RGBA
            color[i], color[i + 2] = color[i + 2], color[i]
        return _png(width, height, bytes(color))
    finally:
        user32.ReleaseDC(None, dc)
        if info.hbmColor:
            gdi32.DeleteObject(info.hbmColor)
        if info.hbmMask:
            gdi32.DeleteObject(info.hbmMask)
        user32.DestroyIcon(large)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # an approved origin must not hand us to another host
        return None


def fetch_favicon(url: str) -> bytes | None:
    """`<origin>/favicon.ico` of a registered link, small images only, no redirects, no proxy."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    target = f"{parts.scheme}://{parts.netloc}/favicon.ico"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)
    try:
        with opener.open(urllib.request.Request(target, headers={"Accept": "image/*"}), timeout=FAVICON_TIMEOUT) as res:
            data = res.read(MAX_FAVICON + 1)
    except (OSError, ValueError, urllib.error.URLError):
        return None
    return data if 0 < len(data) <= MAX_FAVICON and sniff(data) else None


def _stamp(path: Path) -> str:
    try:
        stat = path.stat()
        return f"{stat.st_mtime_ns}:{stat.st_size}"
    except OSError:
        return "?"


def cached(cache_dir: Path, key: str, produce) -> tuple[bytes, str] | None:
    """Disk cache by key; a failed attempt is not retried for RETRY_AFTER seconds."""
    name = hashlib.sha256(key.encode("utf-8")).hexdigest()[:40]
    file = cache_dir / f"{name}.img"
    try:
        data = file.read_bytes()
        kind = sniff(data)
        if kind:
            return data, kind
    except OSError:
        pass
    if time.monotonic() - _failed.get(key, -RETRY_AFTER) < RETRY_AFTER:
        return None
    data = produce()
    kind = sniff(data) if data else None
    if not kind:
        _failed[key] = time.monotonic()
        return None
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = file.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(file)
    except OSError:
        pass  # a read-only cache folder still serves this response
    return data, kind


def program_icon(cache_dir: Path, exe: Path, produce=exe_icon_png) -> tuple[bytes, str] | None:
    return cached(cache_dir, f"app|{exe}|{_stamp(exe)}", lambda: produce(exe))


def link_icon(cache_dir: Path, url: str, produce=fetch_favicon) -> tuple[bytes, str] | None:
    parts = urlsplit(url)
    return cached(cache_dir, f"link|{parts.scheme}://{parts.netloc}", lambda: produce(url))
