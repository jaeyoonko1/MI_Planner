"""List summaries obey board definitions and remain batched, read-only queries."""
from datetime import datetime, timedelta
from pathlib import Path
import hashlib
import json
import subprocess

import pytest
from fastapi.testclient import TestClient

from app import db, eval_wait
from app.main import create_app
from app.repositories import evaluations as repo

NOW = datetime(2026, 12, 4, 12, tzinfo=eval_wait.SEOUL)


@pytest.fixture()
def env(tmp_path):
    with TestClient(create_app(tmp_path/'test.db',tmp_path/'vault')) as client:
        yield client,tmp_path


def create(client, n=8, title='Synthetic evaluation'):
    r=client.post('/api/evaluations',json={'name':title,'template_id':1,
        'equipment':[{'name':'Synthetic device'}],'lots':[{'lot_no':'Synthetic group','wafers':[str(i) for i in range(n)]}]})
    assert r.status_code==201,r.text
    return r.json()['evaluation']


def stage(conn,cell,key,at,entered=None):
    conn.execute('UPDATE eval_cells SET stage_key=? WHERE id=?',(key,cell))
    conn.execute('INSERT INTO eval_stage_log(cell_id,from_stage,to_stage,at) VALUES(?,?,?,?)',
                 (cell,None,entered or key,at))


def test_list_board_and_frontend_use_same_progress(env):
    client,path=env
    evaluation=create(client)
    with db.connect(path/'test.db') as conn:
        current=repo.get_evaluation(conn,evaluation['id'])
        stages=current['stages']; first,last=stages[0]['key'],stages[-1]['key']
        stages[0]['warn_hours']=2
        conn.execute('UPDATE evaluations SET stages=? WHERE id=?',(json.dumps(stages),evaluation['id']))
        cells=[r['id'] for r in conn.execute('SELECT id FROM eval_cells ORDER BY id')]
        stage(conn,cells[0],last,NOW.isoformat())
        stage(conn,cells[1],last,NOW.isoformat())
        stage(conn,cells[2],first,(NOW-timedelta(hours=3)).isoformat())
        stage(conn,cells[3],first,(NOW-timedelta(hours=2)).isoformat())
        stage(conn,cells[4],first,(NOW-timedelta(hours=10)).isoformat(),entered=last)
        stage(conn,cells[5],'unknown',(NOW-timedelta(hours=10)).isoformat())
        conn.execute('UPDATE eval_cells SET excluded=1 WHERE id=?',(cells[6],))
        conn.commit()
        changes=conn.total_changes
        snapshot='\n'.join(conn.iterdump())
        item=repo.list_evaluations(conn,NOW)[0]
        board=repo.get_board(conn,evaluation['id'],NOW)
        progress=item['progress']
        assert progress==board['progress']
        assert progress['active']==7 and progress['done']==2 and progress['percent']==29
        assert progress['warned']==1
        assert progress['counts']['__none__']==2
        assert sum(progress['counts'].values())==7
        assert conn.total_changes==changes and '\n'.join(conn.iterdump())==snapshot
    # Execute the actual existing board model: no duplicated Python expectation of frontend math.
    script="import {buildBoard,stageCounts} from './web/js/eval-board-model.js';let text='';for await(const b of process.stdin)text+=b;const p=stageCounts(buildBoard(JSON.parse(text)));console.log(JSON.stringify({...p,counts:Object.fromEntries(p.counts)}));"
    result=subprocess.run(['node','--input-type=module','-e',script],input=json.dumps(board),text=True,capture_output=True,check=True,
                          cwd=Path(__file__).resolve().parents[1])
    frontend=json.loads(result.stdout)
    assert all(frontend[k]==progress[k] for k in ['active','done','percent','counts'])


@pytest.mark.parametrize('offset,warning', [(0,0),(2,0),(2.001,1),(4,1),(4.001,2)])
def test_time_boundary_uses_existing_wait_rules(env,offset,warning):
    client,path=env
    evaluation=create(client,1)
    with db.connect(path/'test.db') as conn:
        stages=evaluation['stages'];stages[0]['warn_hours']=2
        conn.execute('UPDATE evaluations SET stages=? WHERE id=?',(json.dumps(stages),evaluation['id']))
        cell=conn.execute('SELECT id FROM eval_cells').fetchone()['id']
        # A naive stored timestamp is interpreted as Seoul by the shared rule.
        stage(conn,cell,stages[0]['key'],(NOW-timedelta(hours=offset)).replace(tzinfo=None).isoformat())
        conn.commit()
        board=repo.get_board(conn,evaluation['id'],NOW)
        assert board['cells'][0]['warn']==warning
        assert repo.list_evaluations(conn,NOW)[0]['progress']['warned']==int(warning>0)


def test_zero_cells_unlimited_finished_and_missing_history(env):
    client,path=env
    evaluation=create(client,4)
    with db.connect(path/'test.db') as conn:
        stages=evaluation['stages'];first,last=stages[0]['key'],stages[-1]['key']
        stages[0]['warn_hours']=None
        conn.execute('UPDATE evaluations SET stages=? WHERE id=?',(json.dumps(stages),evaluation['id']))
        cells=[r['id'] for r in conn.execute('SELECT id FROM eval_cells')]
        stage(conn,cells[0],first,(NOW-timedelta(days=50)).isoformat())
        stage(conn,cells[1],last,(NOW-timedelta(days=50)).isoformat())
        conn.execute('UPDATE eval_cells SET stage_key=? WHERE id=?',(first,cells[2]))
        conn.commit()
        p=repo.list_evaluations(conn,NOW)[0]['progress']
        assert p['done']==1 and p['percent']==25 and p['warned']==0
        conn.execute('DELETE FROM eval_cells WHERE evaluation_id=?',(evaluation['id'],));conn.commit()
        p=repo.list_evaluations(conn,NOW)[0]['progress']
        assert p['active']==p['done']==p['percent']==p['warned']==0


def test_list_query_count_is_constant_and_api_does_not_write(env):
    client,path=env
    counts=[]
    for size in [1,10,30]:
        existing=len(client.get('/api/evaluations').json()['items'])
        for i in range(existing,size):create(client,1,title=f'Synthetic evaluation {i}')
        with db.connect(path/'test.db') as conn:
            statements=[];conn.set_trace_callback(statements.append)
            items=repo.list_evaluations(conn,NOW)
            counts.append(len([s for s in statements if s.lstrip().upper().startswith(('SELECT','WITH'))]))
            assert len(items)==size
        before={p.relative_to(path/'vault').as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                for p in (path/'vault').rglob('*') if p.is_file()}
        with db.connect(path/'test.db') as conn: snapshot='\n'.join(conn.iterdump())
        assert client.get('/api/evaluations').status_code==200
        with db.connect(path/'test.db') as conn: assert '\n'.join(conn.iterdump())==snapshot
        after={p.relative_to(path/'vault').as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
               for p in (path/'vault').rglob('*') if p.is_file()}
        assert before==after
    assert counts==[2,2,2]


def test_concurrent_creation_keeps_both_batch_reads_in_one_snapshot(env):
    client,path=env
    original=create(client,1)
    with db.connect(path/'test.db') as setup:setup.execute('PRAGMA journal_mode=WAL')
    with db.connect(path/'test.db') as conn:
        inserted=[]
        def between_queries(sql):
            if 'WITH latest AS' in sql and not inserted:
                inserted.append(create(client,1,'Concurrent synthetic evaluation'))
        conn.set_trace_callback(between_queries)
        items=repo.list_evaluations(conn,NOW)
        assert [item['id'] for item in items]==[original['id']]
        assert items[0]['progress']['active']==1
        assert not conn.in_transaction
        conn.set_trace_callback(None)
    assert len(client.get('/api/evaluations').json()['items'])==2


def test_list_does_not_commit_or_rollback_callers_transaction(env):
    client,path=env
    evaluation=create(client,1)
    with db.connect(path/'test.db') as conn:
        conn.execute('UPDATE evaluations SET status=? WHERE id=?',('hold',evaluation['id']))
        assert repo.list_evaluations(conn,NOW)[0]['status']=='hold'
        assert conn.in_transaction
        conn.rollback()
        assert repo.get_evaluation(conn,evaluation['id'])['status']=='active'
