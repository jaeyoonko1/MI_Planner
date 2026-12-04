"""Project recognized, table-bound visibility comments out of searchable Markdown."""
from __future__ import annotations

import json
import re
from collections import defaultdict

from .excel_table_search import read_grids

_PREFIX = "<!-- mi-excel-visibility "
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_LIMIT = 80 * 1024


def exclude_excel_visibility(markdown: str) -> str:
    if _PREFIX not in markdown:
        return markdown
    tables = read_grids(markdown)
    lines = re.split(r"(\r\n|\r|\n)", markdown)
    candidates: dict[str, list[int]] = defaultdict(list)
    close = None
    comment = False
    for i in range(0, len(lines), 2):
        line = lines[i]
        if close:
            if close.fullmatch(line):
                close = None
            continue
        if comment:
            comment = "-->" not in line
            continue
        fence = _FENCE.match(line)
        if fence:
            marker = fence[1]
            close = re.compile(rf"^ {{0,3}}{marker[0]}{{{len(marker)},}}\s*$")
        elif line.lstrip().startswith("<!--"):
            comment = "-->" not in line
            stripped = line.lstrip()
            if stripped.startswith(_PREFIX):
                parts = stripped[len(_PREFIX):].split(None, 1)
                if parts and parts[0] in tables:
                    candidates[parts[0]].append(i)

    for table_id, positions in candidates.items():
        if len(positions) != 1:
            continue
        i = positions[0]
        line = lines[i]
        header = f"{_PREFIX}{table_id} "
        if len(line) > _LIMIT or not line.startswith(header) or not line.endswith(" -->"):
            continue
        try:
            data = json.loads(line[len(header):-4])
        except (ValueError, RecursionError):
            continue
        if (not isinstance(data, list) or len(data) != 3
                or type(data[0]) not in (int, float) or data[0] != 1):
            continue
        table = tables[table_id]
        axes = ({row["id"] for row in table["rows"]}, set(table["columns"]))
        if all(isinstance(ids, list) and len(ids) < len(axis)
               and all(isinstance(id_, str) and id_ in axis for id_ in ids)
               and len(ids) == len(set(ids)) for ids, axis in zip(data[1:], axes)):
            split = False
            row_ids = [row["id"] for row in table["rows"]]
            for r, row in enumerate(table["rows"]):
                for c, cell in enumerate(row["cells"]):
                    for span, start, axis, hidden in (
                        ((cell or {}).get("rowSpan", 1), r, row_ids, data[1]),
                        ((cell or {}).get("colSpan", 1), c, table["columns"], data[2]),
                    ):
                        band = axis[start:start + int(span)]
                        if any(id_ in hidden for id_ in band) and not all(id_ in hidden for id_ in band):
                            split = True
            if split:
                continue
            lines[i] = ""
    return "".join(lines)
