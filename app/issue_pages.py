"""Shared issue/page relationships. Paths are locations; random identities survive reuse."""
from __future__ import annotations

import sqlite3
from datetime import datetime
from typing import Any
from uuid import uuid4

from app.repositories import tasks
from app.vault import Vault, VaultError


def identity(vault: Vault, path: str) -> dict[str, Any]:
    if not path.strip('/\\ '):
        raise VaultError('연결할 페이지 경로가 필요해요.')
    page = vault.read(path)
    if not page['meta'].get('page_uid'):
        vault.set_meta(path, page_uid=uuid4().hex)
        page = vault.read(path)
    return page


def default_task_id(meta: dict[str, Any], task: sqlite3.Row | dict[str, Any] | None) -> int | None:
    """Return the current owner only when the page and issue identify one another."""
    if (task is not None and task["id"] == meta.get("task_id")
            and meta.get("task_uid") and meta["task_uid"] == task["issue_uid"]
            and meta.get("page_uid") and meta["page_uid"] == task["default_page_uid"]):
        return task["id"]
    return None


def default_link(conn: sqlite3.Connection, vault: Vault, task_id: int, path: str) -> None:
    task = tasks.get(conn, task_id)
    page = identity(vault, path)
    uid = page['meta']['page_uid']
    if page['meta'].get('task_id') in (None, task_id):
        vault.set_meta(path, task_uid=task['issue_uid'])
    conn.execute('UPDATE tasks SET default_page_uid=? WHERE id=?', (uid, task_id))
    conn.execute('UPDATE issue_page_links SET is_default=0 WHERE issue_id=?', (task_id,))
    conn.execute('INSERT OR IGNORE INTO issue_page_links '
                 '(issue_id,page_uid,page_path,position,created_at,is_default) VALUES (?,?,?,?,?,1)',
                 (task_id, uid, path, 0, datetime.now().astimezone().isoformat()))
    conn.execute('UPDATE issue_page_links SET is_default=1,page_path=? WHERE issue_id=? AND page_uid=?',
                 (path, task_id, uid))
    conn.execute("UPDATE issue_page_legacy_backfill SET state='done' WHERE issue_id=? AND issue_uid=?",
                 (task_id, task['issue_uid']))


def legacy_conflict(conn: sqlite3.Connection, task_id: int) -> bool:
    return bool(conn.execute("SELECT 1 FROM issue_page_legacy_backfill b JOIN tasks t ON t.id=b.issue_id "
                             "AND t.issue_uid=b.issue_uid WHERE b.issue_id=? AND b.state='conflict'", (task_id,)).fetchone())


def legacy_marker_id(meta: dict[str, Any]) -> int | None:
    tid = meta.get("task_id")
    return tid if type(tid) is int and not meta.get("task_uid") else None


def _backfill_legacy(conn: sqlite3.Connection, vault: Vault) -> None:
    pending = list(conn.execute("SELECT * FROM issue_page_legacy_backfill WHERE state='pending'"))
    if not pending:
        return
    by_task: dict[int, list[str]] = {}
    stack = list(vault.tree())
    while stack:
        node = stack.pop()
        stack.extend(node['children'])
        meta = vault.read(node['path'])['meta']
        tid = legacy_marker_id(meta)
        if tid is not None:
            by_task.setdefault(tid, []).append(node['path'])
    for row in pending:
        task = tasks.get(conn, row['issue_id'])
        if task['issue_uid'] != row['issue_uid']:
            continue
        paths = by_task.get(task['id'], [])
        cached = task.get('page_path')
        if cached and vault.exists(cached):
            meta = vault.read(cached)['meta']
            if (meta.get('task_uid') == task['issue_uid']
                    and meta.get('page_uid') == task.get('default_page_uid')):
                conn.execute("UPDATE issue_page_legacy_backfill SET state='done' WHERE issue_id=?", (task['id'],))
                continue
        conflict = len(paths) > 1 or (bool(paths) and bool(cached) and vault.exists(cached) and cached != paths[0])
        if len(paths) == 1 and not conflict:
            # The sole live legacy marker is authoritative only during this frozen upgrade pass.
            conn.execute('DELETE FROM issue_page_links WHERE issue_id=? AND is_default=1 AND page_path IS ?',
                         (task['id'], cached))
            conn.execute('UPDATE tasks SET page_path=? WHERE id=?', (paths[0], task['id']))
            default_link(conn, vault, task['id'], paths[0])
        conn.execute('UPDATE issue_page_legacy_backfill SET state=? WHERE issue_id=? AND issue_uid=?',
                     ('conflict' if conflict else 'done', task['id'], task['issue_uid']))


def initialize(conn: sqlite3.Connection, vault: Vault) -> None:
    """Resolve migration placeholders once; an explicitly detached link stays detached."""
    with vault.content_lock(), conn:
        _backfill_legacy(conn, vault)
        for row in list(conn.execute("SELECT * FROM issue_page_links WHERE page_uid=''")):
            path = row['page_path']
            if vault.exists(path) and not legacy_conflict(conn, row['issue_id']):
                default_link(conn, vault, row['issue_id'], path)
                conn.execute("DELETE FROM issue_page_links WHERE issue_id=? AND page_uid=''", (row['issue_id'],))
            else:
                # No identity evidence remains: preserve the unavailable relation but never adopt a reused path.
                unknown_uid = uuid4().hex
                conn.execute("UPDATE issue_page_links SET page_uid=? WHERE issue_id=? AND page_uid=''",
                             (unknown_uid, row['issue_id']))
                conn.execute('UPDATE tasks SET default_page_uid=? WHERE id=?', (unknown_uid, row['issue_id']))


def candidates(vault: Vault, query: str = '') -> list[dict[str, Any]]:
    found = []
    stack = list(vault.tree())
    while stack:
        node = stack.pop(0)
        stack.extend(node['children'])
        if query.casefold() not in (node['title'] + ' ' + node['path']).casefold():
            continue
        page = identity(vault, node['path'])
        found.append({'path': page['path'], 'title': page['meta']['title'],
                      'page_uid': page['meta']['page_uid']})
    return found


def validate(vault: Vault, selections: list[dict[str, str]]) -> list[dict[str, Any]]:
    pages = []
    seen = set()
    for selected in selections:
        page = identity(vault, selected['path'])
        uid = page['meta']['page_uid']
        if selected.get('page_uid') != uid:
            raise VaultError('선택한 페이지가 바뀌었어요. 다시 검색해 주세요.', 409)
        if uid not in seen:
            pages.append(page)
            seen.add(uid)
    return pages


def add(conn: sqlite3.Connection, task_id: int, pages: list[dict[str, Any]]) -> None:
    task = tasks.get(conn, task_id)
    position = conn.execute('SELECT coalesce(max(position),-1)+1 FROM issue_page_links WHERE issue_id=?',
                            (task_id,)).fetchone()[0]
    for page in pages:
        uid = page['meta']['page_uid']
        conn.execute('INSERT OR IGNORE INTO issue_page_links '
                     '(issue_id,page_uid,page_path,position,created_at,is_default) VALUES (?,?,?,?,?,?)',
                     (task_id, uid, page['path'], position, datetime.now().astimezone().isoformat(),
                      int(uid == task.get('default_page_uid'))))
        position += 1


def list_links(conn: sqlite3.Connection, vault: Vault, task_id: int) -> list[dict[str, Any]]:
    tasks.get(conn, task_id)
    result = []
    for row in conn.execute('SELECT * FROM issue_page_links WHERE issue_id=? ORDER BY position,created_at,page_uid', (task_id,)):
        link = dict(row)
        available = vault.exists(link['page_path'])
        page = vault.read(link['page_path']) if available else None
        available = bool(page and page['meta'].get('page_uid') == link['page_uid'])
        result.append({**link, 'available': available,
                       'title': page['meta']['title'] if available else link['page_path'].rsplit('/', 1)[-1]})
    return result


def linked_issues(conn: sqlite3.Connection, uid: str, *, include_uid: bool = False) -> list[dict[str, Any]]:
    rows = conn.execute('SELECT t.id,t.title,t.issue_uid FROM tasks t JOIN issue_page_links l '
                        'ON t.id=l.issue_id WHERE l.page_uid=? ORDER BY l.position,t.id', (uid,))
    return [dict(row) if include_uid else {"id": row["id"], "title": row["title"]} for row in rows]


def repoint(conn: sqlite3.Connection, old: str, new: str) -> None:
    conn.execute('UPDATE issue_page_links SET page_path=? || substr(page_path,?) '
                 'WHERE page_path=? OR substr(page_path,1,?)=?',
                 (new, len(old)+1, old, len(old)+1, old+'/'))


def restored(conn: sqlite3.Connection, vault: Vault, path: str) -> None:
    """Restore only links naming the returning page identity, never a reused numeric ID."""
    nodes = [path]
    while nodes:
        current = nodes.pop()
        page = vault.read(current)
        nodes.extend(n['path'] for n in vault.tree(vault._dir(current)))
        uid = page['meta'].get('page_uid')
        if not uid:
            continue
        conn.execute('UPDATE issue_page_links SET page_path=? WHERE page_uid=?', (current, uid))
        conn.execute('UPDATE tasks SET page_path=? WHERE default_page_uid=? AND '
                     '(page_path IS NULL OR page_path=?)', (current, uid, current))


def shared_below(conn: sqlite3.Connection, path: str, removed: list[int]) -> bool:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='issue_page_links'").fetchone():
        return False  # older migration fixtures still create and restore their own trash records
    rows = conn.execute('SELECT issue_id FROM issue_page_links WHERE page_path=? OR substr(page_path,1,?)=?',
                        (path, len(path)+1, path+'/'))
    return any(row['issue_id'] not in removed for row in rows)


def snapshot(conn: sqlite3.Connection, task_id: int) -> list[dict[str, Any]]:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='issue_page_links'").fetchone():
        return []
    return [dict(r) for r in conn.execute('SELECT * FROM issue_page_links WHERE issue_id=?', (task_id,))]
