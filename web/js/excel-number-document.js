import { calculateExcelTable } from './excel-formula.js';
import { readExcelTable, replaceExcelTable } from './excel-table-block.js';
import { formatExcelResult, excelFormatNeedsDateSystem } from './excel-number-format.js';
import { readExcelNumberContext, replaceExcelNumberContext } from './excel-number-context.js';
import { replaceExcelDisplay } from './excel-number-presentation.js';

const failure = error => ({ error });
function targets(state, table, covered) {
  if (Array.isArray(state.targets)) return state.targets;
  const range = state.range;
  if (!range) return [];
  return table.rows.flatMap((row, r) => table.columns.flatMap((columnId, c) =>
    r >= range.r0 && r <= range.r1 && c >= range.c0 && c <= range.c1 && !covered.has(r * table.columns.length + c)
      ? [{ rowId: row.id, columnId }] : []));
}

/** Preserve source/raw and formulas; format strings and calculated display are distinct. */
export function prepareExcelNumberFormat(state, command) {
  const table = readExcelTable(state.markdown, state.tableId);
  if (!table || state.editing) return failure('셀 편집을 마치고 현재 표를 다시 선택하세요.');
  const context = readExcelNumberContext(state.markdown, table.id), changeContext = Object.hasOwn(command, 'dateSystem');
  if (changeContext && (context.status === 'unsupported' || ![null, 1900, 1904].includes(command.dateSystem)))
    return failure('날짜 체계 기록이 모호하거나 지원되지 않아요. 원문을 보존했으니 기록을 먼저 확인하세요.');
  const dateSystem = changeContext ? command.dateSystem : context.dateSystem;
  const covered = new Set();
  for (const [r, row] of table.rows.entries()) for (const [c, cell] of row.cells.entries()) {
    for (let y = r; y < r + (cell?.rowSpan ?? 1); y++) for (let x = c; x < c + (cell?.colSpan ?? 1); x++)
      if (y !== r || x !== c) covered.add(y * table.columns.length + x);
  }
  const selected = Object.hasOwn(command, 'numberFormat') ? targets(state, table, covered) : [];
  if (selected.length > 10000 || selected.some(p => !p || typeof p.rowId !== 'string' || typeof p.columnId !== 'string'))
    return failure('선택 대상의 ID와 크기 한도를 확인하세요.');
  if (Object.hasOwn(command, 'numberFormat') && (!selected.length || typeof command.numberFormat !== 'string' || command.numberFormat.length > 512))
    return failure('서식을 적용할 셀과 512자 이하 표시 형식을 확인하세요.');
  const next = structuredClone(table), calculation = calculateExcelTable(table), samples = [];
  if (Object.hasOwn(command, 'numberFormat')) {
    const probe = formatExcelResult({ type: 'number', value: 1 }, { numberFormat: command.numberFormat }, table.numberSeparators, { dateSystem });
    if (!probe.supported) return failure(probe.error);
  }
  const selectedKeys = new Set(selected.map(p => p.rowId + '/' + p.columnId));
  if (selectedKeys.size !== selected.length) return failure('중복된 선택을 다시 확인하세요.');
  for (const target of selected) {
    const r = table.rows.findIndex(row => row.id === target.rowId), c = table.columns.indexOf(target.columnId);
    if (r < 0 || c < 0 || state.visibleRowIds && !state.visibleRowIds.includes(target.rowId)
      || state.visibleColumnIds && !state.visibleColumnIds.includes(target.columnId)) return failure('숨은 셀이나 오래된 선택에는 적용하지 않았어요.');
    if (covered.has(r * table.columns.length + c)) return failure('병합 셀의 원래 앵커를 선택하세요.');
    const original = table.rows[r].cells[c];
    let cell = { ...(original ?? { displayText: '', value: null }), numberFormat: command.numberFormat };
    const value = calculation.getCell(r, c);
    const result = formatExcelResult(value, cell, table.numberSeparators, { dateSystem });
    if (!result.supported) return failure(result.error);
    if (!cell.formula) {
      if (!cell.value && value.type === 'text' && cell.displayText !== result.displayText)
        cell.value = { type: 'text', raw: value.value };
      const displayed = replaceExcelDisplay({ ...cell, numberFormat: original?.numberFormat }, result.displayText, command.numberFormat);
      cell = displayed && { ...displayed, numberFormat: command.numberFormat };
      if (!cell) return failure('혼합 문자 서식과 링크를 보존할 수 없어 표시를 바꾸지 않았어요. 문자 편집에서 범위를 먼저 정리하세요.');
    }
    next.rows[r].cells[c] = cell;
    if (samples.length < 8) samples.push({ address: [r, c], raw: original?.formula?.source ?? original?.value?.raw ?? original?.displayText ?? '', display: result.displayText });
  }
  if (changeContext && dateSystem !== null) {
    for (let r = 0; r < next.rows.length; r++) for (let c = 0; c < next.columns.length; c++) {
      const cell = next.rows[r].cells[c];
      if (!cell || cell.formula || cell.value?.type !== 'number' || !excelFormatNeedsDateSystem(cell.numberFormat)
        || selectedKeys.has(next.rows[r].id + '/' + next.columns[c])) continue;
      const result = formatExcelResult(calculation.getCell(r, c), cell, table.numberSeparators, { dateSystem });
      if (!result.supported) continue;
      const updated = replaceExcelDisplay(cell, result.displayText);
      if (!updated) return failure('날짜 체계를 바꾸면 혼합 문자 서식이 손실될 수 있어 적용하지 않았어요.');
      next.rows[r].cells[c] = updated;
    }
  }
  let markdown = replaceExcelTable(state.markdown, table.id, next);
  if (markdown && changeContext) markdown = replaceExcelNumberContext(markdown, table.id, command.dateSystem);
  return markdown === null ? failure('표시 형식이나 날짜 체계 기록을 저장할 수 없어요.') : { markdown, table: next, samples, dateSystem };
}
