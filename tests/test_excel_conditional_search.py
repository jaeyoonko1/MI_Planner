import copy
import json

import pytest
from fastapi.testclient import TestClient

from app.excel_conditional_search import project
from app.main import create_app


DEFINITION = {'version': 1, 'tableId': 'table', 'rules': [{'id': 'rule', 'rowIds': ['row'], 'columnIds': ['col'],
    'condition': {'kind': 'number', 'operator': 'gt', 'operands': [1]},
    'style': {'background-color': '#ffeebb'}, 'enabled': True, 'stopIfTrue': False}]}


def fence(value):
    return '```mi-excel-conditional\n' + json.dumps(value) + '\n```'


def test_valid_metadata_only_and_ambiguous_definitions():
    block = fence(DEFINITION)
    assert 'stopIfTrue' not in project('본문\n\n' + block + '\n\n72')
    assert 'stopIfTrue' not in project(fence({**DEFINITION, 'version': 1.0}))
    assert '본문' in project('본문\n' + block)
    assert 'stopIfTrue' in project('사용자 stopIfTrue\n' + block)
    assert project(block + '\n' + block) == block + '\n' + block
    example = '````text\n' + block + '\n````'
    assert project(example) == example
    assert project('<!-- ' + block + ' -->') == '<!-- ' + block + ' -->'


@pytest.mark.parametrize('alter', ['version', 'style', 'condition', 'operator', 'number', 'enabled', 'unknown'])
def test_unsupported_or_corrupt_payload_remains_searchable(alter):
    payload = copy.deepcopy(DEFINITION)
    rule = payload['rules'][0]
    if alter == 'version': payload['version'] = 2
    if alter == 'style': rule['style'] = {'color': 'url(unsafe)'}
    if alter == 'condition': rule['condition']['kind'] = []
    if alter == 'operator': rule['condition']['operator'] = []
    if alter == 'number': rule['condition']['operands'] = [10 ** 400]
    if alter == 'enabled': rule['enabled'] = 1
    if alter == 'unknown': rule['extra'] = True
    source = fence(payload)
    assert project(source) == source
    invalid = '```mi-excel-conditional\n{broken stopIfTrue\n```'
    assert project(invalid) == invalid


def test_search_api_preserves_table_values_body_and_source(tmp_path):
    table = {'version': 1, 'id': 'table', 'columns': ['col'], 'rows': [
        {'id': 'row', 'cells': [{'displayText': '72', 'value': {'type': 'number', 'raw': '72'}}]}]}
    content = '사용자 본문\n\n```mi-excel-table\n' + json.dumps(table) + '\n```\n\n' + fence(DEFINITION)
    with TestClient(create_app(tmp_path/'test.db', tmp_path/'vault')) as client:
        path = client.post('/api/pages', json={'title': '합성 검색'}).json()['path']
        assert client.put('/api/pages', params={'path': path}, json={'content': content}).status_code == 200
        assert '합성 검색' in client.get('/api/search', params={'q': '72'}).text
        assert '합성 검색' not in client.get('/api/search', params={'q': 'stopIfTrue'}).text
        assert '합성 검색' in client.get('/api/search', params={'q': '사용자 본문'}).text
        assert client.get('/api/pages', params={'path': path}).json()['content'] == content
