"""Page-owned Canvas state, with read-only references to existing vault records."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from app.vault import Vault, VaultError, check_content_revision, content_revision
from app.vault_content import replace_content

STATE_FILE = "_canvas.json"
CardId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,40}$")]
PageUid = Annotated[str, StringConstraints(min_length=1, max_length=128)]
PagePath = Annotated[str, StringConstraints(min_length=1, max_length=800)]
ImageName = Annotated[str, StringConstraints(pattern=r'^[^./\\<>:"|?*\x00-\x1f][^/\\<>:"|?*\x00-\x1f]{0,179}$')]


class Position(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: CardId
    x: int = Field(ge=0, le=9000, strict=True)
    y: int = Field(ge=0, le=9000, strict=True)


class PageCard(Position):
    kind: Literal["page"]
    path: PagePath
    page_uid: PageUid


class ImageCard(Position):
    kind: Literal["image"]
    path: PagePath
    page_uid: PageUid
    name: ImageName


class TextCard(Position):
    kind: Literal["text"]
    text: str = Field(max_length=3000)


class Arrow(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: CardId
    target: CardId


class Canvas(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    cards: list[Annotated[PageCard | ImageCard | TextCard, Field(discriminator="kind")]] = Field(
        default_factory=list, max_length=120,
    )
    edges: list[Arrow] = Field(default_factory=list, max_length=240)

    @model_validator(mode="after")
    def validate_graph(self) -> Canvas:
        ids = {card.id for card in self.cards}
        if len(ids) != len(self.cards):
            raise ValueError("카드 식별자가 중복됐어요.")
        seen = set()
        for arrow in self.edges:
            pair = (arrow.source, arrow.target)
            if arrow.source == arrow.target or not set(pair) <= ids or pair in seen:
                raise ValueError("연결할 수 없는 화살표가 있어요.")
            seen.add(pair)
        return self


class CanvasSave(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
    canvas: Canvas


def page_location(vault: Vault, path: str, uid: str | None = None) -> tuple[Path, dict]:
    if not path.strip("/\\ "):
        raise VaultError("페이지를 찾을 수 없어요.", 404)
    directory = vault._dir(path)
    resolved = directory.resolve()
    if resolved == vault.root.resolve() or not resolved.is_relative_to(vault.root.resolve()):
        raise VaultError("페이지를 찾을 수 없어요.", 404)
    metadata = vault._read_meta(directory)
    if uid is not None and metadata.get("page_uid") != uid:
        raise VaultError("페이지가 이동했거나 바뀌었어요.", 404)
    return directory, metadata


def source_location(vault: Vault, path: str, uid: str) -> dict:
    directory, metadata = page_location(vault, path, uid)
    return {"path": vault._rel(directory), "title": metadata["title"], "page_uid": uid}


def _sources(vault: Vault, canvas: Canvas) -> dict[str, dict]:
    refs = [card for card in canvas.cards if isinstance(card, (PageCard, ImageCard))]
    result = {}
    for card in refs:
        if card.page_uid in result:
            continue
        try:
            result[card.page_uid] = source_location(vault, card.path, card.page_uid)
        except (VaultError, OSError):
            continue
    missing = {card.page_uid for card in refs} - result.keys()
    if not missing:
        return result
    queue = list(vault.tree())
    moved: dict[str, dict | None] = {}
    while queue:
        node = queue.pop()
        queue.extend(node["children"])
        try:
            directory, metadata = page_location(vault, node["path"])
        except (VaultError, OSError):
            continue
        uid = metadata.get("page_uid")
        if uid in missing:
            moved[uid] = None if uid in moved else {
                "path": vault._rel(directory), "title": node["title"], "page_uid": uid,
            }
    return {**result, **{uid: source for uid, source in moved.items() if source is not None}}


def _read_canvas(vault: Vault, path: str, uid: str) -> tuple[Path, str, Canvas]:
    directory, metadata = page_location(vault, path, uid)
    if metadata.get("type") != "note":
        raise VaultError("노트에서 캔버스를 열 수 있어요.")
    file = directory / STATE_FILE
    if file.resolve().parent != directory.resolve() or file.is_symlink():
        raise VaultError("캔버스 파일의 위치가 올바르지 않아요.", 409)
    try:
        original = file.read_bytes().decode("utf-8") if file.exists() else ""
        stored = Canvas.model_validate_json(original) if file.exists() else Canvas()
    except (ValidationError, UnicodeError):
        raise VaultError("캔버스 저장 파일을 읽을 수 없어요. 원본 파일을 확인해 주세요.", 409) from None
    return file, original, stored


def read(vault: Vault, path: str, uid: str) -> dict:
    with vault.content_lock():
        _, original, canvas = _read_canvas(vault, path, uid)
        return {"canvas": canvas.model_dump(), "revision": content_revision(original),
                "sources": _sources(vault, canvas)}


def write(vault: Vault, path: str, uid: str, request: CanvasSave) -> dict:
    with vault.content_lock():
        file, original, previous = _read_canvas(vault, path, uid)
        content = json.dumps(request.canvas.model_dump(), ensure_ascii=False, indent=2) + "\n"
        if content != original:
            check_content_revision(original, request.revision)
            bindings = {card.id: card.model_dump(exclude={"x", "y"}) for card in previous.cards
                        if isinstance(card, (PageCard, ImageCard))}
            for card in request.canvas.cards:
                if not isinstance(card, (PageCard, ImageCard)):
                    continue
                if card.model_dump(exclude={"x", "y"}) == bindings.get(card.id):
                    continue  # An already saved reference can stay unavailable while its card is moved.
                try:
                    page_location(vault, card.path, card.page_uid)
                except (VaultError, FileNotFoundError):
                    raise VaultError("선택한 원본이 이동했거나 바뀌었어요. 해당 카드를 제거하고 다시 선택해 주세요.", 409) from None
            replace_content(file, content.encode("utf-8"))
        return {"revision": content_revision(content)}
