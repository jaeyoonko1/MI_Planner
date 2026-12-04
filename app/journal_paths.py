"""Canonical paths in the journal namespace."""
import re
import unicodedata
from pathlib import Path

JOURNAL_ROOT = "일지"
MONTH = re.compile(r"([0-9]{4})-([0-9]{2})")


def journal_parts(path: Path) -> tuple[str, ...]:
    # Match aliases understood by the Windows vault as well as NFC folder names.
    return tuple(unicodedata.normalize("NFC", part.rstrip(". ")).casefold() for part in path.parts)


def is_month_path(parts: tuple[str, ...]) -> bool:
    if len(parts) != 3 or parts[0] != JOURNAL_ROOT:
        return False
    month = MONTH.fullmatch(parts[2])
    return bool(month and parts[1] == str(int(month[1])) and 1 <= int(month[1]) and 1 <= int(month[2]) <= 12)
