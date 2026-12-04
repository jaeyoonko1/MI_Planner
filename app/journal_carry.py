"""V-041: unfinished checkbox lines of earlier days offered on today's journal.

A line linked to an issue (`→ 할일 #id`) is moved with the issue's planned day (the same path as a date
drag, so the line, the issue and V-019/V-026 links stay one truth). A plain line is copied to today and the
original keeps its text with a `· 보류 → M/D` note, so it is never offered twice and nothing is lost.
"""
from __future__ import annotations

import re
import sqlite3
from datetime import date, timedelta
from typing import Any

from app import journal_links
from app.repositories import tasks as repo
from app.vault import Vault, VaultError

LOOKBACK_DAYS = 14
LIMIT = 50
_HELD = re.compile(r"\s*·\s*보류 → \d{1,2}/\d{1,2}\s*$")
_OPEN = {" ", "*", "!"}


def _day(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        raise VaultError("날짜 형식은 YYYY-MM-DD 이어야 합니다.") from None


def _open(raw: str) -> dict[str, Any] | None:
    """The parsed line when it is an unfinished, not yet held checkbox line with a title."""
    p = journal_links.parse_line(raw)
    if not p or p["sym"] not in _OPEN or _HELD.search(p["title"]) or not journal_links.clean_title(p["title"]):
        return None
    return p


def candidates(vault: Vault, today: str) -> list[dict[str, Any]]:
    """Open lines of the last LOOKBACK_DAYS days before `today`, newest day first. Read-only."""
    end = _day(today)
    docs = journal_links._Docs(vault)
    here = [journal_links.parse_line(raw) for raw in docs.lines(today)]
    seen_ids = {p["id"] for p in here if p and p["id"] is not None}
    seen_titles = {journal_links.clean_title(p["title"]).casefold() for p in here if p and p["sym"] != "x"}
    items: list[dict[str, Any]] = []
    for back in range(1, LOOKBACK_DAYS + 1):
        day = (end - timedelta(days=back)).isoformat()
        for index, raw in enumerate(docs.lines(day)):
            p = _open(raw)
            if not p or (p["id"] is not None and p["id"] in seen_ids):
                continue
            title = journal_links.clean_title(p["title"])
            if p["id"] is None and title.casefold() in seen_titles:
                continue
            items.append({"day": day, "index": index, "title": title, "id": p["id"], "sym": p["sym"]})
            if len(items) >= LIMIT:
                return items
    return items


def carry(vault: Vault, conn: sqlite3.Connection, today: str, picks: list[dict[str, Any]]) -> dict[str, Any]:
    """Bring the picked lines to `today`. Returns {carried, skipped, days} (days = changed bodies)."""
    end = _day(today)
    earliest = end - timedelta(days=LOOKBACK_DAYS)
    carried: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    days: dict[str, str] = {}
    wanted = []
    for pick in picks:
        key = (pick.get("day"), pick.get("index"))
        if key in [(w["day"], w["index"]) for w in wanted]:
            continue
        try:
            when = _day(key[0])
        except VaultError:
            skipped.append({**pick, "reason": "날짜 오류"})
            continue
        if not earliest <= when < end or not isinstance(key[1], int):
            skipped.append({**pick, "reason": "가져올 수 없는 날짜"})
            continue
        wanted.append({"day": key[0], "index": key[1]})
    docs = journal_links._Docs(vault)
    todo: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for pick in wanted:
        lines = docs.lines(pick["day"])
        p = _open(lines[pick["index"]]) if 0 <= pick["index"] < len(lines) else None
        if p is None:
            skipped.append({**pick, "reason": "줄이 바뀌었어요"})
        else:
            todo.append((pick, p))
    # Plain lines first: moving a linked line removes it from its day and would shift every later index.
    # Today is written before the originals are marked, so a failed write never leaves a hold without its copy.
    plain = [(pick, p) for pick, p in todo if p["id"] is None]
    if plain:
        docs = journal_links._Docs(vault)
        note = f" · 보류 → {end.month}/{end.day}"
        today_lines = list(docs.lines(today))
        titles = {journal_links.clean_title(p["title"]).casefold() for p in map(journal_links.parse_line, today_lines) if p and p["sym"] != "x"}
        marks: dict[str, list[str]] = {}
        taken: list[dict[str, Any]] = []
        for pick, p in sorted(plain, key=lambda x: (x[0]["day"], x[0]["index"])):
            title = journal_links.clean_title(p["title"])
            if title.casefold() in titles:
                skipped.append({**pick, "reason": "이미 오늘 있어요"})
                continue
            today_lines.append(f"- [{p['sym']}] {p['title'].strip()}")
            marked = marks.setdefault(pick["day"], list(docs.lines(pick["day"])))
            marked[pick["index"]] = marked[pick["index"]] + note  # only appended: the rest of the line stays as is
            titles.add(title.casefold())
            taken.append({**pick, "title": title, "id": None, "moved": False})
        if taken:
            original_today = list(docs.lines(today))
            first = journal_links._Docs(vault)
            first.put(today, today_lines)
            days.update(first.flush())
            try:
                second = journal_links._Docs(vault)
                for day, lines in marks.items():
                    second.put(day, lines)
                days.update(second.flush())
            except Exception:
                undo = journal_links._Docs(vault)
                undo.put(today, original_today)
                undo.flush()
                raise
            carried.extend(taken)
    for pick, p in todo:
        if p["id"] is None:
            continue
        try:
            before = repo.get(conn, p["id"])
            if before.get("planned_date") == today:
                skipped.append({**pick, "reason": "이미 오늘 할일이에요"})
                continue
            after = repo.update(conn, p["id"], {"planned_date": today})
            days.update(journal_links.after_task_change(vault, before, after))
        except Exception as e:  # one issue failing must not undo the lines already brought over
            skipped.append({**pick, "reason": f"옮기지 못했어요 · {e}"})
            continue
        carried.append({**pick, "title": journal_links.clean_title(p["title"]), "id": p["id"], "moved": True})
    return {"carried": carried, "skipped": skipped, "days": days}
