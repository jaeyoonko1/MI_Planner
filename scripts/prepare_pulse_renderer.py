"""Prepare the offline x64 Windows Pulse host from pinned Microsoft inputs."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
LOCK = "pulse-webview.lock.json"
HOST = "scripts/PulseWindow.cs"
SDK_FILES = (
    "runtimes/win-x64/native/WebView2Loader.dll",
    "lib/net462/Microsoft.Web.WebView2.Core.dll",
    "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
    "LICENSE.txt",
    "NOTICE.txt",
)


def verify(inputs: Path, entry: dict) -> Path:
    source = inputs / entry["filename"]
    with source.open("rb") as contents:
        if hashlib.file_digest(contents, "sha256").hexdigest() != entry["sha256"]:
            raise ValueError(f"SHA-256 불일치: {source.name}")
    return source


def verify_x64(path: Path) -> None:
    with path.open("rb") as stream:
        if stream.read(2) == b"MZ":
            stream.seek(60)
            offset = struct.unpack("<I", stream.read(4))[0]
            stream.seek(offset)
            if stream.read(6) == b"PE\x00\x00\x64\x86":
                return
    raise ValueError(f"x64 파일이 아닙니다. {path.name}")


def compile_host(source: Path, renderer: Path) -> None:
    program_files = Path(os.environ["ProgramFiles"])
    sdks = program_files / "dotnet" / "sdk"
    framework = Path(os.environ["SystemRoot"]) / "Microsoft.NET" / "Framework64" / "v4.0.30319"
    compiler = sdks / "8.0.400" / "Roslyn" / "bincore" / "csc.dll"
    if not compiler.is_file() or not (framework / "mscorlib.dll").is_file():
        raise FileNotFoundError("빌드 PC에 .NET SDK 8.0.400과 Windows .NET Framework가 필요합니다.")
    references = [framework / f"{name}.dll" for name in
                  ("mscorlib", "System", "System.Core", "System.Drawing", "System.Web.Extensions", "System.Windows.Forms")]
    references.extend(renderer.glob("Microsoft.Web.WebView2.*.dll"))
    subprocess.run([str(program_files / "dotnet" / "dotnet.exe"), str(compiler), "-nologo", "-noconfig", "-nostdlib+",
                    "-target:winexe", "-platform:x64", "-deterministic+", "-optimize+", f"-pathmap:{source.parent}=/_/",
                    f"-out:{renderer / 'PulseWindow.exe'}", *(f"-reference:{path}" for path in references),
                    str(source)], check=True)
    verify_x64(renderer / "PulseWindow.exe")


def prepare(inputs: Path, renderer: Path, lock: dict, host: bytes) -> None:
    sdk = verify(inputs, lock["sdk"])
    runtime = verify(inputs, lock["runtime"])
    renderer.mkdir(parents=True, exist_ok=False)
    with ZipFile(sdk) as package:
        for member in SDK_FILES:
            name = Path(member).name
            if member.endswith(".txt"):
                name = "SDK-" + name
            (renderer / name).write_bytes(package.read(member))
    verify_x64(renderer / "WebView2Loader.dll")
    with TemporaryDirectory(prefix="mi-pulse-build-") as temp:
        staging = Path(temp)
        source = staging / "PulseWindow.cs"
        source.write_bytes(host)
        compile_host(source, renderer)
        subprocess.run(["expand.exe", str(runtime), "-F:*", str(staging)], check=True, stdout=subprocess.DEVNULL)
        unpacked = staging / lock["runtime"]["filename"].removesuffix(".cab")
        verify_x64(unpacked / "msedgewebview2.exe")
        shutil.move(str(unpacked), renderer / "runtime")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    prepare(args.inputs, args.output, json.loads((ROOT / LOCK).read_bytes()), (ROOT / HOST).read_bytes())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
