"""Local browser rendezvous for Pulse navigation and verified recent visits."""
from __future__ import annotations

import re
from dataclasses import dataclass, replace
from secrets import token_urlsafe
from threading import Lock
from time import monotonic, time

from app import journal
from app.vault import Vault, VaultError

TABS = {"tree": "업무 구조", "classes": "분류 관리", "rules": "페이지 위치 규칙"}
LINKS = {"home": ("#/", "MI Planner 열기"), "today": ("#/today", "오늘 일지"),
         "structure": ("#/structure", "업무 구조")}
TICKET_TTL_SECONDS = 60


@dataclass
class Ticket:
    source: str
    profile: str
    command: dict
    expires: float
    reuse: bool = False
    offered: float = 0
    claim_result: str | None = None
    redeemed: bool = False
    deferred_launch: bool = False


class BrowserBridge:
    def __init__(self) -> None:
        self._lock = Lock()
        self._tickets: dict[str, Ticket] = {}
        self._recent: dict[tuple[str, str], list[dict]] = {}
        self._launches: dict[tuple[str, str], str] = {}

    def _prune(self, now: float) -> None:
        self._tickets = {token: ticket for token, ticket in self._tickets.items() if ticket.expires > now}
        self._launches = {key: token for key, token in self._launches.items() if token in self._tickets}

    def _pending_offer(self, source: str, profile: str, now: float) -> tuple[str, Ticket] | None:
        return next(((token, ticket) for token, ticket in self._tickets.items()
                     if ticket.reuse and ticket.claim_result is None and ticket.expires > now
                     and (ticket.source, ticket.profile) == (source, profile)), None)

    def issue(self, source: str, profile: str, command: dict, *, reuse: bool = False) -> str:
        with self._lock:
            now = monotonic()
            self._prune(now)
            deferred = reuse and (source, profile) in self._launches
            if reuse and (offer := self._pending_offer(source, profile, now)):
                token, ticket = offer
                if ticket.command == command and ticket.deferred_launch == deferred:
                    return token
                del self._tickets[token]
            if len(self._tickets) >= 64:
                raise VaultError("Pulse 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.", 429)
            token = token_urlsafe(32)
            self._tickets[token] = Ticket(source, profile, command, now + TICKET_TTL_SECONDS,
                                          reuse, now, deferred_launch=deferred)
            return token

    def offer(self, source: str, profile: str) -> tuple[str, dict, bool] | None:
        with self._lock:
            now = monotonic()
            if pending := self._pending_offer(source, profile, now):
                token, ticket = pending
                target = {"kind": "home"} if ticket.command["kind"] == "connect" else ticket.command
                return token, target, now - ticket.offered >= 0.7
            return None

    def claim(self, source: str, profile: str, token: str, *, busy: bool = False) -> str:
        with self._lock:
            ticket = self._tickets.get(token)
            if (not ticket or ticket.source != source or ticket.profile != profile or not ticket.reuse
                    or ticket.claim_result is not None or ticket.expires <= monotonic()):
                return "gone"
            ticket.claim_result = "busy" if busy else "accepted"
            if launch := self._launches.get((source, profile)):
                # Keep the start lease until its deadline, but retire its older destination.
                self._tickets[launch].redeemed = True
            return ticket.claim_result

    def complete(self, source: str, profile: str, token: str, result: str) -> str:
        with self._lock:
            ticket = self._tickets.get(token)
            if (not ticket or ticket.source != source or ticket.profile != profile
                    or ticket.claim_result != "accepted" or ticket.expires <= monotonic()
                    or (result in {"foreground", "background"} and not ticket.redeemed)):
                return "gone"
            ticket.claim_result = result
            return result

    def fallback(self, source: str, profile: str, token: str, *, allow_launch: bool = True,
                 launch_failed: bool = False) -> str:
        with self._lock:
            self._prune(monotonic())
            ticket = self._tickets.get(token)
            if not ticket or (ticket.source, ticket.profile) != (source, profile):
                return "gone"
            key = source, profile
            launch = self._launches.get(key)
            if launch_failed:
                if launch != token:
                    return "gone"
                del self._launches[key]
                del self._tickets[token]
                return "launch_failed"
            if not ticket.reuse:
                return "already_requested" if launch == token else "gone"
            if ticket.claim_result is not None:
                return ticket.claim_result
            if not allow_launch:
                return "waiting"
            if launch:
                return "already_requested"
            if ticket.deferred_launch:
                # An action taken during a prior launch can still use an existing tab.
                # Starting a new browser tab requires a fresh action after the lease.
                return "retry_required"
            self._launches[key] = token
            ticket.reuse = False
            return "launch"

    def redeem(self, source: str, profile: str | None, token: str) -> Ticket:
        with self._lock:
            now = monotonic()
            ticket = self._tickets.get(token)
            if (ticket is None or ticket.source != source or ticket.expires <= now
                    or ticket.redeemed or (ticket.reuse and ticket.claim_result != "accepted")):
                raise VaultError("열기 요청이 만료됐어요. Pulse에서 다시 선택하세요.", 404)
            if ticket.command["kind"] != "connect" and ticket.profile != profile:
                raise VaultError("Pulse에 연결한 브라우저 프로필에서 다시 열어 주세요.", 403)
            key = source, ticket.profile
            if self._launches.get(key) == token:
                del self._launches[key]
                if pending := self._pending_offer(*key, now):
                    latest_token, latest = pending
                    if ticket.command["kind"] != "connect":
                        # A navigation token cannot acquire the power to pair a browser.
                        command = {"kind": "home"} if latest.command["kind"] == "connect" else latest.command
                        ticket = replace(ticket, command=command)
                        del self._tickets[latest_token]
                    elif latest.command["kind"] == "connect":
                        del self._tickets[latest_token]
            if ticket.reuse:
                ticket.redeemed = True  # Keep the claim until the tab acknowledges the rendered route.
            else:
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
