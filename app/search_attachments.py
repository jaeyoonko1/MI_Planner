"""Read names from a page's managed attachment directory without opening attachments."""
from __future__ import annotations

import json
import re
import stat
from collections.abc import Iterator
from pathlib import Path

from app.ppt_attach import EXTS as PPT_EXTS
from app.vault import IMAGE_EXTS

_SIDECAR = re.compile(r"ppt-([0-9a-f]{8})\.json")
_MAX_RECORD_BYTES = 16 * 1024


def _local_mode(path: Path) -> int:
    try:
        entry = path.lstat()
    except OSError:
        return 0
    if getattr(entry, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return 0
    return entry.st_mode


def _ppt_name(value: object) -> bool:
    return (isinstance(value, str) and bool(value) and not value.startswith(".")
            and not any(char in value for char in "/\\:\x00")
            and not any("\ud800" <= char <= "\udfff" for char in value)
            and Path(value).suffix.lower() in PPT_EXTS)


def _registered_ppt(side: Path, pid: str) -> tuple[str, str] | None:
    try:
        with side.open("rb") as stream:
            data = stream.read(_MAX_RECORD_BYTES + 1)
        if len(data) > _MAX_RECORD_BYTES:
            return None
        record = json.loads(data)
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(record, dict) or record.get("id") != pid:
        return None
    name = record.get("name")
    if not _ppt_name(name):
        return None
    if record.get("mode") == "link" and isinstance(record.get("link"), str) and record["link"]:
        return name, "linked"
    if record.get("mode") == "upload" and _ppt_name(record.get("file")):
        present = stat.S_ISREG(_local_mode(side.with_name(record["file"])))
        return name, "available" if present else "missing"
    return None


def page_attachment_names(root: Path, page: str) -> Iterator[tuple[str, str]]:
    folder = root
    for part in (*page.split("/"), "files"):
        folder = folder / part
        if not stat.S_ISDIR(_local_mode(folder)):
            return
    try:
        entries = list(folder.iterdir())
    except OSError:
        return
    for entry in entries:
        if entry.suffix.lower() in IMAGE_EXTS and not entry.name.startswith("."):
            if stat.S_ISREG(_local_mode(entry)):
                yield entry.name, "available"
        elif (match := _SIDECAR.fullmatch(entry.name)) and stat.S_ISREG(_local_mode(entry)):
            attachment = _registered_ppt(entry, match[1])
            if attachment:
                yield attachment
