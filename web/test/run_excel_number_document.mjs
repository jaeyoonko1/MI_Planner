import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeExcelTable, readExcelTable, copyExcelTable, copyExcelRange, editExcelCellInput } from '../js/excel-table-block.js';
import { readExcelNumberContext, replaceExcelNumberContext, copyExcelNumberContext, isExcelNumberContextMetadata, removeExcelNumberTable } from '../js/excel-number-context.js';
import { prepareExcelNumberFormat } from '../js/excel-number-document.js';
import { segment } from '../js/mdblocks.js';
import { formatExcelClipboardHtml, onRangeCopy } from '../js/excel-clipboard.js';
import { resolveExcelChartData } from '../js/excel-chart-data.js';
import { conditionalFormulaAccess } from '../js/excel-formula-access.js';
import { excelEditableTextCell, excelNumberDisplayCell, replaceExcelDisplay } from '../js/excel-number-presentation.js';
import { calculateExcelTable } from '../js/excel-formula.js';
import { spawnSync } from 'node:child_process';

function fixture() {
  let table = { version: 1, id: 'numbers', columns: ['a', 'b'], rows: ['r0', 'r1', 'r2'].map(id => ({ id, cells: [null, null] })) };
  table = editExcelCellInput(table, 'r0', 'a', '0'); table = editExcelCellInput(table, 'r1', 'a', '60');
  table = editExcelCellInput(table, 'r2', 'a', '=A2+0.5'); table.rows[0].cells[1] = { displayText: '0012', value: null };
  return table;
}
function state(markdown = serializeExcelTable(fixture())) {
  return { markdown, tableId: 'numbers', table: readExcelTable(markdown, 'numbers'), editing: false,
    targets: ['r0', 'r1', 'r2'].map(rowId => ({ rowId, columnId: 'a' })) };
}
test('calendar choice is explicit, persisted separately and never changes raw or formula source', () => {
  const initial = state(); assert.equal(readExcelNumberContext(initial.markdown, 'numbers').status, 'empty');
  assert.match(prepareExcelNumberFormat(initial, { numberFormat: 'yyyy-mm-dd' }).error, /날짜 체계/);
  const prepared = prepareExcelNumberFormat(initial, { numberFormat: 'yyyy-mm-dd', dateSystem: 1900 });
  assert.equal(prepared.error, undefined); assert.equal(readExcelNumberContext(prepared.markdown, 'numbers').dateSystem, 1900);
  const table = readExcelTable(prepared.markdown, 'numbers');
  assert.equal(table.rows[1].cells[0].value.raw, '60'); assert.equal(table.rows[1].cells[0].displayText, '1900-02-29');
  assert.equal(table.rows[2].cells[0].formula.source, '=A2+0.5'); assert.equal(table.rows[2].cells[0].displayText, '');
  const changed = prepareExcelNumberFormat(state(prepared.markdown), { dateSystem: 1904 });
  assert.equal(changed.table.rows[0].cells[0].displayText, '1904-01-01');
  assert.equal(changed.table.rows[1].cells[0].value.raw, '60'); assert.equal(changed.table.rows[2].cells[0].formula.source, '=A2+0.5');
  assert.equal(readExcelNumberContext(prepareExcelNumberFormat(state(changed.markdown), { dateSystem: null }).markdown, 'numbers').status, 'empty');
});
test('future, damaged and duplicate records block date interpretation but preserve numeric editing', () => {
  const initial = replaceExcelNumberContext(state().markdown, 'numbers', 1900);
  const context = segment(initial).blocks.find(block => block.src.startsWith('```mi-excel-number-context'));
  assert.equal(isExcelNumberContextMetadata(initial, context), true);
  for (const markdown of [initial.replace('"version":1', '"version":9'), initial + '\n\n' + context.src,
    initial.replace('"dateSystem":1900', '"dateSystem":false'), initial.replace('"dateSystem":1900', 'broken')]) {
    assert.equal(readExcelNumberContext(markdown, 'numbers').status, 'unsupported');
    const prepared = prepareExcelNumberFormat(state(markdown), { numberFormat: '0.00' });
    assert.ok(prepared.markdown); assert.equal(readExcelNumberContext(prepared.markdown, 'numbers').status, 'unsupported');
    assert.equal(prepareExcelNumberFormat(state(markdown), { numberFormat: 'yyyy-mm-dd' }).markdown, undefined);
  }
});
test('copy remaps only the number context table identity and clearing retains neighboring bytes', () => {
  const source = fixture(), before = '앞\r\n\r\n' + serializeExcelTable(source, '\r\n') + '\r\n\r\n뒤';
  const markdown = replaceExcelNumberContext(before, 'numbers', 1904);
  const copy = copyExcelTable(source, markdown, { id: 'copy', rowIds: ['s0', 's1', 's2'], columnIds: ['x', 'y'] });
  const both = copyExcelNumberContext(markdown + '\r\n\r\n' + serializeExcelTable(copy, '\r\n'), source, copy);
  assert.equal(readExcelNumberContext(both, 'copy').dateSystem, 1904);
  const cleared = replaceExcelNumberContext(both, 'copy', null);
  assert.equal(readExcelNumberContext(cleared, 'numbers').dateSystem, 1904);
  assert.ok(cleared.startsWith('앞\r\n\r\n')); assert.ok(cleared.includes('뒤'));
});
test('text affixes preserve literal raw and link runs; unrepresentable mixed numeric runs refuse', () => {
  const table = fixture(), cell = table.rows[0].cells[1];
  cell.richText = [[{ text: '00', styles: { 'font-weight': 'bold' }, href: 'https://example.invalid/a' }, { text: '12', styles: {} }]];
  const s = state(serializeExcelTable(table)); s.targets = [{ rowId: 'r0', columnId: 'b' }];
  const result = prepareExcelNumberFormat(s, { numberFormat: '0;0;0;"ID:"@' });
  assert.equal(result.error, undefined); assert.equal(result.table.rows[0].cells[1].value.raw, '0012');
  assert.ok(result.table.rows[0].cells[1].richText.flat().some(run => run.href === 'https://example.invalid/a'));
  assert.equal(prepareExcelNumberFormat(state(result.markdown), { dateSystem: 1900 }).table.rows[0].cells[1].displayText, 'ID:0012');
});
test('display options agree across view, chart, condition text and synthetic HTML copy', () => {
  const table = fixture(); table.rows[0].cells[1] = { displayText: '', value: null, numberFormat: 'yyyy-mm-dd', formula: { source: '=A1', references: [{ rowId: 'r0', columnId: 'a' }] } };
  const options = { dateSystem: 1904, showFormatError: true }, cell = table.rows[0].cells[1];
  const result = calculateExcelTable(table).getCell(0, 1);
  assert.equal(excelNumberDisplayCell(cell, result, undefined, options).cell.displayText, '1904-01-01');
  assert.equal(conditionalFormulaAccess(table, options).displayText(0, 1), '1904-01-01');
  const chart = resolveExcelChartData(table, { tableId: table.id, rowIds: ['r0'], xColumnId: 'b', yColumnIds: ['a'], xAxis: 'category' }, options);
  assert.equal(chart.rows[0].x, '1904-01-01'); assert.deepEqual(chart.rows[0].y, [0]);
  const data = new Map();
  assert.equal(onRangeCopy({ clipboardData: { setData: (type, value) => data.set(type, value) }, table, range: { r0: 0, r1: 0, c0: 1, c1: 1 }, displayOptions: options }), true);
  assert.match(data.get('text/html'), /1904-01-01/); assert.equal(data.get('text/plain'), '1904-01-01');
  assert.doesNotMatch(data.get('text/html'), /x:fmla|=A1|<script/);
  assert.match(formatExcelClipboardHtml(table, { r0: 0, r1: 0, c0: 1, c1: 1 }, { showFormatError: true }), /#DATE\?/);
});
test('mixed number runs and stored text use the same clipboard and condition display', () => {
  const table = fixture(), options = { dateSystem: null, showFormatError: true };
  table.rows[0].cells[0] = { displayText: '1.25', value: { type: 'number', raw: '1.25' }, numberFormat: '0.0%',
    richText: [[{ text: '1', styles: { 'font-weight': 'bold' } }, { text: '.25', styles: {} }]] };
  table.rows[0].cells[1] = { displayText: 'shown', value: { type: 'text', raw: 'source' } };
  const conditions = conditionalFormulaAccess(table, options);
  assert.equal(conditions.displayText(0, 0), '1.25');
  assert.equal(conditions.displayText(0, 1), 'shown');
  const range = { r0: 0, r1: 0, c0: 0, c1: 1 };
  const copied = copyExcelRange(table, range, options);
  assert.equal(copied.text, '1.25\tshown');
  assert.deepEqual(JSON.parse(copied.data).cells[0], table.rows[0].cells);
});
test('text editing projects affixes from raw and General restores its original linked runs', () => {
  const table = fixture(), options = { dateSystem: null }, format = '0;0;0;"cat:"@":cat"';
  const link = 'https://example.invalid/';
  table.rows[0].cells[1] = { displayText: 'cat', value: null,
    richText: [[{ text: 'c', styles: { 'font-weight': 'bold' }, href: link }, { text: 'at', styles: {} }]] };
  const formatTable = (input, numberFormat) => {
    const s = state(serializeExcelTable(input));
    s.targets = [{ rowId: 'r0', columnId: 'b' }];
    const result = prepareExcelNumberFormat(s, { numberFormat });
    assert.equal(result.error, undefined);
    return result.table;
  };
  const affixed = formatTable(table, format);
  const raw = excelEditableTextCell(affixed.rows[0].cells[1]);
  assert.equal(raw.displayText, 'cat');
  assert.equal(raw.richText[0][0].href, link);
  const edited = editExcelCellInput(affixed, 'r0', 'b', 'cats', options);
  const cell = edited.rows[0].cells[1];
  cell.richText = replaceExcelDisplay({ ...raw, displayText: 'cats', value: cell.value,
    richText: [[raw.richText[0][0], { text: 'ats', styles: {} }]] }, cell.displayText, cell.numberFormat).richText;
  assert.deepEqual(cell.value, { type: 'text', raw: 'cats' });
  assert.equal(cell.displayText, 'cat:cats:cat');
  assert.deepEqual(cell.richText.flat().filter(run => run.href).map(run => run.text), ['c']);
  const reapplied = formatTable(edited, format);
  assert.equal(reapplied.rows[0].cells[1].displayText, 'cat:cats:cat');
  const restored = formatTable(reapplied, 'General').rows[0].cells[1];
  assert.equal(restored.displayText, 'cats');
  assert.equal(restored.richText[0][0].href, link);
  assert.equal(restored.richText[0][0].text, 'c');
});
test('blank unsupported formats and repeated JSON keys do not bypass validation', () => {
  const table = fixture(), markdown = serializeExcelTable(table), s = state(markdown); s.targets = [{ rowId: 'r1', columnId: 'b' }];
  assert.ok(prepareExcelNumberFormat(s, { numberFormat: '[Red]0' }).error);
  const valid = replaceExcelNumberContext(markdown, 'numbers', 1900);
  const duplicate = valid.replace('"dateSystem":1900', '"dateSystem":1900,"dateSystem":1904');
  assert.equal(readExcelNumberContext(duplicate, 'numbers').status, 'unsupported');
  const mixed = fixture(); mixed.rows[0].cells[0] = { displayText: '1.25', value: { type: 'number', raw: '1.25' },
    richText: [[{ text: '1', styles: { 'font-weight': 'bold' } }, { text: '.25', styles: {} }]] };
  const selected = state(serializeExcelTable(mixed)); selected.targets = [{ rowId: 'r0', columnId: 'a' }];
  assert.match(prepareExcelNumberFormat(selected, { numberFormat: '0.0%' }).error, /혼합 문자 서식/);
});
test('whole-table removal deletes only its supported context and preserves foreign or opaque source', () => {
  const table = fixture(), source = replaceExcelNumberContext(serializeExcelTable(table), 'numbers', 1900);
  const copy = copyExcelTable(table, source, { id: 'copy', rowIds: ['s0', 's1', 's2'], columnIds: ['x', 'y'] });
  const both = replaceExcelNumberContext(source + '\n\n' + serializeExcelTable(copy), 'copy', 1904);
  const removed = removeExcelNumberTable(both, 'numbers');
  assert.equal(readExcelTable(removed, 'numbers'), null); assert.equal(readExcelNumberContext(removed, 'copy').dateSystem, 1904);
  const opaque = source.replace('"version":1,"tableId":"numbers"', '"version":9,"tableId":"numbers"');
  assert.match(removeExcelNumberTable(opaque, 'numbers'), /mi-excel-number-context/);
});
test('calendar display uses explicit epoch and UTC arithmetic across host time zones', () => {
  const script = `import {formatExcelResult} from './web/js/excel-number-format.js';process.stdout.write(formatExcelResult({type:'number',value:60.5},{numberFormat:'yyyy-mm-dd hh:mm:ss'},null,{dateSystem:1900}).displayText)`;
  for (const TZ of ['UTC', 'Asia/Seoul', 'America/Los_Angeles']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, TZ } });
    assert.equal(child.status, 0, child.stderr); assert.equal(child.stdout, '1900-02-29 12:00:00');
  }
});
