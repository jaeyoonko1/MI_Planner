"""Build a reproducible Windows ZIP from a committed tree and verified local inputs."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import subprocess
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

if __package__:
    from .prepare_pulse_renderer import HOST as PULSE_HOST, LOCK as PULSE_LOCK, prepare as prepare_pulse
else:
    from prepare_pulse_renderer import HOST as PULSE_HOST, LOCK as PULSE_LOCK, prepare as prepare_pulse

ROOT = Path(__file__).resolve().parent.parent
LOCK = "requirements-windows.lock.json"
CODE = (
    "START.bat", "REPAIR.bat", "PULSE.bat", "LICENSE", "requirements.txt", LOCK,
    "app", "migrations", "parsers", "skills", "web",
    "scripts/windows_bootstrap.ps1", "docs/WINDOWS-DEPLOYMENT.md", "docs/WINDOWS-NOTICE.md",
    "docs/WINDOWS-VERIFICATION.md",
    "docs/MI-PULSE.md", PULSE_LOCK, PULSE_HOST,
)


def sha(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def verified(path: Path, expected: str) -> bytes:
    content = path.read_bytes()
    if sha(content) != expected:
        raise ValueError(f"SHA-256 불일치: {path.name}")
    return content


def git(*arguments: str) -> bytes:
    return subprocess.check_output(["git", *arguments], cwd=ROOT)


def archive_entries(raw: bytes) -> dict[str, bytes]:
    with ZipFile(io.BytesIO(raw)) as archive:
        files = {}
        for member in archive.infolist():
            if member.is_dir():
                continue
            path = PurePosixPath(member.filename)
            if (path.is_absolute() or ".." in path.parts or "\\" in member.filename
                    or (member.external_attr >> 16) & 0o170000 == 0o120000):
                raise ValueError(f"지원하지 않는 배포 경로: {member.filename}")
            files[member.filename] = archive.read(member)
        return files


def collect(commit: str, inputs: Path) -> dict[str, bytes]:
    code = archive_entries(git("archive", "--format=zip", commit, "--", *CODE, ":(exclude)web/test/**"))
    lock = json.loads(code[LOCK])
    if sha(code["requirements.txt"].replace(b"\r\n", b"\n")) != lock["requirements_sha256"]:
        raise ValueError("requirements.txt와 오프라인 잠금 목록의 해시가 다릅니다.")
    runtime = lock["runtime"]
    bundle = verified(inputs / runtime["filename"], runtime["sha256"])
    members = archive_entries(bundle)
    if {name: sha(contents) for name, contents in members.items()} != runtime["files"]:
        raise ValueError("CPython 번들 파일이 잠금 목록과 다릅니다.")
    code[f"vendor/{runtime['filename']}"] = bundle
    code["licenses/CPython/LICENSE.txt"] = members["LICENSE.txt"]
    for wheel in lock["wheels"]:
        filename = wheel["filename"]
        content = verified(inputs / "wheels" / filename, wheel["sha256"])
        code[f"vendor/wheels/{filename}"] = content
        notices = {
            name: text for name, text in archive_entries(content).items()
            if ".dist-info/" in name and any(word in PurePosixPath(name).name.upper()
                                           for word in ("LICENSE", "NOTICE", "COPYING", "AUTHORS"))
        }
        if not notices:
            raise ValueError(f"라이선스 원문 누락: {filename}")
        for name, text in notices.items():
            code[f"licenses/wheels/{filename}/{name}"] = text
    with TemporaryDirectory(prefix="mi-pulse-zip-") as workspace:
        renderer = Path(workspace) / "pulse"
        prepare_pulse(inputs, renderer, json.loads(code[PULSE_LOCK]), code.pop(PULSE_HOST))
        for path in renderer.rglob("*"):
            if path.is_file():
                code[f"vendor/pulse/{path.relative_to(renderer).as_posix()}"] = path.read_bytes()
    code["vendor/offline-package.json"] = json.dumps(
        {"commit": commit, "files": {name: sha(contents) for name, contents in sorted(code.items())}},
        ensure_ascii=False, indent=2,
    ).encode("utf-8") + b"\n"
    return code


def write_archive(entries: dict[str, bytes], output: Path) -> None:
    staged = output.with_name(f".{output.name}-{uuid4().hex}.tmp")
    try:
        with ZipFile(staged, "x", compression=ZIP_DEFLATED) as archive:
            for name, contents in sorted(entries.items()):
                archive.writestr(ZipInfo(name), contents, compress_type=ZIP_DEFLATED, compresslevel=6)
        staged.replace(output)
    finally:
        staged.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ref", default="HEAD")
    options = parser.parse_args()
    try:
        commit = git("rev-parse", "--verify", "--end-of-options", f"{options.ref}^{{commit}}").decode().strip()
        entries = collect(commit, options.inputs)
        write_archive(entries, options.output)
        checksum = sha(options.output.read_bytes())
        options.output.with_suffix(options.output.suffix + ".sha256").write_text(
            f"{checksum}  {options.output.name}\n", encoding="utf-8", newline="\n",
        )
        print(f"{options.output}\nSHA-256 {checksum}")
        return 0
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"오프라인 ZIP 생성 실패. {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
