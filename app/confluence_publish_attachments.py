"""Build the export manifest from live Markdown note images."""
from __future__ import annotations

import base64
import re
from hashlib import sha256

from app.confluence_publish_executor import Attachment
from app.vault import MAX_UPLOAD_BYTES, Vault, VaultError

_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_INLINE = re.compile(
    r"(?P<ticks>`+)(?!`).*?(?<!`)(?P=ticks)(?!`)|\\.|"
    r"!\[[^\]\n]*\]\(files/(?P<name>[^\s)/\\]+)\)|"
    r"\]\(\s*<?(?P<unsupported>files[/\\]|file:|/api/(?:pages|tasks)/file|data:)", re.IGNORECASE,
)


def _image_names(markdown: str) -> tuple[str, ...]:
    names: dict[str, None] = {}
    fence = None
    comment = False
    for line in markdown.splitlines():
        if comment:
            _, end, line = line.partition("-->")
            if not end:
                continue
            comment = False
        marker = _FENCE.match(line)
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
            continue
        if marker:
            fence = marker[1]
            continue
        while line:
            live, start, tail = line.partition("<!--")
            for match in _INLINE.finditer(live):
                if match["unsupported"]:
                    raise VaultError("이 노트에 지원하지 않는 로컬 첨부 링크가 있어요.", 422)
                if match["name"]:
                    names[match["name"]] = None
            if not start:
                break
            _, end, line = tail.partition("-->")
            comment = not end
    return tuple(names)


def attachments_for(vault: Vault, path: str, markdown: str) -> tuple[Attachment, ...]:
    attachments = []
    remaining = MAX_UPLOAD_BYTES
    names = _image_names(markdown)
    if not names:
        return ()
    page = (vault.root / path).resolve()
    for name in names:
        # Open only supported images in the physical files directory of this note.
        try:
            file = vault.file_path(path, name).resolve()
            if file.parent != page / "files":
                raise VaultError("다른 위치를 참조하는 첨부는 게시할 수 없어요.", 422)
            if file.stat().st_size > remaining:
                raise VaultError("게시할 이미지의 합계는 최대 20MB예요.", 422)
            with file.open("rb") as source:
                data = source.read(remaining + 1)
        except (OSError, VaultError) as exc:
            if isinstance(exc, VaultError) and exc.status == 422:
                raise
            raise VaultError("게시할 이미지 파일을 확인할 수 없어요.", 422) from None
        remaining -= len(data)
        if remaining < 0 or not data:
            raise VaultError("이미지가 비어 있거나 게시 첨부 한도를 초과했어요.", 422)
        attachments.append(Attachment(name, sha256(data).hexdigest(), base64.b64encode(data).decode("ascii")))
    return tuple(attachments)
