"""Native file dialog for choosing a program (V-042). A browser file input never reveals the full path."""
from __future__ import annotations

import os
import subprocess
import sys

TIMEOUT = 300
_SCRIPT = r"""
import os, sys
import tkinter
from tkinter import filedialog
root = tkinter.Tk()
root.withdraw()
root.attributes("-topmost", True)
start = os.environ.get("ProgramFiles") or "C:\Program Files"
path = filedialog.askopenfilename(parent=root, title="프로그램 선택", initialdir=start,
                                  filetypes=[("프로그램 (*.exe)", "*.exe")])
root.destroy()
sys.stdout.buffer.write((path or "").encode("utf-8"))
"""


class BrowseUnavailable(Exception):
    pass


def pick_exe() -> str | None:
    """Show the dialog in its own process (Tk wants its own main thread). None when cancelled."""
    try:
        done = subprocess.run([sys.executable, "-c", _SCRIPT], capture_output=True, timeout=TIMEOUT,
                              env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise BrowseUnavailable from exc
    if done.returncode != 0:
        raise BrowseUnavailable
    path = done.stdout.decode("utf-8", "replace").strip().replace("/", "\\")
    return path or None
