from __future__ import annotations

import json
import re
from functools import cache
from hashlib import sha256
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field, StrictInt, StringConstraints

from app import issue_pages
from app.repositories import tasks
from app.routers.tasks import get_conn
from app.vault import VaultError, check_content_revision

router = APIRouter(prefix="/api/todos")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_EVIDENCE = "```sample-evidence-v1"
_SAMPLE_CATALOG = Path(__file__).resolve().parents[2] / "web/js/data-review-samples.json"
_Identity = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_.-]{1,120}$")]
_RecordKey = tuple[_Identity, _Identity, _Identity, _Identity, _Identity, _Identity]


class FollowupRequest(BaseModel):
    path: Annotated[str, Field(min_length=1)]
    page_uid: Annotated[str, Field(min_length=1)]
    content_revision: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    record_key: _RecordKey
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    parent_task_id: StrictInt | None = None


def _record_key(record: dict) -> _RecordKey:
    source = record["source"]
    return (source["adapterId"], source["instanceId"], source["originalId"],
            source["version"], record["dataVersion"], record["queryId"])


@cache
def _approved_sources() -> dict[_RecordKey, str]:
    records = json.loads(_SAMPLE_CATALOG.read_text(encoding="utf-8"))
    return {_record_key(record): record["source"]["url"] for record in records}


def _contains_record(content: str, key: _RecordKey, approved_url: str) -> bool:
    fence = ""
    comment = False
    block: list[str] | None = None
    matches = []
    for line in content.splitlines():
        if comment or (not fence and line.lstrip().startswith("<!--")):
            comment = "-->" not in line
            continue
        token = _FENCE.fullmatch(line)
        if fence:
            if token and token[1][0] == fence[0] and len(token[1]) >= len(fence) and not token[2].strip():
                if block is not None and line == "```":
                    try:
                        record = json.loads("\n".join(block))
                        if _record_key(record) == key:
                            matches.append(record["source"].get("url"))
                    except (KeyError, TypeError, ValueError):
                        pass  # Non-record blocks have no selectable identity.
                fence, block = "", None
            elif block is not None:
                block.append(line)
        elif token:
            fence = token[1]
            block = [] if line == _EVIDENCE else None
    return matches == [approved_url]


@router.post("/review-followups", status_code=201)
def create_followup(request: Request, body: FollowupRequest, response: Response, conn=Depends(get_conn)) -> dict:
    vault = request.app.state.vault
    with vault.content_lock(), conn:
        if not vault.exists(body.path):
            raise VaultError("검토 노트가 이동했거나 삭제됐어요. 다시 열어 주세요.", 409)
        page = vault.read(body.path)
        if page["meta"].get("type") != "note" or page["meta"].get("page_uid") != body.page_uid:
            raise VaultError("검토 노트가 바뀌었어요. 다시 열어 주세요.", 409)
        check_content_revision(page["content"], body.content_revision)
        approved_url = _approved_sources().get(body.record_key)
        if approved_url is None or not _contains_record(page["content"], body.record_key, approved_url):
            raise VaultError("승인된 출처와 쿼리의 검토 근거를 한 건으로 확인할 수 없어요.", 409)

        # Keep the receipt in the same transaction without reusing the identity of a deleted issue.
        fingerprint = sha256(json.dumps([body.page_uid, body.record_key]).encode()).hexdigest()
        receipt = f"review_followup:{fingerprint}"
        conn.execute("BEGIN IMMEDIATE")
        found = conn.execute(
            "SELECT tasks.id FROM settings LEFT JOIN tasks ON tasks.issue_uid=settings.value WHERE settings.key=?",
            (receipt,),
        ).fetchone()
        if found is not None:
            if found["id"] is None:
                raise tasks.TaskError("이 근거로 만든 후속 할일이 삭제됐어요.", 410)
            response.status_code = 200
            return {"task": tasks.get(conn, found["id"]), "created": False}
        adapter, instance, original, source_version, data_version, query = body.record_key
        task = tasks.insert(conn, {
            "title": body.title,
            "parent_task_id": body.parent_task_id,
            "note": (f"검토 근거 · 데이터 버전 {data_version}\n\n"
                     f"- 원본 `{adapter}/{instance}/{original}` · 버전 `{source_version}`\n"
                     f"- 조회 `{query}`"),
        })
        issue_pages.add(conn, task["id"], [page])
        conn.execute("INSERT INTO settings (key,value) VALUES (?,?)", (receipt, task["issue_uid"]))
    return {"task": task, "created": True}
