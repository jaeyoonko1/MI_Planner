import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeExcelTable, readExcelTable, editExcelCell } from '../js/excel-table-block.js';
import { previewExcelOperation } from '../js/excel-table-operations.js';
import { prepareExcelOperation } from '../js/excel-operation-document.js';
import { bindExcelFormula, calculateExcelTable, excelCellMoveReferences } from '../js/excel-formula.js';
import { serializeExcelConditional, readExcelConditional } from '../js/excel-conditional-block.js';
import { insertExcelChart, readExcelChart } from '../js/excel-chart-block.js';
import { readExcelVisibility, writeExcelVisibility } from '../js/excel-table-visibility.js';
import { readExcelNumberContext, replaceExcelNumberContext } from '../js/excel-number-context.js';
import { copyExcelBundle } from '../js/excel-bundle-copy.js';
import { queryView } from '../js/excel-table-query.js';
import { isExcelQueryMetadata } from '../js/excel-query-state.js';
import { segment } from '../js/mdblocks.js';

function fixture() {
  let table = { version: 1, id: 'grid', columns: ['a', 'b', 'c'], rows: ['r0', 'r1', 'r2'].map((id, r) => ({ id,
    cells: [1, 2, 3].map(n => ({ displayText: String(n + r * 3), value: { type: 'number', raw: String(n + r * 3) } })) })) };
  table = editExcelCell(table, 'r2', 'c', { displayText: '', value: null, formulaSource: '=A1+$B$1' });
  return table;
}
function state(table, range = { r0: 0, r1: 0, c0: 0, c1: 0 }, markdown = serializeExcelTable(table)) {
  const rowIds = table.rows.slice(range.r0, range.r1 + 1).map(r => r.id), columnIds = table.columns.slice(range.c0, range.c1 + 1);
  const cells = rowIds.flatMap(rowId => columnIds.map(columnId => ({ rowId, columnId })));
  return { table, tableId: table.id, markdown, range, targets: { rowIds, columnIds, cells },
    visibleRowIds: table.rows.map(r => r.id), visibleColumnIds: table.columns, editing: false };
}
const prepare = (s, command) => prepareExcelOperation(s, previewExcelOperation(s, command));

test('simultaneous cell moves rebind absolute and relative formula targets once', () => {
  const s = state(fixture()); const result = prepare(s, { kind: 'insert', direction: 'right', ids: ['d'] });
  assert.equal(result.error, undefined);
  const after = readExcelTable(result.markdown, 'grid'), formula = after.rows[2].cells[2].formula;
  assert.equal(formula.source, '=B1+$C$1');
  assert.deepEqual(calculateExcelTable(after).getCell(2, 2), { type: 'number', value: 3 });
  assert.equal(s.table.rows[0].cells[0].value.raw, '1');
});
test('deleted references become typed errors and the last formula can return v1', () => {
  const s = state(fixture()); const result = prepare(s, { kind: 'delete', direction: 'left' });
  const after = readExcelTable(result.markdown, 'grid');
  assert.equal(after.rows[2].cells[2].formula.source, '=#REF!+$A$1');
  assert.deepEqual(calculateExcelTable(after).getCell(2, 2), { type: 'error', code: '#REF!' });
  const last = state(fixture(), { r0: 2, r1: 2, c0: 2, c1: 2 });
  assert.equal(readExcelTable(prepare(last, { kind: 'delete', direction: 'left' }).markdown, 'grid').version, 1);
});
test('copy fill delegates mixed reference movement and numeric series keeps supported display', () => {
  const table = fixture(); table.rows[0].cells[2] = { displayText: '', value: null, formula: bindExcelFormula(table, '=A1+$B$1') }; table.version = 2;
  const s = state(table, { r0: 0, r1: 2, c0: 2, c1: 2 });
  const after = readExcelTable(prepare(s, { kind: 'fill', direction: 'down' }).markdown, 'grid');
  assert.equal(after.rows[2].cells[2].formula.source, '=A3+$B$1');
  table.rows[0].cells[0].numberFormat = '0.00';
  const series = readExcelTable(prepare(state(table, { r0: 0, r1: 2, c0: 0, c1: 0 }), { kind: 'series', direction: 'down', step: 0.5 }).markdown, 'grid');
  assert.equal(series.rows[2].cells[0].value.raw, '2'); assert.equal(series.rows[2].cells[0].displayText, '2.00');
});
test('ranges preserve complete moved point sets and refuse a split before commit', () => {
  const before = fixture(), after = structuredClone(before);
  const from = { rowId: 'r0', columnId: 'a' }, to = { rowId: 'r2', columnId: 'b' };
  const mapping = excelCellMoveReferences(before, after, [{ from, to }]);
  assert.throws(() => mapping.formula(bindExcelFormula(before, '=SUM(A1:A2)')), /#SPLIT!/);
  assert.equal(mapping.formula(bindExcelFormula(before, '=$A$1')).source, '=$B$3');
});
test('chart points and conditional Cartesian targets rebind atomically', () => {
  const table = fixture();
  const rule = { id: 'rule', rowIds: ['r0'], columnIds: ['a'], enabled: true, stopIfTrue: false,
    condition: { kind: 'formula', formula: '=A1>0' }, style: { 'background-color': '#ffeeaa' } };
  let markdown = serializeExcelTable(table) + '\n\n' + serializeExcelConditional({ version: 1, tableId: 'grid', rules: [rule] });
  markdown = insertExcelChart(markdown, { version: 1, id: 'chart', kind: 'bar', source: { tableId: 'grid', rowIds: ['r0'], xColumnId: 'a', yColumnIds: ['b'], xAxis: 'category' } });
  const s = state(table, undefined, markdown), result = prepare(s, { kind: 'insert', direction: 'right', ids: ['d'] });
  assert.equal(result.error, undefined);
  assert.deepEqual(readExcelChart(result.markdown, 'chart').definition.source.yColumnIds, ['c']);
  const moved = readExcelConditional(result.markdown, 'grid').definition.rules[0];
  assert.deepEqual(moved.columnIds, ['b']); assert.equal(moved.condition.formula, '=B1>0');
  const rejected = prepare(s, { kind: 'delete', direction: 'left' });
  assert.match(rejected.error, /차트/); assert.equal(s.markdown, markdown);
});
test('unsupported charts in either fence reject cell shifts atomically', () => {
  const table = fixture();
  const payload = { version: 3, id: 'chart', kind: 'bar', source: { tableId: 'grid', rowIds: ['r0'],
    xColumnId: 'a', yColumnIds: ['b'], xAxis: 'category' } };
  for (const fence of ['```', '~~~']) {
    const markdown = [serializeExcelTable(table), '', fence + 'mi-excel-chart', JSON.stringify(payload), fence].join('\n');
    const s = state(table, undefined, markdown);
    const result = prepare(s, { kind: 'insert', direction: 'right', ids: ['d'] });
    assert.ok(result.error);
    assert.equal(result.markdown, undefined);
    assert.equal(s.markdown, markdown);
  }
});
test('visibility survives unrelated source operations and invalid metadata never disappears', () => {
  const table = fixture(), hidden = writeExcelVisibility(serializeExcelTable(table), table, ['r1'], ['b']).markdown;
  const s = state(table, { r0: 0, r1: 0, c0: 0, c1: 0 }, hidden);
  const result = prepareExcelOperation(s, { table, referenceMap: [] });
  assert.deepEqual(readExcelVisibility(result.markdown, table), { hiddenRowIds: ['r1'], hiddenColumnIds: ['b'] });
  const bad = state(table, undefined, hidden.replace('[1,', '[9,'));
  assert.equal(prepareExcelOperation(bad, { table }).error, 'visibility');
});
test('clone remaps visibility IDs and query projection excludes only supported unique metadata', () => {
  const table = fixture(), dated = replaceExcelNumberContext(serializeExcelTable(table), table.id, 1904);
  const markdown = writeExcelVisibility(dated, table, ['r1'], ['b']).markdown;
  let n = 0; const copy = copyExcelBundle(markdown, table.id, () => 'copy-' + n++);
  assert.ok(copy);
  assert.equal(readExcelNumberContext(copy.markdown, copy.table.id).dateSystem, 1904);
  assert.deepEqual(readExcelVisibility(copy.markdown, copy.table), { hiddenRowIds: [copy.table.rows[1].id], hiddenColumnIds: [copy.table.columns[1]] });
  const comment = segment(markdown).blocks.find(block => block.src.startsWith('<!--'));
  assert.ok(isExcelQueryMetadata(markdown, comment));
  const unsupported = markdown.replace('[1,', '[8,');
  assert.equal(isExcelQueryMetadata(unsupported, { ...comment, src: comment.src.replace('[1,', '[8,') }), false);
  const projection = queryView({ markdown, tableId: table.id, ...readExcelVisibility(markdown, table) }, { header: true, filters: [] });
  assert.deepEqual(projection.sourceRows, [0, 2]); assert.deepEqual(projection.sourceColumns, [0, 2]);
});
test('partial condition remapping is rejected instead of broadening one rule', () => {
  const table = fixture(), rule = { id: 'mixed', rowIds: ['r0', 'r1'], columnIds: ['b'], enabled: true, stopIfTrue: false,
    condition: { kind: 'formula', formula: '=A1>0' }, style: { color: '#ff0000' } };
  const markdown = serializeExcelTable(table) + '\n\n' + serializeExcelConditional({ version: 1, tableId: 'grid', rules: [rule] });
  const s = state(table, undefined, markdown), result = prepare(s, { kind: 'insert', direction: 'right', ids: ['d'] });
  assert.ok(result.error); assert.equal(result.markdown, undefined); assert.equal(s.markdown, markdown);
});
test('split merged visibility and unsupported numeric formats remain source-preserving errors', () => {
  const table = fixture(); table.rows[0].cells[0].colSpan = 2; table.rows[0].cells[1] = null;
  const markdown = '<!-- mi-excel-visibility grid [1,[],["b"]] -->\n' + serializeExcelTable(table);
  assert.equal(readExcelVisibility(markdown, table).error, 'visibility');
  const series = fixture(); series.rows[0].cells[0].numberFormat = 'yyyy-mm-dd';
  const result = prepare(state(series, { r0: 0, r1: 1, c0: 0, c1: 0 }), { kind: 'series', direction: 'down', step: 1 });
  assert.match(result.error, /표시 형식/); assert.equal(series.rows[1].cells[0].value.raw, '4');
});
test('cell move reference ranges share one bounded work budget', () => {
  const table = { version: 1, id: 'large', columns: Array.from({ length: 10 }, (_, i) => 'c' + i),
    rows: Array.from({ length: 1000 }, (_, i) => ({ id: 'r' + i, cells: Array(10).fill(null) })) };
  const formula = bindExcelFormula(table, '=SUM(' + Array(26).fill('A1:J1000').join(',') + ')');
  const mapping = excelCellMoveReferences(table, table, []);
  assert.throws(() => mapping.formula(formula), /#LIMIT!/);
});
