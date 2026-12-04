"""Local launcher catalog, Windows executable checks, and short-lived tickets."""
from __future__ import annotations

import ctypes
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
MAX_ENTRIES = 500
TICKET_LIFETIME = 15.0
RELAUNCH_DELAY = 2.0


@dataclass(frozen=True)
class Entry:
    id: str
    label: str
    kind: str
    aliases: tuple[str, ...]
    target: str

    def public(self, *, ready: bool = True) -> dict:
        result = {"id": self.id, "label": self.label, "kind": self.kind,
                  "aliases": self.aliases, "ready": ready}
        if self.kind == "link":
            result["url"] = self.target
        return result


@dataclass(frozen=True)
class Catalog:
    entries: dict[str, Entry]
    apps_enabled: bool = False
    invalid: int = 0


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
    if not isinstance(raw, str) or len(raw) > 1024 or not re.match(r"^[A-Za-z]:[\\/]", raw):
        return None
    if any(not ch.isprintable() or ch in '*?"<>|%' for ch in raw):
        return None
    components = re.split(r"[\\/]", raw[3:])
    if any(not part or part[-1] in " ." or ":" in part for part in components):
        return None
    path = PureWindowsPath(raw)
    if (path.suffix.lower() != ".exe" or path.stem.lower() in EXECUTION_HOSTS
            or re.fullmatch(r"pythonw?[0-9.]+", path.stem, re.IGNORECASE)):
        return None
    return path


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
    invalid = 0
    for item in raw_entries:
        if not isinstance(item, dict):
            invalid += 1
            continue
        key, label, kind = item.get("id"), item.get("label"), item.get("kind")
        aliases = item.get("aliases", [])
        if (not isinstance(key, str) or not ID.fullmatch(key) or not _label(label, 80)
                or kind not in ("link", "app") or not isinstance(aliases, list) or len(aliases) > 12
                or not all(_label(alias, 48) for alias in aliases)):
            invalid += 1
            continue
        raw = item.get("url") if kind == "link" else item.get("exe")
        if kind == "link":
            target = _link(raw, allowed, allow_http)
        else:
            exe = _exe_syntax(raw)
            target = str(exe) if exe else None
        if not target:
            invalid += 1
            continue
        if key in entries or key in duplicates:
            invalid += 1 + int(key in entries)
            entries.pop(key, None)
            duplicates.add(key)
            continue
        entries[key] = Entry(key, label, kind, tuple(aliases), target)
    return Catalog(entries, section.get("apps_enabled") is True, invalid)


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
            for part in (target, *target.parents):
                if part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                    return None
            if target.is_file():
                return target
    except (OSError, RuntimeError, ValueError):
        return None
    return None


def spawn_program(target: Path) -> None:
    environment = {key: os.environ[key] for key in (
        "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "USERPROFILE", "LOCALAPPDATA",
        "APPDATA", "PROGRAMDATA", "TEMP", "TMP",
    ) if key in os.environ}
    environment["PATH"] = str(Path(os.environ["SYSTEMROOT"]) / "System32")
    subprocess.Popen([str(target)], shell=False, cwd=target.parent, env=environment)


class LaunchTickets:
    def __init__(self) -> None:
        self._lock = Lock()
        self._pending: dict[str, tuple[Entry, float]] = {}
        self._recent: dict[str, float] = {}

    def issue(self, entry: Entry) -> str | None:
        with self._lock:
            now = time.monotonic()
            self._pending = {token: item for token, item in self._pending.items() if item[1] > now}
            if len(self._pending) >= 64:
                return None
            token = secrets.token_urlsafe(32)
            self._pending[token] = (entry, now + TICKET_LIFETIME)
            return token

    def consume(self, token: str, entry: Entry) -> int:
        with self._lock:
            now = time.monotonic()
            pending = self._pending.pop(token, None)
            if not pending or pending[0] != entry or pending[1] <= now:
                return 403
            self._recent = {key: until for key, until in self._recent.items() if until > now}
            if entry.id in self._recent:
                return 429
            self._recent[entry.id] = now + RELAUNCH_DELAY
            return 200
