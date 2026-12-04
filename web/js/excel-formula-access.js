import { calculateExcelTable, checkExcelCondition, excelCalculatedDisplay } from './excel-formula.js';

/** One calculation snapshot per table, shared by every conditional cell in this render pass. */
export function conditionalFormulaAccess(table) {
  const calculation = calculateExcelTable(table);
  return {
    cellValue: (row, column) => calculation.getCell(row, column),
    displayText: (row, column) => excelCalculatedDisplay(calculation.getCell(row, column), table.rows[row]?.cells[column], table.numberSeparators),
    checkFormula: checkExcelCondition,
    evaluateFormula: (source, position) => calculation.evaluateCondition(source, position),
  };
}
