import { calculateExcelTable, checkExcelCondition } from './excel-formula.js';
import { excelNumberDisplayCell } from './excel-number-presentation.js';

/** One calculation snapshot per table, shared by every conditional cell in this render pass. */
export function conditionalFormulaAccess(table, displayOptions) {
  const calculation = calculateExcelTable(table);
  return {
    cellValue: (row, column) => calculation.getCell(row, column),
    displayText: (row, column) => {
      const cell = table.rows[row]?.cells[column];
      return cell ? excelNumberDisplayCell(cell, calculation.getCell(row, column), table.numberSeparators, displayOptions).cell.displayText : '';
    },
    checkFormula: checkExcelCondition,
    evaluateFormula: (source, position) => calculation.evaluateCondition(source, position),
  };
}
