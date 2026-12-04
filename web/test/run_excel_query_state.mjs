import test from 'node:test';
import assert from 'node:assert/strict';
import { excelQueryStore, isExcelQueryMetadata } from '../js/excel-query-state.js';
import { queryView } from '../js/excel-table-query.js';
import { segment } from '../js/mdblocks.js';
import { serializeExcelConditional } from '../js/excel-conditional-block.js';
import { serializeExcelTable } from '../js/excel-table-block.js';

const makeStorage = () => { const items = new Map(); return { items, getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }; };
const view = { header: false, filters: [{ columnId: 'c', condition: 'contains', text: 'A', whole: false, caseSensitive: false }] };
const table = { version: 1, id: 't', columns: ['c'], rows: [{ id: 'r', cells: [{ displayText: 'A', value: null }] }] };

test('view storage belongs to the document and stable table identity; callers cannot mutate it', () => {
  const storage = makeStorage(), store = excelQueryStore('scope-one', null, storage);
  store.set('t', view);
  assert.deepEqual(store.get('t'), view);
  const read = store.get('t'); read.filters[0].text = 'changed';
  assert.deepEqual(store.get('t'), view);
  assert.deepEqual(store.get('copy'), { header: true, filters: [] });
  assert.deepEqual(excelQueryStore('scope-two', null, storage).get('t'), { header: true, filters: [] });
  assert.equal(storage.items.size, 1);
});

test('saved views reopen while damaged and future preferences never widen editable targets', () => {
  const storage = makeStorage(); let messages = 0;
  storage.items.set('mi.excel.query.v1:reopen:t', JSON.stringify({ version: 1, ...view }));
  assert.deepEqual(excelQueryStore('reopen', null, storage).get('t'), view);
  for (const [scope, raw] of [['damaged', '{'], ['future', '{"version":99}']]) {
    const name = 'mi.excel.query.v1:' + scope + ':t'; storage.items.set(name, raw);
    const store = excelQueryStore(scope, () => messages++, storage);
    const rejected = store.get('t');
    assert.deepEqual(queryView({ tableId: 't', markdown: serializeExcelTable(table) }, rejected).visibleRowIds, []);
    assert.equal(storage.items.get(name), raw);
    store.set('t', { header: true, filters: [] });
    assert.deepEqual(store.get('t').filters, []);
  }
  assert.equal(messages, 2);
});

test('storage failure preserves the in-memory view and reports limited persistence', () => {
  let warning = '';
  const store = excelQueryStore('write-denied', message => warning = message,
    { getItem: () => null, setItem: () => { throw Error('denied'); } });
  store.set('t', view);
  assert.deepEqual(store.get('t'), view);
  assert.ok(warning);
  assert.throws(() => store.set('t', { header: true, filters: [{ columnId: 'c', condition: 'execute', text: 'A' }] }));
});

test('only one supported conditional metadata definition is hidden from source search', () => {
  const definition = { version: 1, tableId: 't', rules: [] };
  const source = serializeExcelConditional(definition), entry = segment(source).blocks[0];
  assert.equal(isExcelQueryMetadata(source, entry), true);
  assert.equal(isExcelQueryMetadata(source + '\n\n' + source, entry), false);
  for (const raw of ['```mi-excel-conditional\n{"version":99,"tableId":"t","rules":[]}\n```',
    '```mi-excel-conditional\n{broken}\n```', '<!-- mi-excel-conditional t -->']) {
    assert.equal(isExcelQueryMetadata(raw, segment(raw).blocks[0]), false);
  }
});
