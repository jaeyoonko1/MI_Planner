from __future__ import annotations

import re
import sqlite3
import sys
import unicodedata
from collections import Counter, OrderedDict
from datetime import date, datetime, timedelta
from functools import lru_cache
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from threading import Lock
from typing import Callable, Iterator

from app.wiki_syntax import decode_wiki, wiki_end
from app import excel_table_search, issue_pages, journal, search_attachments
from app.inline_format import strip_inline
from app.repositories import tasks
from app.search_file_version import change_token
from app.vault import Vault, VaultError, content_revision

_TOKEN = re.compile(r"<!--|\\\[\[|\\.|(?P<ticks>\x60+)(?!\x60).*?(?<!\x60)(?P=ticks)(?!\x60)|\[\[")
_FENCE = re.compile(r"^ {0,3}(\x60{3,}|~{3,})(.*)$")
_NOTE_RAW_LINE = re.compile(r"^(?: {0,3}>|#{4,}(?:[ \t]|$))")
_NOTE_BLOCK_START = re.compile(r"^(?:#{1,3}[ \t]+|[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]|$))")
_TABLE_DELIMITER = re.compile(r":?-+:?")
_TABLE_PIPE = re.compile(r"(?<!\\)(?:\\\\)*\|")



def _key(value: str) -> str:
    return unicodedata.normalize("NFC", value.strip()).lower()


def _pages(nodes: list[dict]) -> Iterator[dict]:
    for node in nodes:
        yield node
        yield from _pages(node["children"])


def _read_page(vault: Vault, path: str) -> dict | None:
    try:
        return vault.read(path)
    except (VaultError, FileNotFoundError, UnicodeError):
        return None


def _body(vault: Vault, path: str) -> str:
    page = _read_page(vault, path)
    return page["content"] if page else ""


class _HtmlText(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self.hidden: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style"}:
            self.hidden = tag

    def handle_endtag(self, tag: str) -> None:
        if tag == self.hidden:
            self.hidden = None

    def handle_data(self, data: str) -> None:
        if self.hidden is None:
            self.parts.append(data)


_FORMAT_HINT = re.compile(r"[*~<\\]")


def _markdown_plain(text: str) -> str:
    # Inline formatting (V-003) must not split a word the user searches for.
    return "\n".join(strip_inline(line, note_sizes=True) if _FORMAT_HINT.search(line) else line for line in text.split("\n"))


def _plain(text: str, kind: str) -> str:
    if kind != "html":
        return excel_table_search.project(text, _markdown_plain)
    parser = _HtmlText()
    parser.feed(text)
    parser.close()
    return " ".join(parser.parts)


class _PageTextCache:
    """Bound retained projections by bytes, including large rich-text pages."""

    max_bytes = 32 * 1024 * 1024

    def __init__(self) -> None:
        self.entries: OrderedDict[Path, tuple[tuple, str]] = OrderedDict()
        self.bytes_used = 0
        self.lock = Lock()

    def _lookup(self, path: Path, version: tuple) -> str | None:
        with self.lock:
            cached = self.entries.get(path)
            if cached and cached[0] == version:
                self.entries.move_to_end(path)
                return cached[1]
        return None

    def read(self, path: Path, kind: str, uid: str) -> str:
        for _ in range(2):
            with path.open("rb") as stream:
                before = change_token(stream.fileno())
                if before is not None:
                    version = (uid, kind, before)
                    cached = self._lookup(path, version)
                    if cached is not None:
                        return cached
                content = stream.read()
                if before is None:
                    version = (uid, kind, sha256(content).digest())
                    cached = self._lookup(path, version)
                    if cached is not None:
                        return cached
                    break
                if before == change_token(stream.fileno()):
                    break
        else:
            # Never cache bytes read across successive changes under either version.
            raise tasks.TaskError("검색 중에 페이지가 변경됐어요. 다시 검색해 주세요.", 409)
        text = _plain(content.decode("utf-8"), kind)
        size = sys.getsizeof(text)
        if size > self.max_bytes:
            return text
        with self.lock:
            previous = self.entries.pop(path, None)
            if previous:
                self.bytes_used -= sys.getsizeof(previous[1])
            self.entries[path] = (version, text)
            self.bytes_used += size
            while self.bytes_used > self.max_bytes or len(self.entries) > 4096:
                _, (_, removed) = self.entries.popitem(last=False)
                self.bytes_used -= sys.getsizeof(removed)
        return text


_task_page_text = _PageTextCache()


def _pending_legacy_paths(vault: Vault, conn: sqlite3.Connection) -> dict[int, str]:
    """Read the frozen migration candidates; completed and reused issue identities are ineligible."""
    pending = dict(conn.execute(
        "SELECT t.id,t.page_path FROM issue_page_legacy_backfill b "
        "JOIN tasks t ON t.id=b.issue_id AND t.issue_uid=b.issue_uid "
        "WHERE b.state='pending' AND t.default_page_uid IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM issue_page_links l WHERE l.issue_id=t.id "
        "AND l.is_default=1 AND l.page_uid!='')"
    ))
    if not pending:
        return {}
    paths: dict[int, list[str]] = {}
    for node in _pages(vault.tree()):
        tid = node["task_id"]
        if type(tid) is int and tid in pending:
            meta, _ = vault.body_source(node["path"])
            if issue_pages.legacy_marker_id(meta) == tid:
                paths.setdefault(tid, []).append(node["path"])
    return {
        tid: matches[0] for tid, matches in paths.items()
        if len(matches) == 1 and (not pending[tid] or pending[tid] == matches[0] or not vault.exists(pending[tid]))
    }


def task_list_body(vault: Vault, conn: sqlite3.Connection) -> Callable[[int, str], str]:
    """Resolve all registered links without reconciling task notes or modifying the vault."""
    links: dict[int, list[tuple[str, str, bool]]] = {}
    for tid, path, uid, primary in conn.execute(
        "SELECT issue_id,page_path,page_uid,is_default FROM issue_page_links WHERE page_uid != ''"
    ):
        links.setdefault(tid, []).append((path, uid, bool(primary)))

    pending_paths = _pending_legacy_paths(vault, conn)

    @lru_cache(maxsize=32)
    def linked_text(path: str, uid: str, legacy_id: int | None = None) -> str | None:
        try:
            meta, source = vault.body_source(path)
            if legacy_id is not None:
                if issue_pages.legacy_marker_id(meta) != legacy_id:
                    return None
            elif meta.get("page_uid") != uid:
                return None
            return _task_page_text.read(source, meta.get("type", "note"), uid)
        except (VaultError, FileNotFoundError, UnicodeError):
            return None

    def body(task_id: int, note: str) -> str:
        texts = []
        has_live_default = False
        for path, uid, primary in links.get(task_id, ()):
            text = linked_text(path, uid)
            if text is not None:
                texts.append(text)
                has_live_default |= primary
        if task_id in pending_paths:
            text = linked_text(pending_paths[task_id], "", task_id)
            if text is not None:
                texts.append(text)
                has_live_default = True
        if note and not has_live_default:
            texts.append(_plain(note, "note"))
        return "\n".join(texts)

    return body


def _match(title: str, detail: str, body: str, query: str) -> tuple[int, str] | None:
    title_key = _key(title)
    if title_key == query:
        return 0, ""
    if title_key.startswith(query):
        return 1, ""
    if query in title_key:
        return 2, ""
    if query in _key(detail):
        return 3, ""
    text = unicodedata.normalize("NFC", " ".join(body.split()))
    index = text.lower().find(query)
    if index < 0:
        return None
    start = max(index - 36, 0)
    end = min(index + len(query) + 66, len(text))
    return 4, ("…" if start else "") + text[start:end] + ("…" if end < len(text) else "")


def _results(found: list[tuple[int, dict]], limit: int) -> list[dict]:
    found.sort(key=lambda entry: (entry[0], _key(entry[1]["title"]), entry[1].get("path") or ""))
    return [item for _, item in found[:limit]]


def _journal_matches(page: dict, query: str) -> Iterator[tuple[tuple[int, int], dict]]:
    path, meta = page["path"], page["meta"]
    uid, created = meta.get("page_uid"), meta.get("created")
    if meta.get("type") != "journal" or not (uid or created):
        return
    _, days = journal.parse(page["content"])
    for day, body in days.items():
        try:
            when = date.fromisoformat(day)
        except ValueError:
            continue
        if path != journal.month_path(day[:7]) or not body.strip():
            continue
        match = _match(day, "", _plain(body, "journal"), query)
        if match:
            score, snippet = match
            yield (score, -when.toordinal()), {
                "date": day, "path": path, "page_uid": uid, "created": created, "snippet": snippet,
            }


def search(
    vault: Vault, conn: sqlite3.Connection, query: str, limit: int, *,
    include_journal: bool = False, include_attachments: bool = False,
    include_page_identity: bool = False, include_task_identity: bool = False,
) -> dict:
    results: dict[str, list[dict]] = {"pages": [], "tasks": []}
    if include_journal:
        results["journal"] = []
    if include_attachments:
        results["attachments"] = []
    query = _key(query)
    if not query:
        return results

    all_tasks = tasks.list_tasks(conn)
    owners = {task["id"]: task for task in all_tasks} if include_task_identity else {}
    page_hits: list[tuple[int, dict]] = []
    journal_hits: list[tuple[tuple[int, int], dict]] = []
    attachment_hits: list[tuple[tuple[int, str, str], dict]] = []
    attachment_root = vault.root.resolve() if include_attachments else None
    linked: dict[int, tuple[str, str]] = {}
    for page in _pages(vault.tree(include_page_identity=include_page_identity)):
        path, title, kind = page["path"], page["title"], page["type"]
        record = _read_page(vault, path)
        body = _plain(record["content"] if record else "", kind)
        if include_journal and kind == "journal" and record:
            journal_hits.extend(_journal_matches(record, query))
        if attachment_root is not None and record:
            for name, status in search_attachments.page_attachment_names(attachment_root, path):
                match = _match(name, "", "", query)
                if match:
                    attachment_hits.append(((match[0], _key(name), path), {"name": name, "path": path, "status": status}))
        owner = page["task_id"]
        if include_task_identity:
            meta = record["meta"] if record else {}
            owner = issue_pages.default_task_id(meta, owners.get(meta.get("task_id")))
        if owner is not None:
            linked[owner] = (path, body)
        match = _match(title, path, body, query)
        if match:
            score, snippet = match
            hit = {"title": title, "path": path, "type": kind, "snippet": snippet}
            if include_page_identity:
                hit.update(page_uid=page["page_uid"], created=page["created"])
            if include_task_identity:
                hit["task_id"] = owner
            page_hits.append((score, hit))

    task_hits: list[tuple[int, dict]] = []
    for task in all_tasks:
        tid, title = task["id"], task["title"]
        if tid in linked:
            path, body = linked[tid]
        else:
            path, body = None, excel_table_search.project(task.get("note") or "")
        match = _match(title, f"#{tid} {path or ''}", body, query)
        if match:
            score, snippet = match
            task_hits.append((score, {"id": tid, "title": title, "path": path, "snippet": snippet}))
    results.update(pages=_results(page_hits, limit), tasks=_results(task_hits, limit))
    if include_journal:
        journal_hits.sort(key=lambda hit: hit[0])
        results["journal"] = [item for _, item in journal_hits[:limit]]
    if include_attachments:
        attachment_hits.sort(key=lambda hit: hit[0])
        results["attachments"] = [item for _, item in attachment_hits[:limit]]
    return results


def _table_cells(line: str) -> tuple[list[str], int]:
    cells = []
    start = 0
    for match in _TABLE_PIPE.finditer(line):
        cells.append(line[start:match.end() - 1])
        start = match.end()
    pipes = len(cells)
    cells.append(line[start:])
    if line.lstrip().startswith("|"):
        cells = cells[1:]
    if pipes and not cells[-1].strip():
        cells = cells[:-1]
    return [cell.strip() for cell in cells], pipes


def _starts_note_block(line: str) -> bool:
    return bool(_FENCE.match(line) or _NOTE_RAW_LINE.match(line) or _NOTE_BLOCK_START.match(line)
                or line.lstrip().startswith("<!--"))


def _note_table_end(lines: list[str], index: int) -> int:
    # Match mdblocks.js and note-table-model.js: header detection and table continuation
    # differ for a pipe-led raw block and for a GFM table with a matching delimiter.
    line = lines[index]
    gfm = False
    if "|" in line and index + 1 < len(lines) and not _starts_note_block(line):
        delimiter = lines[index + 1]
        if delimiter and not line.startswith(("    ", "\t")) and not delimiter.startswith(("    ", "\t")):
            header, pipes = _table_cells(line)
            cells, _ = _table_cells(delimiter)
            gfm = bool(pipes and len(header) == len(cells) and all(_TABLE_DELIMITER.fullmatch(c) for c in cells))
    if not gfm and not line.lstrip().startswith("|"):
        return index - 1
    end = index + int(gfm)
    while end + 1 < len(lines):
        following = lines[end + 1]
        if _starts_note_block(following) or not (
            _table_cells(following)[1] if gfm else following.lstrip().startswith("|")
        ):
            break
        end += 1
    return end


def _wiki_occurrences(text: str, *, note: bool = False) -> Iterator[tuple[int, str, int, str]]:
    fence: str | None = None
    comment = False
    raw_end = -1
    lines = re.split(r"\r\n?|\n", text) if note else text.splitlines()
    for index, line in enumerate(lines):
        if index <= raw_end:
            continue
        start = _FENCE.match(line) if not comment else None
        if fence is not None:
            if start and start[1][0] == fence[0] and len(start[1]) >= len(fence) and not start[2].strip():
                fence = None
            continue
        if start:
            fence = start[1]
            continue
        if note and not comment:
            if _NOTE_RAW_LINE.match(line):
                continue
            if line.lstrip().startswith("<!--"):
                raw_end = next((i for i in range(index, len(lines)) if "-->" in lines[i]), len(lines))
                continue
            raw_end = _note_table_end(lines, index)
            if index <= raw_end:
                continue
        offset = 0
        while offset < len(line):
            if comment:
                end = line.find("-->", offset)
                if end < 0:
                    break
                offset = end + 3
                comment = False
            match = _TOKEN.search(line, offset)
            if not match:
                break
            offset = match.end()
            if match[0] == "<!--":
                comment = True
            elif match[0] == r"\[[":
                end, closed = wiki_end(line, match.start() + 1)
                if closed:
                    offset = end
                else:
                    while offset < len(line) and line[offset] == "[":
                        offset += 1
            elif match[0] == "[[":
                end, closed = wiki_end(line, match.start())
                if closed:
                    raw = line[offset:end - 2]
                    target = decode_wiki(raw)
                    if target.strip():
                        yield index, line, match.start(), target
                    offset = end


def _wiki_targets(text: str) -> Iterator[str]:
    for _, _, _, token in _wiki_occurrences(text):
        yield _key(token)


def _wiki_resolver(pages: list[dict]) -> Callable[[str], str | None]:
    by_path = {_key(page["path"]): page["path"] for page in pages}
    by_title: dict[str, list[str]] = {}
    for page in pages:
        by_title.setdefault(_key(page["title"]), []).append(page["path"])

    def resolve(token: str) -> str | None:
        if token in by_path:
            return by_path[token]
        matches = by_title.get(token, [])
        return matches[0] if len(matches) == 1 else None

    return resolve


def backlinks(vault: Vault, path: str) -> list[dict]:
    target = vault.read(path)
    pages = list(_pages(vault.tree()))
    resolve = _wiki_resolver(pages)
    linked = []
    for page in pages:
        if page["path"] == target["path"] or page["type"] == "html":
            continue
        if any(resolve(token) == target["path"] for token in _wiki_targets(_body(vault, page["path"]))):
            linked.append({"title": page["title"], "path": page["path"]})
    return sorted(linked, key=lambda page: (_key(page["title"]), _key(page["path"])))


def _journal_source_days(text: str, path: str) -> Iterator[tuple[str, str]]:
    _, days = journal.parse(text)
    for day, body in days.items():
        try:
            date.fromisoformat(day)
        except ValueError:
            continue
        if path == journal.month_path(day[:7]):
            yield day, body


GRAPH_NEIGHBOR_LIMIT = 50
GRAPH_BODY_SCAN_LIMIT = 500


def page_graph(vault: Vault, path: str, page_uid: str | None) -> dict:
    """Read a single neighborhood using the same active wiki links as page references."""
    def links(page: dict, text: str) -> Iterator[str]:
        if page["type"] == "note":
            for _, _, _, token in _wiki_occurrences(text, note=True):
                yield _key(token)
        elif page["type"] == "journal":
            for _, body in _journal_source_days(text, page["path"]):
                yield from _wiki_targets(body)

    with vault.page_lock:
        record = vault.read(path)
        if page_uid is not None and page_uid != record["meta"].get("page_uid"):
            raise VaultError("페이지가 이동했거나 바뀌었어요.", 404)
        path = record["path"]
        pages = list(_pages(vault.tree()))
        resolve = _wiki_resolver(pages)
        center = {"path": path, "title": record["meta"].get("title", path.rsplit("/", 1)[-1])}
        source = {**center, "type": record["meta"].get("type", "note")}
        destinations = {resolve(token) for token in links(source, record["content"])}
        incoming, outgoing = [], []
        scanned = 0
        incomplete = False
        for page in sorted(pages, key=lambda page: (_key(page["title"]), _key(page["path"]))):
            neighbor = page["path"]
            if neighbor == path:
                continue
            node = {"path": neighbor, "title": page["title"]}
            if neighbor in destinations:
                if len(outgoing) < GRAPH_NEIGHBOR_LIMIT:
                    outgoing.append(node)
                else:
                    incomplete = True
            if page["type"] not in {"note", "journal"}:
                continue
            if scanned >= GRAPH_BODY_SCAN_LIMIT:
                incomplete = True
                continue
            scanned += 1
            if any(resolve(token) == path for token in links(page, _body(vault, neighbor))):
                if len(incoming) < GRAPH_NEIGHBOR_LIMIT:
                    incoming.append(node)
                else:
                    incomplete = True
                    scanned = GRAPH_BODY_SCAN_LIMIT
        result = {"center": center, "incoming": incoming, "outgoing": outgoing}
        if incomplete:
            result["incomplete"] = True
        return result


def _reference_lines(
    text: str, target: str, resolve: Callable[[str], str | None], *, note: bool = False
) -> Iterator[dict]:
    seen: set[int] = set()
    counts: Counter[str] | None = None
    for index, line, position, token in _wiki_occurrences(text, note=note):
        if index in seen or resolve(_key(token)) != target:
            continue
        seen.add(index)
        if counts is None:
            counts = Counter(text.splitlines())
        start, end = max(0, position - 48), min(len(line), position + 152)
        snippet = ("…" if start else "") + line[start:end].strip() + ("…" if end < len(line) else "")
        yield {
            "line": index,
            "line_key": content_revision(line),
            "quote": line if counts[line] == 1 and len(line) <= 240 else None,
            "snippet": snippet,
        }


def references(
    vault: Vault, conn: sqlite3.Connection, path: str, page_uid: str | None, source: str | None
) -> dict:
    with vault.page_lock:
        target = vault.read(path)
        uid = target["meta"].get("page_uid")
        if page_uid is not None and page_uid != uid:
            raise VaultError("페이지가 이동했거나 바뀌었어요.", 404)
        path = target["path"]
        issues = issue_pages.linked_issues(conn, uid, include_uid=True) if uid and source in (None, path) else []
        if source == path:
            return {"issues": issues, "pages": [], "journal": []}
        pages = list(_pages(vault.tree()))
        resolve = _wiki_resolver(pages)
        linked_pages: list[dict] = []
        linked_days: list[dict] = []
        for page in pages:
            current = page["path"]
            if current == path or page["type"] not in {"note", "journal"} or (source is not None and source != current):
                continue
            try:
                record = vault.read(current)
            except (VaultError, FileNotFoundError, UnicodeError):
                continue
            origin = {
                "title": page["title"],
                "path": current,
                "page_uid": record["meta"].get("page_uid"),
                "created": record["meta"].get("created"),
            }
            text = record["content"]
            if source is not None:
                origin["content_revision"] = content_revision(text)
            if page["type"] != "journal":
                linked_pages.extend({**origin, **hit} for hit in _reference_lines(text, path, resolve, note=True))
                continue
            for day, body in _journal_source_days(text, current):
                day_origin = {**origin, "date": day}
                if source is not None:
                    day_origin["day_revision"] = content_revision(body)
                linked_days.extend({**day_origin, **hit} for hit in _reference_lines(body, path, resolve))
        return {
            "issues": issues,
            "pages": sorted(linked_pages, key=lambda hit: (_key(hit["title"]), hit["path"], hit["line"])),
            "journal": sorted(linked_days, key=lambda hit: (hit["date"], -hit["line"]), reverse=True),
        }


def recent_link_pages(vault: Vault, today: date, days: int = 14) -> dict[str, str]:
    """{page path: ISO date} of pages linked with [[ ]] from a journal day, or whose body changed, in the last `days` days
    (newest date wins). Only the order of the journal `[[` suggestions uses it."""
    since = today - timedelta(days=days)
    pages = [p for p in _pages(vault.tree()) if p["type"] != "html"]
    by_path = {_key(p["path"]): p["path"] for p in pages}
    by_title: dict[str, list[str]] = {}
    for p in pages:
        by_title.setdefault(_key(p["title"]), []).append(p["path"])
    found: dict[str, str] = {}

    def note(path: str, when: date) -> None:
        if when >= since and when.isoformat() > found.get(path, ""):
            found[path] = when.isoformat()

    month = date(since.year, since.month, 1)
    while month <= today:
        label = month.strftime("%Y-%m")
        if vault.exists(journal.month_path(label)):
            _, bodies = journal.parse(_body(vault, journal.month_path(label)))
            for day, text in bodies.items():
                try:
                    when = date.fromisoformat(day)
                except ValueError:
                    continue
                if when < since or when > today:
                    continue
                for token in _wiki_targets(text):
                    hits = [by_path[token]] if token in by_path else by_title.get(token, [])
                    if len(hits) == 1:
                        note(hits[0], when)
        month = date(month.year + (month.month == 12), month.month % 12 + 1, 1)
    for p in pages:
        if p["auto"] or p["type"] == "journal" or p["path"] == journal.JOURNAL_ROOT or p["path"].startswith(journal.JOURNAL_ROOT + "/"):
            continue
        try:
            stamp = vault.content_mtime(p["path"])
        except (VaultError, OSError):
            continue
        if stamp is not None:
            note(p["path"], datetime.fromtimestamp(stamp).date())
    return found
