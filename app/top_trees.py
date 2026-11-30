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


def _resolver(pages: list[tuple[str, str]]):
    """Same lookup the editor and the backlinks use: a full path wins, else a title that is unique."""
    by_path = {_key(path): path for path, _ in pages}
    by_title: dict[str, list[str]] = {}
    for path, title in pages:
        by_title.setdefault(_key(title), []).append(path)

    def resolve(token: str) -> str | None:
        if token in by_path:
            return by_path[token]
        hits = by_title.get(token, [])
        return hits[0] if len(hits) == 1 else None

    return resolve


def rename_impact(vault: Vault, conn: sqlite3.Connection, path: str, new_title: str) -> dict:
    """What a rename of top-level tree `path` leaves dangling. Only links that resolve today and would not resolve to the same
    page after the rename are counted, each occurrence once (code, escaped `\\[[`, comments and HTML sources are skipped by
    the same scanner the backlinks use). Nothing is rewritten: links to the old name keep their text (SPEC: no bulk
    rewriting of bodies), so the user sees the number first."""
    tree = next((n for n in vault.tree() if n["path"] == path), None)
    if tree is None:
        raise VaultError("트리를 찾을 수 없습니다.", 404)
    new_name = new_title.strip()
    pages = list(search._pages(vault.tree()))

    def moved(p: str) -> str:
        return new_name + p[len(path):] if p == path or p.startswith(path + "/") else p

    before = _resolver([(p["path"], p["title"]) for p in pages])
    after = _resolver([(moved(p["path"]), new_name if p["path"] == path else p["title"]) for p in pages])
    in_tree = lambda p: p == path or p.startswith(path + "/")  # noqa: E731
    broken = []
    total = 0
    for page in pages:
        if page["type"] == "html":
            continue
        hits = 0
        for token in search._wiki_targets(search._body(vault, page["path"])):
            target = before(token)
            if target and in_tree(target) and after(token) != moved(target):
                hits += 1
        if hits:
            total += hits
            broken.append({"path": page["path"], "title": page["title"], "count": hits})
    rules = sum(
        1 for rule in tf.get_rules(conn)
        if isinstance(rule, dict) and (str(rule.get("path", "")) == path or str(rule.get("path", "")).startswith(path + "/"))
    )
    return {
        "path": path, "title": tree["title"], "new_title": new_name, "links": total,
        "pages": sorted(broken, key=lambda p: (-p["count"], p["path"]))[:10], "pages_count": len(broken), "rules": rules,
        "descendants": count_descendants(tree),
    }


# ---- database references to page paths -----------------------------------------------------------------------
# Tables that hold a vault page path: tasks.page_path (issue pages) and evaluations.page_path (evaluation boards). The
# other path columns (plans.source_path, doi file/thumb paths, recipes remote/rel/cache paths) point at files, not pages.
PAGE_PATH_TABLES = ("tasks", "evaluations")


def stash_refs(conn: sqlite3.Connection, trashed: str, path: str) -> None:
    """Remember which rows pointed into the subtree `path` before it goes to the trash, so a restore can reconnect them."""
    refs = []
    for table in PAGE_PATH_TABLES:
        for row in conn.execute(
            f"SELECT id, page_path FROM {table} WHERE page_path = ? OR substr(page_path, 1, ?) = ?", (path, len(path) + 1, path + "/")
        ):
            refs.append({"table": table, "id": row["id"], "path": row["page_path"]})
    if not refs:
        return
    stash = _stash(conn)
    stash[trashed] = {"original": path, "refs": refs}
    _save_stash(conn, stash)


def restore_refs(conn: sqlite3.Connection, trashed: str, original: str, restored: str) -> int:
    """Point the remembered rows at the restored subtree (it may have got a ' (2)' name). Rows that already point somewhere else
    stay as they are. Returns how many rows were reconnected."""
    stash = _stash(conn)
    entry = stash.pop(trashed, None)
    if not entry:
        return 0
    n = 0
    for ref in entry["refs"]:
        if ref["table"] not in PAGE_PATH_TABLES:
            continue
        target = restored + ref["path"][len(original):]
        taken = conn.execute(f"SELECT 1 FROM {ref['table']} WHERE page_path = ? AND id != ?", (target, ref["id"])).fetchone()
        if taken:
            continue
        n += conn.execute(f"UPDATE {ref['table']} SET page_path = ? WHERE id = ? AND page_path IS NULL", (target, ref["id"])).rowcount
    _save_stash(conn, stash)
    return n


def _stash(conn: sqlite3.Connection) -> dict:
    row = conn.execute("SELECT value FROM settings WHERE key = 'trash_refs'").fetchone()
    try:
        data = json.loads(row["value"]) if row and row["value"] else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _save_stash(conn: sqlite3.Connection, stash: dict) -> None:
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('trash_refs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (json.dumps(stash, ensure_ascii=False),),
    )


def repoint_folds(conn: sqlite3.Connection, old: str, new: str) -> None:
    """Fold state is kept per page path in `settings.memo_folds` (scope `p:<path>`): follow a rename or move."""
    row = conn.execute("SELECT value FROM settings WHERE key = 'memo_folds'").fetchone()
    try:
        folds = json.loads(row["value"]) if row and row["value"] else {}
    except ValueError:
        return
    if not isinstance(folds, dict):
        return
    out = {}
    for scope, value in folds.items():
        page = scope[2:] if scope.startswith("p:") else None
        if page is not None and (page == old or page.startswith(old + "/")):
            scope = "p:" + new + page[len(old):]
        out[scope] = value
    if out != folds:
        conn.execute("UPDATE settings SET value = ? WHERE key = 'memo_folds'", (json.dumps(out, ensure_ascii=False),))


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

