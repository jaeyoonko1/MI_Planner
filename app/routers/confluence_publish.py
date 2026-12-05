from collections.abc import Callable
import logging
from pathlib import Path
from threading import Event, Thread
from time import time

from fastapi import APIRouter, Depends, FastAPI, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app import issue_pages, placement
from app.config import DEFAULT_CONFIG_PATH
from app.confluence_publish import (
    DEFAULTS_KEY, META_KEY, Defaults, Policy, Target, in_journal, initial_meta, read_config, read_new_defaults,
    read_policy, resolve_policy, save_new_defaults,
)
from app.confluence_publish_approval import PublishApprovals
from app.confluence_publish_attachments import attachments_for
from app.confluence_publish_executor import ApprovedMcpWriteAdapter, LocalExecutor, ManualExecutor, Snapshot, WriteTarget
from app.confluence_publish_queue import Job, PublishQueue, due_at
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
_approvals = PublishApprovals()
_AUTO_BINDING = "confluence_auto_binding"
log = logging.getLogger(__name__)


class PolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected: Policy
    policy: Policy
    binding_revision: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{43}$")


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
        target = _target(request.app, defaults.target)
        if defaults.enabled and defaults.schedule != "manual" and target is not None:
            meta[_AUTO_BINDING] = target.identity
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


def _target(app: FastAPI, alias: str | None) -> WriteTarget | None:
    adapter: ApprovedMcpWriteAdapter | None = getattr(app.state, "confluence_write_adapter", None)
    return adapter.target(alias) if adapter is not None else None


def _state(app: FastAPI, meta: dict, policy: Policy) -> dict:
    state = resolve_policy(getattr(app.state, "confluence_config", DEFAULT_CONFIG_PATH), policy, meta)
    target = _target(app, state["target"]) if state["ready"] else None
    state["can_publish"] = target is not None
    state["binding_revision"] = target.approval_identity if target is not None else None
    state["automatic_ready"] = (state["schedule"] != "manual" and target is not None
                                and meta.get(_AUTO_BINDING) == target.identity)
    return state


def _target_binding_revisions(app: FastAPI, aliases: list[str]) -> dict[str, str]:
    bindings = {}
    for alias in aliases:
        target = _target(app, alias)
        if target is not None:
            bindings[alias] = target.approval_identity
    return bindings


def _settings_bindings(request: Request, state: dict) -> None:
    state["target_binding_revisions"] = _target_binding_revisions(request.app, state["targets"])
    if state["policy"]["mode"] != "inherit":
        try:
            defaults = read_new_defaults(request.app.state.db_path, config_path(request))
            state["inherit_target"] = defaults.target
        except VaultError:
            pass


@router.get("")
def get_policy(request: Request, response: Response, path: str, page_uid: str) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        meta = _page(vault, path, page_uid)["meta"]
        state = _state(request.app, meta, read_policy(meta))
    _settings_bindings(request, state)
    state["queue"] = _queue_status(vault, page_uid)
    response.headers["Cache-Control"] = "no-store"
    return state


@router.put("")
def put_policy(request: Request, response: Response, path: str, page_uid: str, body: PolicyUpdate) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        page = _page(vault, path, page_uid)
        meta = page["meta"]
        current = read_policy(meta)
        if body.expected != current:
            raise VaultError("다른 창에서 게시 설정을 바꿨어요. 다시 불러와 주세요.", 409)
        changes = {}
        if body.policy.mode == "inherit" and current.mode != "inherit":
            defaults = read_new_defaults(request.app.state.db_path, config_path(request))
            changes[DEFAULTS_KEY] = defaults.model_dump()
        state = _state(request.app, {**meta, **changes}, body.policy)
        disabling_existing_target = body.policy.mode == "off" and body.policy.target == current.target
        if body.policy.target is not None and body.policy.target not in state["targets"] and not disabling_existing_target:
            raise VaultError("로컬에 등록된 게시 목적지를 선택해 주세요.", 422)
        target = _target(request.app, state["target"]) if state["ready"] and state["schedule"] != "manual" else None
        if (state["ready"] and state["schedule"] != "manual" and body.binding_revision is not None
                and (target is None or target.approval_identity != body.binding_revision)):
            raise VaultError("게시 목적지가 바뀌었어요. 설정을 다시 불러와 주세요.", 409)
        binding = target.identity if target is not None else None
        if binding is not None and meta.get(_AUTO_BINDING) not in (None, binding) and body.binding_revision is None:
            raise VaultError("자동 게시의 새 목적지를 확인하고 설정을 다시 저장해 주세요.", 409)
        if binding != meta.get(_AUTO_BINDING):
            changes[_AUTO_BINDING] = binding
        state["automatic_ready"] = target is not None
        if body.policy != current or changes:
            vault.set_meta(path, **changes, **{META_KEY: state["policy"]})
            page["meta"] = {**meta, **changes, META_KEY: state["policy"]}
            record_saved(request, page, policy_changed=True)
            if "publish_queue_error" in page:
                state["publish_queue_error"] = page["publish_queue_error"]
    response.headers["Cache-Control"] = "no-store"
    _settings_bindings(request, state)
    state["queue"] = _queue_status(vault, page_uid)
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
    state = _state(request.app, meta, current)
    if not state["enabled"]:
        raise VaultError("이 페이지의 게시가 꺼져 있어요.", 409)
    if not state["ready"]:
        raise VaultError("등록된 게시 목적지를 먼저 선택해 주세요.", 422)
    alias = state["target"]
    if intent and (current != intent.expected or alias != intent.target):
        raise VaultError("게시 설정이 바뀌었어요. 설정을 다시 열어 주세요.", 409)
    target = _target(request.app, alias)
    if target is None:
        raise VaultError("승인된 게시 연결이 설정되지 않았어요.", 503)
    markdown = page["content"]
    if intent and (target.approval_identity != intent.binding_revision
                   or content_revision(markdown) != intent.content_revision):
        raise VaultError("저장본 또는 게시 목적지가 바뀌었어요. 노트와 설정을 다시 확인해 주세요.", 409)
    snapshot = _snapshot(vault, page)
    fingerprint = content_revision("\0".join((str(id(request.app)), page_uid, alias, target.identity,
                                               target.approval_identity, current.model_dump_json(), snapshot.revision)))
    return target, snapshot, fingerprint, alias


def _snapshot(vault: Vault, page: dict) -> Snapshot:
    markdown = page["content"]
    return Snapshot(page["meta"]["title"], markdown, attachments_for(vault, page["path"], markdown))


@router.post("/prepare")
def prepare_publish(request: Request, response: Response, path: str, page_uid: str, body: PublishIntent) -> dict:
    with request.app.state.vault.content_lock():
        target, snapshot, fingerprint, alias = _publication(request, path, page_uid, body)
    response.headers["Cache-Control"] = "no-store"
    return {"approval": _approvals.issue(fingerprint), "alias": alias, "destination_id": target.identity[:12],
            "title": snapshot.title, "markdown": snapshot.markdown, "revision": snapshot.revision[:12],
            "attachments": [item.name for item in snapshot.attachments]}


@router.post("/now")
def publish_now(request: Request, response: Response, path: str, page_uid: str, body: PublishApproval) -> dict:
    vault = request.app.state.vault
    approved_fingerprint = _approvals.consume(body.approval)
    job: Job | None = None

    def prepare() -> tuple[WriteTarget, Snapshot]:
        nonlocal job
        with vault.content_lock():
            target, snapshot, fingerprint, alias = _publication(request, path, page_uid)
            if approved_fingerprint != fingerprint:
                raise VaultError("본문 또는 게시 목적지가 바뀌었어요. 다시 확인해 주세요.", 409)
            if job is None:
                policy = read_policy(_page(vault, path, page_uid)["meta"])
                now = time()
                job = Job(page_uid=page_uid, path=path, target=alias, revision=snapshot.revision, schedule="manual",
                          daily_time="", due=now + 15, issued_at=now, binding=target.identity,
                          policy=_policy_revision(policy))
            return target, snapshot

    executor: LocalExecutor = getattr(request.app.state, "confluence_executor", ManualExecutor())
    response.headers["Cache-Control"] = "no-store"
    queue = PublishQueue(vault.root)
    try:
        result = executor.execute(vault.root, page_uid, prepare)
    except VaultError as exc:
        if job is None or exc.status not in (502, 503):
            raise
        try:
            queue.enqueue(job)
        except OSError:
            log.error("Could not queue unresolved manual Confluence publication")
            raise VaultError("게시 결과를 확인하지 못했고 로컬 대기도 저장하지 못했어요.", 503) from None
        raise
    else:
        if job is not None:
            try:
                queue.acknowledge(page_uid, job.target, job.revision, job.binding)
            except OSError:
                log.error("Could not acknowledge confirmed Confluence publication in queue")
    return {"result": result}


def _queue_status(vault: Vault, page_uid: str) -> dict | None:
    try:
        return PublishQueue(vault.root).status(page_uid)
    except OSError:
        log.error("Could not read Confluence publish queue")
        return None


def _policy_revision(policy: Policy) -> str:
    return content_revision(policy.model_dump_json())


def _current_page(vault: Vault, path: str, page_uid: str) -> dict:
    try:
        return _page(vault, path, page_uid)
    except VaultError as exc:
        if exc.status != 404:
            raise
    stack = vault.tree()
    while stack:
        item = stack.pop()
        if in_journal(Path(item["path"])):
            continue
        stack.extend(item["children"])
        if item["type"] == "note":
            try:
                return _page(vault, item["path"], page_uid)
            except VaultError as exc:
                if exc.status != 404:
                    raise
    raise VaultError("게시할 페이지가 이동했거나 삭제됐어요.", 404)


class _JobCancelled(VaultError):
    def __init__(self) -> None:
        super().__init__("이전 게시 예약의 목적지 또는 정책이 바뀌었어요.", 409)


class _ManualRevisionChanged(VaultError):
    def __init__(self) -> None:
        super().__init__("이전 승인 이후 저장본이 바뀌었어요.", 409)


def _job_page(app: FastAPI, job: Job) -> tuple[WriteTarget, dict]:
    page = _current_page(app.state.vault, job.path, job.page_uid)
    meta = page["meta"]
    policy = read_policy(meta)
    state = _state(app, meta, policy)
    if (not state["ready"] or state["target"] != job.target or job.binding is None
            or job.policy != _policy_revision(policy)
            or (job.schedule != "manual" and (
                (state["schedule"], state["daily_time"]) != (job.schedule, job.daily_time)
                or meta.get(_AUTO_BINDING) != job.binding))):
        raise _JobCancelled
    target = _target(app, job.target)
    if target is None:
        raise VaultError("승인된 게시 연결을 사용할 때까지 대기해요.", 503)
    if target.identity != job.binding:
        raise _JobCancelled
    return target, page


def _execute_job(app: FastAPI, job: Job) -> str:
    vault = app.state.vault
    executor: LocalExecutor = getattr(app.state, "confluence_executor", ManualExecutor())

    def prepare() -> tuple[WriteTarget, Snapshot]:
        with vault.content_lock():
            target, page = _job_page(app, job)
            try:
                snapshot = _snapshot(vault, page)
            except VaultError as exc:
                if job.schedule == "manual" and exc.status == 422:
                    raise _ManualRevisionChanged from None
                raise
            if snapshot.revision != job.revision:
                if job.schedule == "manual":
                    raise _ManualRevisionChanged
                raise _JobCancelled
            return target, snapshot

    def reconciliation_target() -> WriteTarget:
        with vault.content_lock():
            return _job_page(app, job)[0]

    try:
        try:
            return executor.execute(vault.root, job.page_uid, prepare)
        except _ManualRevisionChanged:
            reconcile = getattr(executor, "reconcile_only", None)
            return reconcile(vault.root, job.page_uid, reconciliation_target) if reconcile else "unconfirmed"
    except _JobCancelled:
        return "cancelled"


def record_saved(request: Request, page: dict, *, policy_changed: bool = False) -> None:
    """Record after the publishing source has committed, under its existing vault lock."""
    vault = request.app.state.vault
    meta = page["meta"]
    page_uid = meta.get("page_uid")
    if meta.get("type") != "note" or in_journal(Path(page["path"].replace("\\", "/"))):
        return
    queue = PublishQueue(vault.root)
    try:
        policy = read_policy(meta)
        if policy.mode == "off":
            if policy_changed and page_uid:
                queue.cancel(page_uid)
            return
        state = _state(request.app, meta, policy)
        schedule = state["schedule"]
        if policy_changed:
            job = queue.job(page_uid) if page_uid else None
            if job is None or job.status not in ("waiting", "offline"):
                return
            if (not state["automatic_ready"] or state["target"] != job.target or job.schedule == "manual"
                    or meta.get(_AUTO_BINDING) != job.binding):
                queue.cancel(page_uid)
                return
        if not state["automatic_ready"]:
            return
        if not page_uid:
            page_uid = issue_pages.identity(vault, page["path"])["meta"]["page_uid"]
            meta["page_uid"] = page_uid
        snapshot = _snapshot(vault, page)
        now = time()
        queue.enqueue(Job(page_uid=page_uid, path=page["path"], target=state["target"],
                          binding=meta[_AUTO_BINDING], policy=_policy_revision(policy),
                          revision=snapshot.revision, schedule=schedule, daily_time=state["daily_time"],
                          due=due_at(schedule, state["daily_time"], now), issued_at=now))
        wake: Event | None = getattr(request.app.state, "confluence_publish_wake", None)
        if wake is not None:
            wake.set()
    except (OSError, VaultError):
        log.error("Could not record Confluence publish intent after local save")
        page["publish_queue_error"] = "게시 대기를 저장하지 못했어요. 게시 설정이나 첨부를 확인해 주세요."


def record_linked_saved(request: Request, issue: dict) -> str | None:
    vault = request.app.state.vault
    try:
        path = placement.existing_page(vault, issue)
        if path:
            page = vault.read(path)
            record_saved(request, page)
            return page.get("publish_queue_error")
    except (OSError, VaultError):
        log.error("Could not inspect linked note after local save")
        return "연결 노트의 게시 대기를 확인하지 못했어요."
    return None


def run_publish_tick(app: FastAPI, now: float | None = None) -> None:
    PublishQueue(app.state.vault.root).run_due(lambda job: _execute_job(app, job), now)


def start_publish_worker(app: FastAPI) -> Callable[[], None]:
    stopped = Event()
    if not getattr(app.state, "confluence_run_worker", True):
        return stopped.set
    wake = Event()
    app.state.confluence_publish_wake = wake

    def loop() -> None:
        while not stopped.is_set():
            wake.wait(5)
            wake.clear()
            if stopped.is_set():
                break
            try:
                run_publish_tick(app)
            except OSError:
                log.error("Confluence publish queue is temporarily unavailable")

    thread = Thread(target=loop, name="confluence-publish", daemon=True)
    thread.start()

    def stop() -> None:
        stopped.set()
        wake.set()
        thread.join(timeout=2)

    return stop
