"""Local browser rendezvous for Pulse navigation and verified recent visits."""
from __future__ import annotations

import re
from dataclasses import dataclass
from secrets import token_urlsafe
from threading import Lock
from time import monotonic, time

from app import journal
from app.vault import Vault, VaultError

TABS = {"tree": "업무 구조", "classes": "분류 관리", "rules": "페이지 위치 규칙"}
LINKS = {"home": ("#/", "MI Planner 열기"), "today": ("#/today", "오늘 일지"),
         "structure": ("#/structure", "업무 구조")}


@dataclass
class Ticket:
    source: str
    profile: str
    command: dict
    expires: float


class BrowserBridge:
    def __init__(self) -> None:
        self._lock = Lock()
        self._tickets: dict[str, Ticket] = {}
        self._recent: dict[tuple[str, str], list[dict]] = {}

    def issue(self, source: str, profile: str, command: dict) -> str:
        now = monotonic()
        with self._lock:
            self._tickets = {k: v for k, v in self._tickets.items() if v.expires > now}
            if len(self._tickets) >= 64:
                raise VaultError("Pulse 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.", 429)
            token = token_urlsafe(32)
            self._tickets[token] = Ticket(source, profile, command, now + 60)
            return token

    def redeem(self, source: str, profile: str | None, token: str) -> Ticket:
        with self._lock:
            ticket = self._tickets.get(token)
            if ticket is None or ticket.source != source or ticket.expires <= monotonic():
                raise VaultError("열기 요청이 만료됐어요. Pulse에서 다시 선택하세요.", 404)
            if ticket.command["kind"] != "connect" and ticket.profile != profile:
                raise VaultError("Pulse에 연결한 브라우저 프로필에서 다시 열어 주세요.", 403)
            del self._tickets[token]
            return ticket

    def update_recent(self, source: str, profile: str, entries: list[dict]) -> None:
        with self._lock:
            key = source, profile
            if key not in self._recent and len(self._recent) >= 32:
                self._recent.pop(next(iter(self._recent)))
            self._recent[key] = entries

    def recent(self, source: str, profile: str) -> list[dict] | None:
        now = time() * 1000
        with self._lock:
            entries = self._recent.get((source, profile))
            if entries is None:
                return None
            return [entry for entry in entries if now - 30 * 24 * 60 * 60 * 1000 < entry["at"] <= now]


def _find_uid(vault: Vault, uid: str) -> str | None:
    pending = vault.tree(include_page_identity=True)
    match = None
    while pending:
        node = pending.pop()
        if node.get("page_uid") == uid:
            if match is not None:
                return None
            match = node["path"]
        pending.extend(node["children"])
    return match


def _matching_page(vault: Vault, entry: dict, *, follow_uid: bool) -> dict:
    uid, created, kind = entry.get("page_uid"), entry.get("created"), entry["kind"]
    types = {"note": "note", "month": "journal", "evaluation": "board"}
    candidates = [entry["path"]]
    with vault.content_lock():
        for path in candidates:
            expected = vault.root.resolve() / path
            if expected.resolve().as_posix() != expected.as_posix():
                raise VaultError("문서의 보관 위치가 바뀌었어요.", 404)
            try:
                page = vault.read(path)
            except VaultError as error:
                if error.status != 404:
                    raise
            else:
                meta = page["meta"]
                match = uid == meta.get("page_uid") if uid else bool(created) and created == meta.get("created")
                if match and page["path"] == path and meta.get("type") == types[kind]:
                    return page
            if len(candidates) == 1 and uid and follow_uid:
                moved = _find_uid(vault, uid)
                if moved and moved != path:
                    candidates.append(moved)
    raise VaultError("문서가 이동했거나 삭제됐어요. MI Planner에서 확인해 주세요.", 404)


def destination(vault: Vault, entry: dict, *, follow_uid: bool = True) -> dict:
    kind = entry["kind"]
    if kind == "structure":
        tab = entry.get("tab") or "tree"
        if tab in TABS:
            return {"kind": kind, "tab": tab, "label": TABS[tab]}
    if kind in {"home", "today"}:
        return {"kind": kind, "label": LINKS[kind][1]}
    if kind == "week" and entry.get("start"):
        start = journal.parse_day(entry["start"])
        return {"kind": kind, "start": start, "label": f"주간 일지 {start}"}
    if kind in {"note", "month", "evaluation"}:
        page = _matching_page(vault, entry, follow_uid=follow_uid and kind != "month")
        meta, path = page["meta"], page["path"]
        result = {"kind": kind, "path": path, "page_uid": meta.get("page_uid"),
                  "created": meta.get("created"), "label": meta["title"]}
        if kind == "month":
            month = path.rsplit("/", 1)[-1]
            if path != journal.month_path(month):
                raise VaultError("월간 일지 원본을 확인할 수 없어요.", 404)
            result["month"] = month
        elif kind == "evaluation":
            if meta.get("eval_id") != entry.get("evaluation_id"):
                raise VaultError("평가 연결이 바뀌었어요.", 404)
            for key in ("evaluation_id", "cell_id"):
                result[key] = entry[key]
        return result
    raise VaultError("이 Pulse 항목을 열 수 없어요.", 400)


def safe_path(path: str) -> bool:
    return bool(path) and not re.search(r"[\\:\x00-\x1f]", path) and all(
        part not in {"", ".", ".."} for part in path.split("/")
    )
