from pathlib import Path
import re

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.config import DEFAULT_CONFIG_PATH
from app.confluence_publish import (
    DEFAULTS_KEY, META_KEY, Defaults, Policy, Target, in_journal, initial_meta, read_config, read_new_defaults,
    read_policy, resolve_policy, save_new_defaults,
)
from app.confluence_publish_approval import PublishApprovals
from app.confluence_publish_executor import ApprovedMcpWriteAdapter, LocalExecutor, ManualExecutor, Snapshot, WriteTarget
from app.vault import Vault, VaultError, content_revision


def _local_browser(request: Request) -> None:
    server = request.scope.get("server")
    client = request.client
    headers = request.headers
    if not server or server[0] != "127.0.0.1" or client is None or client.host != "127.0.0.1":
        raise VaultError("앱 화면에서 게시 설정을 열어 주세요.", 403)
    authority = "127.0.0.1" if server[1] == 80 else f"127.0.0.1:{server[1]}"
    origin = headers.getlist("origin")
    expected_origin = [f"http://{authority}"]
    if (request.scope["scheme"] != "http" or headers.getlist("host") != [authority]
            or any(name == "forwarded" or name.startswith("x-forwarded-") for name in headers)
            or headers.getlist("sec-fetch-site") != ["same-origin"]
            or headers.getlist("x-mi-publish-policy") != ["1"]
            or (origin != expected_origin and (request.method != "GET" or origin))):
        raise VaultError("앱 화면에서 게시 설정을 열어 주세요.", 403)


router = APIRouter(prefix="/api/pages/confluence-publish", dependencies=[Depends(_local_browser)])
LOCAL_ATTACHMENT = re.compile(r"\]\(\s*<?(?:files[/\\]|file:|/api/(?:pages|tasks)/file|data:)", re.IGNORECASE)
_approvals = PublishApprovals()


class PolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected: Policy
    policy: Policy


class DefaultsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected: Defaults
    defaults: Defaults


class PublishIntent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected: Policy
    target: Target | None
    binding_revision: str | None = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    content_revision: str = Field(pattern=r"^[a-f0-9]{64}$")


class PublishApproval(BaseModel):
    model_config = ConfigDict(extra="forbid")

    approval: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


def config_path(request: Request) -> Path:
    return getattr(request.app.state, "confluence_config", DEFAULT_CONFIG_PATH)


def ordinary_page_meta(request: Request, parent: str, page_type: str) -> dict:
    meta = initial_meta(parent, page_type)
    if meta:
        try:
            defaults = read_new_defaults(request.app.state.db_path, config_path(request))
        except VaultError:
            # A broken optional policy must not prevent ordinary note creation.
            defaults = Defaults()
        meta[DEFAULTS_KEY] = defaults.model_dump()
    return meta


def _page(vault: Vault, path: str, page_uid: str) -> dict:
    requested = Path(path.replace("\\", "/"))
    if not page_uid or not requested.parts or requested.anchor:
        raise VaultError("페이지를 찾을 수 없어요.", 404)
    try:
        folder = vault.root.joinpath(requested).resolve().relative_to(vault.root.resolve())
    except ValueError:
        raise VaultError("페이지를 찾을 수 없어요.", 404) from None
    if in_journal(requested) or in_journal(folder):
        raise VaultError("이 페이지는 게시 설정을 지원하지 않아요.", 404)
    page = vault.read(path)
    meta = page["meta"]
    if meta.get("page_uid") != page_uid:
        raise VaultError("페이지를 다시 열어 주세요.", 404)
    if meta.get("type") != "note":
        raise VaultError("이 페이지는 게시 설정을 지원하지 않아요.", 404)
    return page


def _state(request: Request, meta: dict, policy: Policy) -> dict:
    state = resolve_policy(config_path(request), policy, meta)
    adapter: ApprovedMcpWriteAdapter | None = getattr(request.app.state, "confluence_write_adapter", None)
    target = adapter.target(state["target"]) if state["ready"] and adapter else None
    state["can_publish"] = target is not None
    state["binding_revision"] = target.approval_identity if target is not None else None
    return state


@router.get("")
def get_policy(request: Request, response: Response, path: str, page_uid: str) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        meta = _page(vault, path, page_uid)["meta"]
        state = _state(request, meta, read_policy(meta))
    response.headers["Cache-Control"] = "no-store"
    return state


@router.put("")
def put_policy(request: Request, response: Response, path: str, page_uid: str, body: PolicyUpdate) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        meta = _page(vault, path, page_uid)["meta"]
        current = read_policy(meta)
        if body.expected != current:
            raise VaultError("다른 창에서 게시 설정을 바꿨어요. 다시 불러와 주세요.", 409)
        changes = {}
        if body.policy.mode == "inherit" and current.mode != "inherit":
            defaults = read_new_defaults(request.app.state.db_path, config_path(request))
            changes[DEFAULTS_KEY] = defaults.model_dump()
        state = _state(request, {**meta, **changes}, body.policy)
        disabling_existing_target = body.policy.mode == "off" and body.policy.target == current.target
        if body.policy.target is not None and body.policy.target not in state["targets"] and not disabling_existing_target:
            raise VaultError("로컬에 등록된 게시 목적지를 선택해 주세요.", 422)
        if body.policy != current:
            vault.set_meta(path, **changes, **{META_KEY: state["policy"]})
    response.headers["Cache-Control"] = "no-store"
    return state


@router.get("/defaults")
def get_defaults(request: Request, response: Response) -> dict:
    path = config_path(request)
    response.headers["Cache-Control"] = "no-store"
    return {"defaults": read_new_defaults(request.app.state.db_path, path).model_dump(),
            "targets": read_config(path)[1]}


@router.put("/defaults")
def put_defaults(request: Request, response: Response, body: DefaultsUpdate) -> dict:
    with request.app.state.vault.content_lock():
        targets = save_new_defaults(request.app.state.db_path, config_path(request), body.expected, body.defaults)
    response.headers["Cache-Control"] = "no-store"
    return {"defaults": body.defaults.model_dump(), "targets": targets}


def _publication(request: Request, path: str, page_uid: str,
                 intent: PublishIntent | None = None) -> tuple[WriteTarget, Snapshot, str, str]:
    vault = request.app.state.vault
    page = _page(vault, path, page_uid)
    meta = page["meta"]
    current = read_policy(meta)
    state = _state(request, meta, current)
    if not state["enabled"]:
        raise VaultError("이 페이지의 게시가 꺼져 있어요.", 409)
    if not state["ready"]:
        raise VaultError("등록된 게시 목적지를 먼저 선택해 주세요.", 422)
    alias = state["target"]
    if intent and (current != intent.expected or alias != intent.target):
        raise VaultError("게시 설정이 바뀌었어요. 설정을 다시 열어 주세요.", 409)
    adapter: ApprovedMcpWriteAdapter | None = getattr(request.app.state, "confluence_write_adapter", None)
    target = adapter.target(alias) if adapter is not None else None
    if target is None:
        raise VaultError("승인된 게시 연결이 설정되지 않았어요.", 503)
    markdown = page["content"]
    if intent and (target.approval_identity != intent.binding_revision
                   or content_revision(markdown) != intent.content_revision):
        raise VaultError("저장본 또는 게시 목적지가 바뀌었어요. 노트와 설정을 다시 확인해 주세요.", 409)
    if LOCAL_ATTACHMENT.search(markdown):
        raise VaultError("로컬 첨부가 포함된 노트는 첨부 게시가 연결된 뒤에 게시할 수 있어요.", 422)
    snapshot = Snapshot(title=meta["title"], markdown=markdown)
    fingerprint = content_revision("\0".join((str(id(request.app)), page_uid, alias, target.identity,
                                               target.approval_identity, current.model_dump_json(), snapshot.revision)))
    return target, snapshot, fingerprint, alias


@router.post("/prepare")
def prepare_publish(request: Request, response: Response, path: str, page_uid: str, body: PublishIntent) -> dict:
    with request.app.state.vault.content_lock():
        target, snapshot, fingerprint, alias = _publication(request, path, page_uid, body)
    response.headers["Cache-Control"] = "no-store"
    return {"approval": _approvals.issue(fingerprint), "alias": alias, "destination_id": target.identity[:12],
            "title": snapshot.title, "markdown": snapshot.markdown, "revision": snapshot.revision[:12]}


@router.post("/now")
def publish_now(request: Request, response: Response, path: str, page_uid: str, body: PublishApproval) -> dict:
    vault = request.app.state.vault
    approved_fingerprint = _approvals.consume(body.approval)

    def prepare() -> tuple[WriteTarget, Snapshot]:
        with vault.content_lock():
            target, snapshot, fingerprint, _ = _publication(request, path, page_uid)
            if approved_fingerprint != fingerprint:
                raise VaultError("본문 또는 게시 목적지가 바뀌었어요. 다시 확인해 주세요.", 409)
            return target, snapshot

    executor: LocalExecutor = getattr(request.app.state, "confluence_executor", ManualExecutor())
    response.headers["Cache-Control"] = "no-store"
    return {"result": executor.execute(vault.root, page_uid, prepare)}
