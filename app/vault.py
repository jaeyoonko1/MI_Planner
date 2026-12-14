from __future__ import annotations

import json
import logging
import os
import re
import shutil
import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import RLock
from typing import Any

from app.journal_paths import JOURNAL_ROOT, is_month_path, journal_parts
from app.vault_content import content_write_lock, replace_content

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_VAULT_PATH = ROOT / "vault"
PAGE_TYPES = {"note", "html", "journal", "board", "table"}
META = "_page.json"
PAGE_ICON_OPTIONS = {
    "icon_shape": ("doc", "book", "flag", "cube", "cal", "sparkle"),
    "icon_color": ("blue", "cyan", "violet", "green", "yellow", "red"),
}
ISSUE_FILES = ".issue-files"  # images of issues that have no page yet: <vault>/.issue-files/<task id>/
RESERVED_DIRS = {"files"}  # attachments live here, never pages
IMAGE_EXTS = {".png", ".jpg", ".gif", ".webp", ".bmp"}  # no svg: it can carry script
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
_BAD_CHARS = re.compile(r'[\/:*?"<>|\x00-\x1f]')


def page_icon_value(meta: dict, field: str) -> str | None:
    value = meta.get(field)
    return value if value in PAGE_ICON_OPTIONS[field] else None


class VaultError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def content_revision(content: str | None) -> str:
    return sha256((content or "").encode("utf-8")).hexdigest()


def check_content_revision(content: str | None, expected: str | None) -> None:
    if expected is not None and content_revision(content) != expected:
        raise VaultError("다른 곳에서 본문이 변경되어 저장할 수 없습니다.", 409)


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _safe_name(title: str) -> str:
    name = _BAD_CHARS.sub("", title).strip().rstrip(". ")
    if not name or name.startswith(".") or name in RESERVED_DIRS:
        raise VaultError("제목을 사용할 수 없습니다.")
    return name


def _content_file(page_type: str) -> str:
    return "index.html" if page_type == "html" else "index.md"


class Vault:
    def __init__(self, root: Path = DEFAULT_VAULT_PATH, *, db_path: Path | None = None) -> None:
        self.root = root
        self.trash = root / ".trash"
        self.page_lock = RLock()
        self._db_path = db_path
        self._journal_record: Callable[[Path, bytes | None, bytes], None] | None = None
        root.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def content_lock(self) -> Iterator[None]:
        """Use this order before acquiring a SQLite write transaction for a vault mutation."""
        from app import journal_recovery

        with self.page_lock, content_write_lock(self.root):
            if self._journal_record is None and (self.root / journal_recovery.PENDING).exists():
                if self._db_path is None:
                    raise VaultError("중단된 일지 저장을 복구하려면 원래 데이터베이스로 앱을 열어 주세요.", 503)
                journal_recovery.recover(self, self._db_path)
            yield

    @contextmanager
    def record_journal_files(self, record: Callable[[Path, bytes | None, bytes], None]) -> Iterator[None]:
        """Attach the day PUT's undo recorder while its caller holds content_lock."""
        self._journal_record = record
        try:
            yield
        finally:
            self._journal_record = None

    def _replace_page_file(self, path: Path, content: bytes) -> None:
        if self._journal_record is not None:
            self._journal_record(path, path.read_bytes() if path.exists() else None, content)
        replace_content(path, content)

    # ---- path handling -------------------------------------------------
    def _dir(self, rel: str, *, must_exist: bool = True) -> Path:
        rel = rel.strip("/").replace("\\", "/")
        parts = [p for p in rel.split("/") if p]
        if any(p in (".", "..") or p.startswith(".") or p in RESERVED_DIRS for p in parts):
            raise VaultError("잘못된 경로입니다.")
        path = self.root.joinpath(*parts)
        if must_exist and parts and not (path / META).is_file():
            raise VaultError("페이지를 찾을 수 없습니다.", 404)
        return path

    def _rel(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def _read_meta(self, page_dir: Path) -> dict[str, Any]:
        with self.page_lock:
            return json.loads((page_dir / META).read_text(encoding="utf-8"))

    def _write_meta(self, page_dir: Path, meta: dict[str, Any]) -> None:
        with self.page_lock:
            meta["updated"] = _now()
            data = json.dumps(meta, ensure_ascii=False, indent=2) + "\n"
            self._replace_page_file(page_dir / META, data.replace("\n", os.linesep).encode("utf-8"))

    def _children(self, parent: Path) -> list[Path]:
        kids = [
            d for d in parent.iterdir()
            if d.is_dir() and not d.name.startswith(".") and d.name not in RESERVED_DIRS
            and (d / META).is_file()
        ]
        return sorted(kids, key=lambda d: (self._read_meta(d).get("order", 0), d.name))

    def _check_journal_destination(self, dest: Path, page_type: str, source: Path | None = None) -> None:
        try:
            relative = dest.resolve().relative_to(self.root.resolve())
        except ValueError:
            raise VaultError("잘못된 경로입니다.") from None
        parts = journal_parts(relative)
        if is_month_path(parts) and page_type != "journal":
            raise VaultError("월간 일지 예약 경로예요. 다른 제목이나 위치를 선택하세요.", 409)
        if source is not None and parts and parts[0] == JOURNAL_ROOT and len(parts) < 3:
            for child in self._children(source):
                self._check_journal_destination(dest / child.name, self._read_meta(child).get("type", "note"), child)

    def _renew_journal_year(self, source: Path, destination: Path, rollback: ExitStack | None = None) -> None:
        relative = destination.relative_to(self.root)
        parts = journal_parts(relative)
        if len(parts) != 2 or parts[0] != JOURNAL_ROOT:
            return
        for child in self._children(source):
            if is_month_path(journal_parts(relative / child.name)):
                meta = self._read_meta(child)
                if meta.get("type") == "journal":
                    if rollback is not None:
                        rollback.callback(self._restore_content, child / META, (child / META).read_bytes())
                    self._write_meta(child, {**meta, "journal_generation": uuid.uuid4().hex})

    # ---- operations ----------------------------------------------------
    def tree(self, parent: Path | None = None, *, include_page_identity: bool = False) -> list[dict[str, Any]]:
        parent = parent or self.root
        out = []
        for d in self._children(parent):
            meta = self._read_meta(d)
            node = {
                "path": self._rel(d),
                "title": meta.get("title", d.name),
                "created": meta.get("created"),
                "type": meta.get("type", "note"),
                "order": meta.get("order", 0),
                "icon": meta.get("icon"),
                "task_id": meta.get("task_id"),
                "auto": bool(meta.get("auto")),
                "children": self.tree(d, include_page_identity=include_page_identity),
            }
            for field in PAGE_ICON_OPTIONS:
                if (value := page_icon_value(meta, field)) is not None:
                    node[field] = value
            if include_page_identity:
                node["page_uid"] = meta.get("page_uid")
            out.append(node)
        return out

    def exists(self, rel: str) -> bool:
        try:
            self._dir(rel)
        except VaultError:
            return False
        return True

    def page_path(self, rel: str) -> str:
        """Return the canonical vault-relative path of an existing page."""
        if not rel.strip("/\\ "):
            raise VaultError("연결할 페이지 경로가 필요해요.")
        try:
            path = self._dir(rel).resolve(strict=True).relative_to(self.root.resolve()).as_posix()
        except (OSError, ValueError) as exc:
            raise VaultError("페이지를 찾을 수 없습니다.", 404) from exc
        self._dir(path)
        return path

    def create(self, parent: str, title: str, page_type: str = "note",
               folder_name: str | None = None, extra_meta: dict[str, Any] | None = None,
               *, content: str | None = None) -> dict[str, Any]:
        """Create a page. folder_name pins the folder (used for stable journal paths);
        extra_meta adds keys (e.g. task_id for an issue page) to the very first _page.json write.
        When initial content is supplied, publish the completed folder in one rename."""
        if page_type not in PAGE_TYPES:
            raise VaultError("알 수 없는 페이지 종류입니다.")
        with self.content_lock():
            parent_dir = self._dir(parent)
            requested = parent_dir / _safe_name(folder_name or title)
            folder = self._unique_dir(parent_dir, requested.name)
            self._check_journal_destination(folder, page_type)
            if (folder != requested and folder_name is not None and page_type == "journal"
                    and is_month_path(journal_parts(requested.relative_to(self.root)))):
                raise VaultError("월간 일지 경로를 사용할 수 없어요.", 409)
            siblings = [self._read_meta(d).get("order", 0) for d in self._children(parent_dir)]
            # A replacement at the same path must have a different creation time for recent visits.
            now = datetime.now().astimezone().isoformat(timespec="microseconds")
            meta = {"type": page_type, "title": title.strip(), "order": max(siblings, default=-1) + 1,
                    "created": now, **(extra_meta or {})}
            if content is not None:
                with TemporaryDirectory(prefix=".page-", dir=parent_dir) as temporary:
                    staged = Path(temporary)
                    (staged / _content_file(page_type)).write_bytes(content.encode("utf-8"))
                    self._write_meta(staged, meta)
                    staged.rename(folder)
                return {"path": self._rel(folder), "meta": meta, "content": content}

            folder.mkdir()
            try:
                self._write_meta(folder, meta)
                (folder / _content_file(page_type)).write_text("", encoding="utf-8")
                return self.read(self._rel(folder))
            except Exception as error:
                try:
                    self._move_to_trash(folder)
                except OSError as cleanup_error:
                    error.add_note(f"Could not move the incomplete page to trash: {cleanup_error}")
                raise

    # ---- issue pages / placement support (P2B-09) ---------------------------
    def unique_name(self, parent: str, name: str) -> str:
        """The folder name a new page called `name` would get under `parent` (parent may not exist yet)."""
        base = self.root.joinpath(*[p for p in parent.split("/") if p])
        if not base.exists():
            return name
        return self._unique_dir(base, name).name

    def find_by_task(self, task_id: int) -> str | None:
        """Path of the page whose _page.json says it belongs to this issue (the stable identity)."""
        stack = [self.root]
        while stack:
            for d in self._children(stack.pop()):
                try:
                    if self._read_meta(d).get("task_id") == task_id:
                        return self._rel(d)
                except (OSError, ValueError):
                    continue
                stack.append(d)
        return None

    def discard_created(self, rels: list[str]) -> None:
        """Roll back pages this very operation created (deepest first). A folder that has meanwhile
        gained child pages is kept. User data is never touched: callers pass only their own creations."""
        for rel in sorted(rels, key=lambda r: r.count("/"), reverse=True):
            try:
                page = self._dir(rel)
            except VaultError:
                continue
            if page == self.root or self._children(page):
                continue
            shutil.rmtree(page, ignore_errors=True)

    def rollback_move(self, moved_rel: str, original_rel: str, meta: dict[str, Any]) -> None:
        """Undo Vault.update(parent=...): put the folder back exactly where it was, with its old meta."""
        src = self._dir(moved_rel)
        dest = self.root.joinpath(*original_rel.split("/"))
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))
        (dest / META).write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    @staticmethod
    def _unique_dir(parent: Path, name: str) -> Path:
        candidate, n = parent / name, 2
        while candidate.exists():
            candidate = parent / f"{name} ({n})"
            n += 1
        return candidate

    def body_source(self, rel: str) -> tuple[dict[str, Any], Path]:
        page = self._dir(rel)
        meta = self._read_meta(page)
        return meta, page / _content_file(meta.get("type", "note"))

    def read(self, rel: str) -> dict[str, Any]:
        meta, content_file = self.body_source(rel)
        content = content_file.read_bytes().decode("utf-8") if content_file.is_file() else ""
        return {"path": self._rel(content_file.parent), "meta": meta, "content": content}

    def content_mtime(self, rel: str) -> float | None:
        """Modification time (epoch seconds) of a page's body file, None when it has none."""
        page = self._dir(rel)
        meta = self._read_meta(page)
        path = page / _content_file(meta.get("type", "note"))
        return path.stat().st_mtime if path.is_file() else None

    def write(self, rel: str, content: str, expected: str | None = None, *,
              rollback: ExitStack | None = None, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        # The caller must hold content_lock through the lifetime of a rollback stack.
        with self.content_lock():
            page = self._dir(rel)
            meta = self._read_meta(page)
            if is_month_path(journal_parts(page.relative_to(self.root))) and meta.get("type") == "journal":
                if expected is None or not extra_meta or "journal_day_versions" not in extra_meta:
                    raise VaultError("월간 일지는 날짜별 일지 편집에서 저장해 주세요.", 428)
            path = page / _content_file(meta.get("type", "note"))
            previous_body = path.read_bytes() if (expected is not None or rollback is not None) and path.is_file() else None
            if expected is not None:
                check_content_revision((previous_body or b"").decode("utf-8"), expected)
            if rollback is not None:
                previous_meta = (page / META).read_bytes()
            self._replace_page_file(path, content.encode("utf-8"))
            if rollback is not None:
                rollback.callback(self._restore_content, path, previous_body)
                rollback.callback(self._restore_content, page / META, previous_meta)
            if extra_meta:
                meta.update(extra_meta)
            self._write_meta(page, meta)
            return {"path": self._rel(page), "meta": meta, "content": content}

    @staticmethod
    def _restore_content(path: Path, previous: bytes | None) -> None:
        try:
            if previous is None:
                path.unlink(missing_ok=True)
            else:
                replace_content(path, previous)
        except OSError:
            logger.exception("Could not restore %s after a failed save", path.name)

    # ---- attachments (pasted images) -------------------------------------
    @staticmethod
    def _store(folder: Path, name: str, data: bytes) -> str:
        ext = Path(name or "").suffix.lower()
        if ext == ".jpeg":
            ext = ".jpg"
        if ext not in IMAGE_EXTS:
            raise VaultError("지원하지 않는 이미지 형식입니다.")
        if not data:
            raise VaultError("빈 파일입니다.")
        if len(data) > MAX_UPLOAD_BYTES:
            raise VaultError("이미지가 너무 큽니다 (최대 20MB).")
        folder.mkdir(parents=True, exist_ok=True)
        stem = f"img-{datetime.now().strftime('%Y%m%d-%H%M%S')}"
        target, n = folder / f"{stem}{ext}", 2
        while target.exists():
            target = folder / f"{stem}-{n}{ext}"
            n += 1
        target.write_bytes(data)
        return f"files/{target.name}"

    @staticmethod
    def _image(folder: Path, name: str) -> Path:
        if not name or name != Path(name).name or name.startswith("."):
            raise VaultError("잘못된 파일 이름입니다.")
        target = folder / name
        if target.suffix.lower() not in IMAGE_EXTS or not target.is_file():
            raise VaultError("파일을 찾을 수 없습니다.", 404)
        return target

    def save_file(self, rel: str, name: str, data: bytes) -> str:
        """Store an image under <page>/files/ and return its page-relative path."""
        with self.content_lock():
            return self._store(self._dir(rel) / "files", name, data)

    def file_path(self, rel: str, name: str) -> Path:
        return self._image(self._dir(rel) / "files", name)

    # ---- images of an issue that has no page (moved into the page when it is created) ------------
    def _issue_dir(self, task_id: int) -> Path:
        return self.root / ISSUE_FILES / str(int(task_id))

    def save_issue_file(self, task_id: int, name: str, data: bytes) -> str:
        with self.content_lock():
            return self._store(self._issue_dir(task_id), name, data)

    def issue_file_path(self, task_id: int, name: str) -> Path:
        return self._image(self._issue_dir(task_id), name)

    def trash_issue_files(self, task_id: int) -> str | None:
        """The issue is gone: move its leftover image folder to .trash/ (never deleted outright)."""
        src = self._issue_dir(task_id)
        if not src.is_dir():
            return None
        self.trash.mkdir(exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        dest = self._unique_dir(self.trash, f"{stamp}_issue-files-{int(task_id)}")
        shutil.move(str(src), str(dest))
        return dest.relative_to(self.root).as_posix()

    def adopt_issue_files(self, task_id: int, page_rel: str) -> None:
        """The issue got a page: its images move into <page>/files/ (markdown refs `files/x` stay valid)."""
        src = self._issue_dir(task_id)
        if not src.is_dir():
            return
        dest = self._dir(page_rel) / "files"
        dest.mkdir(exist_ok=True)
        for f in src.iterdir():
            if f.is_file() and not (dest / f.name).exists():
                shutil.move(str(f), str(dest / f.name))
        try:
            src.rmdir()
        except OSError:
            pass  # something is left behind: keep it (nothing is deleted)

    def copy_issue_files(self, page_rel: str | None, src_task_id: int, dst_task_id: int) -> None:
        """Copy every image of the source issue (page folder or issue folder) into the new issue's folder."""
        sources = [self._issue_dir(src_task_id)]
        if page_rel:
            sources.insert(0, self._dir(page_rel) / "files")
        dest = self._issue_dir(dst_task_id)
        for folder in sources:
            if not folder.is_dir():
                continue
            for f in folder.iterdir():
                if f.is_file() and f.suffix.lower() in IMAGE_EXTS and not (dest / f.name).exists():
                    dest.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(f, dest / f.name)

    def set_page_icon(self, rel: str, uid: str, field: str, previous: str | None, value: str | None) -> None:
        with self.content_lock():
            if field not in PAGE_ICON_OPTIONS or any(
                item is not None and item not in PAGE_ICON_OPTIONS[field] for item in (previous, value)
            ):
                raise VaultError("지원하지 않는 아이콘 설정이에요.", 422)
            page = self._dir(rel, must_exist=False).resolve()
            if page == self.root.resolve() or not page.is_relative_to(self.root.resolve()):
                raise VaultError("잘못된 페이지 경로예요.")
            if not (page / META).is_file():
                raise VaultError("페이지가 이동했거나 삭제됐어요.", 404)
            meta = self._read_meta(page)
            if meta.get("page_uid") != uid or page_icon_value(meta, field) != previous:
                raise VaultError("페이지 또는 아이콘 설정이 변경됐어요. 다시 선택해 주세요.", 409)
            if value is None:
                meta.pop(field, None)
            else:
                meta[field] = value
            self._write_meta(page, meta)

    def set_note_layout(self, rel: str, layout: dict[str, Any]) -> None:
        with self.content_lock():
            page = self._dir(rel)
            if page == self.root:
                raise VaultError("루트는 바꿀 수 없습니다.")
            meta = self._read_meta(page)
            if meta.get("type") != "note":
                raise VaultError("단 배치는 노트 페이지에만 적용할 수 있습니다.")
            meta["note_layout"] = layout
            self._write_meta(page, meta)

    def set_meta(self, rel: str, **values: Any) -> None:
        """Add/replace keys in _page.json (used for the memo-unification stamp)."""
        with self.content_lock():
            page = self._dir(rel)
            meta = self._read_meta(page)
            meta.update(values)
            self._write_meta(page, meta)

    def update(self, rel: str, *, title: str | None = None, parent: str | None = None,
               order: int | None = None, expected_page_uid: str | None = None,
               expected_title: str | None = None, rollback: ExitStack | None = None) -> dict[str, Any]:
        with self.content_lock():
            page = self._dir(rel)
            if page == self.root:
                raise VaultError("루트는 바꿀 수 없습니다.")
            meta = self._read_meta(page)
            if expected_page_uid is not None:
                if meta.get("page_uid") != expected_page_uid or meta.get("title") != expected_title:
                    raise VaultError("페이지가 바뀌었어요. 다시 열어 확인해 주세요.", 409)
                if meta.get("type") == "journal":
                    raise VaultError("일지 페이지는 이름을 바꿀 수 없어요.")
                if title is None or "\\" in title:
                    raise VaultError("제목을 사용할 수 없습니다.")
                requested = title.strip().casefold()
                folder = _safe_name(title).casefold()
                for sibling in page.parent.iterdir():
                    if sibling.name == page.name:
                        continue
                    if sibling.name.casefold() == folder or (
                        (sibling / META).is_file()
                        and self._read_meta(sibling).get("title", sibling.name).casefold() == requested
                    ):
                        raise VaultError("같은 이름의 페이지가 있어요.", 409)
            target_parent = page.parent
            if parent is not None:
                target_parent = self._dir(parent)
                if target_parent == page or page in target_parent.parents:
                    raise VaultError("자기 하위로 옮길 수 없습니다.")
            name = page.name
            if title is not None:
                name = _safe_name(title)
                meta["title"] = title.strip()
            if order is not None:
                meta["order"] = order
            if rollback is not None:
                rollback.callback(self._restore_content, page / META, (page / META).read_bytes())
            dest = page
            if target_parent == page.parent and name != page.name and name.casefold() == page.name.casefold():
                # Only the case differs: on a case-insensitive disk the new name "exists" (it is this page), so the page goes
                # through a temporary name instead of getting a " (2)" suffix.
                dest = page.parent / name
                self._check_journal_destination(dest, meta.get("type", "note"), page)
                temp = self._unique_dir(page.parent, f".rename-{uuid.uuid4().hex[:8]}")
                shutil.move(str(page), str(temp))
                if rollback is not None:
                    rollback.callback(temp.rename, page)
                shutil.move(str(temp), str(dest))
                if rollback is not None:
                    rollback.callback(dest.rename, temp)
            elif target_parent != page.parent or name != page.name:
                dest = self._unique_dir(target_parent, name)
                self._check_journal_destination(dest, meta.get("type", "note"), page)
                # Renew descendants before their canonical paths become visible again.
                self._renew_journal_year(page, dest, rollback)
                shutil.move(str(page), str(dest))
                if rollback is not None:
                    rollback.callback(dest.rename, page)
            if dest != page and meta.get("type") == "journal" and is_month_path(journal_parts(dest.relative_to(self.root))):
                meta["journal_generation"] = uuid.uuid4().hex
            self._write_meta(dest, meta)
            return self.read(self._rel(dest))

    def delete(self, rel: str, *, expected_meta: dict[str, Any] | None = None,
               rollback: ExitStack | None = None) -> str:
        with self.content_lock():
            page = self._dir(rel)
            if page == self.root:
                raise VaultError("루트는 삭제할 수 없습니다.")
            if expected_meta is not None:
                meta = self._read_meta(page)
                if any(meta.get(key) != value for key, value in expected_meta.items()):
                    raise VaultError("원래 페이지와 일치하지 않습니다.", 409)
            trashed = self._move_to_trash(page)
            if rollback is not None:
                rollback.callback(trashed.rename, page)
            return self._rel(trashed)

    def _trashed(self, trashed: str) -> Path:
        src = (self.root / trashed).resolve()
        if self.trash.resolve() not in src.parents or not src.is_dir():
            raise VaultError("휴지통에서 항목을 찾을 수 없습니다.", 404)
        return src

    def restore_page(self, trashed: str, original: str) -> str:
        """Move a trashed page folder back next to where it was (V-004). The parent falls back to the root when
        it is gone, and a taken name gets a ' (2)' suffix. Returns the new page path."""
        with self.content_lock():
            src = self._trashed(trashed)
            parts = [p for p in original.strip("/").split("/") if p]
            if not parts:
                raise VaultError("원래 위치를 알 수 없습니다.")
            try:
                parent = self._dir("/".join(parts[:-1]))
            except VaultError:
                parent = self.root
            dest = self._unique_dir(parent, parts[-1])
            meta = self._read_meta(src)
            self._check_journal_destination(dest, meta.get("type", "note"), src)
            if meta.get("type") == "journal" and is_month_path(journal_parts(dest.relative_to(self.root))):
                self._write_meta(src, {**meta, "journal_generation": uuid.uuid4().hex})
            else:
                self._renew_journal_year(src, dest)
            shutil.move(str(src), str(dest))
            return self._rel(dest)

    def restore_issue_files(self, trashed: str, task_id: int) -> bool:
        """Put an issue's trashed image folder back under .issue-files/<id> unless that id has a new folder."""
        src = self._trashed(trashed)
        dest = self._issue_dir(task_id)
        if dest.exists():
            return False
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))
        return True

    def _move_to_trash(self, page: Path) -> Path:
        self.trash.mkdir(exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        dest = self._unique_dir(self.trash, f"{stamp}_{page.name}")
        shutil.move(str(page), str(dest))
        return dest
