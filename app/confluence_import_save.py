from __future__ import annotations

import json
from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app import top_trees
from app.confluence_import import MAX_PAGES, ConfluencePreview, PreviewNode, SourcePage, source_link, source_region
from app.journal_paths import JOURNAL_ROOT, journal_parts
from app.vault import META, Vault, VaultError, check_content_revision

SOURCE = "confluence_import"
SECTIONS = "confluence_import_sections"
PUBLISH_OFF = {"mode": "off"}
PageId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: PageId
    version: Annotated[int, Field(gt=0, strict=True)]
    parent_id: PageId | None


class Target(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Annotated[str, Field(min_length=1, max_length=4096)]
    page_uid: Annotated[str, Field(min_length=1, max_length=128)]
    revision: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class SelectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: Annotated[str, Field(min_length=1, max_length=2048)]
    pages: Annotated[list[Selection], Field(min_length=1, max_length=MAX_PAGES)]

    @model_validator(mode="after")
    def validate_selection(self) -> SelectionRequest:
        if len({page.id for page in self.pages}) != len(self.pages):
            raise ValueError("Selection must contain unique page IDs.")
        return self


class SaveRequest(SelectionRequest):
    mode: Literal["tree", "merge"]
    target: Target | None = None

    @model_validator(mode="after")
    def validate_target(self) -> SaveRequest:
        if (self.mode == "merge") != (self.target is not None):
            raise ValueError("Merge must identify an existing destination.")
        return self


def _digest(value: object) -> str:
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def selection_fingerprint(pages: list[Selection]) -> str:
    return _digest(sorted((page.model_dump() for page in pages), key=lambda page: page["id"]))


def import_job(origin: str, root_id: str, target: Target | None) -> str:
    return _digest([origin, root_id, target.page_uid if target else None])


def _origin(url: str) -> str:
    parts = urlsplit(url)
    host = parts.hostname
    if host and ":" in host:
        host = f"[{host}]"
    return f"https://{host}" + (f":{parts.port}" if parts.port not in (None, 443) else "")


def selected_sources(root: PreviewNode, pages: list[Selection]) -> list[tuple[SourcePage, str | None]]:
    available = {page.id: page for page in pages}
    selected = []

    def walk(node: PreviewNode, parent: str | None) -> None:
        choice = available.get(node.source.id)
        if choice is None:
            return
        if choice.version != node.source.version or choice.parent_id != parent:
            raise VaultError("출처 버전이나 계층이 바뀌었습니다. 트리를 다시 조회하세요.", 409)
        selected.append((node.source, parent))
        for child in node.children:
            walk(child, node.source.id)

    walk(root, None)
    if len(selected) != len(pages):
        raise VaultError("선택한 문서를 루트에서 모두 확인할 수 없습니다. 트리를 다시 조회하세요.", 409)
    return selected


def _link(url: str, version: int) -> str:
    return source_link(url, version)


def _source(source: SourcePage, parent: str | None, origin: str, root_id: str) -> dict:
    return {"origin": origin, "root_id": root_id, "id": source.id, "parent_id": parent,
            "url": source.url, "version": source.version, "title": source.title}


def _root_title(vault: Vault, source: SourcePage, display_names: dict[str, str]) -> str:
    # The imported title can contain characters Windows reserves for paths.
    title = source.title[:top_trees.MAX_NAME].strip().rstrip(".")
    try:
        top_trees.check_name(vault, title, enforce_unique=False)
    except VaultError:
        title = f"Confluence {source.id[:25]}"
    for serial in range(1, 1001):
        suffix = f" ({serial})" if serial > 1 else ""
        candidate = title[:top_trees.MAX_NAME - len(suffix)] + suffix
        try:
            return top_trees.check_name(vault, candidate, names=display_names)
        except VaultError:
            continue
    raise VaultError("가져오기 트리 이름을 정할 수 없습니다.", 409)


def _destination(vault: Vault, target: Target) -> dict:
    relative = Path(target.path)
    path = (vault.root / relative).resolve()
    if (relative.is_absolute() or relative.drive or not path.is_relative_to(vault.root.resolve())
            or journal_parts(relative)[:1] == (JOURNAL_ROOT,)):
        raise VaultError("가져올 노트를 다시 선택하세요.", 409)
    page = vault.read(target.path)
    meta = page["meta"]
    if page["path"] != target.path or meta.get("type") != "note" or meta.get("task_id") is not None:
        raise VaultError("일반 노트를 병합 위치로 선택하세요.", 409)
    if meta.get("page_uid") != target.page_uid:
        raise VaultError("대상 노트가 바뀌었습니다. 병합 위치를 다시 선택하세요.", 409)
    return page


def _saved_pages(vault: Vault, nodes: list[dict], job: str) -> dict[str, tuple[str, dict]]:
    found: dict[str, tuple[str, dict]] = {}
    pending = list(nodes)
    while pending:
        node = pending.pop()
        path = node["path"]
        marker = vault._read_meta(vault._dir(path)).get(SOURCE)
        if not isinstance(marker, dict) or marker.get("job") != job:
            continue
        page_id = marker["id"]
        if page_id in found:
            raise VaultError("같은 출처의 노트가 여러 개 있습니다. 현재 위치를 확인하세요.", 409)
        found[page_id] = (path, marker)
        pending.extend(node["children"])
    return found


def _complete_merge(vault: Vault, target: dict, job: str, sections: dict, rollback: ExitStack | None = None) -> None:
    record = dict(sections[job])
    revision = record.pop("pending_revision")
    completed = {**sections, job: record}
    content = target["content"]
    path = target["path"]
    marker = f"<!-- confluence-import:{job} -->"
    markers = content.splitlines().count(marker)
    if markers > 1:
        raise VaultError("같은 원문 구간이 여러 개입니다. 기존 노트를 확인하세요.", 409)
    if markers == 1:
        vault.set_meta(path, **{SECTIONS: completed})
        return
    check_content_revision(content, revision)
    eol = "\r\n" if "\r\n" in content else "\n"
    prefix = content + eol * 2 if content else ""
    source = record["source"]
    block = eol.join([marker, "## Confluence 원문", _link(source["url"], source["version"]), ""])
    vault.write(path, prefix + block, revision, rollback=rollback, extra_meta={SECTIONS: completed})


def _existing(vault: Vault, request: SaveRequest, job: str, root_id: str, fingerprint: str
              ) -> tuple[dict | None, dict[str, tuple[str, dict]], dict | None]:
    tree = vault.tree()
    destination = None
    if request.target is not None:
        destination = _destination(vault, request.target)
        sections = destination["meta"].get(SECTIONS, {})
        if record := sections.get(job):
            _check_plan(record, fingerprint)
            pending = "pending_revision" in record
            if pending:
                _complete_merge(vault, destination, job, sections)
            return destination, {}, {"path": destination["path"], "created": pending}
        check_content_revision(destination["content"], request.target.revision)
        stack = list(tree)
        while stack:
            node = stack.pop()
            if node["path"] == destination["path"]:
                tree = node["children"]
                break
            stack.extend(node["children"])
        else:
            raise VaultError("트리에서 대상 노트를 다시 선택하세요.", 409)
    saved = _saved_pages(vault, tree, job)
    for _, marker in saved.values():
        _check_plan(marker, fingerprint)
    if root_id in saved and saved[root_id][1].get("complete") is True:
        return destination, saved, {"path": saved[root_id][0], "created": False}
    return destination, saved, None


def _check_plan(record: dict, fingerprint: str) -> None:
    if record["plan"] != fingerprint:
        raise VaultError("이 위치에 같은 루트의 가져오기 기록이 있습니다. 기존 노트를 확인하세요.", 409)


def save_import(vault: Vault, service: ConfluencePreview, request: SaveRequest,
                display_names: dict[str, str]) -> dict:
    root_id = service.approved_root_id(request.url)
    origin = _origin(request.url)
    job = import_job(origin, root_id, request.target)
    fingerprint = selection_fingerprint(request.pages)
    with vault.content_lock():
        _, _, completed = _existing(vault, request, job, root_id, fingerprint)
        if completed:
            return completed

    selected = selected_sources(service.preview(request.url), request.pages)
    with vault.content_lock():
        target, saved, completed = _existing(vault, request, job, root_id, fingerprint)
        if completed:
            return completed
        paths: dict[str, str] = {}
        created: list[str] = []
        with ExitStack() as rollback:
            rollback.callback(vault.discard_created, created)
            for source, source_parent in selected:
                if target and source_parent is None:
                    paths[source.id] = target["path"]
                    continue
                parent = paths[source_parent] if source_parent is not None else ""
                if source.id in saved:
                    path = saved[source.id][0]
                    if path.rpartition("/")[0] != parent:
                        raise VaultError("가져오기 중 만들어진 노트가 이동했습니다. 현재 위치를 확인하세요.", 409)
                else:
                    title = source.title if parent else _root_title(vault, source, display_names)
                    section = f"{job}:{source.id}"
                    marker = {**_source(source, source_parent, origin, root_id), "job": job,
                              "plan": fingerprint, "section_id": section}
                    folder_name = None
                    if parent:
                        try:
                            folder_name = top_trees.check_name(vault, title, enforce_unique=False)
                        except VaultError:
                            folder_name = f"Confluence {source.id[:25]}"
                    path = vault.create(parent, title, folder_name=folder_name,
                                        content=source_region(section, _link(source.url, source.version)),
                                        extra_meta={SOURCE: marker, "confluence_publish": PUBLISH_OFF})["path"]
                    created.append(path)
                paths[source.id] = path
            path = paths[root_id]
            if target:
                source = selected[0][0]
                sections = dict(target["meta"].get(SECTIONS, {}))
                sections[job] = {
                    "plan": fingerprint, "section_id": job, "source": _source(source, None, origin, root_id),
                    "pending_revision": request.target.revision,
                }
                meta = vault._dir(path) / META
                rollback.callback(vault._restore_content, meta, meta.read_bytes())
                # Record the prepared merge before publishing its body so the marker can finish an interrupted save.
                vault.set_meta(path, **{SECTIONS: sections})
                _complete_merge(vault, target, job, sections, rollback)
            else:
                marker = vault.read(path)["meta"][SOURCE]
                vault.set_meta(path, **{SOURCE: {**marker, "complete": True}})
            rollback.pop_all()
        return {"path": path, "created": True}
