"""Read the target of a Windows .lnk shortcut from its bytes (V-043).

The file is parsed, never opened by the shell: nothing is resolved, searched for or executed. The parser returns the stored
target, optional icon location and index, and whether arguments were dropped. The bytes are never stored.
"""
from __future__ import annotations

import locale
import struct
from dataclasses import dataclass

MAX_LNK = 65536
_CLSID = bytes.fromhex("0114020000000000c000000000000046")


class LnkError(Exception):
    """The reason is a short Korean sentence that is safe to show."""


@dataclass(frozen=True)
class Shortcut:
    target: str
    had_arguments: bool
    icon_path: str = ""
    icon_index: int = 0


def _u32(data: bytes, at: int) -> int:
    if at < 0 or at + 4 > len(data):
        raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
    return struct.unpack_from("<I", data, at)[0]


def _cstring(data: bytes, at: int, wide: bool) -> str:
    if at < 0 or at >= len(data):
        raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
    if wide:
        end = at
        while end + 2 <= len(data) and data[end:end + 2] != b"\0\0":
            end += 2
        if end + 2 > len(data):
            raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
        return data[at:end].decode("utf-16-le", "strict")
    end = data.find(b"\0", at)
    if end < 0:
        raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
    raw = data[at:end]
    for codec in ("utf-8", "cp949", "cp1252"):
        try:
            return raw.decode(codec)
        except UnicodeDecodeError:
            continue
    raise LnkError("바로가기 대상 경로를 읽지 못했어요.")


def parse(data: bytes) -> Shortcut:
    if len(data) > MAX_LNK:
        raise LnkError("바로가기 파일이 너무 커요. (64KB 이하만 읽어요)")
    if len(data) < 76 or _u32(data, 0) != 0x4C or data[4:20] != _CLSID:
        raise LnkError("Windows 바로가기(.lnk) 파일이 아니에요.")
    try:
        flags = _u32(data, 20)
        wide = bool(flags & 0x80)
        at = 76
        if flags & 0x01:  # skip the shell item list
            if at + 2 > len(data):
                raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
            at += 2 + struct.unpack_from("<H", data, at)[0]
        if not flags & 0x02:
            raise LnkError("이 바로가기에는 원본 경로 정보가 없어요. (스토어 앱이나 설치 관리자 바로가기일 수 있어요)")
        base = at
        size, header = _u32(data, base), _u32(data, base + 4)
        if size < 28 or header < 28 or base + size > len(data):
            raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
        info_flags = _u32(data, base + 8)
        if not info_flags & 0x01:
            raise LnkError("원본이 네트워크 위치라서 등록할 수 없어요.")
        info = data[:base + size]
        local, suffix = _u32(info, base + 16), _u32(info, base + 24)
        if header >= 0x24 and _u32(info, base + 28) and _u32(info, base + 32):
            text = _cstring(info, base + _u32(info, base + 28), True)
            tail = _cstring(info, base + _u32(info, base + 32), True)
        else:
            text = _cstring(info, base + local, False)
            tail = _cstring(info, base + suffix, False)
        at = base + size
        arguments = ""
        icon_path = ""
        for bit in (0x04, 0x08, 0x10, 0x20, 0x40):  # name, relative path, working dir, arguments, icon
            if not flags & bit:
                continue
            if at + 2 > len(data):
                raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
            count = struct.unpack_from("<H", data, at)[0]
            width = 2 if wide else 1
            end = at + 2 + count * width
            if end > len(data):
                raise LnkError("바로가기 파일 형식이 올바르지 않아요.")
            if bit == 0x20:
                arguments = data[at + 2:end].decode("utf-16-le" if wide else "cp1252", "replace")
            if bit == 0x40:
                icon_path = data[at + 2:end].decode("utf-16-le" if wide else locale.getpreferredencoding(False), "replace")
            at = end
    except (struct.error, UnicodeError) as exc:
        raise LnkError("바로가기 파일 형식이 올바르지 않아요.") from exc
    target = text + tail
    if not target:
        raise LnkError("바로가기에서 원본 경로를 읽지 못했어요.")
    return Shortcut(target, bool(arguments.strip()), icon_path, struct.unpack_from("<i", data, 56)[0])
