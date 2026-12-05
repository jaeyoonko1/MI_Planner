"""Add, change and remove launcher entries in config/local.json (D-51 amendment).

Only the value of the top-level "launcher" key is rewritten. Every other byte of the file stays as it was,
a single local.json.bak is kept before each write, and the swap is atomic. Nothing here logs or returns
an executable path or a full URL beyond what the catalog endpoint already exposes.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import secrets
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from typing import Callable

from app.launcher import (BLOCKED_EXTENSIONS, ID, MAX_ENTRIES, MAX_EXTENSIONS, _exe_syntax, _label, _link, _origin, file_syntax,
                          icon_resource, normalize_extension)

_LOCK = Lock()
LOCK_WAIT = 3.0
MAX_BODY = 8192
FIELDS = {"kind", "label", "aliases", "url", "exe", "path", "enable_apps", "enable_files", "allow_extension", "shortcut_icon", "manual_icon"}


class StoreError(Exception):
    def __init__(self, message: str, status: int = 422, code: str = "", extra: dict | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.extra = extra or {}


@dataclass(frozen=True)
class _Span:
    key: str
    start: int
    end: int


def _skip(text: str, i: int) -> int:
    while i < len(text) and text[i] in " \t\r\n":
        i += 1
    return i


def _members(text: str) -> tuple[list[_Span], int]:
    """Top-level object members as (key, value start, value end) plus the closing brace offset."""
    decoder = json.JSONDecoder()
    i = _skip(text, 1 if text.startswith("﻿") else 0)
    if text[i:i + 1] != "{":
        raise StoreError("config/local.json의 최상위가 JSON 객체가 아니에요.", 409)
    i += 1
    members: list[_Span] = []
    while True:
        i = _skip(text, i)
        if text[i:i + 1] == "}":
            break
        key, i = decoder.raw_decode(text, i)
        i = _skip(text, i)
        if not isinstance(key, str) or text[i:i + 1] != ":":
            raise StoreError("config/local.json 형식을 확인해 주세요.", 409)
        i = _skip(text, i + 1)
        start = i
        _, i = decoder.raw_decode(text, i)
        members.append(_Span(key, start, i))
        i = _skip(text, i)
        if text[i:i + 1] == ",":
            i += 1
        elif text[i:i + 1] != "}":
            raise StoreError("config/local.json 형식을 확인해 주세요.", 409)
    if text[_skip(text, i + 1):]:
        raise StoreError("config/local.json 형식을 확인해 주세요.", 409)
    return members, i


def _dump(section: dict) -> str:
    return json.dumps(section, ensure_ascii=False, indent=2).replace("\n", "\n  ")


def _splice(text: str, section: dict) -> str:
    members, close = _members(text)
    launcher = [m for m in members if m.key == "launcher"]
    body = _dump(section)
    if launcher:
        last = launcher[-1]
        return text[:last.start] + body + text[last.end:]
    if members:
        end = members[-1].end
        return text[:end] + ',\n  "launcher": ' + body + text[end:]
    return text[:close] + '\n  "launcher": ' + body + "\n" + text[close:]


def _retry(action):
    """Windows briefly denies access while another process has the file open; retry a few times."""
    for attempt in range(40):
        try:
            return action()
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.025)


def _read(path: Path) -> tuple[str, dict]:
    if not path.exists():
        return "{\n}\n", {}
    try:
        text = _retry(path.read_bytes).decode("utf-8")
        data = json.loads(text.removeprefix("﻿"))
    except (OSError, ValueError) as exc:
        raise StoreError("config/local.json을 읽을 수 없어요. JSON 형식을 확인해 주세요.", 409) from exc
    if not isinstance(data, dict):
        raise StoreError("config/local.json의 최상위가 JSON 객체가 아니에요.", 409)
    return text, data


def _write(path: Path, old_text: str, old: dict, section: dict) -> None:
    new_text = _splice(old_text, section)
    check = json.loads(new_text.removeprefix("﻿"))
    expected = {**old, "launcher": section}
    if check != expected:  # never write something that does not round-trip to the intended content
        raise StoreError("설정을 안전하게 저장할 수 없어요.", 409)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        backup = path.with_name(path.name + ".bak")
        _retry(lambda: shutil.copyfile(path, backup))
        shutil.copymode(path, backup)
    temp = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        with open(temp, "wb") as handle:
            handle.write(new_text.encode("utf-8"))
            handle.flush()
            os.fsync(handle.fileno())
        _retry(lambda: os.replace(temp, path))
    except OSError as exc:
        temp.unlink(missing_ok=True)
        raise StoreError("설정 파일을 저장하지 못했어요. 파일 권한을 확인해 주세요.", 409) from exc


def _section(data: dict) -> dict:
    section = data.get("launcher")
    if section is None:
        return {}
    if not isinstance(section, dict):
        raise StoreError("launcher 설정이 올바르지 않아요. 이 PC의 설정을 확인해 주세요.", 409)
    entries, origins = section.get("entries", []), section.get("link_origins", [])
    if not isinstance(entries, list) or not isinstance(origins, list):
        raise StoreError("launcher 설정이 올바르지 않아요. 이 PC의 설정을 확인해 주세요.", 409)
    return dict(section)


def _fields(body: object, *, partial: bool) -> dict:
    if not isinstance(body, dict) or set(body) - FIELDS:
        raise StoreError("요청 내용이 올바르지 않아요.")
    result: dict = {}
    if "label" in body or not partial:
        label = body.get("label")
        label = label.strip() if isinstance(label, str) else ""
        if not label or not _label(label, 80):
            raise StoreError("이름을 입력해 주세요. (80자 이하)")
        result["label"] = label
    if "aliases" in body or not partial:
        raw = body.get("aliases", [])
        if not isinstance(raw, list):
            raise StoreError("별칭 형식이 올바르지 않아요.")
        aliases: list[str] = []
        for item in raw:
            text = item.strip() if isinstance(item, str) else None
            if text is None or (text and not _label(text, 48)):
                raise StoreError("별칭은 48자 이하의 글자만 쓸 수 있어요.")
            if text and text not in aliases:
                aliases.append(text)
        if len(aliases) > 12:
            raise StoreError("별칭은 12개까지 넣을 수 있어요.")
        result["aliases"] = aliases
    for key in ("url", "exe", "path"):
        if key in body:
            if not isinstance(body[key], str):
                raise StoreError("요청 내용이 올바르지 않아요.")
            text = body[key].strip()
            if len(text) > 1 and text[0] == text[-1] == '"':  # Explorer's "Copy as path" adds the quotes
                text = text[1:-1].strip()
            result[key] = text
    for key in ("enable_apps", "enable_files"):
        if key in body:
            if not isinstance(body[key], bool):
                raise StoreError("요청 내용이 올바르지 않아요.")
            result[key] = body[key]
    if "allow_extension" in body:  # the approval names the extension it was given for
        if not isinstance(body["allow_extension"], str):
            raise StoreError("요청 내용이 올바르지 않아요.")
        result["allow_extension"] = body["allow_extension"]
    if "manual_icon" in body:
        value = body["manual_icon"]
        if value is not None and not icon_resource(value):
            raise StoreError("로컬 아이콘 파일을 확인해 주세요.")
        result["manual_icon"] = value
    if "shortcut_icon" in body:
        if not (result.get("exe") or result.get("path")) or not icon_resource(body["shortcut_icon"]):
            raise StoreError("로컬 아이콘 파일을 확인해 주세요.")
        result["shortcut_icon"] = body["shortcut_icon"]
    if "kind" in body:
        if body["kind"] not in ("link", "app", "file"):
            raise StoreError("유형은 링크, 프로그램, 파일 중 하나여야 해요.")
        result["kind"] = body["kind"]
    return result


def _normalized_link(raw: str, allow_http: bool) -> tuple[str, str]:
    origin = _origin(raw, allow_http) if raw else None
    value = _link(raw, {origin}, allow_http) if origin else None
    if not value:
        raise StoreError("https로 시작하는 올바른 주소를 입력해 주세요. 주소에 토큰이나 로그인 정보는 넣을 수 없어요.")
    scheme, host, port = origin
    default = (scheme, port) in {("https", 443), ("http", 80)}
    return value, f"{scheme}://{host}" + ("" if default else f":{port}")


def _origin_text(value: object, allow_http: bool) -> str | None:
    if not isinstance(value, str):
        return None
    origin = _origin(value, allow_http)
    if not origin:
        return None
    scheme, host, port = origin
    return f"{scheme}://{host}" + ("" if (scheme, port) in {("https", 443), ("http", 80)} else f":{port}")


def _exe(raw: str, check: Callable[[str], tuple[Path, str | None] | None]) -> dict:
    path = _exe_syntax(raw) if raw else None
    checked = check(str(path)) if path else None
    if checked is None:
        raise StoreError("이 프로그램은 등록할 수 없어요. 로컬 고정 드라이브에 있는 .exe 파일 하나를 선택해 주세요.")
    target, portable_id = checked
    result = {"exe": str(path)}
    if portable_id:
        result.update(exe=str(target), portable_id=portable_id)
    return result


def _file(raw: str, check: Callable[[str], object]) -> tuple[str, str]:
    parsed = file_syntax(raw) if raw else None
    if not parsed:
        if raw and Path(raw).suffix.lower() in BLOCKED_EXTENSIONS:
            raise StoreError("이 확장자는 보안상 파일로 등록할 수 없어요. (.exe는 프로그램으로 등록하세요)", 422, "extension_blocked")
        raise StoreError("이 파일은 등록할 수 없어요. 로컬 드라이브에 있는 파일의 전체 경로를 입력해 주세요.")
    if check(str(parsed[0])) is None:
        raise StoreError("이 파일은 등록할 수 없어요. 로컬 고정 드라이브에 실제로 있는 파일이어야 하고, 바로가기·연결 폴더·네트워크 경로는 쓸 수 없어요.")
    return str(parsed[0]), parsed[1]


def _file_gates(section: dict, extension: str, fields: dict) -> None:
    """Both questions are answered by the person, one time each; nothing is written until they are."""
    listed = {normalize_extension(item) for item in section.get("file_extensions", [])}
    if extension not in listed:
        if normalize_extension(fields.get("allow_extension")) != extension:
            raise StoreError(f"{extension} 확장자를 허용할까요?", 409, "extension_unlisted", {"extension": extension})
        if len(section.get("file_extensions", [])) >= MAX_EXTENSIONS:  # more would make the whole list unreadable
            raise StoreError("허용할 수 있는 확장자 수를 넘었어요.")
        section["file_extensions"] = [*section.get("file_extensions", []), extension]
    if section.get("files_enabled") is not True:
        if fields.get("enable_files") is not True:
            raise StoreError("파일 열기가 꺼져 있어요. 켜고 저장할지 확인해 주세요.", 409, "files_disabled")
        section["files_enabled"] = True


def _new_id(section: dict) -> str:
    taken = {item.get("id") for item in section.get("entries", []) if isinstance(item, dict)}
    for _ in range(20):
        key = "x-" + secrets.token_hex(4)
        if key not in taken and ID.fullmatch(key):
            return key
    raise StoreError("잠시 후 다시 시도해 주세요.", 409)


def _unused_origin_removed(section: dict, origin: str | None, allow_http: bool) -> None:
    if not origin:
        return
    for item in section.get("entries", []):
        if isinstance(item, dict) and item.get("kind") == "link" and _origin_text(item.get("url"), allow_http) == origin:
            return
    section["link_origins"] = [value for value in section.get("link_origins", [])
                               if _origin_text(value, allow_http) != origin]


def _add_origin(section: dict, origin: str, allow_http: bool) -> None:
    origins = section.setdefault("link_origins", [])
    if origin not in [_origin_text(value, allow_http) for value in origins]:
        if len(origins) >= MAX_ENTRIES:
            raise StoreError("등록할 수 있는 주소 수를 넘었어요.")
        origins.append(origin)


def _find(section: dict, entry_id: str) -> int:
    matches = [i for i, item in enumerate(section.get("entries", []))
               if isinstance(item, dict) and item.get("id") == entry_id]
    if len(matches) != 1:
        raise StoreError("등록된 바로가기를 찾을 수 없어요.", 404)
    return matches[0]


def _apps_gate(section: dict, requested: object) -> None:
    if section.get("apps_enabled") is True:
        return
    if requested is not True:
        raise StoreError("프로그램 실행이 꺼져 있어요. 켜고 저장할지 확인해 주세요.", 409, "apps_disabled")
    section["apps_enabled"] = True


def _section_version(data: dict) -> str:
    raw = json.dumps(data.get("launcher"), sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def version(path: Path) -> str:
    """Opaque token for the current launcher section; "broken" when the file cannot be read."""
    try:
        return _section_version(_read(path)[1])
    except StoreError:
        return "broken"


def snapshot(path: Path):
    """Catalog and version built from one read of the file, so the list can never carry a newer version."""
    from app.launcher import Catalog, catalog_from_config
    try:
        _, data = _read(path)
    except StoreError:
        return Catalog({}, invalid=1), "broken"
    return catalog_from_config(data), _section_version(data)


def _try_lock(handle) -> bool:
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def _unlock(handle) -> None:
    with contextlib.suppress(OSError):
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


@contextlib.contextmanager
def _exclusive(path: Path):
    """Thread lock plus an OS file lock, so separate processes cannot interleave read-modify-write."""
    with _LOCK:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            handle = open(path.with_name(path.name + ".lock"), "a+b")
        except OSError as exc:
            raise StoreError("설정 파일을 저장하지 못했어요. 파일 권한을 확인해 주세요.", 409) from exc
        try:
            deadline = time.monotonic() + LOCK_WAIT
            while not _try_lock(handle):
                if time.monotonic() >= deadline:
                    raise StoreError("다른 저장이 진행 중이에요. 잠시 후 다시 시도해 주세요.", 409, "busy")
                time.sleep(0.05)
            try:
                yield
            finally:
                _unlock(handle)
        finally:
            handle.close()


def _check_version(data: dict, expected: object) -> None:
    if not isinstance(expected, str) or not expected:
        raise StoreError("목록 버전이 필요해요. 목록을 새로 불러온 뒤 다시 시도해 주세요.", 409, "stale")
    if expected != _section_version(data):
        raise StoreError("다른 곳에서 바로가기가 바뀌었어요. 목록을 새로 불러왔어요. 확인한 뒤 다시 시도해 주세요.", 409, "stale")


def add_entry(path: Path, body: object, exe_check: Callable[[str], tuple[Path, str | None] | None], expected: object = None,
              file_check: Callable[[str], object] = lambda raw: None) -> str:
    with _exclusive(path):
        text, data = _read(path)
        _check_version(data, expected)
        section = _section(data)
        fields = _fields(body, partial=False)
        kind = fields.get("kind")
        if kind is None:
            raise StoreError("유형은 링크, 프로그램, 파일 중 하나여야 해요.")
        if len(section.get("entries", [])) >= MAX_ENTRIES:
            raise StoreError("등록할 수 있는 바로가기 수를 넘었어요.")
        allow_http = section.get("allow_http") is True
        entry = {"id": _new_id(section), "kind": kind, "label": fields["label"], "aliases": fields["aliases"]}
        if kind == "link":
            entry["url"], origin = _normalized_link(fields.get("url", ""), allow_http)
            _add_origin(section, origin, allow_http)
        elif kind == "file":
            entry["path"], extension = _file(fields.get("path", ""), file_check)
            _file_gates(section, extension, fields)
        else:
            entry.update(_exe(fields.get("exe", ""), exe_check))
            _apps_gate(section, fields.get("enable_apps"))
        if kind != "link" and "shortcut_icon" in fields:
            entry["shortcut_icon"] = fields["shortcut_icon"]
        section["enabled"] = True
        if fields.get("manual_icon"):
            entry["manual_icon"] = fields["manual_icon"]
        section.setdefault("entries", []).append(entry)
        _write(path, text, data, section)
        return entry["id"]


def update_entry(path: Path, entry_id: str, body: object, exe_check: Callable[[str], tuple[Path, str | None] | None],
                 expected: object = None, file_check: Callable[[str], object] = lambda raw: None) -> str:
    with _exclusive(path):
        text, data = _read(path)
        _check_version(data, expected)
        section = _section(data)
        fields = _fields(body, partial=True)
        if "kind" in fields:
            raise StoreError("유형은 바꿀 수 없어요. 새로 추가해 주세요.")
        entries = section.setdefault("entries", [])
        entry = dict(entries[_find(section, entry_id)])
        allow_http = section.get("allow_http") is True
        previous = _origin_text(entry.get("url"), allow_http) if entry.get("kind") == "link" else None
        entry.update({key: fields[key] for key in ("label", "aliases") if key in fields})
        if entry.get("kind") == "link":
            if fields.get("exe"):
                raise StoreError("요청 내용이 올바르지 않아요.")
            if fields.get("url"):
                entry["url"], origin = _normalized_link(fields["url"], allow_http)
                _add_origin(section, origin, allow_http)
        elif entry.get("kind") == "file":
            if fields.get("url") or fields.get("exe"):
                raise StoreError("요청 내용이 올바르지 않아요.")
            if fields.get("path"):
                entry["path"], extension = _file(fields["path"], file_check)
                _file_gates(section, extension, fields)
        else:
            if fields.get("url") or fields.get("path"):
                raise StoreError("요청 내용이 올바르지 않아요.")
            if fields.get("exe"):
                entry.pop("portable_id", None)
                entry.update(_exe(fields["exe"], exe_check))
                _apps_gate(section, fields.get("enable_apps"))
        if entry["kind"] != "link" and (fields.get("path") or fields.get("exe")):
            entry.pop("shortcut_icon", None)
            if "shortcut_icon" in fields:
                entry["shortcut_icon"] = fields["shortcut_icon"]
        if "manual_icon" in fields:
            entry.pop("manual_icon", None)
            if fields["manual_icon"]:
                entry["manual_icon"] = fields["manual_icon"]
        entries[_find(section, entry_id)] = entry
        _unused_origin_removed(section, previous, allow_http)
        _write(path, text, data, section)
        return entry_id


def delete_entry(path: Path, entry_id: str, expected: object = None) -> None:
    with _exclusive(path):
        text, data = _read(path)
        _check_version(data, expected)
        section = _section(data)
        index = _find(section, entry_id)
        allow_http = section.get("allow_http") is True
        removed = section["entries"].pop(index)
        previous = _origin_text(removed.get("url"), allow_http) if removed.get("kind") == "link" else None
        _unused_origin_removed(section, previous, allow_http)
        _write(path, text, data, section)
