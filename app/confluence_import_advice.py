from __future__ import annotations

import logging
from collections.abc import Set
from dataclasses import dataclass
from typing import Annotated, Protocol

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.confluence_import import ConfluencePreview, ReadError, SourcePage
from app.confluence_import_save import SelectionRequest, selected_sources
from app.journal_paths import JOURNAL_ROOT, journal_parts
from app.vault import Vault

MAX_EXCERPTS = 10
EXCERPT_CHARS = 1200
MAX_LOCATIONS = 40
MAX_RESULTS = 3
logger = logging.getLogger(__name__)


class ModelError(Exception):
    """An expected failure from the deployment-selected and time-bounded model adapter."""


@dataclass(frozen=True)
class Excerpt:
    id: str
    version: int
    url: str
    text: str


class ExcerptReader(Protocol):
    def read_excerpt(self, page_id: str, version: int, max_chars: int) -> Excerpt: ...


@dataclass(frozen=True)
class SummaryInput:
    ref: str
    title: str
    excerpt: str


@dataclass(frozen=True)
class LocationInput:
    ref: str
    title: str
    ancestors: tuple[str, ...]


class AdviceModel(Protocol):
    def summarize(self, documents: tuple[SummaryInput, ...]) -> object: ...

    def recommend(self, source_titles: tuple[str, ...], locations: tuple[LocationInput, ...]) -> object: ...


class SummaryOutput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    text: Annotated[str, Field(min_length=1, max_length=1600)]
    refs: Annotated[list[Annotated[str, Field(max_length=16)]], Field(min_length=1, max_length=MAX_EXCERPTS)]


class Recommendation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    ref: Annotated[str, Field(min_length=1, max_length=16)]
    reason: Annotated[str, Field(min_length=1, max_length=300)]


def unavailable_advice() -> dict:
    return {"status": "unavailable", "summary": None, "destinations": []}


def _locations(vault: Vault, roots: frozenset[str]) -> list[tuple[LocationInput, dict]]:
    result: list[tuple[LocationInput, dict]] = []
    if not roots:
        return result
    resolved_root = vault.root.resolve()

    def walk(nodes: list[dict], ancestors: tuple[str, ...]) -> None:
        for node in nodes:
            if len(result) >= MAX_LOCATIONS:
                break
            path = vault.root / node["path"]
            if (node["type"] != "note" or node["task_id"] is not None
                    or not path.resolve().is_relative_to(resolved_root)):
                continue
            title = node["title"][:160]
            if node["created"]:
                model_location = LocationInput(f"n{len(result) + 1}", title, ancestors[-4:])
                location = {"path": node["path"], "created": node["created"], "labels": (*ancestors, title)}
                result.append((model_location, location))
            walk(node["children"], (*ancestors, title))

    with vault.content_lock():
        walk([node for node in vault.tree()
              if node["path"] in roots and journal_parts(vault.root / node["path"])[-1] != JOURNAL_ROOT], ())
    return result


class ApprovedConfluenceAdvice:
    def __init__(self, model: AdviceModel, reader: ExcerptReader, source_roots: Set[str], note_roots: Set[str]):
        self.model = model
        self.reader = reader
        self.source_roots = frozenset(source_roots)
        self.note_roots = frozenset(note_roots)

    def advise(self, vault: Vault, preview: ConfluencePreview, request: SelectionRequest) -> dict:
        if preview.approved_root_id(request.url) not in self.source_roots:
            return unavailable_advice()
        selected = [source for source, _ in selected_sources(preview.preview(request.url), request.pages)]
        summary = self._summarize(selected)
        destinations = self._recommend(vault, selected)
        return {"status": "ready" if summary or destinations else "unavailable",
                "summary": summary, "destinations": destinations}

    def _summarize(self, selected: list[SourcePage]) -> dict | None:
        sources: dict[str, dict] = {}
        documents = []
        for page in selected[:MAX_EXCERPTS]:
            try:
                excerpt = self.reader.read_excerpt(page.id, page.version, EXCERPT_CHARS)
            except ReadError:
                logger.warning("Confluence advice excerpt unavailable")
                continue
            if (excerpt.id, excerpt.version, excerpt.url) != (page.id, page.version, page.url):
                logger.warning("Confluence advice rejected mismatched excerpt source")
                continue
            text = excerpt.text[:EXCERPT_CHARS].strip()
            if text:
                ref = f"s{len(documents) + 1}"
                documents.append(SummaryInput(ref, page.title[:160], text))
                sources[ref] = {"id": page.id, "title": page.title, "url": page.url, "version": page.version}
        if not documents:
            return None
        try:
            output = SummaryOutput.model_validate(self.model.summarize(tuple(documents)))
        except (ModelError, ValidationError):
            logger.warning("Confluence advice summary unavailable")
            return None
        cited = [sources[ref] for ref in dict.fromkeys(output.refs) if ref in sources]
        return {"text": output.text, "sources": cited} if cited else None

    def _recommend(self, vault: Vault, selected: list[SourcePage]) -> list[dict]:
        locations = _locations(vault, self.note_roots)
        if not locations:
            return []
        candidates = {item.ref: destination for item, destination in locations}
        try:
            output = self.model.recommend(tuple(page.title[:160] for page in selected[:MAX_EXCERPTS]),
                                          tuple(item for item, _ in locations))
        except ModelError:
            logger.warning("Confluence advice destination recommendation unavailable")
            return []
        if not isinstance(output, list):
            return []
        result = []
        for item in output[:MAX_LOCATIONS]:
            try:
                choice = Recommendation.model_validate(item)
            except ValidationError:
                continue
            candidate = candidates.pop(choice.ref, None)
            if candidate:
                result.append({**candidate, "reason": choice.reason})
                if len(result) == MAX_RESULTS:
                    break
        return result
