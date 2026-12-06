"""Monthly journal: one page per month, one `## YYYY-MM-DD` section per day.

Format (human/LLM readable, see SPEC 4.2):

    ## 2026-11-24
    - [ ] item
"""
from __future__ import annotations

import calendar
import json
import re
from contextlib import ExitStack
from datetime import date
from pathlib import Path
from uuid import uuid4

from app.inline_format import strip_inline
from app.journal_paths import JOURNAL_ROOT, MONTH
from app.vault import Vault, VaultError, content_revision

_DAY_HEADING = re.compile(r"^## (\d{4}-\d{2}-\d{2})\s*$")


# ---- pure text functions ---------------------------------------------------
def parse(text: str) -> tuple[str, dict[str, str]]:
    """Return (preamble, {iso_date: body}). Only date headings split sections,
    and headings inside code fences are ignored."""
    preamble: list[str] = []
    days: dict[str, list[str]] = {}
    current: list[str] = preamble
    in_fence = False
    for line in text.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
        m = None if in_fence else _DAY_HEADING.match(line)
        if m:
            current = days.setdefault(m.group(1), [])
        else:
            current.append(line)
    return _clean(preamble), {d: _clean(lines) for d, lines in days.items()}


def _clean(lines: list[str]) -> str:
    return "\n".join(lines).strip("\n")


def render(preamble: str, days: dict[str, str]) -> str:
    parts = [preamble] if preamble.strip() else []
    for day in sorted(days):
        body = days[day]
        parts.append(f"## {day}\n{body}" if body else f"## {day}")
    return "\n\n".join(parts) + "\n" if parts else ""


def set_day(text: str, day: str, body: str) -> str:
    """Replace one day's section; an empty body removes the section."""
    preamble, days = parse(text)
    body = body.strip("\n")
    if body.strip():
        days[day] = body
    else:
        days.pop(day, None)
    return render(preamble, days)


# ---- vault-backed operations ----------------------------------------------
def _split_month(month: str) -> tuple[int, int]:
    m = MONTH.fullmatch(month)
    if not m or not 1 <= int(m.group(1)) or not 1 <= int(m.group(2)) <= 12:
        raise VaultError("월 형식은 YYYY-MM 이어야 합니다.")
    return int(m.group(1)), int(m.group(2))


def month_path(month: str) -> str:
    year, _ = _split_month(month)
    return f"{JOURNAL_ROOT}/{year}/{month}"


def parse_day(day: str) -> str:
    try:
        return date.fromisoformat(day).isoformat()
    except ValueError:
        raise VaultError("날짜 형식은 YYYY-MM-DD 이어야 합니다.") from None


def ensure_month(vault: Vault, month: str, *, rollback: ExitStack | None = None) -> str:
    """Create 일지/<year>/<yyyy-mm> (and parents) if missing; return its path."""
    year, mm = _split_month(month)
    root, year_path, path = JOURNAL_ROOT, f"{JOURNAL_ROOT}/{year}", month_path(month)
    with vault.content_lock():
        if not vault.exists(root):
            created = vault.create("", JOURNAL_ROOT, "note")["path"]
            if rollback is not None:
                rollback.callback(vault.discard_created, [created])
        if not vault.exists(year_path):
            created = vault.create(root, str(year), "note")["path"]
            if rollback is not None:
                rollback.callback(vault.discard_created, [created])
        if vault.exists(path):
            _read_month_page(vault, path)
        else:
            created = vault.create(year_path, f"{year}년 {mm}월", "journal", folder_name=month)["path"]
            if rollback is not None:
                rollback.callback(vault.discard_created, [created])
    return path


def _read_month_page(vault: Vault, path: str) -> dict:
    page = vault.read(path)
    if page["meta"].get("type") != "journal":
        raise VaultError("월간 일지 경로에 일반 페이지가 있어요. 해당 페이지의 위치를 바꿔 주세요.", 409)
    return page


def read_saved_month_body(vault: Vault, month: str) -> str:
    path = month_path(month)
    return _read_month_page(vault, path)["content"] if vault.exists(path) else ""


def get_month(vault: Vault, month: str, *, include_identity: bool = False) -> dict:
    with vault.content_lock():
        path = ensure_month(vault, month)
        page = _read_month_page(vault, path)
        result = _snapshot(vault, page, month)
        if include_identity:
            meta = page["meta"]
            result["identity"] = {"path": path, "page_uid": meta.get("page_uid"), "created": meta.get("created")}
        return result


def saved_snapshot(vault: Vault, month: str) -> dict | None:
    path = month_path(month)
    return _snapshot(vault, _read_month_page(vault, path), month) if vault.exists(path) else None


def _snapshot(vault: Vault, page: dict, month: str) -> dict:
    _, days = parse(page["content"])
    meta = page["meta"]
    root = vault.root.resolve()
    identity = [str(root), root.stat().st_ino, meta.get("page_uid") or meta.get("created"), meta.get("journal_generation")]
    versions = meta.get("journal_day_versions", {})
    year, mm = _split_month(month)
    revisions = {}
    for dd in range(1, calendar.monthrange(year, mm)[1] + 1):
        day = date(year, mm, dd).isoformat()
        revisions[day] = content_revision(json.dumps([identity, day, versions.get(day), days.get(day)]))
    return {"month": month, "path": page["path"], "days": days, "revisions": revisions}


def draft_source(vault: Vault, db_path: Path) -> str:
    return source_identity(vault.root, db_path)


def source_identity(vault_path: Path, db_path: Path) -> str:
    paths = [vault_path.resolve(), db_path.resolve()]
    return content_revision(json.dumps([(str(path), path.stat().st_ino) for path in paths]))


class DayConflict(VaultError):
    def __init__(self, status: int, day: str, snapshot: dict | None) -> None:
        message = ("일지가 변경됐어요. 최신 원문과 미저장 초안을 확인하세요." if status == 409
                   else "이 앱 버전은 일지를 저장할 수 없어요. 입력 내용을 복사한 뒤 새로고침하세요.")
        super().__init__(message, status)
        self.latest = day_state(snapshot, day)


def day_state(snapshot: dict | None, day: str) -> dict:
    days = snapshot["days"] if snapshot else {}
    return {"date": day, "content": days.get(day, ""), "exists": day in days,
            "revision": snapshot["revisions"][day] if snapshot else None}


def require_day_revision(vault: Vault, day: str, expected: str | None) -> str:
    """Compare without creating a month. Caller holds the content lock through the write."""
    snapshot = saved_snapshot(vault, day[:7])
    if expected is None or snapshot is None or snapshot["revisions"][day] != expected:
        raise DayConflict(428 if expected is None else 409, day, snapshot)
    return snapshot["days"].get(day, "")


def write_month(vault: Vault, path: str, content: str, changes: dict[str, str], *,
                rollback: ExitStack | None = None) -> dict:
    page = _read_month_page(vault, path)
    before = parse(page["content"])[1]
    after = parse(content)[1]
    expected = before.copy()
    for day, body in changes.items():
        if body.strip():
            expected[day] = body
        else:
            expected.pop(day, None)
    if after != expected:
        raise VaultError("날짜 제목이나 닫히지 않은 코드 블록이 다른 날짜에 영향을 줄 수 있어요.")
    versions = dict(page["meta"].get("journal_day_versions", {}))
    for day in changes:
        if (day in before) != (day in after) or before.get(day) != after.get(day):
            versions[day] = uuid4().hex
    if content == page["content"]:
        return page
    return vault.write(path, content, content_revision(page["content"]), rollback=rollback,
                       extra_meta={"journal_day_versions": versions})


def read_existing_month(vault: Vault, month: str, page_uid: str | None, created: str | None) -> dict:
    path = month_path(month)
    with vault.content_lock():
        page = vault.read(path)
        meta = page["meta"]
        identity_matches = (page_uid == meta.get("page_uid") if page_uid else
                            bool(created) and created == meta.get("created"))
        if meta.get("type") != "journal" or not identity_matches:
            raise VaultError("원문 일지가 이동했거나 바뀌었어요.", 404)
    return {**_snapshot(vault, page, month), "meta": meta,
            "content_revision": content_revision(page["content"])}


_CHECKBOX = re.compile(r"^(\s*[-*]\s+\[)([ xX*!])(\]\s?)(.*)$")
LINK_MARK = "→ 할일 #"
_ID_LINK = re.compile(r"→ 할일 #(\d+)\s*$")


def promote_line(
    vault: Vault, day: str, line_index: int, create_task, find_existing=None, *,
    rollback: ExitStack | None = None,
) -> dict:
    """Turn a checkbox line of `day` into a task and leave a link on the line.

    `create_task(spec) -> task dict` and `find_existing(title, day) -> task | None` are injected
    so this module stays DB-free. An open task with the same title already planned for that day
    is linked instead of duplicated; if that task already has a line on the day, promotion is refused.
    """
    try:
        d = date.fromisoformat(day)
    except ValueError:
        raise VaultError("날짜 형식은 YYYY-MM-DD 이어야 합니다.") from None
    month = f"{d.year:04d}-{d.month:02d}"
    path = ensure_month(vault, month)
    text = vault.read(path)["content"]
    _, days = parse(text)
    lines = days.get(day, "").split("\n")
    if not 0 <= line_index < len(lines):
        raise VaultError("해당 줄을 찾을 수 없습니다. 화면을 새로고침하세요.", 404)
    m = _CHECKBOX.match(lines[line_index])
    title = strip_inline(m.group(4)).strip() if m else ""
    if not m or not title:
        raise VaultError("체크박스 줄(- [ ] 내용)만 할일로 만들 수 있습니다.")
    if LINK_MARK in m.group(4):
        raise VaultError("이미 할일로 만든 줄입니다.")
    mark = m.group(2).lower()
    task = find_existing(title, day) if find_existing else None
    reused = task is not None
    if reused:
        linked = {int(x.group(1)) for ln in lines if (x := _ID_LINK.search(ln))}
        if task["id"] in linked:
            raise VaultError("이 날짜 일지에 같은 할일이 이미 연결되어 있습니다.", 409)
    else:
        task = create_task({
            "title": title, "planned_date": day,
            "status": "done" if mark == "x" else "todo",
            "mark": {"*": "star", "!": "urgent"}.get(mark),
            **({"priority": 1} if mark == "!" else {}),
        })
    symbol = "x" if task["status"] == "done" else m.group(2)
    lines[line_index] = f"{m.group(1)}{symbol}{m.group(3)}{m.group(4).strip()} {LINK_MARK}{task['id']}"
    body = "\n".join(lines)
    write_month(vault, path, set_day(text, day, body), {day: body}, rollback=rollback)
    return {"task": task, "reused": reused, **get_month(vault, month)}


def put_day(vault: Vault, month: str, dd: int, content: str, *, rollback: ExitStack | None = None) -> dict:
    year, mm = _split_month(month)
    if not 1 <= dd <= calendar.monthrange(year, mm)[1]:
        raise VaultError("해당 월에 없는 날짜입니다.")
    day = date(year, mm, dd).isoformat()
    path = ensure_month(vault, month)
    content = "\n".join(content.splitlines()).strip("\n")
    with vault.content_lock():
        text = set_day(vault.read(path)["content"], day, content)
        return _snapshot(vault, write_month(vault, path, text, {day: content}, rollback=rollback), month)
