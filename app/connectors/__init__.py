"""Discovery hints for built-in and synthetic connectors."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel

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


def discover(access: SyntheticAccess | None) -> Discovery:
    if access is None:
        return Discovery(mode="local", connectors=[
            _entry("skills", "built_in", True, (("list", "available"),)),
            _entry("document_service", "catalog", False, (("read", "unverified"), ("preview", "unverified"))),
        ])

    sample = "sample_documents"
    return Discovery(mode="synthetic", connectors=[
        _entry(sample, "fixture", True, (("read", access.status(sample, "read")),
                                         ("preview", access.status(sample, "preview")))),
        _entry("sample_records", "fixture", False, (("read", "unverified"),)),
    ])
