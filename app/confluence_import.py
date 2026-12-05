from __future__ import annotations

import logging
import re
from collections.abc import Iterator, Mapping
from dataclasses import asdict, dataclass, field
from typing import Literal, Protocol
from urllib.parse import urlsplit

MAX_PAGES = 100
MAX_DEPTH = 12
PAGE_ID = re.compile(r"[a-zA-Z0-9_-]{1,128}")
logger = logging.getLogger(__name__)
Issue = Literal["unavailable", "invalid_child", "limit"]


class ReadError(Exception):
    """Expected transport failure, translated by the adapter."""


class PreviewError(Exception):
    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class SourcePage:
    id: str
    parent_id: str | None
    title: str
    url: str
    version: int


class ConfluenceReader(Protocol):
    """A read-only MCP binding for one configured Confluence origin."""

    def read_page(self, page_id: str) -> SourcePage: ...

    def iter_children(self, page_id: str) -> Iterator[SourcePage]:
        """Yield direct children across pages, with bounded I/O and ReadError on failure."""
        ...


def source_link(url: str, version: int) -> str:
    url = url.replace("(", "%28").replace(")", "%29").replace("<", "%3C").replace(">", "%3E")
    return f"[Confluence 원문 · v{version}]({url})"


def source_region(section: str, link: str, eol: str = "\n") -> str:
    return eol.join([f"<!-- confluence-import:{section} -->", "## Confluence 원문", link, ""])


@dataclass
class PreviewNode:
    source: SourcePage
    children: list[PreviewNode] = field(default_factory=list)
    issues: list[Issue] = field(default_factory=list)

    def to_dict(self) -> dict:
        source = asdict(self.source)
        source.pop("parent_id")
        return {"source": source, "children": [child.to_dict() for child in self.children], "issues": self.issues}


def _origin(url: str) -> tuple[str, int] | None:
    if not url or len(url) > 2048 or "\\" in url or any(c.isspace() or ord(c) < 32 for c in url):
        return None
    try:
        parts = urlsplit(url)
        if parts.scheme == "https" and parts.hostname and parts.username is None and parts.path.startswith("/"):
            port = parts.port
            return parts.hostname, port if port is not None else 443
    except ValueError:
        return None
    return None


def _valid_source(page: SourcePage, origin: tuple[str, int]) -> bool:
    if _origin(page.url) != origin:
        return False
    parts = urlsplit(page.url)
    return (
        bool(PAGE_ID.fullmatch(page.id) and page.title.strip() and len(page.title) <= 500)
        and type(page.version) is int and page.version > 0
        and not parts.fragment and parts.query in ("", f"pageId={page.id}")
    )


class ConfluencePreview:
    def __init__(self, reader: ConfluenceReader, approved_roots: Mapping[str, str]):
        self.reader = reader
        self.approved_roots = dict(approved_roots)
        origins = {_origin(url) for url in self.approved_roots}
        if (None in origins or len(origins) > 1
                or any(not PAGE_ID.fullmatch(value) for value in self.approved_roots.values())):
            raise ValueError("Approved roots must name a single HTTPS origin and explicit page IDs.")

    def approved_root_id(self, url: str) -> str:
        root_id = self.approved_roots.get(url)
        if root_id is None:
            raise PreviewError("승인된 Confluence 루트 링크를 입력하세요.", 403)
        return root_id

    def preview(self, url: str) -> PreviewNode:
        root_id = self.approved_root_id(url)
        origin = _origin(url)
        assert origin is not None  # Checked when the approved roots were registered.
        try:
            root = self.reader.read_page(root_id)
        except ReadError:
            logger.warning("Confluence preview root read failed")
            raise PreviewError("원문 루트를 읽을 수 없습니다. 연결과 읽기 권한을 확인하세요.", 502) from None
        if root.id != root_id or not _valid_source(root, origin):
            logger.warning("Confluence preview rejected unexpected root metadata")
            raise PreviewError("원문 루트의 출처를 확인할 수 없습니다.", 502)

        seen = {root.id}

        def walk(page: SourcePage, depth: int) -> PreviewNode:
            result = PreviewNode(page)
            try:
                for position, child in enumerate(self.reader.iter_children(page.id)):
                    if position >= MAX_PAGES or len(seen) >= MAX_PAGES or depth >= MAX_DEPTH:
                        result.issues.append("limit")
                        break
                    if child.parent_id != page.id or child.id in seen or not _valid_source(child, origin):
                        if "invalid_child" not in result.issues:
                            result.issues.append("invalid_child")
                        continue
                    seen.add(child.id)
                    result.children.append(walk(child, depth + 1))
            except ReadError:
                logger.warning("Confluence preview branch read failed")
                result.issues.append("unavailable")
            return result

        return walk(root, 0)
