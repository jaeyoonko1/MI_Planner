"""Local policy for publishing saved notes."""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from app import db
from app.config import ConfigError, load_config
from app.journal_paths import JOURNAL_ROOT, journal_parts
from app.vault import VaultError

META_KEY = "confluence_publish"
DEFAULTS_KEY = "confluence_publish_defaults"
Target = Annotated[str, Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")]
Schedule = Literal["manual", "on_save", "idle_5m", "daily"]
DailyTime = Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")]
_target = TypeAdapter(Target)
_schedule = TypeAdapter(Schedule)
_daily_time = TypeAdapter(DailyTime)


class Policy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["inherit", "on", "off"]
    target: Target | None = None
    schedule: Schedule | None = None
    daily_time: DailyTime | None = None


class Defaults(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool = False
    target: Target | None = None
    schedule: Schedule = "manual"
    daily_time: DailyTime = "09:00"


def in_journal(path: Path) -> bool:
    return journal_parts(path)[:1] == (JOURNAL_ROOT,)


def initial_meta(parent: str, page_type: str, defaults: Defaults | None = None) -> dict[str, Any]:
    if page_type == "note" and not in_journal(Path(parent.strip("/\\").replace("\\", "/"))):
        meta = {META_KEY: {"mode": "inherit"}}
        if defaults is not None:
            meta[DEFAULTS_KEY] = defaults.model_dump()
        return meta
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


def read_config(config_path: Path) -> tuple[Defaults, list[str]]:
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
    return Defaults(
        enabled=section.get("default_enabled") is True,
        target=_option(_target, section.get("default_target"), None),
        schedule=_option(_schedule, section.get("default_schedule"), "manual"),
        daily_time=_option(_daily_time, section.get("default_daily_time"), "09:00"),
    ), targets


def _stored_defaults(conn: sqlite3.Connection, config_path: Path) -> Defaults:
    row = conn.execute("SELECT value FROM settings WHERE key=?", (DEFAULTS_KEY,)).fetchone()
    if row is not None:
        try:
            return Defaults.model_validate_json(row["value"])
        except ValidationError as exc:
            raise VaultError("새 페이지 기본값을 읽을 수 없어요.", 503) from exc
    return read_config(config_path)[0]


def read_new_defaults(db_path: Path, config_path: Path) -> Defaults:
    conn = db.connect(db_path)
    try:
        return _stored_defaults(conn, config_path)
    finally:
        conn.close()


def save_new_defaults(db_path: Path, config_path: Path, expected: Defaults, defaults: Defaults) -> list[str]:
    conn = db.connect(db_path)
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            if _stored_defaults(conn, config_path) != expected:
                raise VaultError("다른 창에서 앱 기본값을 바꿨어요. 다시 열어 주세요.", 409)
            targets = read_config(config_path)[1]
            if defaults.target not in {None, expected.target} and defaults.target not in targets:
                raise VaultError("로컬에 등록된 게시 목적지를 선택해 주세요.", 422)
            conn.execute("INSERT INTO settings (key, value) VALUES (?, ?) "
                         "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (DEFAULTS_KEY, defaults.model_dump_json()))
            return targets
    finally:
        conn.close()


def resolve_policy(config_path: Path, policy: Policy, meta: dict[str, Any] | None = None) -> dict[str, Any]:
    defaults, targets = read_config(config_path)
    if meta is not None and DEFAULTS_KEY in meta:
        try:
            defaults = Defaults.model_validate(meta[DEFAULTS_KEY])
        except ValidationError:
            defaults = Defaults()
    target = policy.target or defaults.target
    schedule = policy.schedule or defaults.schedule
    enabled = policy.mode == "on" or (policy.mode == "inherit" and defaults.enabled)
    return {
        "policy": policy.model_dump(exclude_none=True),
        "enabled": enabled,
        "ready": enabled and target in targets,
        "target": target,
        "targets": targets,
        "schedule": schedule,
        "daily_time": policy.daily_time or defaults.daily_time,
        "default_target": defaults.target,
        "default_schedule": defaults.schedule,
        "default_daily_time": defaults.daily_time,
    }
