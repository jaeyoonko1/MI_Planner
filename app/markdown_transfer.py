"""Local folder transfer through the existing vault and page formats."""
from __future__ import annotations

import json
import posixpath
import re
import shutil
import stat
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable, Iterator
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from urllib.parse import quote, unquote, urlsplit
from uuid import uuid4

from app.wiki_syntax import wiki_end
from app.top_trees import SYSTEM_TREES
from app.vault import IMAGE_EXTS, MAX_UPLOAD_BYTES, Vault, VaultError, content_revision

SNAPSHOT = ".markdown-transfer"
SOURCE = "markdown_transfer_source"
PORTABLE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
RESERVED = re.compile(r"^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])(?: *\.|$)", re.I)
INDENTED_LINES = r"(?:(?: {4}| {0,3}\t)[^\r\n]*(?:\r?\n|\Z))+"
INDENTED = re.compile(INDENTED_LINES)
INDENTED_AFTER_HEADING = re.compile(
    r"(?m)^(?: {0,3}#{1,6}(?=[ \t]|\r?$)[^\r\n]*"
    r"| {0,3}(?![>#~\x60=-]|(?:[*+]|\d+[.)])(?:[ \t]|\r?$))[^ \t\r\n][^\r\n]*\r?\n"
    r" {0,3}(?:=+|-+)[ \t]*)\r?\n(?P<code>" + INDENTED_LINES + r")"
)
TOKEN = re.compile(
    r"(?P<fenced>(?m:^ {0,3}(?P<fence>(?P<mark>\x60|~)(?P=mark){2,})[^\r\n]*(?:\r?\n|\Z)"
    r"(?s:.*?)(?:^ {0,3}(?P=fence)(?P=mark)*[ \t]*(?:\r?\n|\Z)|\Z)))"
    # Indented code can start at the beginning or after a blank line; it cannot interrupt a paragraph.
    r"|(?m:(?:\A|^[ \t]*\r?\n)" + INDENTED_LINES + r")"
    r"|(?s:<!--.*?(?:-->|\Z))|(?P<escaped_wiki>\\\[\[)|\\[^\r\n]"
    r"|(?P<ticks>\x60+)(?!\x60).*?(?<!\x60)(?P=ticks)(?!\x60)"
    r"|(?P<wiki>!?\[\[(?P<target>[^\[\]\r\n]+)\]\])"
    r"|(?P<bracket_wiki>!?\[\[)"
    r"|(?P<image>!)?\[(?P<label>[^\[\]\r\n]*)\]\("
    r"(?P<url><[^>\r\n]+>|(?:\\[ ()]|[^\s()\\]|\([^\s()]*\))+)(?:[ \t]+(?:\"[^\"\r\n]*\"|'[^'\r\n]*'))?\)"
    r"|(?P<reference>!?\[[^\[\]\r\n]+\]\[[^\[\]\r\n]*\])"
)
FRONTMATTER = re.compile(r"\A---[ \t]*\r?\n.*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.M | re.S)


def _key(value: str) -> str:
    return unicodedata.normalize("NFC", value).casefold()


def _validate_name(name: str) -> None:
    if (not name or name.startswith(".") or name != name.strip().rstrip(".")
            or PORTABLE.search(name) or RESERVED.search(name)):
        raise VaultError(f"이동할 수 없는 파일 또는 폴더 이름이에요. {name}")


def _plain(path: Path) -> int:
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise VaultError(f"연결된 파일이나 폴더를 이동할 수 없어요. {path.name}")
    return info.st_mode


def _files(root: Path) -> Iterator[PurePosixPath]:
    if not stat.S_ISDIR(_plain(root)):
        raise VaultError("폴더를 선택해 주세요.")

    def walk(directory: Path) -> Iterator[PurePosixPath]:
        seen: set[str] = set()
        for item in sorted(directory.iterdir(), key=lambda path: _key(path.name)):
            if item.name.startswith("."):
                continue
            _validate_name(item.name)
            key = _key(item.name)
            if key in seen:
                raise VaultError(f"대소문자 또는 유니코드 표기가 같은 이름이 있어요. {item.name}")
            seen.add(key)
            mode = _plain(item)
            if stat.S_ISDIR(mode):
                yield from walk(item)
            elif stat.S_ISREG(mode):
                yield PurePosixPath(item.relative_to(root).as_posix())
            else:
                raise VaultError(f"일반 파일만 이동할 수 있어요. {item.name}")

    yield from walk(root)


def _copy(src: Path, dst: Path, boundary: Path) -> None:
    if not src.resolve().is_relative_to(boundary) or not stat.S_ISREG(_plain(src)):
        raise VaultError(f"일반 파일만 이동할 수 있어요. {src.name}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)


def _outside_vault(external: Path, vault: Path) -> None:
    resolved = external.resolve()
    if resolved.is_relative_to(vault) or vault.is_relative_to(resolved):
        raise VaultError("자료 폴더와 앱의 보관 폴더는 서로 겹칠 수 없어요.")


def _require_new(target: Path) -> None:
    if target.exists() or target.is_symlink():
        raise VaultError("같은 이름의 대상이 이미 있어요. 새 이름이나 위치를 선택해 주세요.", 409)


def _part(name: str) -> str:
    # Vault reserves its attachment directory and its Markdown body filename.
    safe = name.replace("%", "%25").replace("[", "%5B").replace("]", "%5D")
    prefix = {"files": "%66", "index.md": "%69"}.get(safe.lower())
    return prefix + safe[1:] if prefix else safe


def _rewrite(text: str, replace: Callable[[re.Match[str]], str]) -> str:
    front = FRONTMATTER.match(text)
    start = front.end() if front else 0
    body = text[start:]
    chunks = [text[:start]]
    heading_blocks = INDENTED_AFTER_HEADING.finditer(body)
    heading_block = next(heading_blocks, None)
    token = TOKEN.search(body)
    pos = 0
    while pos < len(body):
        while heading_block is not None and heading_block.start("code") < pos:
            heading_block = next(heading_blocks, None)
        if token is not None and token.start() < pos:
            token = TOKEN.search(body, pos)
        if heading_block is not None and (token is None or heading_block.start("code") <= token.start()):
            end = heading_block.end("code")
            chunks.append(body[pos:end])
            pos = end
            continue
        if token is None:
            chunks.append(body[pos:])
            break
        # Preserve unsupported bracket references as text instead of rewriting an inner title.
        if token["escaped_wiki"] or token["bracket_wiki"]:
            end, closed = wiki_end(body, token.end() - 2)
            if closed:
                chunks.append(body[pos:end])
                pos = end
                continue
            if token["escaped_wiki"]:
                end = token.end()
                while end < len(body) and body[end] == "[":
                    end += 1
                chunks.append(body[pos:end])
                pos = end
                continue
        chunks.extend((body[pos:token.start()], replace(token)))
        pos = token.end()
        if token["fenced"] and (code := INDENTED.match(body, pos)):
            chunks.append(code[0])
            pos = code.end()
    return "".join(chunks)


def _relative(parent: PurePosixPath, target: str) -> str | None:
    decoded = unquote(target.replace(r"\ ", " ").replace(r"\(", "(").replace(r"\)", ")"))
    if decoded.startswith("/") or "\\" in decoded or ":" in decoded or "\0" in decoded:
        return None
    path = posixpath.normpath(posixpath.join(parent.as_posix(), decoded))
    return None if path == ".." or path.startswith("../") else path


def _import_body(
    body: str, source: PurePosixPath, page: str, vault: Vault, snapshot: Path,
    paths: dict[str, PurePosixPath], pages: dict[PurePosixPath, str],
    titles: dict[str, list[PurePosixPath]], warnings: list[dict],
) -> tuple[str, dict[str, list[str]]]:
    reverse: dict[str, list[str]] = defaultdict(list)
    images: dict[PurePosixPath, str] = {}

    def convert(match: re.Match[str]) -> str:
        original = match[0]
        wiki = match["target"]
        raw = wiki if wiki is not None else match["url"]
        if match["reference"]:
            warnings.append({"source": source.as_posix(), "target": original, "reason": "reference-style"})
            return original
        if raw is None:
            return original
        raw = raw.strip().removeprefix("<").removesuffix(">")
        if wiki is not None:
            raw = raw.split("|", 1)[0].strip()
        try:
            url = urlsplit(raw)
        except ValueError:
            url = None
        if url and url.scheme.lower() in {"http", "https", "mailto", "ftp", "onenote"}:
            return original
        image = bool(match["image"]) or (wiki is not None and original.startswith("!"))
        reason = "unresolved"
        written = original
        if url is None or url.scheme or url.netloc:
            reason = "outside-folder"
        elif url.fragment or url.query or "#" in raw or "?" in raw:
            reason = "fragment-or-query"
        else:
            relative = _relative(source.parent, url.path)
            if relative is None:
                reason = "outside-folder"
            else:
                target = paths.get(_key(relative))
                if wiki is not None:
                    decoded = unquote(url.path)
                    if "/" not in decoded:
                        lookup = decoded[:-3] if not image and decoded.lower().endswith(".md") else decoded
                        matches = [file for file in titles.get(_key(lookup), []) if (file in pages) != image]
                        target = matches[0] if len(matches) == 1 else None
                        if len(matches) > 1:
                            reason = "ambiguous"
                    elif target is None:
                        target = paths.get(_key(relative + ".md")) if not image else None
                        root_relative = _relative(PurePosixPath("."), url.path)
                        if target is None and root_relative is not None:
                            target = paths.get(_key(root_relative))
                            if target is None and not image:
                                target = paths.get(_key(root_relative + ".md"))
                if target in pages and not image:
                    written = "[[" + pages[target] + "]]"
                elif target is not None and target not in pages:
                    suffix = target.suffix.lower()
                    attachment = snapshot / target
                    if image and suffix in IMAGE_EXTS | {".jpeg"} and 0 < attachment.stat().st_size <= MAX_UPLOAD_BYTES:
                        if target not in images:
                            images[target] = vault.save_file(page, target.name, attachment.read_bytes())
                        label = match["label"] if match["label"] is not None else target.stem
                        written = f"![{label}]({images[target]})"
                    else:
                        reason = "attachment-not-inline"
        if written != original:
            reverse[written].append(original)
        else:
            warnings.append({"source": source.as_posix(), "target": raw, "reason": reason})
        return written

    content = _rewrite(body, convert)
    return content, dict(reverse)


def import_folder(vault_path: Path, source: Path, name: str) -> dict:
    _validate_name(name)
    if any(char in name for char in "%[]") or _key(name) in {"files", *map(_key, SYSTEM_TREES)}:
        raise VaultError("다른 가져오기 문서 이름을 사용해 주세요.")
    root = vault_path.resolve()
    _outside_vault(source, root)
    files = list(_files(source))
    source = source.resolve()
    notes = [file for file in files if file.suffix.lower() == ".md"]
    if not notes:
        raise VaultError("가져올 Markdown 문서가 없어요.")
    paths = {_key(file.as_posix()): file for file in files}
    pages = {file: "/".join((name, *map(_part, file.parts))) for file in notes}
    titles: dict[str, list[PurePosixPath]] = defaultdict(list)
    for note in notes:
        titles[_key(note.stem)].append(note)
    for attachment in files:
        if attachment.suffix.lower() in IMAGE_EXTS | {".jpeg"}:
            titles[_key(attachment.name)].append(attachment)
    vault = Vault(root)
    target = root / name
    warnings: list[dict] = []

    def check_target() -> None:
        if any(_key(item.name) == _key(name) for item in root.iterdir()):
            raise VaultError("같은 이름의 문서가 이미 있어요. 새 이름을 선택해 주세요.", 409)

    check_target()
    with TemporaryDirectory(prefix=".markdown-", dir=root) as temporary:
        staged = Vault(Path(temporary))
        staged.create("", name, extra_meta={"page_uid": uuid4().hex}, content="")
        snapshot = staged.root / name / SNAPSHOT
        for file in files:
            _copy(source / file, snapshot / file, source)
        for note in notes:
            parent = name
            for part in note.parts[:-1]:
                folder = f"{parent}/{_part(part)}"
                if not staged.exists(folder):
                    staged.create(parent, part, folder_name=_part(part), content="")
                parent = folder
            page = pages[note]
            staged.create(parent, note.stem, folder_name=_part(note.name), content="",
                          extra_meta={"page_uid": uuid4().hex})
            raw = (snapshot / note).read_bytes().decode("utf-8-sig")
            content, reverse = _import_body(raw, note, page, staged, snapshot, paths, pages, titles, warnings)
            transfer = {"path": note.as_posix(), "revision": content_revision(content), "reverse": reverse}
            staged.write(page, content, extra_meta={SOURCE: transfer})
        with vault.content_lock():
            check_target()
            (staged.root / name).rename(target)
    return {"page": name, "pages": len(notes), "attachments": len(files) - len(notes), "warnings": warnings}


def _export_body(
    body: str, rel: PurePosixPath, page_dir: Path, output: Path,
    reverse: dict[str, list[str]], pages: dict[str, PurePosixPath], warnings: list[dict],
) -> str:
    ambiguous = {token for token, originals in reverse.items() if len(set(originals)) > 1}
    counts: Counter[str] = Counter()
    positions: Counter[str] = Counter()

    def count(match: re.Match[str]) -> str:
        if match[0] in ambiguous:
            counts[match[0]] += 1
        return match[0]

    if ambiguous:
        _rewrite(body, count)

    def convert(match: re.Match[str]) -> str:
        original = match[0]
        originals = reverse.get(original, [])
        if originals and original not in ambiguous:
            return originals[0]
        if original in ambiguous:
            if counts[original] == len(originals):
                index = positions[original]
                positions[original] += 1
                return originals[index]
            warnings.append({"source": rel.as_posix(), "target": original, "reason": "ambiguous-rewrite"})
        if match["target"] in pages:
            target = pages[match["target"]]
            path = quote(posixpath.relpath(target.as_posix(), rel.parent.as_posix()), safe="/")
            return f"[{target.stem}]({path})"
        if match["image"] and re.fullmatch(r"files/[\w.-]+", match["url"]):
            attachment = page_dir / match["url"]
            if not attachment.is_file() or attachment.suffix.lower() not in IMAGE_EXTS:
                warnings.append({"source": rel.as_posix(), "target": match["url"], "reason": "missing-image"})
                return original
            target = rel.parent / f"{rel.name}.attachments" / attachment.name
            destination = output / target
            if destination.exists():
                if destination.read_bytes() != attachment.read_bytes():
                    raise VaultError(f"내보낼 첨부 이름이 겹쳐요. {target}")
            else:
                _copy(attachment, destination, page_dir)
            path = quote(posixpath.relpath(target.as_posix(), rel.parent.as_posix()), safe="/")
            return f"![{match['label']}]({path})"
        if match["target"] is not None:
            warnings.append({"source": rel.as_posix(), "target": match["target"], "reason": "unresolved"})
        return original

    return _rewrite(body, convert)


def export_folder(vault_path: Path, name: str, destination: Path) -> dict:
    _validate_name(name)
    root = vault_path.resolve(strict=True)
    _outside_vault(destination, root)
    _require_new(destination)
    vault = Vault(root)
    directory = root / name
    snapshot = directory / SNAPSHOT
    warnings: list[dict] = []
    with vault.content_lock():
        if not stat.S_ISDIR(_plain(directory)):
            raise VaultError("가져온 문서 폴더를 선택해 주세요.")
        files = list(_files(snapshot))
        notes = {file.as_posix(): file for file in files if file.suffix.lower() == ".md"}
        pages = {}
        for file in _files(directory):
            if file.name != "_page.json" or "files" in file.parts[:-1]:
                continue
            metadata = json.loads((directory / file).read_bytes())
            transfer = metadata.get(SOURCE)
            if not transfer:
                continue
            rel = notes.get(transfer["path"])
            if rel is None or rel in pages:
                raise VaultError("문서의 가져오기 정보가 없거나 중복돼요.")
            page = directory / file.parent
            if not stat.S_ISREG(_plain(page / "index.md")):
                raise VaultError(f"가져온 문서 본문을 열 수 없어요. {rel}")
            pages[rel] = (page, transfer)
        if not pages:
            raise VaultError("내보낼 가져온 문서가 없어요.")
        paths = {page.relative_to(root).as_posix(): rel for rel, (page, _) in pages.items()}
        assets = [file for file in files if file.suffix.lower() != ".md"]
        with TemporaryDirectory(prefix=".markdown-", dir=destination.parent) as temporary:
            output = Path(temporary)
            for file in assets:
                _copy(snapshot / file, output / file, snapshot)
            for rel, (page, transfer) in pages.items():
                original = (snapshot / rel).read_bytes()
                current = (page / "index.md").read_bytes().decode("utf-8")
                if content_revision(current) != transfer["revision"]:
                    edited = _export_body(current, rel, page, output, transfer["reverse"], paths, warnings)
                    original = edited.encode("utf-8-sig" if original.startswith(b"\xef\xbb\xbf") else "utf-8")
                target = output / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(original)
            _require_new(destination)
            output.rename(destination)
    return {"page": name, "pages": len(pages), "attachments": len(assets), "warnings": warnings}
