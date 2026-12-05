from pathlib import Path

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict

from app.config import DEFAULT_CONFIG_PATH
from app.confluence_publish import META_KEY, Policy, in_journal, read_policy, resolve_policy
from app.vault import Vault, VaultError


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


class PolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected: Policy
    policy: Policy


def _page_meta(vault: Vault, path: str, page_uid: str) -> dict:
    requested = Path(path.replace("\\", "/"))
    if not page_uid or not requested.parts or requested.anchor:
        raise VaultError("페이지를 찾을 수 없어요.", 404)
    try:
        folder = vault.root.joinpath(requested).resolve().relative_to(vault.root.resolve())
    except ValueError:
        raise VaultError("페이지를 찾을 수 없어요.", 404) from None
    if in_journal(requested) or in_journal(folder):
        raise VaultError("이 페이지는 게시 설정을 지원하지 않아요.", 404)
    meta = vault.read(path)["meta"]
    if meta.get("page_uid") != page_uid:
        raise VaultError("페이지를 다시 열어 주세요.", 404)
    if meta.get("type") != "note":
        raise VaultError("이 페이지는 게시 설정을 지원하지 않아요.", 404)
    return meta


@router.get("")
def get_policy(request: Request, response: Response, path: str, page_uid: str) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        policy = read_policy(_page_meta(vault, path, page_uid))
    response.headers["Cache-Control"] = "no-store"
    return resolve_policy(getattr(request.app.state, "confluence_config", DEFAULT_CONFIG_PATH), policy)


@router.put("")
def put_policy(request: Request, response: Response, path: str, page_uid: str, body: PolicyUpdate) -> dict:
    vault = request.app.state.vault
    with vault.content_lock():
        current = read_policy(_page_meta(vault, path, page_uid))
        if body.expected != current:
            raise VaultError("다른 창에서 게시 설정을 바꿨어요. 다시 불러와 주세요.", 409)
        state = resolve_policy(getattr(request.app.state, "confluence_config", DEFAULT_CONFIG_PATH), body.policy)
        disabling_existing_target = body.policy.mode == "off" and body.policy.target == current.target
        if body.policy.target is not None and body.policy.target not in state["targets"] and not disabling_existing_target:
            raise VaultError("로컬에 등록된 게시 목적지를 선택해 주세요.", 422)
        if body.policy != current:
            vault.set_meta(path, **{META_KEY: state["policy"]})
    response.headers["Cache-Control"] = "no-store"
    return state
