"""Local policy for publishing saved notes through a future approved write adapter."""
from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from app.config import ConfigError, load_config
from app.journal_paths import JOURNAL_ROOT, journal_parts
from app.vault import VaultError

META_KEY = "confluence_publish"
Target = Annotated[str, Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")]
Schedule = Literal["manual", "on_save", "idle_5m", "daily"]
_target = TypeAdapter(Target)
_schedule = TypeAdapter(Schedule)


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["inherit", "on", "off"]
    target: Target | None = None
    schedule: Schedule | None = None


def in_journal(path: Path) -> bool:
    return journal_parts(path)[:1] == (JOURNAL_ROOT,)


def initial_meta(parent: str, page_type: str) -> dict[str, Any]:
    if page_type == "note" and not in_journal(Path(parent.strip("/\\").replace("\\", "/"))):
        return {META_KEY: {"mode": "inherit"}}
    return {}


def read_policy(meta: dict[str, Any]) -> Policy:
    try:
        return Policy.model_validate(meta.get(META_KEY, {"mode": "off"}))
    except ValidationError:
        return Policy(mode="off")


def _option(adapter: TypeAdapter, value: Any, fallback: Any) -> Any:
    try:
        return adapter.validate_python(value)
    except ValidationError:
        return fallback


def resolve_policy(config_path: Path, policy: Policy) -> dict[str, Any]:
    try:
        config = load_config(config_path)
    except ConfigError:
        raise VaultError("로컬 게시 설정을 읽을 수 없어요. 설정 파일을 확인해 주세요.", 503) from None
    section = config.get(META_KEY)
    if not isinstance(section, dict):
        section = {}
    configured = section.get("targets")
    targets = sorted(
        key for key, value in configured.items() if isinstance(value, dict) and _option(_target, key, None)
    ) if isinstance(configured, dict) else []
    default_target = _option(_target, section.get("default_target"), None)
    target = policy.target or default_target
    schedule = policy.schedule or _option(_schedule, section.get("default_schedule"), "manual")
    enabled = policy.mode == "on" or (policy.mode == "inherit" and section.get("default_enabled") is True)
    return {
        "policy": policy.model_dump(exclude_none=True),
        "enabled": enabled,
        "ready": enabled and target in targets,
        "target": target,
        "targets": targets,
        "schedule": schedule,
    }
