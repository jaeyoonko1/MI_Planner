"""Permission-filtered reads over an explicitly injected synthetic collection."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field, HttpUrl

from app.eval_wait import now_seoul

SAMPLE_DOCUMENTS = "sample_documents"
SAMPLE_RECORDS = "sample_records"
SyntheticAdapter = Literal["sample_documents", "sample_records"]
Target = tuple[str, str]  # Instance and stable source ID within the injected adapter.
Grant = tuple[Literal["read", "cite"], str, str]
Grants = frozenset[Grant]


class SourceReference(BaseModel):
    adapter: SyntheticAdapter
    instance: str
    source_id: str
    link: HttpUrl
    version: str
    retrieved_at: AwareDatetime = Field(default_factory=now_seoul)


class ReadItem(BaseModel):
    title: str
    snippet: str
    source: SourceReference


class ReadResult(BaseModel):
    mode: Literal["synthetic"] = "synthetic"
    count: int
    items: list[ReadItem]


class Citation(BaseModel):
    mode: Literal["synthetic"] = "synthetic"
    quote: str
    source: SourceReference


@dataclass(frozen=True)
class Document:
    title: str
    snippet: str
    quote: str
    link: str
    version: str

    def source(self, adapter: SyntheticAdapter, instance: str, source_id: str) -> SourceReference:
        return SourceReference(adapter=adapter, instance=instance, source_id=source_id, link=self.link, version=self.version)


@dataclass(frozen=True)
class SyntheticReadScope:
    records: Mapping[Target, Document]
    grants: Mapping[str, Grants]
    adapter: SyntheticAdapter = SAMPLE_DOCUMENTS

    def read(self, grants: Grants) -> ReadResult:
        items = []
        for action, instance, source_id in sorted(grants):
            if action != "read":
                continue
            record = self.records.get((instance, source_id))
            if record is not None:
                items.append(ReadItem(title=record.title, snippet=record.snippet,
                                      source=record.source(self.adapter, instance, source_id)))
        return ReadResult(count=len(items), items=items)

    def cite(self, grants: Grants, instance: str, source_id: str) -> Citation | None:
        if ("read", instance, source_id) not in grants or ("cite", instance, source_id) not in grants:
            return None
        record = self.records.get((instance, source_id))
        if record is None:
            return None
        return Citation(quote=record.quote, source=record.source(self.adapter, instance, source_id))
