"""Discovery hints for built-in and synthetic connectors."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel

from app.connectors.read import SAMPLE_DOCUMENTS, SAMPLE_RECORDS, SyntheticAdapter

Status = Literal["available", "denied", "unverified"]
Source = Literal["built_in", "catalog", "fixture"]


class Capability(BaseModel):
    id: str
    status: Status


class Connector(BaseModel):
    id: str
    source: Source
    configuration: Literal["configured", "unconfigured"]
    capabilities: list[Capability]


class Discovery(BaseModel):
    version: Literal[1] = 1
    mode: Literal["local", "synthetic"]
    connectors: list[Connector]


@dataclass(frozen=True)
class SyntheticAccess:
    actor: str | None
    grants: Mapping[str, frozenset[tuple[str, str]]]

    def status(self, connector: str, capability: str) -> Status:
        allowed = self.grants.get(self.actor) if self.actor is not None else None
        if allowed is None:
            return "unverified"
        return "available" if (connector, capability) in allowed else "denied"


def _entry(
    id_: str,
    source: Source,
    configured: bool,
    capabilities: tuple[tuple[str, Status], ...],
) -> Connector:
    return Connector(
        id=id_, source=source, configuration="configured" if configured else "unconfigured",
        capabilities=[Capability(id=name, status=status) for name, status in capabilities],
    )


def discover(access: SyntheticAccess | None, read_adapter: SyntheticAdapter | None = None) -> Discovery:
    if access is None:
        return Discovery(mode="local", connectors=[
            _entry("skills", "built_in", True, (("list", "available"),)),
            _entry("document_service", "catalog", False, (("read", "unverified"), ("preview", "unverified"))),
        ])

    records_configured = read_adapter == SAMPLE_RECORDS
    documents_configured = not records_configured
    docs_read = access.status(SAMPLE_DOCUMENTS, "read") if documents_configured else "unverified"
    docs_preview = access.status(SAMPLE_DOCUMENTS, "preview") if documents_configured else "unverified"
    records_status = access.status(SAMPLE_RECORDS, "read") if records_configured else "unverified"
    return Discovery(mode="synthetic", connectors=[
        _entry(SAMPLE_DOCUMENTS, "fixture", documents_configured, (("read", docs_read), ("preview", docs_preview))),
        _entry(SAMPLE_RECORDS, "fixture", records_configured, (("read", records_status),)),
    ])
