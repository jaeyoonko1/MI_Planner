"""Manual publish execution against an explicitly bound MCP tool."""
from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field, replace
from hashlib import sha256
import json
from pathlib import Path
from secrets import token_urlsafe
from typing import Any, Protocol, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.vault import VaultError
from app.vault_content import content_write_lock, replace_content

_Model = TypeVar("_Model", bound=BaseModel)


class Receipt(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    remote_id: str = Field(min_length=1, max_length=512)
    version: int = Field(gt=0)


class SavedReceipt(Receipt):
    digest: str = Field(pattern=r"^[a-f0-9]{64}$")


class UnknownWrite(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    key: str = Field(pattern=r"^[a-f0-9]{64}$")
    digest: str = Field(pattern=r"^[a-f0-9]{64}$")


class StagedAttachments(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    key: str = Field(pattern=r"^[a-f0-9]{64}$")
    refs: dict[str, str] = Field(default_factory=dict)


class _Rejected(VaultError):
    """The approved tool explicitly rejected a write without applying it."""


@dataclass(frozen=True)
class Attachment:
    name: str
    digest: str
    data: str


@dataclass(frozen=True)
class Snapshot:
    title: str
    markdown: str
    attachments: tuple[Attachment, ...] = ()

    @property
    def revision(self) -> str:
        if self.attachments:
            return _digest(self.title, self.markdown, [(item.name, item.digest) for item in self.attachments])
        return _digest(self.title, self.markdown)


@dataclass(frozen=True)
class WriteCommand:
    source_key: str
    idempotency_key: str
    title: str
    markdown: str
    remote_id: str | None
    expected_version: int | None
    attachments: dict[str, str] = field(default_factory=dict)


class WriteTarget(Protocol):
    @property
    def identity(self) -> str: ...

    @property
    def approval_identity(self) -> str: ...

    def write(self, command: WriteCommand) -> Receipt: ...

    def reconcile(self, source_key: str, idempotency_key: str) -> Receipt | None: ...

    def stage(self, command: WriteCommand, attachment: Attachment) -> str: ...


class LocalExecutor(Protocol):
    def execute(self, root: Path, page_uid: str, prepare: Callable[[], tuple[WriteTarget, Snapshot]]) -> str: ...


@dataclass(frozen=True)
class McpBinding:
    # Constructed by the approved host. Neither the tool nor its destination comes from the browser.
    identity: str
    tool: str
    destination: str
    lookup_tool: str | None = None
    attachment_tool: str | None = None


@dataclass(frozen=True)
class _McpTarget:
    binding: McpBinding
    call_tool: Callable[[str, dict[str, Any]], Mapping[str, Any]]
    approval_identity: str = field(default_factory=lambda: token_urlsafe(32))

    @property
    def identity(self) -> str:
        return _digest(self.binding.identity, self.binding.destination)

    def _call(self, tool: str, arguments: dict[str, Any]) -> Mapping[str, Any]:
        try:
            result = self.call_tool(tool, {"destination": self.binding.destination, **arguments})
        except Exception:
            # The host may raise transport exceptions containing confidential URLs or response bodies.
            raise VaultError("게시 결과를 확인하지 못했어요. 결과를 확인하기 전까지 다시 보내지 않아요.", 503) from None
        if not isinstance(result, Mapping):
            raise VaultError("게시 응답 형식이 올바르지 않아요.", 502)
        if result.get("status") == "conflict":
            raise _Rejected("원격 페이지가 변경됐어요. Confluence에서 원격 버전을 확인해 주세요.", 409)
        if result.get("status") == "denied":
            raise _Rejected("이 목적지에 게시할 권한이 없어요.", 403)
        return result

    @staticmethod
    def _receipt(result: Mapping[str, Any]) -> Receipt:
        if result.get("status") == "ok":
            try:
                return Receipt.model_validate(result.get("receipt"))
            except ValidationError:
                raise VaultError("게시 응답 형식이 올바르지 않아요.", 502) from None
        raise VaultError("게시 결과를 확인하지 못했어요. 결과를 확인하기 전까지 다시 보내지 않아요.", 503)

    def write(self, command: WriteCommand) -> Receipt:
        args = asdict(command)
        if not command.attachments:
            args.pop("attachments")
        return self._receipt(self._call(self.binding.tool, args))

    def reconcile(self, source_key: str, idempotency_key: str) -> Receipt | None:
        if self.binding.lookup_tool is None:
            raise VaultError("이전 게시 결과가 불명확해요. 승인된 결과 조회 연결이 필요해요.", 503)
        result = self._call(self.binding.lookup_tool, {"source_key": source_key, "idempotency_key": idempotency_key})
        if result.get("status") == "missing":
            return None
        return self._receipt(result)

    def stage(self, command: WriteCommand, attachment: Attachment) -> str:
        if self.binding.attachment_tool is None:
            raise VaultError("이 목적지에 승인된 첨부 게시 연결이 필요해요.", 422)
        result = self._call(self.binding.attachment_tool, {
            **asdict(attachment), "source_key": command.source_key,
            "idempotency_key": _digest(command.idempotency_key, attachment.name, attachment.digest),
        })
        ref = result.get("ref")
        if result.get("status") != "ok" or not isinstance(ref, str) or not 0 < len(ref) <= 512:
            raise VaultError("첨부 게시 결과를 확인하지 못했어요.", 503)
        return ref


class ApprovedMcpWriteAdapter:
    def __init__(self, bindings: Mapping[str, McpBinding],
                 call_tool: Callable[[str, dict[str, Any]], Mapping[str, Any]]) -> None:
        self._targets = {alias: _McpTarget(binding, call_tool) for alias, binding in bindings.items()}

    def target(self, alias: str | None) -> WriteTarget | None:
        return self._targets.get(alias) if alias is not None else None


def _digest(*values: Any) -> str:
    return sha256(json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


class ManualExecutor:
    def execute(self, root: Path, page_uid: str, prepare: Callable[[], tuple[WriteTarget, Snapshot]]) -> str:
        folder = self._folder(root)
        # Separate from the editor lock. Saving drafts can continue during a pending MCP call.
        with content_write_lock(folder):
            target, page = prepare()
            source_key = _digest(page_uid, target.identity)
            receipt_file = folder / f"{source_key}.json"
            pending_file = folder / f"{source_key}.unknown"
            staged_file = folder / f"{source_key}.staged"
            digest = page.revision
            old = self._read(receipt_file, SavedReceipt)
            pending = self._read(pending_file, UnknownWrite)
            if pending is not None:
                previous = old
                old = self._reconcile(target, source_key, pending, old, receipt_file, pending_file)
                self._check(prepare, target, digest)
                if old is not None and old is not previous and old.digest == digest:
                    return "updated" if previous is not None else "created"
            if old is not None and old.digest == digest:
                return "unchanged"
            command = WriteCommand(
                source_key=source_key, idempotency_key=_digest(source_key, digest, old.version if old else None),
                title=page.title, markdown=page.markdown,
                remote_id=old.remote_id if old else None, expected_version=old.version if old else None,
            )
            if page.attachments:
                refs = self._stage(staged_file, command, target, page, prepare)
                command = replace(command, attachments=refs)
            self._write_state(pending_file, UnknownWrite(key=command.idempotency_key, digest=digest))
            try:
                self._check(prepare, target, digest)
            except VaultError:
                self._remove_pending(pending_file)
                raise
            try:
                result = target.write(command)
            except _Rejected:
                self._remove_pending(pending_file)
                raise
            if old and (result.remote_id != old.remote_id or result.version <= old.version):
                raise VaultError("게시 응답의 페이지 또는 버전을 확인할 수 없어요.", 502)
            self._write_state(receipt_file, SavedReceipt(**result.model_dump(), digest=digest))
            self._remove_pending(pending_file)
            return "updated" if old else "created"

    @staticmethod
    def _folder(root: Path) -> Path:
        folder = root / ".confluence-publish"
        try:
            folder.mkdir(exist_ok=True)
            if folder.resolve().parent != root.resolve():
                raise OSError("Publish state points outside the vault")
        except OSError:
            raise VaultError("로컬 게시 기록 폴더를 열 수 없어요.", 503) from None
        return folder

    def reconcile_only(self, root: Path, page_uid: str, prepare: Callable[[], WriteTarget]) -> str:
        """Resolve a queued, superseded attempt without submitting any attachment or body."""
        folder = self._folder(root)
        with content_write_lock(folder):
            target = prepare()
            source_key = _digest(page_uid, target.identity)
            receipt_file = folder / f"{source_key}.json"
            pending_file = folder / f"{source_key}.unknown"
            pending = self._read(pending_file, UnknownWrite)
            if pending is None:
                return "cancelled"
            old = self._read(receipt_file, SavedReceipt)
            recovered = self._reconcile(target, source_key, pending, old, receipt_file, pending_file)
            return "reconciled" if recovered is not old else "cancelled"

    @staticmethod
    def _read(file: Path, model: type[_Model]) -> _Model | None:
        try:
            return model.model_validate_json(file.read_bytes())
        except FileNotFoundError:
            return None
        except (OSError, ValidationError):
            raise VaultError("이 페이지의 게시 기록을 읽을 수 없어요.", 503) from None

    @staticmethod
    def _check(prepare: Callable[[], tuple[WriteTarget, Snapshot]], target: WriteTarget, digest: str) -> None:
        confirmed_target, confirmed_page = prepare()
        if (confirmed_target.approval_identity, confirmed_page.revision) != (target.approval_identity, digest):
            raise VaultError("본문 또는 게시 목적지가 바뀌었어요. 다시 확인해 주세요.", 409)

    def _reconcile(self, target: WriteTarget, source_key: str, pending: UnknownWrite, old: SavedReceipt | None,
                   receipt_file: Path, pending_file: Path) -> SavedReceipt | None:
        recovered = target.reconcile(source_key, pending.key)
        if recovered is not None:
            if old and (recovered.remote_id != old.remote_id or recovered.version < old.version
                        or (recovered.version == old.version and pending.digest != old.digest)):
                raise VaultError("이전 게시 결과의 원격 버전을 확인할 수 없어요.", 502)
            old = SavedReceipt(**recovered.model_dump(), digest=pending.digest)
            self._write_state(receipt_file, old)
        self._remove_pending(pending_file)
        return old

    def _stage(self, file: Path, command: WriteCommand, target: WriteTarget, page: Snapshot,
               prepare: Callable[[], tuple[WriteTarget, Snapshot]]) -> dict[str, str]:
        stage = self._read(file, StagedAttachments)
        if stage is None or stage.key != command.idempotency_key:
            stage = StagedAttachments(key=command.idempotency_key)
        for attachment in page.attachments:
            if attachment.name not in stage.refs:
                self._check(prepare, target, page.revision)
                stage.refs[attachment.name] = target.stage(command, attachment)
                self._write_state(file, stage)
        return {item.name: stage.refs[item.name] for item in page.attachments}

    @staticmethod
    def _write_state(file: Path, value: BaseModel) -> None:
        try:
            replace_content(file, value.model_dump_json().encode("utf-8"))
        except OSError:
            raise VaultError("게시 결과 기록에 실패했어요.", 503) from None

    @staticmethod
    def _remove_pending(file: Path) -> None:
        try:
            file.unlink(missing_ok=True)
        except OSError:
            raise VaultError("게시 결과 기록을 정리하지 못했어요.", 503) from None
