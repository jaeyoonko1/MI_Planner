"""Offline Windows entry point for daily data backups and restore to a new directory."""
from __future__ import annotations

import argparse
import ntpath
import os
import re
import shutil
import sqlite3
import stat
import struct
import sys
import time
import zlib
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path, PureWindowsPath
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

from app import db
from app.install_state import InstallStateError, selected_install
from app.vault_content import JOURNAL_DAY_PENDING, content_write_lock

SEOUL = timezone(timedelta(hours=9))
MARKER = b"MI_Planner recovery v1"
DATABASE = "data/mi_planner.db"
BAD_COMPONENT = re.compile(r'[\\:*?"<>|\x00-\x1f]')
RECIPE_BLOB = re.compile(r"blobs/[0-9a-f]{2}/[0-9a-f]{64}")
ZIP_MTIME = b"UT\x05\x00\x01"  # Extended timestamp, UTC modification time only.


class RecoveryError(Exception):
    pass


def _mode(path: Path) -> int:
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise RecoveryError("링크나 접합점이 있는 파일·폴더는 사용할 수 없습니다.")
    return info.st_mode


def _members(archive: ZipFile) -> list[tuple[ZipInfo, tuple[str, ...]]]:
    if not re.fullmatch(re.escape(MARKER) + rb" [0-9a-f]{64}", archive.comment):
        raise RecoveryError("이 복구 도구에서 만든 백업 ZIP을 선택해 주세요.")
    result = []
    seen = set()
    for info in archive.infolist():
        name = info.orig_filename
        parts = tuple((name[:-1] if info.is_dir() else name).split("/"))
        key = tuple(part.casefold() for part in parts)
        allowed = (
            name == DATABASE
            or parts[0] == "vault" and (len(parts) > 1 or info.is_dir())
            or parts[:2] in (("data", "doi"), ("data", "recipes")) and (len(parts) > 2 or info.is_dir())
        )
        kind = stat.S_IFMT(info.external_attr >> 16)
        if (
            not allowed or key in seen or info.flag_bits & 1
            or kind not in (0, stat.S_IFDIR if info.is_dir() else stat.S_IFREG)
            or any(not _valid_component(part) for part in parts)
        ):
            raise RecoveryError("백업 ZIP에 지원하지 않는 파일 경로가 있습니다.")
        seen.add(key)
        result.append((info, parts))
    if ("data", "mi_planner.db") not in seen or not any(
        parts == ("vault",) and info.is_dir() for info, parts in result
    ):
        raise RecoveryError("백업 ZIP에 DB 또는 보관함이 없습니다.")
    return result


def _valid_component(name: str) -> bool:
    reserved = ntpath.isreserved(name) if hasattr(ntpath, "isreserved") else PureWindowsPath(name).is_reserved()
    return bool(name and not name.endswith((".", " ")) and not BAD_COMPONENT.search(name) and not reserved)


def _copy_tree(
    root: Path, destination: Path, *,
    skip_root: frozenset[str] = frozenset(), vault: bool = False,
) -> None:
    if not stat.S_ISDIR(_mode(root)):
        raise RecoveryError("백업 원본 폴더를 확인해 주세요.")
    destination.mkdir()
    for entry in root.iterdir():
        if entry.name in skip_root or vault and entry.name.startswith((".content-", ".page-")):
            continue
        target = destination / entry.name
        mode = _mode(entry)
        if stat.S_ISDIR(mode):
            _copy_tree(entry, target, vault=vault)
        elif stat.S_ISREG(mode):
            shutil.copy2(entry, target)
        else:
            raise RecoveryError("일반 파일과 폴더만 백업할 수 있습니다.")


def _add_file(archive: ZipFile, path: Path, name: str) -> None:
    info = ZipInfo.from_file(path, name, strict_timestamps=False)
    timestamp = int(path.stat().st_mtime)
    if 0 <= timestamp <= 0xFFFFFFFF:
        info.extra = ZIP_MTIME + struct.pack("<I", timestamp)
    info.compress_type = archive.compression
    with path.open("rb") as source, archive.open(info, "w") as target:
        shutil.copyfileobj(source, target)


def _add_snapshot(archive: ZipFile, root: Path, directory: Path) -> None:
    for path in directory.iterdir():
        name = path.relative_to(root).as_posix()
        if path.is_dir():
            if name != "data":
                archive.write(path, name)
            _add_snapshot(archive, root, path)
        else:
            _add_file(archive, path, name)


def _read_db(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=10)


def _check_database(conn: sqlite3.Connection) -> None:
    if conn.execute("PRAGMA quick_check").fetchone() != ("ok",):
        raise RecoveryError("SQLite 무결성 검사를 통과하지 못했습니다.")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='schema_migrations' AND type='table'").fetchone():
        raise RecoveryError("MI_Planner DB가 아닙니다.")


def _snapshot(db_path: Path, snapshot: Path) -> list[str]:
    deadline = time.monotonic() + 30

    def check_time(status: int, remaining: int, total: int) -> None:
        if status != sqlite3.SQLITE_DONE and time.monotonic() > deadline:
            raise RecoveryError("DB가 사용 중이거나 읽기가 지연되고 있습니다. 다시 시도해 주세요.")

    with closing(_read_db(db_path)) as source, closing(sqlite3.connect(snapshot)) as dest:
        source.backup(dest, pages=256, progress=check_time)
        dest.execute("PRAGMA journal_mode=DELETE")
        _check_database(dest)
        has_recipes = dest.execute("SELECT 1 FROM sqlite_master WHERE name='recipe_files'").fetchone()
        return [row[0] for row in dest.execute("SELECT DISTINCT cache_path FROM recipe_files")] if has_recipes else []


def _check_archive(path: Path, marker: bytes) -> None:
    if not stat.S_ISREG(_mode(path)):
        raise RecoveryError("일반 백업 ZIP 파일을 선택해 주세요.")
    with ZipFile(path) as archive:
        if archive.comment != marker:
            raise RecoveryError("오늘 날짜의 다른 ZIP이 있습니다. 별도의 백업 폴더를 지정해 주세요.")
        _members(archive)
        if archive.testzip() is not None:
            raise RecoveryError("백업 ZIP 무결성 검사를 통과하지 못했습니다.")


def daily(db_path: Path, vault: Path, folder: Path, *, day: date | None = None) -> Path:
    """Publish at most one completed archive per Seoul date, using the writer's lock order."""
    day = day or datetime.now(SEOUL).date()
    return _backup(db_path, vault, folder / f"mi-planner-{day.isoformat()}.zip")


def before_update(db_path: Path, vault: Path, folder: Path) -> Path:
    """Always capture this attempt, even when a daily archive already exists."""
    stamp = datetime.now(SEOUL).strftime("%Y%m%d-%H%M%S")
    return _backup(db_path, vault, folder / f"mi-planner-before-update-{stamp}-{uuid4().hex}.zip")


def _backup(db_path: Path, vault: Path, target: Path) -> Path:
    folder = target.parent
    if folder.resolve().is_relative_to(vault.resolve()) or folder.resolve().is_relative_to(db_path.parent.resolve()):
        raise RecoveryError("백업 폴더를 원본 DB와 보관함 밖에 지정해 주세요.")
    if not (stat.S_ISDIR(_mode(vault)) and stat.S_ISDIR(_mode(db_path.parent)) and stat.S_ISREG(_mode(db_path))):
        raise RecoveryError("원본 DB와 보관함을 확인해 주세요.")
    folder.mkdir(parents=True, exist_ok=True)
    if not stat.S_ISDIR(_mode(folder)):
        raise RecoveryError("백업 폴더를 확인해 주세요.")
    source_key = "\0".join(os.path.normcase(path.resolve()) for path in (db_path, vault))
    marker = MARKER + b" " + sha256(source_key.encode("utf-8")).hexdigest().encode("ascii")
    with TemporaryDirectory(dir=folder, prefix=".mi-backup-") as scratch:
        stage = Path(scratch) / "snapshot"
        (stage / "data").mkdir(parents=True)
        pending = Path(scratch) / "backup.zip"
        with content_write_lock(vault):
            try:
                (vault / JOURNAL_DAY_PENDING).lstat()
            except FileNotFoundError:
                pass
            except OSError:
                raise RecoveryError("일지 복구 상태를 확인하지 못했습니다.") from None
            else:
                raise RecoveryError("일지 복구가 필요합니다. 원래 설치를 시작한 뒤 다시 백업해 주세요.")
            if os.path.lexists(target):
                _check_archive(target, marker)
                return target
            recipes = _snapshot(db_path, stage / DATABASE)
            _copy_tree(vault, stage / "vault", skip_root=frozenset({".content-write.lock"}), vault=True)
            doi = db_path.parent / "doi"
            if os.path.lexists(doi):
                _copy_tree(doi, stage / "data/doi", skip_root=frozenset({".import", ".package"}))
        with ZipFile(pending, "w", compression=ZIP_DEFLATED) as archive:
            archive.comment = marker
            _add_snapshot(archive, stage, stage)
            # A collector publishes immutable blobs before committing their DB references.
            for rel in recipes:
                if not RECIPE_BLOB.fullmatch(rel):
                    raise RecoveryError("레시피 파일 경로를 확인해 주세요.")
                blob = db_path.parent / "recipes"
                for part in rel.split("/"):
                    if not stat.S_ISDIR(_mode(blob)):
                        raise RecoveryError("레시피 폴더를 확인해 주세요.")
                    blob /= part
                if not stat.S_ISREG(_mode(blob)):
                    raise RecoveryError("레시피 파일을 확인해 주세요.")
                _add_file(archive, blob, f"data/recipes/{rel}")
        _check_archive(pending, marker)
        with pending.open("r+b") as completed:
            os.fsync(completed.fileno())
        try:
            if os.name == "nt":
                pending.rename(target)
            else:
                os.link(pending, target)
        except FileExistsError:
            _check_archive(target, marker)
    return target


def restore(archive_path: Path, destination: Path) -> Path:
    """Stage and validate the recovered data before publishing a fresh sibling directory."""
    if not _valid_component(destination.name) or os.path.lexists(destination):
        raise RecoveryError("복구에는 아직 존재하지 않는 새 폴더 이름을 지정해 주세요.")
    destination = destination.parent.resolve(strict=True) / destination.name
    if any((parent / DATABASE).is_file() for parent in destination.parents):
        raise RecoveryError("기존 MI_Planner 데이터 폴더 밖에 복구해 주세요.")
    if not stat.S_ISREG(_mode(archive_path)):
        raise RecoveryError("일반 백업 ZIP 파일을 선택해 주세요.")
    with TemporaryDirectory(dir=destination.parent, prefix=".mi-restore-") as scratch:
        staged = Path(scratch) / "data-set"
        staged.mkdir()
        with ZipFile(archive_path) as archive:
            for info, parts in _members(archive):
                out = staged.joinpath(*parts)
                if info.is_dir():
                    out.mkdir(parents=True, exist_ok=True)
                else:
                    out.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(info) as source, out.open("xb") as target:
                        shutil.copyfileobj(source, target)
                    if len(info.extra) >= 9 and info.extra.startswith(ZIP_MTIME):
                        timestamp = struct.unpack_from("<I", info.extra, len(ZIP_MTIME))[0]
                        os.utime(out, (timestamp, timestamp))
        with closing(_read_db(staged / DATABASE)) as conn:
            _check_database(conn)
        if os.path.lexists(destination):
            raise RecoveryError("복구 대상 이름이 이미 사용 중입니다. 새 폴더 이름을 지정해 주세요.")
        staged.rename(destination)
    return destination


def main() -> int:
    parser = argparse.ArgumentParser(description="MI_Planner 백업 및 복구")
    commands = parser.add_subparsers(dest="command", required=True)
    backup = commands.add_parser("daily", help="오늘의 백업 ZIP 생성")
    backup.add_argument("--root", type=Path, help="원본 MI_Planner 폴더 (기본값 현재 실행 버전)")
    backup.add_argument("--backup-dir", type=Path, help="백업 저장 폴더 (기본값 backups)")
    recover = commands.add_parser("restore", help="새 폴더에 ZIP 복구")
    recover.add_argument("archive", type=Path)
    recover.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "daily":
            root = args.root or selected_install(db.ROOT)
            result = daily(root / DATABASE, root / "vault", args.backup_dir or root / "backups")
        else:
            result = restore(args.archive, args.destination)
    except (RecoveryError, InstallStateError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error, BadZipFile, NotImplementedError, EOFError, zlib.error) as exc:
        print(f"복구 작업 실패 ({type(exc).__name__}). 파일, 저장 공간, 접근 권한을 확인해 주세요.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("복구 작업을 중단했습니다. 같은 명령으로 다시 시도할 수 있습니다.", file=sys.stderr)
        return 130
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
