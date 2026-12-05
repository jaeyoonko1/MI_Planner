"""Resolve the current installation from the stable Windows launcher folder."""
from __future__ import annotations

import os
import re
import stat
from pathlib import Path

RELEASE = re.compile(r"MI_Planner-release-[0-9a-f]{32}")


class InstallStateError(Exception):
    pass


def _require_kind(path: Path, check) -> None:
    info = path.lstat()
    if not check(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise InstallStateError("실행 버전 선택 파일 또는 설치 폴더를 확인해 주세요.")


def active_name(pointer: Path) -> str | None:
    if os.path.lexists(pointer.parent):
        _require_kind(pointer.parent, stat.S_ISDIR)
    if not os.path.lexists(pointer):
        return None
    _require_kind(pointer, stat.S_ISREG)
    name = pointer.read_text(encoding="utf-8").strip()
    if not RELEASE.fullmatch(name):
        raise InstallStateError("실행 버전 선택 파일을 확인해 주세요.")
    return name


def selected_install(root: Path) -> Path:
    """Resolve the active root without creating or changing launcher state."""
    name = active_name(root / ".mi-update/active")
    if name is None:
        return root
    selected = root.parent / name
    _require_kind(selected, stat.S_ISDIR)
    return selected
