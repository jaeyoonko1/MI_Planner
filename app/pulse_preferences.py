"""Per-user, per-source preferences for the Windows capsule."""
from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from secrets import token_urlsafe

from app.pulse_bridge import safe_path
from app.vault_content import replace_content

SHORTCUTS = {"back": "돌아가기", "today": "오늘 일지", "structure": "구조", "home": "MI Planner 열기",
             "memo": "빠른 메모", "recent": "최근 작업", "search": "검색"}
DEFAULT_PINS = ["back", "today", "structure", "home"]
POSITIONS = {"top-right": "오른쪽 위", "bottom-right": "오른쪽 아래", "top-left": "왼쪽 위", "bottom-left": "왼쪽 아래"}
HOTKEYS = {"Ctrl+Space": (0x0002, 0x20), "Ctrl+Alt+Space": (0x0003, 0x20), "Alt+Shift+P": (0x0005, 0x50)}


@dataclass
class Preferences:
    profile: str = field(default_factory=lambda: token_urlsafe(32))
    defaults: list[str] = field(default_factory=lambda: DEFAULT_PINS[:])
    custom: dict[str, dict] = field(default_factory=dict)
    limit: int = 4
    position: str = "top-right"
    opacity: int = 100
    topmost: bool = True
    alerts: bool = True
    hotkey: bool = False
    key: str = "Ctrl+Space"

    @classmethod
    def load(cls, path: Path) -> Preferences:
        try:
            data = json.loads(path.read_bytes())
        except (FileNotFoundError, ValueError):
            return cls()
        settings = cls()
        if not isinstance(data, dict):
            return settings
        profile = data.get("profile")
        if isinstance(profile, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", profile):
            settings.profile = profile
            if isinstance(data.get("custom"), dict):
                settings.custom = {key: target for key, target in data["custom"].items()
                                   if key.startswith("note-") and _is_note_pin(target)}
        pins = data.get("defaults")
        if isinstance(pins, list):
            valid = list(dict.fromkeys(key for key in pins if isinstance(key, str)
                                       and (key in SHORTCUTS or key in settings.custom)))
            if valid or not pins:
                settings.defaults = valid
        for name, allowed in (("limit", range(1, 7)), ("opacity", range(75, 101))):
            value = data.get(name)
            if type(value) is int and value in allowed:
                setattr(settings, name, value)
        for name in ("topmost", "alerts"):
            value = data.get(name)
            if type(value) is bool:
                setattr(settings, name, value)
        position, key = data.get("position"), data.get("key", settings.key)
        if isinstance(position, str) and position in POSITIONS:
            settings.position = position
        if isinstance(key, str) and key in HOTKEYS:
            settings.key = key
            settings.hotkey = data.get("hotkey") is True
        return settings

    def save(self, path: Path) -> None:
        replace_content(path, json.dumps(asdict(self), ensure_ascii=False).encode("utf-8"))


def _is_note_pin(target: object) -> bool:
    if not isinstance(target, dict) or target.get("kind") != "note":
        return False
    path, label = target.get("path"), target.get("label")
    identities = target.get("page_uid"), target.get("created")
    return (isinstance(path, str) and len(path) <= 2048 and safe_path(path)
            and isinstance(label, str) and bool(label.strip())
            and all(value is None or isinstance(value, str) and len(value) <= 64 for value in identities)
            and any(identities))
