"""Direct local access to Pulse's browser rendezvous and app destinations."""
from __future__ import annotations

from asyncio import sleep
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from app import db, journal, journal_pulse, search
from app.pulse_bridge import BrowserBridge, destination, safe_path
from app.repositories import evaluations
from app.routers.journal import _local_pulse
from app.vault import VaultError

router = APIRouter(prefix="/api/pulse")
Token = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]
Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Target(BaseModel):
    kind: Literal["connect", "home", "today", "structure", "week", "month", "note", "evaluation"]
    tab: Literal["tree", "classes", "rules"] | None = None
    start: date | None = None
    path: Annotated[str, Field(max_length=2048)] | None = None
    page_uid: Annotated[str, Field(max_length=64)] | None = None
    created: Annotated[str, Field(max_length=64)] | None = None
    evaluation_id: Annotated[int, Field(gt=0)] | None = None
    cell_id: Annotated[int, Field(gt=0)] | None = None
    at: Annotated[int, Field(ge=0)] | None = None

    @model_validator(mode="after")
    def check_target(self) -> Target:
        if self.kind in {"note", "month", "evaluation"} and (
            self.path is None or not safe_path(self.path) or not (self.page_uid or self.created)
        ):
            raise ValueError("문서 식별자가 필요해요.")
        if self.kind == "week" and self.start is None:
            raise ValueError("주간 일지 날짜가 필요해요.")
        if self.kind == "evaluation" and (self.evaluation_id is None or self.cell_id is None):
            raise ValueError("평가와 셀을 확인해 주세요.")
        return self


class OpenRequest(BaseModel):
    source: Digest
    profile: Token
    target: Target
    reuse: bool = False


class RedeemRequest(BaseModel):
    token: Token
    profile: Token | None


class RecentSnapshot(BaseModel):
    source: Digest
    profile: Token
    visits: Annotated[list[Target], Field(max_length=8)]


class ControlRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool
    version: Annotated[str, Field(pattern=r"^[0-9a-f]{32}\.[0-9]{1,18}$")]

class BrowserProfile(BaseModel):
    source: Digest
    profile: Token


class OfferTicket(BrowserProfile):
    token: Token
    busy: bool = False


class FallbackTicket(OfferTicket):
    allow_launch: bool = True
    launch_failed: bool = False


class CompletedTicket(OfferTicket):
    result: Literal["foreground", "background", "busy", "unconfirmed"]


def _browser(request: Request, response: Response) -> None:
    server, headers = request.scope.get("server"), request.headers
    if not (server and server[0] == "127.0.0.1" and request.client and request.client.host == "127.0.0.1"
            and request.url.scheme == "http" and not any(
                key == "forwarded" or key.startswith("x-forwarded-") for key in headers
            )):
        raise VaultError("Pulse는 이 PC의 MI Planner에 연결해요.", 403)
    authority = "127.0.0.1" if server[1] == 80 else f"127.0.0.1:{server[1]}"
    if not (headers.getlist("host") == [authority] and headers.getlist("origin") == [f"http://{authority}"]
            and headers.getlist("sec-fetch-site") == ["same-origin"]
            and headers.getlist("sec-fetch-mode") in (["cors"], ["same-origin"])
            and headers.getlist("x-mi-pulse-bridge") == ["1"]):
        raise VaultError("같은 MI Planner에서만 Pulse를 연결할 수 있어요.", 403)
    response.headers["Cache-Control"] = "no-store"


def _control(request: Request, response: Response):
    _browser(request, response)
    if request.method == "PUT" and request.headers.getlist("content-type") != ["application/json"]:
        raise VaultError("MI Pulse 설정은 JSON 요청만 받아요.", 415)
    control = request.app.state.pulse_control
    if control.port is not None and request.scope["server"][1] != control.port:
        raise VaultError("현재 MI Planner에서만 Pulse를 제어할 수 있어요.", 403)
    return control


@router.post("/control/status")
def control_status(control=Depends(_control)) -> dict:
    return control.status()


@router.put("/control")
def put_control(body: ControlRequest, control=Depends(_control)) -> JSONResponse:
    code, state = control.set_enabled(body.enabled, body.version)
    if code != 200:
        state["error"] = ("다른 탭에서 MI Pulse 상태를 바꿨어요. 현재 상태를 확인해 주세요."
                          if code == 409 else state["message"])
    return JSONResponse(state, status_code=code, headers={"Cache-Control": "no-store"})


def _bridge(request: Request) -> BrowserBridge:
    return request.app.state.pulse_bridge


def _source(request: Request, source: str) -> None:
    journal_pulse.require_source(request.app.state.vault, request.app.state.db_path, source)


def _evaluation(request: Request, target: dict) -> None:
    conn = db.connect(request.app.state.db_path)
    try:
        board = evaluations.get_board(conn, target["evaluation_id"])
        if board["evaluation"]["page_path"] != target["path"] or not any(
            item["id"] == target["cell_id"] and not item["excluded"] for item in board["cells"]
        ):
            raise VaultError("평가 단계가 변경됐어요.", 404)
    finally:
        conn.close()


@router.post("/open", dependencies=[Depends(_local_pulse)])
def open_target(request: Request, body: OpenRequest) -> dict:
    _source(request, body.source)
    entry = body.target.model_dump(mode="json", exclude_none=True)
    if entry["kind"] == "connect":
        command = entry
    else:
        command = destination(request.app.state.vault, entry)
        if command["kind"] == "evaluation":
            _evaluation(request, command)
    return {"ticket": _bridge(request).issue(body.source, body.profile, command, reuse=body.reuse)}


@router.post("/offer", dependencies=[Depends(_browser)])
async def offer(request: Request, body: BrowserProfile) -> dict:
    _source(request, body.source)
    bridge = _bridge(request)
    for _ in range(60):
        result = bridge.offer(body.source, body.profile)
        if result:
            token, target, fallback = result
            return {"token": token, "target": target, "fallback": fallback}
        if await request.is_disconnected():
            break
        await sleep(0.25)
    return {}


@router.post("/claim", dependencies=[Depends(_browser)])
def claim(request: Request, body: OfferTicket) -> dict:
    _source(request, body.source)
    return {"result": _bridge(request).claim(body.source, body.profile, body.token, busy=body.busy)}


@router.post("/fallback", dependencies=[Depends(_local_pulse)])
def fallback(request: Request, body: FallbackTicket) -> dict:
    _source(request, body.source)
    return {"result": _bridge(request).fallback(body.source, body.profile, body.token,
                                                allow_launch=body.allow_launch, launch_failed=body.launch_failed)}


@router.post("/complete", dependencies=[Depends(_browser)])
def complete(request: Request, body: CompletedTicket) -> dict:
    _source(request, body.source)
    return {"result": _bridge(request).complete(body.source, body.profile, body.token, body.result)}


@router.post("/redeem", dependencies=[Depends(_browser)])
def redeem(request: Request, body: RedeemRequest) -> dict:
    vault, db_path = request.app.state.vault, request.app.state.db_path
    source = journal.draft_source(vault, db_path)
    ticket = _bridge(request).redeem(source, body.profile, body.token)
    if ticket.command["kind"] == "connect":
        return {"source": source, "profile": ticket.profile, "target": {"kind": "home"}}
    target = destination(vault, ticket.command, follow_uid=False)
    if target["kind"] == "evaluation":
        _evaluation(request, target)
    return {"source": source, "target": target}


@router.post("/recent", dependencies=[Depends(_browser)])
def update_recent(request: Request, body: RecentSnapshot) -> dict:
    _source(request, body.source)
    entries = [entry.model_dump(mode="json", exclude_none=True) for entry in body.visits
               if entry.at is not None and entry.kind in {"today", "week", "month", "note", "structure"}]
    _bridge(request).update_recent(body.source, body.profile, entries)
    return {"connected": True}


@router.get("/catalog", dependencies=[Depends(_local_pulse)])
def catalog(request: Request, source: Digest, profile: Token, alerts: bool = True) -> dict:
    _source(request, source)
    vault = request.app.state.vault
    recent = []
    entries = _bridge(request).recent(source, profile)
    for entry in entries or []:
        try:
            recent.append(destination(vault, entry))
        except VaultError as error:
            if error.status not in {400, 404, 409}:
                raise
            recent.append({"kind": "unavailable", "label": entry.get("path", ""),
                           "message": "원본 문서를 확인할 수 없어요."})
    warnings = []
    if alerts:
        conn = db.connect(request.app.state.db_path)
        try:
            for item in evaluations.stalled_cells(conn, limit=None)["items"]:
                try:
                    path = item["page_path"]
                    if not isinstance(path, str) or not safe_path(path):
                        continue
                    page = vault.read(path)
                    entry = {"kind": "evaluation", "path": path, "page_uid": page["meta"].get("page_uid"),
                             "created": page["meta"].get("created"), "evaluation_id": item["evaluation_id"],
                             "cell_id": item["cell_id"]}
                    entry = destination(vault, entry, follow_uid=False)
                except VaultError as error:
                    if error.status not in {400, 404, 409}:
                        raise
                    continue
                warnings.append({**entry, "stage": item["stage_label"], "age": round(item["wait_h"], 1),
                                 "severity": item["warn"], "stage_key": item["stage_key"], "entered_at": item["at"],
                                 "lot_no": item["lot_no"], "wafer_no": item["wafer_no"], "equipment": item["equipment"]})
        finally:
            conn.close()
    return {"paired": entries is not None, "recent": recent, "alerts": warnings}


@router.get("/search", dependencies=[Depends(_local_pulse)])
def search_notes(request: Request, source: Digest, q: Annotated[str, Query(max_length=250)]) -> dict:
    _source(request, source)
    conn = db.connect(request.app.state.db_path)
    try:
        matches = search.search(request.app.state.vault, conn, q, 15, include_page_identity=True)["pages"]
        return {"items": [{**entry, "kind": "note", "label": entry["title"]} for entry in matches
                          if entry["type"] == "note" and (entry["page_uid"] or entry["created"])]}
    finally:
        conn.close()
