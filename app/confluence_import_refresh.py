from __future__ import annotations

import re
from contextlib import ExitStack
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ValidationError

from app.confluence_import import ConfluencePreview, SourcePage, source_link, source_region
from app.confluence_import_save import (
    SECTIONS,
    SOURCE,
    SaveRequest,
    Selection,
    _destination,
    _origin,
    _saved_pages,
    _source,
    import_job,
    selected_sources,
    selection_fingerprint,
)
from app.vault import Vault, VaultError, check_content_revision, content_revision
from app.vault_content import replace_content

FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
RAW_CODE = re.compile(r"^ {0,3}<(pre|script|style|textarea)(?:\s|>|$)", re.IGNORECASE)


class RefreshPage(BaseModel):
    path: str
    created: str | None
    page_uid: str | None
    merged: bool
    section: str | None
    adopt_legacy: bool
    before: dict[str, Any]
    after: dict[str, Any]


class RefreshPlan(BaseModel):
    previous: str
    requested: str
    pages: list[RefreshPage]

    def result(self, updated: bool) -> dict:
        return {"path": self.pages[0].path, "child_paths": sorted(page.path for page in self.pages[1:]),
                "updated": updated}


def saved_child_paths(vault: Vault, service: ConfluencePreview, request: SaveRequest, path: str) -> list[str]:
    root_id = service.approved_root_id(request.url)
    job = import_job(_origin(request.url), root_id, request.target)
    with vault.content_lock():
        if not vault.exists(path):
            return []
        found = _saved_pages(vault, vault.tree(vault._dir(path)), job)
        return sorted(found[page.id][0] for page in request.pages if page.id in found)


def _region_indices(lines: list[str], marker: str) -> list[int]:
    indices = []
    fence = ""
    raw_end = ""
    for index, line in enumerate(lines):
        if raw_end:
            if raw_end in line.lower():
                raw_end = ""
            continue
        match = FENCE.match(line)
        if fence:
            if match and match[1][0] == fence[0] and len(match[1]) >= len(fence) and not match[2].strip():
                fence = ""
            continue
        # Match the note editor's fence opener, including backticks in its info string.
        if match:
            fence = match[1]
            continue
        if raw := RAW_CODE.match(line):
            end = f"</{raw[1].lower()}>"
            if end not in line.lower():
                raw_end = end
            continue
        if re.match(r"^ {0,3}<!--", line):
            if "-->" not in line:
                raw_end = "-->"
        if line == marker:
            indices.append(index)
    return indices


def _replace_link(content: str, page: RefreshPage) -> str:
    old = source_link(page.before["url"], page.before["version"])
    new = source_link(page.after["url"], page.after["version"])
    if old == new:
        return content
    if page.adopt_legacy and content == old + "\n":
        return source_region(page.section, new)
    lines = content.splitlines(keepends=True)
    plain = [line.rstrip("\r\n") for line in lines]
    matches = _region_indices(plain, f"<!-- confluence-import:{page.section} -->") if page.section else []
    if (len(matches) != 1 or plain[matches[0] + 1:matches[0] + 3] not in
            (["## Confluence 원문", old], ["## Confluence 원문", new])):
        raise VaultError("가져온 원문 링크 구간을 한 곳으로 확인할 수 없습니다. 노트를 확인하세요.", 409)
    index = matches[0] + 2
    if plain[index] == old:
        lines[index] = new + lines[index][len(old):]
    return "".join(lines)


def _read_note(vault: Vault, path: str) -> dict:
    if not path or not vault._dir(path).resolve().is_relative_to(vault.root.resolve()):
        raise VaultError("가져온 노트의 위치를 확인하세요.", 409)
    page = vault.read(path)
    if (page["path"] != path or page["meta"].get("type") != "note"
            or page["meta"].get("task_id") is not None):
        raise VaultError("가져온 페이지의 노트 종류 또는 연결이 바뀌었습니다.", 409)
    return page


def _new_plan(vault: Vault, request: SaveRequest, job: str, root_id: str, origin: str,
              selected: list[tuple[SourcePage, str | None]], requested: str) -> RefreshPlan:
    target = _destination(vault, request.target) if request.target else None
    if target is not None:
        record = target["meta"].get(SECTIONS, {}).get(job)
        if not record or "pending_revision" in record:
            raise VaultError("이 노트에서 완료된 가져오기를 찾을 수 없습니다.", 409)
        saved = _saved_pages(vault, vault.tree(vault._dir(target["path"])), job)
        saved[root_id] = (target["path"], record["source"])
        previous = record["plan"]
    else:
        saved = _saved_pages(vault, vault.tree(), job)
        if root_id not in saved or not saved[root_id][1].get("complete"):
            raise VaultError("완료된 가져오기 트리를 찾을 수 없습니다.", 409)
        previous = saved[root_id][1]["plan"]

    prior_selection = [
        Selection(id=info["id"], parent_id=info["parent_id"], version=info["version"])
        for _, info in saved.values()
    ]
    if (selection_fingerprint(prior_selection) != previous
            or {(page.id, page.parent_id) for page in prior_selection}
            != {(page.id, page.parent_id) for page in request.pages}):
        raise VaultError("처음 가져온 문서와 계층을 같은 위치에서 다시 선택하세요.", 409)

    pages = []
    for source, parent in selected:
        path, prior = saved[source.id]
        merged = target is not None and source.id == root_id
        metadata = (target if merged else _read_note(vault, path))["meta"]
        if (not merged and prior.get("plan") != previous):
            raise VaultError("이전 가져오기 정보가 서로 일치하지 않습니다.", 409)
        if (prior["origin"] != origin or prior["root_id"] != root_id or source.version < prior["version"]):
            raise VaultError("이전 출처 또는 버전을 확인할 수 없습니다.", 409)
        after = _source(source, parent, origin, root_id)
        before = {name: prior[name] for name in after}
        section = record["section_id"] if merged else prior.get("section_id")
        adopt = section is None and (before["url"], before["version"]) != (after["url"], after["version"])
        pages.append(RefreshPage(path=path, created=metadata.get("created"), page_uid=metadata.get("page_uid"),
                                 merged=merged, section=f"{job}:{source.id}" if adopt else section,
                                 adopt_legacy=adopt, before=before, after=after))
    plan = RefreshPlan(previous=previous, requested=requested, pages=pages)
    if target is not None and (previous != requested or any(page.before != page.after for page in pages)):
        check_content_revision(target["content"], request.target.revision)
    return plan


def _plan_writes(vault: Vault, job: str, plan: RefreshPlan) -> list[tuple[str, str, str, dict]]:
    writes = []
    for entry in plan.pages:
        page = _read_note(vault, entry.path)
        meta = page["meta"]
        if ((entry.created is None and entry.page_uid is None) or meta.get("created") != entry.created
                or (entry.page_uid is not None and meta.get("page_uid") != entry.page_uid)):
            raise VaultError("가져온 노트가 다른 페이지로 바뀌었습니다.", 409)
        sections = meta.get(SECTIONS, {})
        marker = sections.get(job) if entry.merged else meta.get(SOURCE)
        if (not isinstance(marker, dict) or "pending_revision" in marker
                or (not entry.merged and marker.get("job") != job)):
            raise VaultError("저장된 원문 정보를 확인할 수 없습니다.", 409)
        current = marker["source"] if entry.merged else marker
        actual = {key: current.get(key) for key in entry.before}
        previous_section = None if entry.adopt_legacy else entry.section
        before = (actual, marker.get("plan"), marker.get("section_id")) == (
            entry.before, plan.previous, previous_section,
        )
        after = (actual, marker.get("plan"), marker.get("section_id")) == (
            entry.after, plan.requested, entry.section,
        )
        if not before and not after:
            raise VaultError("갱신 준비 이후 원문 정보가 바뀌었습니다.", 409)
        current_body = page["content"]
        updated = _replace_link(current_body, entry)
        if after and updated == current_body:
            continue
        if entry.merged:
            updated_meta = {SECTIONS: {**sections, job: {**marker, "plan": plan.requested, "source": entry.after}}}
        else:
            updated_meta = {SOURCE: {**marker, **entry.after, "plan": plan.requested}}
            if entry.section is not None:
                updated_meta[SOURCE]["section_id"] = entry.section
        writes.append((entry.path, updated, content_revision(current_body), updated_meta))
    return writes


def _read_pending(path: Path, requested: str) -> RefreshPlan | None:
    try:
        plan = RefreshPlan.model_validate_json(path.read_bytes())
    except FileNotFoundError:
        return None
    except ValidationError:
        raise VaultError("중단된 가져오기 갱신 기록을 읽을 수 없습니다.", 409) from None
    if plan.requested != requested or not plan.pages:
        raise VaultError("중단된 갱신에서 선택한 문서와 버전으로 다시 시도하세요.", 409)
    return plan


def _apply(vault: Vault, job: str, path: Path, plan: RefreshPlan, *, resumed: bool) -> dict:
    writes = _plan_writes(vault, job, plan)
    if not resumed and writes:
        path.parent.mkdir(exist_ok=True)
        replace_content(path, plan.model_dump_json().encode("utf-8"))
    # The preparation record stays on disk until all page changes are committed.
    with ExitStack() as rollback:
        for page_path, content, revision, meta in writes:
            vault.write(page_path, content, revision, rollback=rollback, extra_meta=meta)
        if resumed or writes:
            path.unlink()
        rollback.pop_all()
    return plan.result(updated=bool(writes) or resumed)


def _resume(vault: Vault, request: SaveRequest, path: Path, job: str, requested: str) -> dict | None:
    pending = _read_pending(path, requested)
    if pending is None:
        return None
    if request.target is not None and pending.pages[0].path != request.target.path:
        raise VaultError("중단된 갱신의 대상 위치를 다시 선택하세요.", 409)
    return _apply(vault, job, path, pending, resumed=True)


def refresh_import(vault: Vault, service: ConfluencePreview, request: SaveRequest) -> dict:
    root_id = service.approved_root_id(request.url)
    origin = _origin(request.url)
    job = import_job(origin, root_id, request.target)
    requested = selection_fingerprint(request.pages)
    pending_path = vault.root / ".confluence-refresh" / f"{job}.json"
    if not pending_path.resolve().is_relative_to(vault.root.resolve()):
        raise VaultError("갱신 준비 기록의 위치를 확인하세요.", 409)

    with vault.content_lock():
        if result := _resume(vault, request, pending_path, job, requested):
            return result
    selected = selected_sources(service.preview(request.url), request.pages)
    with vault.content_lock():
        if result := _resume(vault, request, pending_path, job, requested):
            return result
        plan = _new_plan(vault, request, job, root_id, origin, selected, requested)
        return _apply(vault, job, pending_path, plan, resumed=False)
