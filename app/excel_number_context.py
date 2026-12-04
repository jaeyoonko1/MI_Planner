"""Hide only supported, unique table-bound number context fences from search."""
from __future__ import annotations

import json
import re
from collections import defaultdict

from .excel_table_search import read_grids

_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_OPEN = re.compile(r"^(`{3,}|~{3,})mi-excel-number-context[ \t]*$")
_LIMIT = 64 * 1024


def exclude_excel_number_context(markdown: str) -> str:
    if "mi-excel-number-context" not in markdown:
        return markdown
    tables = read_grids(markdown)
    lines = re.split(r"(\r\n|\r|\n)", markdown)
    records: dict[str, list[tuple[int, int, object]]] = defaultdict(list)
    close = None
    marked = False
    start = 0
    ambiguous = False
    comment = False
    for i in range(0, len(lines), 2):
        line = lines[i]
        if close:
            if close.fullmatch(line):
                if marked:
                    source = "".join(lines[start:i + 1])
                    try:
                        body = "".join(lines[start + 2:i])
                        value = json.loads(body) if len(source) <= _LIMIT else None
                        if isinstance(value, dict) and len(re.findall(r'"(?:\\.|[^"\\])*"\s*:', body)) != len(value):
                            value = {**value, "ambiguous": True}
                    except (ValueError, RecursionError):
                        value = None
                    if not isinstance(value, dict) or not isinstance(value.get("tableId"), str):
                        ambiguous = True
                    else:
                        records[value["tableId"]].append((start, i, value))
                close = None
                marked = False
            continue
        if comment:
            comment = "-->" not in line
            continue
        if line.lstrip().startswith("<!--"):
            comment = "-->" not in line
            continue
        opening = _FENCE.match(line)
        if opening:
            marker = opening[1]
            start = i
            marked = bool(_OPEN.fullmatch(line))
            close = re.compile(rf"^ {{0,3}}{marker[0]}{{{len(marker)},}}[ \t]*$")
    if ambiguous or marked:
        return markdown
    for table_id, matches in records.items():
        if len(matches) != 1 or table_id not in tables:
            continue
        start, end, value = matches[0]
        if (set(value) == {"version", "tableId", "dateSystem"}
                and type(value["version"]) in (int, float) and value["version"] == 1
                and type(value["dateSystem"]) in (int, float) and value["dateSystem"] in (1900, 1904)):
            for i in range(start, end + 1):
                lines[i] = ""
    return "".join(lines)
