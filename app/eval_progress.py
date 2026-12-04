"""Read-only board/list progress using the existing stage and wait-time contracts."""
from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from math import floor
from typing import Any

from app import eval_wait

UNASSIGNED = "__none__"


def summarize(cells: Iterable[Any], stages: list[dict[str, Any]], now: datetime) -> dict[str, Any]:
    counts = {UNASSIGNED: 0, **{stage['key']: 0 for stage in stages}}
    active = warned = 0
    last = stages[-1]['key'] if stages else None
    for cell in cells:
        if cell['excluded']:
            continue
        active += 1
        key = cell['stage_key'] if cell['stage_key'] in counts and cell['stage_key'] != UNASSIGNED else UNASSIGNED
        counts[key] += 1
        _, warning = eval_wait.cell_wait(cell, stages, cell['at'], cell['at_stage'], now)
        warned += int(warning > 0)
    done = counts.get(last, 0)
    return {'active': active, 'done': done, 'percent': floor(done / active * 100 + .5) if active else 0,
            'counts': counts, 'warned': warned, 'now': now.isoformat(timespec='seconds')}
