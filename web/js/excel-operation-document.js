import { readExcelTable, replaceExcelTable } from './excel-table-block.js';
import { copyExcelFormula, excelCalculatedDisplay, excelCellMoveReferences } from './excel-formula.js';
import { inspectExcelChartBlock, isExcelChartFence, replaceExcelChart } from './excel-chart-block.js';
import { readExcelConditional, replaceExcelConditional } from './excel-conditional-block.js';
import { readExcelVisibility, removeExcelVisibility, writeExcelVisibility } from './excel-table-visibility.js';
import { segment } from './mdblocks.js';

const key = p => p.rowId + '/' + p.columnId;
const coordinates = (table, p) => ({ row: table.rows.findIndex(row => row.id === p.rowId), column: table.columns.indexOf(p.columnId) });
const fail = error => { throw new Error(error); };
const at = (table, p) => { const { row, column } = coordinates(table, p); return table.rows[row]?.cells[column]; };

function moveChart(chart, mapping) {
  const source = chart.source, cols = [source.xColumnId, ...source.yColumnIds];
  const projected = source.rowIds.map(rowId => cols.map(columnId => mapping.point({ rowId, columnId })));
  if (projected.flat().some(p => !p)) fail('차트의 삭제된 참조를 현재 저장 형식으로 표현할 수 없어 적용하지 않았어요.');
  const columns = projected[0].map(p => p.columnId), rows = projected.map(points => points[0].rowId);
  if (new Set(rows).size !== rows.length || new Set(columns).size !== columns.length
    || projected.some((points, r) => points.some((p, c) => p.rowId !== rows[r] || p.columnId !== columns[c])))
    fail('차트 계열이 서로 다른 행·열로 나뉘어 적용하지 않았어요. 차트 범위를 먼저 조정하세요.');
  const updated = { ...source, rowIds: rows, xColumnId: columns[0], yColumnIds: columns.slice(1) };
  if (source.headerRowId != null) {
    const headings = cols.map(columnId => mapping.point({ rowId: source.headerRowId, columnId }));
    if (headings.some((p, c) => !p || p.columnId !== columns[c] || p.rowId !== headings[0]?.rowId)
      || rows.includes(headings[0]?.rowId)) fail('차트 머리글 참조가 분리되어 적용하지 않았어요.');
    updated.headerRowId = headings[0].rowId;
  }
  return { ...chart, source: updated };
}

function moveRules(definition, before, after, mapping) {
  return definition.rules.flatMap(rule => {
    if (rule.rowIds.some(id => !before.rows.some(row => row.id === id)) || rule.columnIds.some(id => !before.columns.includes(id)))
      fail('조건 규칙에 이미 끊긴 참조가 있어 셀을 이동하지 않았어요. 먼저 규칙 범위를 복구하세요.');
    const pairs = rule.rowIds.flatMap(rowId => rule.columnIds.map(columnId => ({ old: { rowId, columnId }, next: mapping.point({ rowId, columnId }) })))
      .filter(pair => pair.next);
    if (!pairs.length) return [];
    const rowIds = [...new Set(pairs.map(p => p.next.rowId))], columnIds = [...new Set(pairs.map(p => p.next.columnId))];
    if (new Set(pairs.map(p => key(p.next))).size !== rowIds.length * columnIds.length)
      fail('조건 규칙 범위가 여러 조각으로 나뉘어 적용하지 않았어요.');
    let condition = rule.condition;
    if (condition.kind === 'formula') {
      const oldAnchor = coordinates(before, { rowId: rule.rowIds[0], columnId: rule.columnIds[0] });
      const anchor = coordinates(after, { rowId: rowIds[0], columnId: columnIds[0] });
      if (oldAnchor.row < 0 || oldAnchor.column < 0) fail('조건 규칙의 기존 기준 셀을 확인하세요.');
      const formulas = new Set(pairs.map(pair => mapping.condition(condition.formula,
        { ...coordinates(before, pair.old), anchor: oldAnchor }, { ...coordinates(after, pair.next), anchor })));
      if (formulas.size !== 1) fail('조건 수식의 상대 참조를 한 규칙으로 표현할 수 없어 적용하지 않았어요.');
      condition = { ...condition, formula: [...formulas][0] };
    }
    return [{ ...rule, rowIds, columnIds, condition }];
  });
}

/** Stage all derived references before handing one immutable document to the editor. */
export function prepareExcelOperation(state, result) {
  try {
    const before = readExcelTable(state.markdown, state.tableId);
    if (!before || JSON.stringify(before) !== JSON.stringify(state.table) || !result.table) return { error: 'stale' };
    let after = structuredClone(result.table);
    const changes = result.referenceMap ?? [];
    if (changes.length) {
      const mapping = excelCellMoveReferences(before, after, changes);
      for (const row of after.rows) for (const cell of row.cells) if (cell?.formula) cell.formula = mapping.formula(cell.formula);
    }
    for (const { from, to } of result.formulaCopies ?? []) {
      const source = at(before, from), destination = at(after, to);
      if (!source?.formula || !destination) fail('복사할 수식 원본을 확인하세요.');
      const a = coordinates(before, from), b = coordinates(after, to);
      destination.formula = copyExcelFormula(after, source.formula, a.row, a.column, b.row, b.column);
    }
    for (const target of result.seriesCells ?? []) {
      const cell = at(after, target);
      if (!cell || cell.value?.type !== 'number') fail('숫자 계열의 원본 유형을 확인하세요.');
      if (cell.numberFormat && !/^(?:General|0|#,##0)(?:\.0{1,10})?%?$/.test(cell.numberFormat))
        fail('현재 숫자 표시 형식의 계열 계산은 아직 지원하지 않아요. 일반 숫자 형식을 선택하세요.');
      cell.displayText = excelCalculatedDisplay({ type: 'number', value: Number(cell.value.raw) }, cell, after.numberSeparators);
    }
    after.version = after.rows.some(row => row.cells.some(cell => cell?.formula)) ? 2 : 1;
    const visibility = readExcelVisibility(state.markdown, before);
    if (visibility.error) return visibility;
    const cleared = removeExcelVisibility(state.markdown, before);
    if (cleared.error) return cleared;
    let markdown = replaceExcelTable(cleared.markdown, before.id, after);
    if (!markdown) fail('변경한 표를 저장 형식으로 표현할 수 없어요.');
    const hidden = writeExcelVisibility(markdown, after,
      visibility.hiddenRowIds.filter(id => after.rows.some(row => row.id === id)),
      visibility.hiddenColumnIds.filter(id => after.columns.includes(id)));
    if (hidden.error) return hidden;
    markdown = hidden.markdown;
    if (changes.length) {
      const rules = readExcelConditional(state.markdown, before.id);
      if (rules.status === 'unsupported') fail('지원하지 않거나 중복된 조건 규칙이 있어 셀을 이동하지 않았어요.');
      const mapping = excelCellMoveReferences(before, after, changes);
      if (rules.definition) {
        markdown = replaceExcelConditional(markdown, before.id, moveRules(rules.definition, before, after, mapping));
        if (!markdown) fail('조건 규칙 참조를 갱신할 수 없어요.');
      }
      for (const block of segment(state.markdown).blocks) {
        const chart = inspectExcelChartBlock(block)?.definition;
        if (!chart) {
          if (isExcelChartFence(block)) {
            let payload;
            try { payload = JSON.parse(block.src.split(/\r\n?|\n/).slice(1, -1).join('\n')); } catch { /* Unrecognized source remains ordinary text. */ }
            if (payload?.source?.tableId === before.id) fail('지원하지 않는 차트가 있어 셀을 이동하지 않았어요.');
          }
          continue;
        }
        if (chart.source.tableId !== before.id) continue;
        const changed = moveChart(chart, mapping);
        if (JSON.stringify(changed) === JSON.stringify(chart)) continue;
        markdown = replaceExcelChart(markdown, chart.id, changed);
        if (!markdown) fail('차트 참조를 갱신할 수 없어요.');
      }
    }
    return { markdown };
  } catch (error) {
    return { error: error.message };
  }
}
