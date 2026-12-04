import { isExcelNumber } from "./paste-excel.js";

const comparison = new Map([
  ["eq", (value, limit) => value === limit],
  ["ne", (value, limit) => value !== limit],
  ["gt", (value, limit) => value > limit],
  ["gte", (value, limit) => value >= limit],
  ["lt", (value, limit) => value < limit],
  ["lte", (value, limit) => value <= limit],
  ["between", (value, lower, upper) => value >= lower && value <= upper],
  ["notBetween", (value, lower, upper) => value < lower || value > upper],
]);

export function excelConditionalCellValue(cell) {
  if (!cell) return { type: "blank" };
  if (cell.value?.type === "number" && isExcelNumber(cell.value.raw)) {
    return { type: "number", value: Number(cell.value.raw) };
  }
  if (cell.value?.type === "text") {
    return { type: "text", value: cell.value.raw };
  }
  if (cell.displayText === "") return { type: "blank" };
  return { type: "text", value: cell.displayText };
}

/** Resolve only display overrides, in priority order. The grid skips covered merge slots. */
export function createExcelConditionalStyles(table, rules, { cellValue, evaluateFormula, onFormulaError } = {}) {
  const rowIndex = new Map(table.rows.map((row, index) => [row.id, index]));
  const columnIndex = new Map(table.columns.map((id, index) => [id, index]));
  const byRow = new Map();
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const columns = new Set(rule.columnIds.filter(id => columnIndex.has(id)));
    if (!columns.size) continue;
    const anchor = { row: rowIndex.get(rule.rowIds[0]), column: columnIndex.get(rule.columnIds[0]) };
    for (const rowId of rule.rowIds) {
      if (!rowIndex.has(rowId)) continue;
      if (!byRow.has(rowId)) byRow.set(rowId, []);
      byRow.get(rowId).push({ rule, columns, anchor });
    }
  }
  return (row, column) => {
    const rowId = table.rows[row].id;
    const columnId = table.columns[column];
    const overrides = {};
    let value;
    for (const { rule, columns, anchor } of byRow.get(rowId) ?? []) {
      if (!columns.has(columnId)) continue;
      value ??= cellValue?.(row, column) ?? excelConditionalCellValue(table.rows[row].cells[column]);
      const checkFormula = rule.condition.kind === "formula" ? formula => {
        const position = { row, column, anchor, rule };
        const result = !evaluateFormula ? { type: "error", code: "수식 엔진 연결이 필요해요." }
          : anchor.row === undefined || anchor.column === undefined ? { type: "error", code: "#REF!" }
          : evaluateFormula(formula, position);
        if (result?.type === "error") onFormulaError?.(result.code, position);
        return result;
      } : undefined;
      if (!matchesExcelCondition(rule.condition, value, checkFormula)) continue;
      for (const [key, setting] of Object.entries(rule.style)) {
        if (!Object.hasOwn(overrides, key)) overrides[key] = setting;
      }
      if (rule.stopIfTrue) break;
    }
    return overrides;
  };
}

// Formula callers supply calculated values and delegate custom expressions to the formula engine.
export function matchesExcelCondition(condition, cellValue, evaluateFormula) {
  if (!cellValue) return false;
  switch (condition.kind) {
    case "number": {
      const compare = comparison.get(condition.operator);
      return cellValue.type === "number" && Number.isFinite(cellValue.value)
        && compare?.(cellValue.value, ...condition.operands) === true;
    }
    case "text": {
      if (cellValue.type !== "text") return false;
      const value = cellValue.value.toLowerCase();
      const target = condition.text.toLowerCase();
      return condition.operator === "eq" ? value === target : value.includes(target);
    }
    case "blank":
      return cellValue.type === "blank" || (cellValue.type === "text" && cellValue.value === "");
    case "error":
      return cellValue.type === "error";
    case "formula": {
      const result = evaluateFormula?.(condition.formula);
      return result?.type === "boolean" && result.value === true;
    }
    default:
      return false;
  }
}
