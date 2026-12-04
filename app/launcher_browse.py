"""Native file dialog for choosing a program (V-042). A browser file input never reveals the full path."""
from __future__ import annotations

import json
import os
import subprocess
import sys

TIMEOUT = 300
_SCRIPT = r"""
import json, os, sys
import tkinter
from tkinter import filedialog
options = json.loads(os.environ["MI_BROWSE"])
root = tkinter.Tk()
root.withdraw()
root.attributes("-topmost", True)
kinds = [(options["title"], " ".join("*" + e for e in options["extensions"])), ("모든 파일", "*.*")]
args = dict(parent=root, title=options["title"], filetypes=kinds)
if options.get("initialdir"):
    args["initialdir"] = options["initialdir"]
if options.get("name"):
    args["initialfile"] = options["name"]
path = filedialog.askopenfilename(**args)
root.destroy()
sys.stdout.buffer.write((path or "").encode("utf-8"))
"""


class BrowseUnavailable(Exception):
    pass


def pick(kind: str = "app", extensions=(), name: str | None = None) -> str | None:
    """Show the dialog in its own process (Tk wants its own main thread). None when cancelled.

    The filter is the allowed kind plus "all files"; whatever is picked is validated by the server afterwards.
    """
    if kind == "icon":
        options = {"title": "아이콘 파일", "extensions": [".ico", ".exe", ".dll"]}
    elif kind == "app":
        options = {"title": "프로그램 (*.exe)", "extensions": [".exe"],
                   "initialdir": os.environ.get("ProgramFiles") or r"C:\Program Files"}
    else:
        options = {"title": "허용한 파일 형식", "extensions": sorted(extensions) or [".*"]}
    if kind == "file" and name and name.lower().endswith(".appref-ms"):
        options["extensions"] = [".appref-ms"]
        options["title"] = "Application Reference"
    if name:
        options["name"] = name
    try:
        done = subprocess.run([sys.executable, "-c", _SCRIPT], capture_output=True, timeout=TIMEOUT,
                              env={**os.environ, "PYTHONIOENCODING": "utf-8", "MI_BROWSE": json.dumps(options)})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise BrowseUnavailable from exc
    if done.returncode != 0:
        raise BrowseUnavailable
    path = done.stdout.decode("utf-8", "replace").strip().replace("/", "\\")
    return path or None
