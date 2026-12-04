import { editExcelCell } from './excel-table-block.js';
import { calculateExcelTable } from './excel-formula.js';

/** Worksheet origins are unavailable in generic HTML; only reference-free observed formulas are portable. */
export function applyObservedExcelFormulas(table, block, { r0 = 0, c0 = 0 } = {}) {
  let next = table;
  const rejected = [];
  for (const observation of block.excel?.formulas ?? []) {
    const { row, col, source } = observation;
    const y = row + r0, x = col + c0;
    const rowId = next.rows[y]?.id, columnId = next.columns[x];
    const candidate = Number.isInteger(row) && Number.isInteger(col) && row >= 0 && col >= 0 && rowId && columnId
      && editExcelCell(next, rowId, columnId, { displayText: '', value: null, formulaSource: source });
    const formula = candidate?.rows[y].cells[x]?.formula;
    const result = formula && !formula.references.length && calculateExcelTable(candidate).getCell(y, x);
    if (!result || result.type === 'error' && !['#DIV/0!', '#VALUE!', '#NUM!'].includes(result.code)) rejected.push(observation);
    else next = candidate;
  }
  return { table: next, notesBlock: { ...block, excel: { ...block.excel, formulas: rejected } } };
}
