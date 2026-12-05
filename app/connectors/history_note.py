"""Server-owned evidence for the approved synthetic history fixture."""

import json
from functools import cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, HttpUrl

from app.connectors.read import SAMPLE_RECORDS, Grants, SyntheticReadScope
from app.vault import VaultError

_FIXTURES = Path(__file__).resolve().parents[2] / "web" / "js"
HistoryKind = Literal["batch", "device", "procedure"]


class ReviewedSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str
    link: HttpUrl


@cache
def _fixtures() -> tuple[dict, dict]:
    series = json.loads((_FIXTURES / "data-review-history-series.json").read_text(encoding="utf-8"))
    samples = json.loads((_FIXTURES / "data-review-samples.json").read_text(encoding="utf-8"))
    return series, {sample["dataVersion"]: sample for sample in samples}


def approved_evidence(
    scope: SyntheticReadScope, grants: Grants, kind: HistoryKind, reviewed: tuple[ReviewedSource, ReviewedSource],
) -> tuple[dict, str]:
    instance = "sample-history"
    versions = ("1", "2")
    ids = tuple(f"{kind}-{version}" for version in versions)
    if scope.adapter != SAMPLE_RECORDS or any(("read", instance, source_id) not in grants for source_id in ids):
        raise VaultError("이력의 읽기 권한을 확인할 수 없어요.", 403)
    series, samples = _fixtures()
    label = series[kind]["label"]
    observations = []
    for source_id, version, expected, state in zip(ids, versions, reviewed, series[kind]["states"], strict=True):
        record = scope.records.get((instance, source_id))
        if record is None or record.version != version or record.version != expected.version:
            raise VaultError("승인된 관측이 바뀌었어요. 이력을 다시 확인해 주세요.", 409)
        source = record.source(SAMPLE_RECORDS, instance, source_id)
        if source.link != expected.link or source.link.username or source.link.password:
            raise VaultError("승인된 관측이 바뀌었어요. 이력을 다시 확인해 주세요.", 409)
        observations.append({"state": state, "observedAt": samples[version]["source"]["retrievedAt"],
                             "dataVersion": version, "source": {
            "adapterId": source.adapter, "instanceId": source.instance, "originalId": source.source_id,
            "url": str(source.link), "version": source.version, "retrievedAt": source.retrieved_at.isoformat(),
            "timeZone": "Asia/Seoul",
        }})

    previous, current = observations
    sample = samples[current["dataVersion"]]
    value, uncertainty, limit = (sample[field] for field in ("value", "uncertainty", "upperLimit"))
    if value - uncertainty > limit:
        status, reason = "기준 초과", "불확실성을 포함한 구간 전체가 상한보다 높아요."
    elif value + uncertainty <= limit:
        status, reason = "기준 이내", "불확실성을 포함한 구간 전체가 상한 이내예요."
    else:
        status, reason = "판정 보류", "불확실성을 포함한 구간에 기준 이내와 초과 값이 모두 있어요."
    evidence = {**sample, "source": current["source"],
                "analysis": {**sample["analysis"], "historyComparison": "previous-approved-observation"},
                "history": {"kind": kind, "label": label, "previous": previous, "current": current},
                "assessment": {"label": status, "reason": reason}}
    markdown = (f"## {label} · {status}\n\n{previous['state']} → {current['state']}\n\n{reason}\n\n"
                f"```sample-evidence-v1\n{json.dumps(evidence, ensure_ascii=False, indent=2)}\n```\n")
    return evidence, markdown
