"""N:M relationships, independent lifetimes, and identity-safe restore."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app


@pytest.fixture()
def env(tmp_path):
    app = create_app(tmp_path/'test.db', tmp_path/'vault')
    with TestClient(app) as client:
        yield client, tmp_path


def page(c, title='Shared'):
    p = c.post('/api/pages', json={'title': title}).json()
    return c.get('/api/todos/page-candidates', params={'q': p['path']}).json()['items'][0]


def issue(c, title='Issue', links=None):
    r = c.post('/api/todos', json={'title': title, 'page_links': links or []})
    assert r.status_code == 201, r.text
    return r.json()


def links(c, task):
    return c.get(f"/api/todos/{task['id']}/pages").json()['items']


def test_many_pages_and_shared_page_preserve_content(env):
    c, _ = env
    a, b = page(c, 'First'), page(c, 'Second')
    c.put('/api/pages', params={'path': a['path']}, json={'content': 'Original **body** [[Second]]'})
    x = issue(c, links=[a, b, a])
    y = issue(c, links=[a])
    assert len(links(c, x)) == 2
    assert len(links(c, y)) == 1
    assert x['page_path'] is None
    p = c.get('/api/pages', params={'path': a['path']}).json()
    assert p['content'] == 'Original **body** [[Second]]'
    assert {t['id'] for t in p['linked_issues']} == {x['id'], y['id']}
    c.delete(f"/api/todos/{x['id']}/pages", params={'page_uid': a['page_uid']})
    assert len(links(c, x)) == 1 and len(links(c, y)) == 1
    assert c.get('/api/pages', params={'path': a['path']}).json()['content'] == p['content']


def test_default_detach_reconnect_and_restart(env):
    c, path = env
    x = issue(c)
    p = c.post(f"/api/todos/{x['id']}/page", json={}).json()['path']
    original = links(c, x)[0]
    assert original['is_default'] == 1
    c.delete(f"/api/todos/{x['id']}/pages", params={'page_uid': original['page_uid']})
    assert links(c, x) == []
    assert c.get(f"/api/todos/{x['id']}").json()['page_path'] == p
    with TestClient(create_app(path/'test.db', path/'vault')) as second:
        assert links(second, x) == []
    r = c.post(f"/api/todos/{x['id']}/pages", json=[{'path': p, 'page_uid': original['page_uid']}])
    assert r.status_code == 200 and r.json()['items'][0]['is_default'] == 1


def test_rename_move_and_restore_with_path_reuse(env):
    c, _ = env
    parent = page(c, 'Container')
    a = c.post('/api/pages', json={'parent': parent['path'], 'title': 'Original'}).json()
    a = next(p for p in c.get('/api/todos/page-candidates').json()['items'] if p['path'] == a['path'])
    x = issue(c, links=[a])
    moved = c.patch('/api/pages', params={'path': parent['path']}, json={'title': 'Moved'}).json()['path']
    target = moved+'/Original'
    assert links(c, x)[0]['page_path'] == target
    trash = c.delete('/api/pages', params={'path': target}).json()['trashed']
    assert not links(c, x)[0]['available']
    replacement = c.post('/api/pages', json={'parent': moved, 'title': 'Original'}).json()
    assert links(c, x)[0]['available'] is False
    stale = c.post(f"/api/todos/{x['id']}/pages", json=[{'path': target, 'page_uid': a['page_uid']}])
    assert stale.status_code == 409
    restored = c.post('/api/pages/restore', json={'trashed': trash, 'original': target}).json()
    assert restored['path'] != replacement['path']
    assert links(c, x)[0]['page_path'] == restored['path']
    assert links(c, x)[0]['available']


def test_deleted_issue_id_never_claims_restored_default(env):
    c, _ = env
    x = issue(c)
    old = c.post(f"/api/todos/{x['id']}/page", json={}).json()['path']
    c.put('/api/pages', params={'path': old}, json={'content': 'Original memo'})
    trash = c.delete('/api/pages', params={'path': old}).json()['trashed']
    c.delete(f"/api/todos/{x['id']}")
    y = issue(c, 'Reused number')
    assert y['id'] == x['id'] and y['issue_uid'] != x['issue_uid']
    restored = c.post('/api/pages/restore', json={'trashed': trash, 'original': old}).json()['path']
    got = c.get(f"/api/todos/{y['id']}").json()
    assert got['page_path'] is None and not got.get('note')
    p = c.get('/api/pages', params={'path': restored}).json()
    assert p['linked_issues'] == [] and p['meta']['task_id'] is None
    c.put('/api/pages', params={'path': restored}, json={'content': 'Edited original'})
    assert not c.get(f"/api/todos/{y['id']}").json().get('note')


def test_shared_default_survives_structure_delete_restore(env):
    c, _ = env
    owner = issue(c)
    p = c.post(f"/api/todos/{owner['id']}/page", json={}).json()['path']
    candidate = next(v for v in c.get('/api/todos/page-candidates').json()['items'] if v['path'] == p)
    other = issue(c, links=[candidate])
    result = c.post('/api/structure/delete', json={'items': [{'kind': 'issue', 'id': owner['id']}], 'children': 'move_up'})
    assert result.status_code == 200, result.text
    assert c.get('/api/pages', params={'path': p}).status_code == 200
    assert links(c, other)[0]['available']
    r = c.post(f"/api/structure/trash/{result.json()['trash_id']}/restore")
    assert r.status_code == 200, r.text
    assert len(links(c, owner)) == len(links(c, other)) == 1


def test_simultaneous_requests_are_idempotent_and_allow_sharing(env):
    c, _ = env
    p = page(c)
    a,b = issue(c),issue(c)
    def attach(i):
        task = a if i % 2 else b
        return c.post(f"/api/todos/{task['id']}/pages", json=[p]).status_code
    with ThreadPoolExecutor(max_workers=4) as pool:
        assert list(pool.map(attach, range(12))) == [200]*12
    assert len(links(c,a)) == len(links(c,b)) == 1


def test_migration_preserves_legacy_and_restarts_safely(tmp_path):
    import shutil
    legacy = tmp_path/'legacy'
    legacy.mkdir()
    for migration in db.MIGRATIONS_DIR.glob('*.sql'):
        if migration.name < '015':
            shutil.copy(migration, legacy/migration.name)
    conn = db.connect(tmp_path/'legacy.db')
    db.migrate(conn, legacy)
    from app.repositories import tasks
    from app.vault import Vault
    vault = Vault(tmp_path/'vault')
    p = vault.create('', 'Legacy')
    t = tasks.create(conn, {'title':'Legacy issue', 'page_path':p['path']})
    vault.set_meta(p['path'], task_id=t['id'])
    conn.close()
    for _ in range(2):
        with TestClient(create_app(tmp_path/'legacy.db', tmp_path/'vault')) as c:
            rows=links(c,t)
            assert len(rows)==1 and rows[0]['available'] and rows[0]['is_default']
            assert c.get(f"/api/todos/{t['id']}").json()['page_path']==p['path']


def test_invalid_selection_does_not_create_partial_issue(env):
    c,_=env
    p=page(c)
    r=c.post('/api/todos',json={'title':'Invalid','page_links':[p,{'path':p['path'],'page_uid':'wrong'}]})
    assert r.status_code==409
    assert c.get('/api/todos').json()['items']==[]
    assert c.post('/api/todos',json={'title':'Invalid root','page_links':[{'path':'/','page_uid':'bad'}]}).status_code==400


def test_old_default_restore_never_replaces_new_default(env):
    c,_=env
    task=issue(c)
    old=c.post(f"/api/todos/{task['id']}/page",json={}).json()['path']
    trash=c.delete('/api/pages',params={'path':old}).json()['trashed']
    new=c.post(f"/api/todos/{task['id']}/page",json={}).json()['path']
    c.put('/api/pages',params={'path':new},json={'content':'New default memo'})
    restored=c.post('/api/pages/restore',json={'trashed':trash,'original':old}).json()['path']
    assert c.get('/api/pages',params={'path':restored}).json()['meta']['task_id'] is None
    c.put('/api/pages',params={'path':restored},json={'content':'Old body changed'})
    assert c.get(f"/api/todos/{task['id']}").json()['note']=='New default memo'
    assert sum(link['is_default'] for link in links(c,task))==1


def test_structure_restore_does_not_repoint_reused_surviving_issue(env):
    c,_=env
    owner=issue(c,'Owner')
    parent=c.post(f"/api/todos/{owner['id']}/page",json={}).json()['path']
    issue(c,'Number anchor')
    survivor=issue(c,'Survivor')
    c.post(f"/api/todos/{survivor['id']}/page",json={'override':{'kind':'folder','path':parent}})
    result=c.post('/api/structure/delete',json={'items':[{'kind':'issue','id':owner['id']}],'children':'move_up'}).json()
    c.delete(f"/api/todos/{survivor['id']}")
    replacement=issue(c,'Replacement')
    # SQLite may reuse the highest removed number; the restored subtree must not claim it.
    assert replacement['id']==survivor['id']
    r=c.post(f"/api/structure/trash/{result['trash_id']}/restore")
    assert r.status_code==200
    assert c.get(f"/api/todos/{replacement['id']}").json()['page_path'] is None


def test_missing_legacy_page_preserves_unavailable_relation_without_adopting_path(tmp_path):
    import shutil
    legacy=tmp_path/'legacy'
    legacy.mkdir()
    for migration in db.MIGRATIONS_DIR.glob('*.sql'):
        if migration.name < '015': shutil.copy(migration,legacy/migration.name)
    conn=db.connect(tmp_path/'test.db')
    db.migrate(conn,legacy)
    from app.repositories import tasks
    t=tasks.create(conn,{'title':'Missing default','page_path':'Missing'})
    conn.close()
    for _ in range(2):
        with TestClient(create_app(tmp_path/'test.db',tmp_path/'vault')) as c:
            saved=links(c,t)
            assert len(saved)==1 and not saved[0]['available']
    with TestClient(create_app(tmp_path/'test.db',tmp_path/'vault')) as c:
        p=c.post('/api/pages',json={'title':'Missing'}).json()
        c.put('/api/pages',params={'path':p['path']},json={'content':'Different page'})
        assert not links(c,t)[0]['available']
        assert not c.get(f"/api/todos/{t['id']}").json().get('note')


@pytest.mark.parametrize('cached', [None, 'Gone/Old'])
def test_legacy_task_marker_recovers_missing_cache_once(tmp_path, cached):
    import shutil
    legacy=tmp_path/'legacy'
    legacy.mkdir()
    for migration in db.MIGRATIONS_DIR.glob('*.sql'):
        if migration.name < '015': shutil.copy(migration, legacy/migration.name)
    conn=db.connect(tmp_path/'test.db')
    db.migrate(conn,legacy)
    from app.repositories import tasks
    from app.vault import Vault
    vault=Vault(tmp_path/'vault')
    task=tasks.create(conn,{'title':'Legacy task','note':'Original body','page_path':cached})
    parent=vault.create('','Container')
    old=vault.create(parent['path'],'Original')
    vault.set_meta(old['path'],task_id=task['id'])
    vault.write(old['path'],'Original body')
    conn.close()
    for _ in range(2):
        with TestClient(create_app(tmp_path/'test.db',tmp_path/'vault')) as c:
            result=c.post(f"/api/todos/{task['id']}/page",json={}).json()
            assert result['created'] is False
            assert result['path']==old['path']
            assert len(c.get('/api/pages/tree').json()['tree'])==1
            assert len(links(c,task))==1
            assert c.get(f"/api/todos/{task['id']}").json()['note']=='Original body'
    with TestClient(create_app(tmp_path/'test.db',tmp_path/'vault')) as c:
        trash=c.delete('/api/pages',params={'path':old['path']}).json()['trashed']
        c.delete(f"/api/todos/{task['id']}")
        new=issue(c,'Replacement')
        assert new['id']==task['id']
        c.post('/api/pages/restore',json={'trashed':trash,'original':old['path']})
        assert not c.get(f"/api/todos/{new['id']}").json().get('note')
        assert links(c,new)==[]


@pytest.mark.parametrize('conflict', ['multiple', 'different_cache'])
def test_legacy_conflicts_do_not_choose_a_page(tmp_path, conflict):
    import shutil
    legacy=tmp_path/'legacy'
    legacy.mkdir()
    for migration in db.MIGRATIONS_DIR.glob('*.sql'):
        if migration.name < '015': shutil.copy(migration, legacy/migration.name)
    conn=db.connect(tmp_path/'test.db')
    db.migrate(conn,legacy)
    from app.repositories import tasks
    from app.vault import Vault
    vault=Vault(tmp_path/'vault')
    task=tasks.create(conn,{'title':'Conflicting','note':'Keep memo'})
    a,b=vault.create('','First'),vault.create('','Second')
    vault.set_meta(a['path'],task_id=task['id'])
    if conflict=='multiple': vault.set_meta(b['path'],task_id=task['id'])
    else:
        conn.execute('UPDATE tasks SET page_path=? WHERE id=?',(b['path'],task['id']))
        conn.commit()
    conn.close()
    for _ in range(2):
        with TestClient(create_app(tmp_path/'test.db',tmp_path/'vault')) as c:
            assert c.post(f"/api/todos/{task['id']}/page",json={}).status_code==409
            assert len(c.get('/api/pages/tree').json()['tree'])==2
            assert c.get(f"/api/todos/{task['id']}").json()['note']=='Keep memo'


def test_completed_backfill_never_adopts_later_numeric_markers(env):
    c,path=env
    task=issue(c)
    from app.vault import Vault
    vault=Vault(path/'vault')
    p=vault.create('','Unverified')
    vault.set_meta(p['path'],task_id=task['id'])
    vault.write(p['path'],'Unverified original')
    with TestClient(create_app(path/'test.db',path/'vault')) as second:
        assert not second.get(f"/api/todos/{task['id']}").json().get('note')
        assert links(second,task)==[]
