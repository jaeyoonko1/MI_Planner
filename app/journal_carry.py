"""V-041: unfinished checkbox lines of earlier days offered on today's journal.

A line linked to an issue (`→ 할일 #id`) is moved with the issue's planned day (the same path as a date
drag, so the line, the issue and V-019/V-026 links stay one truth). A plain line is copied to today and the
original keeps its text with a `· 보류 → M/D` note, so it is never offered twice and nothing is lost.
"""
from __future__ import annotations

import re
import sqlite3
from contextlib import ExitStack
from datetime import date, timedelta
from typing import Any

from app import journal, journal_links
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
    months: dict[str, dict | None] = {}
    for back in range(1, LOOKBACK_DAYS + 1):
        day = (end - timedelta(days=back)).isoformat()
        for index, raw in enumerate(docs.lines(day)):
            p = _open(raw)
            if not p or (p["id"] is not None and p["id"] in seen_ids):
                continue
            title = journal_links.clean_title(p["title"])
            if p["id"] is None and title.casefold() in seen_titles:
                continue
            month = day[:7]
            if month not in months:
                months[month] = journal.saved_snapshot(vault, month)
            items.append({"day": day, "index": index, "title": title, "id": p["id"], "sym": p["sym"],
                          "expected_revision": months[month]["revisions"][day]})
            if len(items) >= LIMIT:
                return items
    return items


def carry(vault: Vault, conn: sqlite3.Connection, today: str, picks: list[dict[str, Any]]) -> dict[str, Any]:
    """Bring the picked lines to `today` as ONE unit of work: every journal file and every issue
    change applies, or (on any failure) the files are restored, the DB rolls back and the error is raised.
    The caller holds `vault.content_lock()`. Returns {carried, skipped, days} (days = changed bodies)."""
    end = _day(today)
    earliest = end - timedelta(days=LOOKBACK_DAYS)
    carried: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    wanted: list[dict[str, Any]] = []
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
        wanted.append({"day": when.isoformat(), "index": key[1], "expected_revision": pick.get("expected_revision")})
    read = journal_links._Docs(vault)
    plain: list[tuple[dict[str, Any], dict[str, Any]]] = []
    linked: list[tuple[dict[str, Any], dict[str, Any], dict[str, Any]]] = []
    for pick in wanted:
        expected = pick.pop("expected_revision")
        try:
            journal.require_day_revision(vault, pick["day"], expected)
        except journal.DayConflict as e:
            skipped.append({**pick, "reason": str(e) if e.status == 428 else "줄이 바뀌었어요"})
            continue
        lines = read.lines(pick["day"])
        p = _open(lines[pick["index"]]) if 0 <= pick["index"] < len(lines) else None
        if p is None:
            skipped.append({**pick, "reason": "줄이 바뀌었어요"})
        elif p["id"] is None:
            plain.append((pick, p))
        else:
            try:
                task = repo.get(conn, p["id"])
            except repo.TaskError as e:
                skipped.append({**pick, "reason": f"옮기지 못했어요 · {e}"})
                continue
            if task.get("planned_date") == today:
                skipped.append({**pick, "reason": "이미 오늘 할일이에요"})
            else:
                linked.append((pick, p, task))
    if not plain and not linked:
        return {"carried": carried, "skipped": skipped, "days": {}}

    days: dict[str, str] = {}
    with ExitStack() as rollback:
        try:
            conn.execute("BEGIN IMMEDIATE")  # one DB transaction for every issue change
            moved = [(pick, p, before, repo.update_in_transaction(conn, p["id"], {"planned_date": today}))
                     for pick, p, before in linked]
            if plain:
                docs = journal_links._Docs(vault)
                note = f" · 보류 → {end.month}/{end.day}"
                today_lines = list(docs.lines(today))
                titles = {journal_links.clean_title(q["title"]).casefold()
                          for q in map(journal_links.parse_line, today_lines) if q and q["sym"] != "x"}
                marks: dict[str, list[str]] = {}
                for pick, p in sorted(plain, key=lambda x: (x[0]["day"], x[0]["index"])):
                    title = journal_links.clean_title(p["title"])
                    if title.casefold() in titles:
                        skipped.append({**pick, "reason": "이미 오늘 있어요"})
                        continue
                    today_lines.append(f"- [{p['sym']}] {p['title'].strip()}")
                    marked = marks.setdefault(pick["day"], list(docs.lines(pick["day"])))
                    marked[pick["index"]] = marked[pick["index"]] + note  # only appended
                    titles.add(title.casefold())
                    carried.append({**pick, "title": title, "id": None, "moved": False})
                if carried:
                    docs.put(today, today_lines)
                    for day, lines in marks.items():
                        docs.put(day, lines)
                    days.update(docs.flush(rollback))
            for pick, p, before, after in moved:
                days.update(journal_links.after_task_change(vault, before, after, rollback=rollback))
                carried.append({**pick, "title": journal_links.clean_title(p["title"]), "id": p["id"], "moved": True})
            conn.commit()
        except BaseException:
            conn.rollback()
            raise  # leaving the with-block restores every written file
        rollback.pop_all()
    return {"carried": carried, "skipped": skipped, "days": days}
