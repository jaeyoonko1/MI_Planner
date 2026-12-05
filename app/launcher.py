"""Local launcher catalog, Windows executable checks, and short-lived tickets."""
from __future__ import annotations

import ctypes
import hashlib
import ipaddress
import os
import re
import secrets
import stat
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from threading import Lock
from typing import BinaryIO
from urllib.parse import parse_qsl, urlsplit, urlunsplit

from app.config import ConfigError, load_config

ID = re.compile(r"[a-z][a-z0-9_-]{0,47}", re.ASCII)
AUTHORITY = re.compile(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?", re.ASCII)
UNSAFE_URL = re.compile(r"[\s\\\x00-\x1f\x7f]|%(?:0[0-9a-f]|1[0-9a-f]|7f)", re.IGNORECASE)
SECRET_QUERY = re.compile(r"(?:token|password|secret|credential|auth|session|signature|api[_-]?key)", re.IGNORECASE)
EXECUTION_HOSTS = {
    "bash", "cmd", "cscript", "explorer", "hh", "installutil", "java", "javaw", "msbuild", "mshta",
    "msiexec", "node", "powershell", "pwsh", "python", "pythonw", "reg", "regasm", "regsvcs",
    "regsvr32", "rundll32", "wscript", "wsl", "wt",
}
BLOCKED_EXTENSIONS = frozenset({
    ".exe", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".msi",
    ".msp", ".scr", ".pif", ".cpl", ".hta", ".lnk", ".url", ".reg", ".jar", ".dll", ".sys", ".inf",
})
EXTENSION = re.compile(r"\.[a-z0-9][a-z0-9_+-]{0,15}", re.ASCII)
MAX_ENTRIES = 500
PORTABLE_ID = re.compile(r"[0-9a-f]{64}:[0-9a-f]{64}", re.ASCII)
TICKET_LIFETIME = 15.0
RELAUNCH_DELAY = 2.0


@dataclass(frozen=True)
class Entry:
    id: str
    label: str
    kind: str
    aliases: tuple[str, ...]
    target: str
    shortcut_icon: dict | None = None
    manual_icon: dict | None = None
    portable_id: str | None = None

    def public(self, *, ready: bool = True) -> dict:
        result = {"id": self.id, "label": self.label, "kind": self.kind,
                  "aliases": self.aliases, "ready": ready}
        if self.manual_icon:
            result["manual_icon"] = True
        if self.kind == "link":
            result["url"] = self.target
        return result


@dataclass(frozen=True)
class Catalog:
    entries: dict[str, Entry]
    apps_enabled: bool = False
    invalid: int = 0
    files_enabled: bool = False
    file_extensions: frozenset = frozenset()
    reuse_link_tabs: bool = False
    focus_file_windows: bool = False


def _label(value: object, limit: int) -> bool:
    return (isinstance(value, str) and 0 < len(value) <= limit and value == value.strip()
            and value.isprintable())


def _origin(value: str, allow_http: bool) -> tuple[str, str, int] | None:
    if UNSAFE_URL.search(value):
        return None
    try:
        parts = urlsplit(value)
        if parts.scheme not in (("https", "http") if allow_http else ("https",)):
            return None
        if not AUTHORITY.fullmatch(parts.netloc.lower()) or not parts.hostname:
            return None
        host = parts.hostname
        if any(not sub or sub.startswith("-") or sub.endswith("-") for sub in host.split(".")):
            return None
        # Chromium interprets hosts ending in a number as IPv4, including legacy alternate spellings.
        if (re.fullmatch(r"(?:[0-9]+|0x[0-9a-f]*)", host.split(".")[-1])
                and str(ipaddress.IPv4Address(host)) != host):
            return None
        port = parts.port if parts.port is not None else (443 if parts.scheme == "https" else 80)
        if not port:
            return None
        return parts.scheme, host, port
    except ValueError:
        return None


def _link(raw: object, allowed: set[tuple[str, str, int]], allow_http: bool) -> str | None:
    if not isinstance(raw, str) or not raw or len(raw) > 2048:
        return None
    origin = _origin(raw, allow_http)
    if origin not in allowed:
        return None
    assert origin is not None
    parts = urlsplit(raw)
    if any(SECRET_QUERY.search(key) for text in (parts.query, parts.fragment)
           for key, _ in parse_qsl(text, keep_blank_values=True)):
        return None
    scheme, host, port = origin
    netloc = host if (scheme, port) in {("https", 443), ("http", 80)} else f"{host}:{port}"
    return urlunsplit((scheme, netloc, parts.path or "/", parts.query, parts.fragment))


def _exe_syntax(raw: object) -> PureWindowsPath | None:
    path = _plain_syntax(raw)
    if (not path or path.suffix.lower() != ".exe" or path.stem.lower() in EXECUTION_HOSTS
            or re.fullmatch(r"pythonw?[0-9.]+", path.stem, re.IGNORECASE)):
        return None
    return path


def normalize_extension(raw: object) -> str | None:
    """".DCURL" -> ".dcurl"; None for anything that is not a plain extension or is permanently blocked."""
    if not isinstance(raw, str):
        return None
    text = raw.strip().lower()
    if text and not text.startswith("."):
        text = "." + text
    return text if EXTENSION.fullmatch(text) and text not in BLOCKED_EXTENSIONS else None


def _plain_syntax(raw: object) -> PureWindowsPath | None:
    """Drive-letter path in plain printable text. Rejects UNC, the extended-length prefix, alternate data streams,
    device-style names, trailing dots or spaces and empty components."""
    if not isinstance(raw, str) or len(raw) > 1024 or not re.match(r"^[A-Za-z]:[\\/]", raw):
        return None
    if any(not ch.isprintable() or ch in '*?"<>|%' for ch in raw):
        return None
    components = re.split(r"[\\/]", raw[3:])
    if any(not part or part[-1] in " ." or ":" in part or part.upper().split(".")[0] in RESERVED
           for part in components):
        return None
    return PureWindowsPath(raw)


def file_syntax(raw: object) -> tuple[PureWindowsPath, str] | None:
    """A local drive-letter path to a file with a non-blocked extension."""
    path = _plain_syntax(raw)
    extension = normalize_extension(path.suffix) if path else None
    return (path, extension) if path and extension and path.name != path.suffix else None


RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{n}" for n in range(1, 10)), *(f"LPT{n}" for n in range(1, 10))}
MAX_EXTENSIONS = 200


def _local_file(path: PureWindowsPath) -> Path | None:
    """Local fixed drive, no reparse point or junction on any component, canonical spelling, regular file."""
    if os.name != "nt":
        return None
    target = Path(str(path))
    try:
        if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(target.anchor)) != 3:  # DRIVE_FIXED
            return None
        for part in (*reversed(target.parents), target):
            if part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                return None
        if target.resolve(strict=True) != target or not target.is_file():
            return None
        return target
    except (OSError, RuntimeError, ValueError):
        return None


def file_target(raw: str) -> Path | None:
    """The real file behind a registered path, or None. Called again right before opening."""
    parsed = file_syntax(raw)
    return _local_file(parsed[0]) if parsed else None


def icon_resource(value: object) -> Path | None:
    if not isinstance(value, dict) or set(value) != {"path", "index"}:
        return None
    index = value["index"]
    if type(index) is not int or not -65535 <= index <= 65535:
        return None
    path = _plain_syntax(value["path"])
    if not path or path.suffix.lower() not in {".ico", ".exe", ".dll"}:
        return None
    return _local_file(path)


def lnk_source(raw: str) -> Path | None:
    """A picked .lnk, checked like any other local file before a single byte of it is read (and size-capped)."""
    path = _plain_syntax(raw)
    if not path or path.suffix.lower() != ".lnk" or path.name == path.suffix:
        return None
    target = _local_file(path)
    try:
        return target if target and target.stat().st_size <= 65536 else None
    except OSError:
        return None


def _hold_file_handle(target: Path, share: int) -> int | None:
    if os.name != "nt":
        return None
    from ctypes import wintypes
    kernel32 = ctypes.windll.kernel32
    kernel32.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                                     wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel32.CreateFileW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    # GENERIC_READ, OPEN_EXISTING, OPEN_REPARSE_POINT
    handle = kernel32.CreateFileW(str(target), 0x80000000, share, None, 3, 0x200000, None)
    return None if handle in (None, wintypes.HANDLE(-1).value) else handle


def hold_file(target: Path):
    """Allow document reads and writes while preventing deletion and renames until released."""
    handle = _hold_file_handle(target, 0x3)
    return (lambda: ctypes.windll.kernel32.CloseHandle(handle)) if handle is not None else None


def hold_executable(target: Path) -> BinaryIO | None:
    """Deny writes and deletion while validating and starting the exact executable behind this handle."""
    handle = _hold_file_handle(target, 0x1)
    if handle is None:
        return None
    import msvcrt
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        ctypes.windll.kernel32.CloseHandle(handle)
        return None
    try:
        return os.fdopen(fd, "rb")
    except OSError:
        os.close(fd)
        return None


def open_file(target: Path) -> None:
    """Hand the file to the program Windows associates with it (verb "open"); nothing else is run by us."""
    os.startfile(str(target), "open")  # noqa: S606 - extension allow-list and path checks happen before this


def read_catalog(path: Path) -> Catalog:
    try:
        return catalog_from_config(load_config(path))
    except (ConfigError, OSError, UnicodeError, RecursionError):
        return Catalog({}, invalid=1)


def catalog_from_config(config: dict) -> Catalog:
    section = config.get("launcher")
    if section is None:
        return Catalog({})
    if not isinstance(section, dict):
        return Catalog({}, invalid=1)
    if section.get("enabled") is not True:
        return Catalog({})
    raw_entries = section.get("entries", [])
    raw_origins = section.get("link_origins", [])
    if (not isinstance(raw_entries, list) or len(raw_entries) > MAX_ENTRIES
            or not isinstance(raw_origins, list) or len(raw_origins) > MAX_ENTRIES):
        return Catalog({}, invalid=1)
    allow_http = section.get("allow_http") is True
    raw_extensions = section.get("file_extensions", [])
    extensions: set[str] = set()
    invalid = 0
    if not isinstance(raw_extensions, list) or len(raw_extensions) > MAX_EXTENSIONS:
        invalid += 1
        raw_extensions = []
    for raw in raw_extensions:
        extension = normalize_extension(raw)
        if extension:
            extensions.add(extension)
        else:
            invalid += 1
    allowed = set()
    for raw in raw_origins:
        if not isinstance(raw, str) or len(raw) > 300:
            return Catalog({}, invalid=1)
        origin = _origin(raw, allow_http)
        if not origin or urlsplit(raw).path not in ("", "/") or "?" in raw or "#" in raw:
            return Catalog({}, invalid=1)
        allowed.add(origin)

    entries = {}
    duplicates = set()
    for item in raw_entries:
        if not isinstance(item, dict):
            invalid += 1
            continue
        key, label, kind = item.get("id"), item.get("label"), item.get("kind")
        aliases = item.get("aliases", [])
        if (not isinstance(key, str) or not ID.fullmatch(key) or not _label(label, 80)
                or kind not in ("link", "app", "file") or not isinstance(aliases, list) or len(aliases) > 12
                or not all(_label(alias, 48) for alias in aliases)):
            invalid += 1
            continue
        raw = item.get("url") if kind == "link" else item.get("path" if kind == "file" else "exe")
        if kind == "link":
            target = _link(raw, allowed, allow_http)
        elif kind == "file":
            parsed = file_syntax(raw)
            target = str(parsed[0]) if parsed and parsed[1] in extensions else None
        else:
            exe = _exe_syntax(raw)
            target = str(exe) if exe else None
        if not target:
            invalid += 1
            continue
        stored_id = item.get("portable_id")
        if kind == "app" and "portable_id" in item and (
            not isinstance(stored_id, str) or not PORTABLE_ID.fullmatch(stored_id)
        ):
            invalid += 1
            continue
        if key in entries or key in duplicates:
            invalid += 1 + int(key in entries)
            entries.pop(key, None)
            duplicates.add(key)
            continue
        entries[key] = Entry(key, label, kind, tuple(aliases), target, item.get("shortcut_icon"),
                             item.get("manual_icon"), stored_id if kind == "app" else None)
    return Catalog(entries, section.get("apps_enabled") is True, invalid,
                   section.get("files_enabled") is True, frozenset(extensions), section.get("reuse_link_tabs") is True,
                   section.get("focus_file_windows") is True)


def windows_target(raw: str) -> Path | None:
    """Reject untrusted roots and reparse points from the installed path to the binary."""
    if os.name != "nt" or not _exe_syntax(raw):
        return None
    target = Path(raw)
    try:
        if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(target.anchor)) != 3:  # DRIVE_FIXED
            return None
        for key in ("ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"):
            value = os.environ.get(key)
            if not value or not PureWindowsPath(value).drive or value.startswith("\\\\"):
                continue
            root = Path(value)
            if not target.is_relative_to(root) or target == root:
                continue
            canonical_root = root.resolve(strict=True)
            if canonical_root != root or target.resolve(strict=True) != target:
                return None
            for part in (*reversed(target.parents), target):
                if part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                    return None
            if target.is_file():
                return target
    except (OSError, RuntimeError, ValueError):
        return None
    return None


def _file_stamp(target: Path, info: os.stat_result) -> str | None:
    if not stat.S_ISREG(info.st_mode) or not info.st_ino or info.st_nlink != 1:
        return None
    fields = (os.path.normcase(target), info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
    return hashlib.sha256(repr(fields).encode("utf-8")).hexdigest()


def portable_target(raw: str, expected_id: str = "") -> Path | None:
    path = _exe_syntax(raw)
    target = _local_file(path) if path else None
    if target is None:
        return None
    try:
        stamp = _file_stamp(target, target.stat())
        if stamp and (not expected_id or expected_id.startswith(stamp + ":")):
            return target
    except OSError:
        pass
    return None


def portable_identity(target: Path, handle: BinaryIO) -> str | None:
    """Check the locked handle still names the selected file before reading its contents."""
    try:
        stamp = _file_stamp(target, os.fstat(handle.fileno()))
        if stamp and stamp == _file_stamp(target, target.stat()):
            return stamp + ":" + hashlib.file_digest(handle, "sha256").hexdigest()
    except OSError:
        pass
    return None


def spawn_program(target: Path) -> None:
    environment = {key: os.environ[key] for key in (
        "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "USERPROFILE", "LOCALAPPDATA",
        "APPDATA", "PROGRAMDATA", "TEMP", "TMP",
    ) if key in os.environ}
    environment["PATH"] = str(Path(os.environ["SYSTEMROOT"]) / "System32")
    subprocess.Popen([str(target)], executable=str(target), shell=False, cwd=target.parent, env=environment)


class LaunchTickets:
    def __init__(self) -> None:
        self._lock = Lock()
        self._pending: dict[str, tuple[Entry, str, float]] = {}
        self._recent: dict[str, float] = {}

    def issue(self, entry: Entry, version: str) -> str | None:
        with self._lock:
            now = time.monotonic()
            self._pending = {token: item for token, item in self._pending.items() if item[2] > now}
            if len(self._pending) >= 64:
                return None
            token = secrets.token_urlsafe(32)
            self._pending[token] = (entry, version, now + TICKET_LIFETIME)
            return token

    def consume(self, token: str, entry: Entry, version: str) -> int:
        with self._lock:
            now = time.monotonic()
            pending = self._pending.pop(token, None)
            if not pending or pending[:2] != (entry, version) or pending[2] <= now:
                return 403
            self._recent = {key: until for key, until in self._recent.items() if until > now}
            if entry.id in self._recent:
                return 429
            self._recent[entry.id] = now + RELAUNCH_DELAY
            return 200
