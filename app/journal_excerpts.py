"""Copy saved journal ranges into a regular note and resolve their source links."""
from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Any

from app import journal
from app.vault import Vault, VaultError, content_revision
from app.vault_content import replace_content

_INLINE = re.compile(
    r"(?P<ticks>`+)(?!`).*?(?<!`)(?P=ticks)(?!`)|\\.|!\[[^\]\n]*\]\((?P<file>files/[^)\s/\\]+)\)"
)
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_LIST = re.compile(r"^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]|$)")


def read_day(vault: Vault, day: date) -> str:
    key = day.isoformat()
    return journal.parse(journal.read_saved_month_body(vault, key[:7]))[1].get(key, "")


def _context(lines: list[str], start: int, end: int) -> tuple[str | None, str | None]:
    return (
        content_revision(lines[start - 1]) if start else None,
        content_revision(lines[end]) if end < len(lines) else None,
    )


def _positions(lines: list[str], width: int, digest: str, context: tuple) -> list[int]:
    matches = []
    for start in range(len(lines) - width + 1):
        end = start + width
        if _context(lines, start, end) == context and content_revision("\n".join(lines[start:end])) == digest:
            matches.append(start)
            if len(matches) == 2:
                break
    return matches


def _anchor(lines: list[str], start: int, end: int, revision: str, day: str) -> dict:
    digest = content_revision("\n".join(lines[start:end]))
    context = _context(lines, start, end)
    return {
        "date": day, "start": start, "width": end - start, "revision": revision,
        "digest": digest, "context": context,
        "unique": len(_positions(lines, end - start, digest, context)) == 1,
    }


def _copy_block(lines: list[str], month: str) -> str:
    """Qualify rendered images with the source month and keep literal examples intact."""
    fence = None
    comment = False
    out = []

    def qualify_image(match: re.Match[str]) -> str:
        file = match["file"]
        if not file:
            return match[0]
        prefix = match[0][:match.start("file") - match.start()]
        return f"{prefix}files/.journal-{month}/{file[6:]})"

    for line in lines:
        marker = _FENCE.match(line)
        if fence:
            out.append(line)
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
        elif comment or line.lstrip().startswith("<!--"):
            out.append(line)
            comment = "-->" not in line
        elif marker:
            fence = marker[1]
            out.append(line)
        else:
            out.append(_INLINE.sub(qualify_image, line))
    # A malformed block at the end of a day must not swallow another day's source link.
    if fence or comment:
        out.extend(["", fence or "-->"])
    return "\n".join(out)


def _receipt_path(vault: Vault, request_id: str) -> Path:
    return vault.root / ".journal-excerpts" / f"{request_id}.json"


def _read_receipt(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None


def _save_receipt(path: Path, receipt: dict) -> None:
    path.parent.mkdir(exist_ok=True)
    replace_content(path, json.dumps(receipt, ensure_ascii=False).encode("utf-8"))


def _find_page(vault: Vault, request_id: str, hint: str | None) -> str | None:
    if hint and vault.exists(hint) and vault.read(hint)["meta"].get("journal_excerpt_id") == request_id:
        return hint
    stack = vault.tree()
    while stack:
        node = stack.pop()
        if vault.read(node["path"])["meta"].get("journal_excerpt_id") == request_id:
            return node["path"]
        stack.extend(node["children"])
    return None


def _in_trash(vault: Vault, request_id: str) -> bool:
    # Only needed to recover an interrupted receipt after the page was published.
    for meta in vault.trash.rglob("_page.json"):
        if json.loads(meta.read_text(encoding="utf-8")).get("journal_excerpt_id") == request_id:
            return True
    return False


def create_note(
    vault: Vault,
    request_id: str,
    parent: str,
    title: str,
    picks: list[dict[str, Any]],
    check_destination: Callable[[str, str], None],
) -> dict:
    parent = parent.strip("/")
    title = unicodedata.normalize("NFC", title.strip())
    spans = {}
    for pick in picks:
        key = pick["date"].isoformat(), pick["startLine"], pick["endLine"]
        revision = pick["dayRevision"]
        if spans.setdefault(key, revision) != revision:
            raise VaultError("같은 문단의 저장 버전이 달라요. 문단을 다시 선택하세요.", 409)
    ordered = sorted((*key, revision) for key, revision in spans.items())
    fingerprint = content_revision(json.dumps([parent, title, ordered], ensure_ascii=False))
    receipt_path = _receipt_path(vault, request_id)

    with vault.content_lock():
        receipt = _read_receipt(receipt_path)
        if receipt:
            if receipt["fingerprint"] != fingerprint:
                raise VaultError("같은 저장 요청에 다른 제목, 위치 또는 문단을 사용할 수 없어요.", 409)
            if path := _find_page(vault, request_id, receipt.get("path")):
                if receipt.get("path") != path:
                    _save_receipt(receipt_path, {**receipt, "path": path})
                return {"created": False, "path": path}
            if receipt.get("path") or _in_trash(vault, request_id):
                raise VaultError("이 요청으로 만든 페이지는 이미 삭제됐어요.", 409)

        check_destination(parent, title)
        days = {}
        groups: list[tuple[str, int, list[str], list[str]]] = []
        anchors = []
        for day, start, end, revision in ordered:
            if day not in days:
                body = read_day(vault, date.fromisoformat(day))
                days[day] = (content_revision(body), body.split("\n"))
            current, lines = days[day]
            if revision != current:
                raise VaultError(f"{day} 일지가 바뀌었어요. 해당 날짜의 문단을 다시 선택하세요.", 409)
            if not 0 <= start < end <= len(lines) or not any(line.strip() for line in lines[start:end]):
                raise VaultError("저장된 일지에서 선택한 문단을 찾을 수 없어요.", 400)
            link = f"[{day} 원문 보기 · {start + 1}행](#/journal-source/{day}/{request_id}/{len(anchors)})"
            if (groups and groups[-1][:2] == (day, start)
                    and all(_LIST.match(line) for line in [groups[-1][3][-1], lines[start]])):
                _, _, links, selected = groups[-1]
                links.append(link)
                selected.extend(lines[start:end])
                groups[-1] = day, end, links, selected
            else:
                groups.append((day, end, [link], lines[start:end]))
            anchors.append(_anchor(lines, start, end, revision, day))

        blocks = ["\n\n".join([*links, _copy_block(lines, day[:7])]) for day, _, links, lines in groups]
        # Record the identity before publishing. The page marker recovers a crash between
        # publication and the completed receipt, including a page that was moved or trashed.
        receipt = {"fingerprint": fingerprint, "anchors": anchors}
        _save_receipt(receipt_path, receipt)
        page = vault.create(parent, title, extra_meta={"journal_excerpt_id": request_id},
                            content="\n\n".join(blocks) + "\n")
        _save_receipt(receipt_path, {**receipt, "path": page["path"]})
        return {"created": True, "path": page["path"]}


def resolve_source(vault: Vault, day: date, request_id: str, index: int) -> dict:
    with vault.content_lock():
        body = read_day(vault, day)
        receipt = _read_receipt(_receipt_path(vault, request_id))
        anchors = receipt["anchors"] if receipt else []
        anchor = anchors[index] if 0 <= index < len(anchors) else None
        start = None
        if anchor and anchor["date"] == day.isoformat():
            if content_revision(body) == anchor["revision"]:
                start = anchor["start"]
            elif anchor["unique"]:
                matches = _positions(body.split("\n"), anchor["width"], anchor["digest"], tuple(anchor["context"]))
                if len(matches) == 1:
                    start = matches[0]
        return {"content": body, "startLine": start, "endLine": None if start is None else start + anchor["width"]}
