"""Top-level trees of the page tree (V-025, D-24 change).

`일지` and `MI 공정업무` are system trees: the journal's month pages and the placement rules live in those folders, so
their folder name, place and existence are fixed. Their sidebar name is only a display name kept in the setting
`root_titles`. Every other top-level tree can be added, renamed (the real folder), reordered, and trashed.
"""
from __future__ import annotations

import json
import sqlite3
import unicodedata

from app import search
from app.placement import _WIN_RESERVED
from app.repositories import task_fields as tf
from app.vault import _BAD_CHARS, RESERVED_DIRS, Vault, VaultError

SYSTEM_TREES = ("일지", "MI 공정업무")
MAX_NAME = 40


def is_system(path: str) -> bool:
    return path in SYSTEM_TREES


def is_top(path: str) -> bool:
    return bool(path) and "/" not in path


def _key(value: str) -> str:
    return unicodedata.normalize("NFC", value.strip()).casefold()


def display_names(conn: sqlite3.Connection) -> dict[str, str]:
    row = conn.execute("SELECT value FROM settings WHERE key = 'root_titles'").fetchone()
    try:
        data = json.loads(row["value"]) if row and row["value"] else {}
    except ValueError:
        return {}
    return {k: v for k, v in data.items() if k in SYSTEM_TREES and isinstance(v, str)} if isinstance(data, dict) else {}


def check_name(vault: Vault, name: str, *, exclude: str | None = None, names: dict[str, str] | None = None,
               skip_display: str | None = None) -> str:
    """The cleaned tree name, or a VaultError saying why it cannot be used (empty, forbidden character, taken)."""
    clean = name.strip()
    if not clean:
        raise VaultError("이름을 입력하세요.")
    bad = sorted(set(_BAD_CHARS.findall(clean)))
    if bad:
        raise VaultError("이름에 사용할 수 없는 문자가 있어요: " + " ".join(c if c.isprintable() else "제어문자" for c in bad))
    if clean.startswith(".") or clean.endswith("."):
        raise VaultError("이름은 점(.)으로 시작하거나 끝날 수 없어요.")
    if clean.casefold() in RESERVED_DIRS or clean.casefold() in _WIN_RESERVED:
        raise VaultError("예약된 이름이라 사용할 수 없어요.")
    if len(clean) > MAX_NAME:
        raise VaultError(f"이름은 {MAX_NAME}자 이하로 입력하세요.")
    taken: dict[str, str] = {}
    for node in vault.tree():
        if node["path"] != exclude:
            taken[_key(node["title"])] = node["title"]
            taken[_key(node["path"])] = node["title"]
    for tree, shown in (names or {}).items():
        if tree != skip_display:
            taken[_key(shown)] = shown
    if _key(clean) in taken:
        raise VaultError(f"이미 ‘{taken[_key(clean)]}’ 트리가 있어요.")
    return clean


def count_descendants(node: dict) -> int:
    return sum(1 + count_descendants(child) for child in node["children"])


def rename_impact(vault: Vault, conn: sqlite3.Connection, path: str, new_title: str) -> dict:
    """What a rename of top-level tree `path` leaves dangling. Nothing is rewritten: links to the old name keep their text
    (SPEC: no bulk rewriting of bodies), so the user sees the number first."""
    tree = next((n for n in vault.tree() if n["path"] == path), None)
    if tree is None:
        raise VaultError("트리를 찾을 수 없습니다.", 404)
    old_key = _key(path)
    own_title = _key(tree["title"])
    broken = []
    total = 0
    for page in search._pages(vault.tree()):
        if page["type"] == "html":
            continue
        hits = sum(
            1 for token in search._wiki_targets(search._body(vault, page["path"]))
            if token == old_key or token.startswith(old_key + "/") or token == own_title
        )
        if hits:
            total += hits
            broken.append({"path": page["path"], "title": page["title"], "count": hits})
    rules = sum(
        1 for rule in tf.get_rules(conn)
        if isinstance(rule, dict) and (str(rule.get("path", "")) == path or str(rule.get("path", "")).startswith(path + "/"))
    )
    return {
        "path": path, "title": tree["title"], "new_title": new_title.strip(), "links": total,
        "pages": sorted(broken, key=lambda p: (-p["count"], p["path"]))[:10], "rules": rules,
        "descendants": count_descendants(tree),
    }


def check_display_settings(vault: Vault, value: str) -> str:
    """Validate the `root_titles` setting: {system tree: display name}."""
    try:
        data = json.loads(value) if value else {}
    except ValueError as error:
        raise VaultError("표시 이름 형식이 올바르지 않습니다.") from error
    if not isinstance(data, dict) or any(k not in SYSTEM_TREES or not isinstance(v, str) for k, v in data.items()):
        raise VaultError("표시 이름은 시스템 트리(일지, MI 공정업무)에만 지정할 수 있어요.")
    clean: dict[str, str] = {}
    for tree, shown in data.items():
        if not shown.strip() or shown.strip() == tree:
            continue  # empty or the real name: the default
        clean[tree] = check_name(vault, shown, exclude=tree, names={t: s for t, s in {**data, **clean}.items() if t != tree},
                                 skip_display=tree)
    return json.dumps(clean, ensure_ascii=False)

