"""Build identifier shown in the sidebar (V-034): 'YYYY-MM-DD · hash', '+수정' when dirty, 'dev' without git."""
from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FALLBACK = "dev"


def _git(args: list[str], cwd: Path) -> str | None:
    try:
        res = subprocess.run(
            ["git", *args], cwd=cwd, capture_output=True, text=True, timeout=5, encoding="utf-8"
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return res.stdout if res.returncode == 0 else None


def read_build_id(cwd: Path = ROOT) -> str:
    """Read once at server start; never raises (zip copies have no git)."""
    out = _git(["log", "-1", "--format=%cs|%h"], cwd)
    if not out or "|" not in out:
        return FALLBACK
    date, short = out.strip().split("|", 1)
    if not date or not short:
        return FALLBACK
    label = f"{date} · {short}"
    status = _git(["status", "--porcelain"], cwd)
    if status is not None and status.strip():
        label += " +수정"
    return label
