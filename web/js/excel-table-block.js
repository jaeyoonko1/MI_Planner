// Candidate Markdown storage for editable Excel tables. Unknown blocks stay in the Markdown source.
import { joinBlocks, segment } from "./mdblocks.js";
import { clipboardTableText, compareTableValues, parseClipboardTable, tableSortValue } from "./note-table-model.js";
import { isExcelDimension, isExcelFillPattern, isExcelNumber, isExcelStyle, isExcelTextLink } from "./paste-excel.js";
import { excelNumberDisplayCell } from './excel-number-presentation.js';
import { formatExcelResult } from './excel-number-format.js';
import {
  bindExcelFormula, calculateExcelTable, copyExcelFormula, excelCalculatedDisplay, isExcelFormula,
  MAX_EXCEL_FORMULA_LENGTH, remapExcelFormulas,
} from "./excel-formula.js";

const OPEN = /^(`{3,}|~{3,})mi-excel-table[ \t]*$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_SOURCE_LENGTH = 4 * 1024 * 1024;
const MAX_ROWS = 1000;
const MAX_COLS = 60;
const MAX_CELLS = 10000;
export const EXCEL_RANGE_TYPE = "application/x-mi-excel-range";

const isRecord = (value) => Object.getPrototypeOf(value ?? false) === Object.prototype;
export const isExcelTableId = (value) => typeof value === "string" && ID.test(value);
const hasOnly = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const optionalDimension = (value) => value === undefined || value === null || isExcelDimension(value);
const validStyles = (styles) => isRecord(styles) && Object.entries(styles).every(([key, value]) => isExcelStyle(key, value));
const separator = (value) => value === null || (typeof value === "string" && value.length <= 32);

function validValue(value) {
  if (value === null) return true;
  return isRecord(value) && hasOnly(value, ["type", "raw"]) && typeof value.raw === "string"
    && (value.type === "text" || (value.type === "number" && isExcelNumber(value.raw)));
}

function validRichText(lines) {
  return Array.isArray(lines) && [...lines].every(line => Array.isArray(line) && [...line].every(run =>
    isRecord(run) && hasOnly(run, ["text", "styles", "script", "href"]) && typeof run.text === "string" && validStyles(run.styles)
    && (run.script === undefined || run.script === 'sup' || run.script === 'sub')
    && (run.href === undefined || isExcelTextLink(run.href))));
}

function validFill(fill) {
  return isRecord(fill) && hasOnly(fill, ["pattern", "foreground"]) && isExcelFillPattern(fill.pattern, fill.foreground);
}

const CELL_KEYS = [
  "displayText", "value", "numberFormat", "rowSpan", "colSpan",
  "styles", "richText", "fillPattern", "width", "height", "overflowRight",
];
const FORMULA_CELL_KEYS = [...CELL_KEYS, "formula"];

function validCell(cell, allowsFormula) {
  return isRecord(cell) && hasOnly(cell, allowsFormula ? FORMULA_CELL_KEYS : CELL_KEYS)
    && typeof cell.displayText === "string" && validValue(cell.value)
    && (!Object.hasOwn(cell, "formula") || (cell.displayText === "" && cell.value === null
      && !Object.hasOwn(cell, "richText") && isExcelFormula(cell.formula)))
    && (cell.numberFormat === undefined || cell.numberFormat === null || typeof cell.numberFormat === "string")
    && (cell.styles === undefined || validStyles(cell.styles))
    && (cell.richText === undefined || validRichText(cell.richText))
    && (cell.fillPattern === undefined || validFill(cell.fillPattern))
    && (cell.overflowRight === undefined || (Number.isInteger(cell.overflowRight)
      && cell.overflowRight > 0 && cell.overflowRight < MAX_COLS))
    && optionalDimension(cell.width) && optionalDimension(cell.height);
}

function validGrid(rows, cols, allowsFormula) {
  const ids = new Set();
  const occupied = new Uint8Array(rows.length * cols);
  for (const [r, row] of rows.entries()) {
    if (!isRecord(row) || !hasOnly(row, ["id", "cells", "height"]) || !isExcelTableId(row.id) || ids.has(row.id)
      || !optionalDimension(row.height) || !Array.isArray(row.cells) || row.cells.length !== cols) return false;
    ids.add(row.id);
    for (const [c, cell] of row.cells.entries()) {
      if (cell === null) continue;
      if (!validCell(cell, allowsFormula)) return false;
      const rowSpan = cell.rowSpan === undefined ? 1 : cell.rowSpan;
      const colSpan = cell.colSpan === undefined ? 1 : cell.colSpan;
      if (!Number.isInteger(rowSpan) || rowSpan < 1 || rowSpan > rows.length - r
        || !Number.isInteger(colSpan) || colSpan < 1 || colSpan > cols - c) return false;
      for (let y = r; y < r + rowSpan; y++) {
        for (let x = c; x < c + colSpan; x++) {
          const offset = y * cols + x;
          if (occupied[offset]) return false;
          occupied[offset] = 1;
        }
      }
    }
  }
  return true;
}

function validSize(rows, cols) {
  return Number.isInteger(rows) && Number.isInteger(cols) && rows > 0 && rows <= MAX_ROWS
    && cols > 0 && cols <= MAX_COLS && rows * cols <= MAX_CELLS;
}

const hasFormula = rows => rows.some(row => row.cells.some(cell => cell?.formula));
const withRows = (table, rows) => ({ ...table, rows, version: hasFormula(rows) ? 2 : 1 });

function isSupported(table) {
  if (!isRecord(table) || !hasOnly(table, ["version", "id", "columns", "rows", "columnWidths", "numberSeparators"])
    || ![1, 2].includes(table.version) || !isExcelTableId(table.id)) return false;
  const { rows, columns, columnWidths, numberSeparators } = table;
  if (!Array.isArray(columns) || !Array.isArray(rows) || !validSize(rows.length, columns.length)
    || ![...columns].every(isExcelTableId)) return false;
  const columnIds = new Set(columns);
  if (columnIds.size !== columns.length) return false;
  const validWidths = columnWidths === undefined || (isRecord(columnWidths)
    && Object.entries(columnWidths).every(([id, width]) => columnIds.has(id) && isExcelDimension(width)));
  const validSeparators = numberSeparators === undefined || (isRecord(numberSeparators)
    && hasOnly(numberSeparators, ["decimal", "thousands"])
    && separator(numberSeparators.decimal) && separator(numberSeparators.thousands));
  return validWidths && validSeparators && validGrid(rows, columns.length, table.version === 2)
    && (table.version === 1 || hasFormula(rows));
}

/** Convert the projected Excel clipboard range into the candidate model. The caller assigns fresh IDs. */
export function excelTableFromPaste(block, { id, rowIds, columnIds }) {
  if (!block?.excel || !Array.isArray(block.rows) || !Array.isArray(rowIds) || !Array.isArray(columnIds)
    || !validSize(rowIds.length, columnIds.length)
    || rowIds.length !== block.rows.length || columnIds.length !== block.cols) return null;
  const { columnWidths, rowHeights, cells, numberSeparators } = block.excel;
  if (!Array.isArray(columnWidths) || columnWidths.length !== columnIds.length
    || !Array.isArray(rowHeights) || rowHeights.length !== rowIds.length || !Array.isArray(cells)) return null;
  const columns = [...columnIds];
  const widths = Object.fromEntries(columns.flatMap((key, index) =>
    columnWidths[index] == null ? [] : [[key, columnWidths[index]]]));
  const rows = rowIds.map((key, index) => ({
    id: key,
    height: rowHeights[index] ?? null,
    cells: Array(columns.length).fill(null),
  }));
  for (const { row, col, ...cell } of cells) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || col < 0 || col >= columns.length
      || !rows[row] || rows[row].cells[col] !== null) return null;
    rows[row].cells[col] = cell;
  }
  const table = { version: 1, id, columns, rows, columnWidths: widths, numberSeparators };
  return isSupported(table) ? structuredClone(table) : null;
}

function readPayload(block) {
  if (block.kind !== "code" || block.src.length > MAX_SOURCE_LENGTH) return null;
  const lines = block.src.split(/\r\n?|\n/);
  const open = OPEN.exec(lines[0]);
  if (!open || lines.length < 3) return null;
  const [marker] = open[1];
  const close = new RegExp(`^ {0,3}\\${marker}{${open[1].length},}[ \\t]*$`);
  if (!close.test(lines.at(-1))) return null;
  try {
    return JSON.parse(lines.slice(1, -1).join("\n"));
  } catch {
    return null;
  }
}

/** A readable ID reserves the name even when the grid or version cannot be rendered. */
export function inspectExcelTableBlock(block) {
  const table = readPayload(block);
  return isRecord(table) && isExcelTableId(table.id)
    ? { id: table.id, table: isSupported(table) ? table : null }
    : null;
}

function* tablesWithId(document, id) {
  for (const block of document.blocks) {
    const table = readPayload(block);
    if (isRecord(table) && table.id === id) yield { block, table };
  }
}

// An unsupported block with a readable ID also reserves the ID, so it cannot be silently shadowed.
function findBlock(document, id) {
  let match = null;
  for (const entry of tablesWithId(document, id)) {
    if (match) return null;
    match = entry;
  }
  return match && isSupported(match.table) ? match : null;
}

/** Prepare an independent copy for insertion. Use the whole destination note to check the new ID. */
export function copyExcelTable(table, destinationMarkdown, { id, rowIds, columnIds }) {
  if (!isSupported(table) || !isExcelTableId(id) || id === table.id
    || !Array.isArray(rowIds) || rowIds.length !== table.rows.length
    || !Array.isArray(columnIds) || columnIds.length !== table.columns.length
    || ![...rowIds].every(isExcelTableId) || ![...columnIds].every(isExcelTableId)) return null;
  const originalRows = new Set(table.rows.map(row => row.id));
  const originalColumns = new Set(table.columns);
  if (rowIds.some(key => originalRows.has(key)) || columnIds.some(key => originalColumns.has(key))
    || !tablesWithId(segment(destinationMarkdown), id).next().done) return null;

  const copy = structuredClone(table);
  copy.id = id;
  copy.columns = [...columnIds];
  for (const [index, row] of copy.rows.entries()) row.id = rowIds[index];
  if (table.version === 2) {
    const copiedRows = new Map(table.rows.map((row, index) => [row.id, rowIds[index]]));
    const copiedColumns = new Map(table.columns.map((column, index) => [column, columnIds[index]]));
    for (const row of copy.rows) {
      for (const cell of row.cells) {
        if (!cell?.formula) continue;
        cell.formula.references = cell.formula.references.map(ref => {
          const rowId = copiedRows.get(ref?.rowId);
          const columnId = copiedColumns.get(ref?.columnId);
          return rowId && columnId ? { rowId, columnId } : null;
        });
      }
    }
  }
  if (table.columnWidths !== undefined) {
    copy.columnWidths = Object.fromEntries(table.columns.flatMap((key, index) =>
      Object.hasOwn(table.columnWidths, key) ? [[columnIds[index], table.columnWidths[key]]] : []));
  }
  return serializeExcelTable(copy) === null ? null : copy;
}

/** Apply a row permutation while keeping the same ordered row IDs inside each vertical merge. */
export function reorderExcelRows(table, rowIds) {
  if (!isSupported(table) || !Array.isArray(rowIds) || rowIds.length !== table.rows.length
    || new Set(rowIds).size !== rowIds.length) return null;
  const rowsById = new Map(table.rows.map(row => [row.id, row]));
  const rows = Array.from(rowIds, id => rowsById.get(id));
  if (rows.includes(undefined)) return null;
  const positions = new Map(rowIds.map((id, index) => [id, index]));
  for (const [index, row] of table.rows.entries()) {
    const span = Math.max(1, ...row.cells.map(cell => cell?.rowSpan ?? 1));
    const start = positions.get(row.id);
    for (let offset = 1; offset < span; offset++) {
      if (rowIds[start + offset] !== table.rows[index + offset].id) return null;
    }
  }
  const result = remapExcelFormulas(table, { ...table, rows }, { reordered: true });
  return result && (table.version === 1 || serializeExcelTable(result) !== null) ? result : null;
}

/** Sort body rows by the selected column, keeping the first row and stable row IDs. */
export function sortExcelRows(table, column, direction) {
  if (!isSupported(table) || !table.columns.includes(column) || (direction !== 1 && direction !== -1)) return null;
  const index = table.columns.indexOf(column);
  const calculation = table.version === 2 ? calculateExcelTable(table) : null;
  const rows = table.rows.slice(1).map((row, offset) => {
    const cell = row.cells[index];
    if (cell?.formula) {
      const result = calculation.getCell(offset + 1, index);
      const text = result.type === "error" ? "" : excelCalculatedDisplay(result);
      return { row, key: tableSortValue(text, result.type === "text") };
    }
    const text = cell?.value?.type === "number" ? cell.value.raw : cell?.displayText ?? "";
    return { row, key: tableSortValue(text, cell?.value?.type === "text") };
  }).sort((a, b) => compareTableValues(a.key, b.key, direction)).map(({ row }) => row);
  if (rows.every((row, index) => row === table.rows[index + 1])) return table;
  return reorderExcelRows(table, [table.rows[0].id, ...rows.map(row => row.id)]);
}

/** Insert or remove a contiguous band, leaving surviving row and column IDs in place. */
export function resizeExcelAxis(table, { axis, index, count, ids }) {
  if ((axis !== "row" && axis !== "column") || !isSupported(table)) return { error: "invalid" };
  const byRow = axis === "row";
  const inserting = ids !== undefined;
  const oldIds = byRow ? table.rows.map(row => row.id) : table.columns;
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 0
    || index + (inserting ? 0 : count) > oldIds.length) return { error: "invalid" };
  const length = oldIds.length + (inserting ? count : -count);
  if (length === 0) return { error: "last" };
  if (!validSize(byRow ? length : table.rows.length, byRow ? table.columns.length : length)) {
    return { error: "limit" };
  }
  if (inserting && (!Array.isArray(ids) || ids.length !== count
    || ![...ids].every(isExcelTableId) || new Set([...oldIds, ...ids]).size !== length)) {
    return { error: "invalid" };
  }

  const spanKey = byRow ? "rowSpan" : "colSpan";
  const rows = [];
  for (const [y, row] of table.rows.entries()) {
    const cells = [...row.cells];
    for (const [x, cell] of cells.entries()) {
      if (!cell) continue;
      const start = byRow ? y : x;
      const span = cell[spanKey] ?? 1;
      const end = start + span;
      if (inserting && start < index && index < end) {
        cells[x] = { ...cell, [spanKey]: span + count };
      } else if (!inserting && start < index + count && index < end
        && (start < index || end > index + count)) {
        return { error: "merge" };
      }
    }
    if (!byRow) cells.splice(index, inserting ? 0 : count, ...Array(inserting ? count : 0).fill(null));
    rows.push({ ...row, cells });
  }

  const result = { ...table, rows };
  if (byRow) {
    const added = inserting ? ids.map(id => ({ id, cells: Array(table.columns.length).fill(null) })) : [];
    rows.splice(index, inserting ? 0 : count, ...added);
  } else {
    const columns = [...table.columns];
    columns.splice(index, inserting ? 0 : count, ...(ids ?? []));
    result.columns = columns;
    if (table.columnWidths) {
      const widths = { ...table.columnWidths };
      if (inserting) {
        const near = Math.min(index, oldIds.length - 1);
        const neighbor = [oldIds[near], oldIds[near - 1]]
          .find(id => id !== undefined && Object.hasOwn(widths, id));
        if (neighbor !== undefined) {
          for (const id of ids) widths[id] = widths[neighbor];
        }
      } else {
        for (const id of oldIds.slice(index, index + count)) delete widths[id];
      }
      result.columnWidths = widths;
    }
  }
  const resized = remapExcelFormulas(table, withRows(result, rows), {
    removed: inserting ? undefined : { axis, index, count },
  });
  return serializeExcelTable(resized) === null ? { error: "limit" } : { table: resized };
}

function withCellValue(cell, displayText, value) {
  const replacement = { ...cell, displayText, value };
  delete replacement.formula;
  if (cell?.displayText !== displayText || (displayText === "" && value === null)) delete replacement.richText;
  return replacement;
}

/** Edit a cell by stable IDs. A covered coordinate must be edited through its merge anchor. */
export function editExcelCell(table, rowId, columnId, { displayText, value, formulaSource, richText }) {
  if (!isSupported(table) || typeof displayText !== "string" || !validValue(value)) return null;
  if (richText !== undefined && (formulaSource !== undefined || !validRichText(richText)
    || richText.map(line => line.map(run => run.text).join("")).join("\n") !== displayText)) return null;
  if (formulaSource !== undefined && (typeof formulaSource !== "string" || !formulaSource.startsWith("=")
    || formulaSource.length > MAX_EXCEL_FORMULA_LENGTH || displayText !== "" || value !== null)) return null;
  const y = table.rows.findIndex(row => row.id === rowId);
  const x = table.columns.indexOf(columnId);
  if (y < 0 || x < 0) return null;
  const row = table.rows[y];
  const cell = row.cells[x];
  if (cell === null) {
    for (let r = 0; r <= y; r++) {
      for (let c = 0; c <= x; c++) {
        const anchor = table.rows[r].cells[c];
        if (anchor && r + (anchor.rowSpan ?? 1) > y && c + (anchor.colSpan ?? 1) > x) return null;
      }
    }
  }
  const rows = [...table.rows];
  rows[y] = { ...row, cells: [...row.cells] };
  rows[y].cells[x] = withCellValue(cell, displayText, value);
  if (richText !== undefined) rows[y].cells[x].richText = richText;
  if (formulaSource !== undefined) rows[y].cells[x].formula = bindExcelFormula(table, formulaSource);
  const edited = withRows(table, rows);
  return serializeExcelTable(edited) === null ? null : edited;
}

/** Apply explicit cell editor input. Clipboard text uses the separate literal paste path. */
export function editExcelCellInput(table, rowId, columnId, input, displayOptions) {
  if (typeof input !== "string" || !Array.isArray(table?.rows) || !Array.isArray(table?.columns)) return null;
  const row = table.rows.find(item => item.id === rowId);
  const cell = row?.cells[table.columns.indexOf(columnId)];
  const textFormat = cell?.numberFormat?.replaceAll("\\", "") === "@";
  if (input.startsWith("=") && !textFormat) {
    return editExcelCell(table, rowId, columnId, { displayText: "", value: null, formulaSource: input });
  }
  const escaped = input.startsWith("'=");
  let displayText = escaped ? input.slice(1) : input;
  let value = !escaped && !textFormat && isExcelNumber(input) ? { type: "number", raw: input } : null;
  if (displayOptions && cell?.numberFormat && (displayText || value)) {
    const result = value ? { type: 'number', value: Number(value.raw) } : { type: 'text', value: displayText };
    const formatted = formatExcelResult(result, cell, table.numberSeparators, displayOptions);
    if (formatted.supported) {
      if (!value && formatted.displayText !== displayText) value = { type: 'text', raw: displayText };
      displayText = formatted.displayText;
    }
  }
  return editExcelCell(table, rowId, columnId, { displayText, value });
}

function validRange(table, { r0, r1, c0, c1 }) {
  return isSupported(table) && [r0, r1, c0, c1].every(Number.isInteger)
    && r0 >= 0 && c0 >= 0 && r1 >= r0 && c1 >= c0 && r1 < table.rows.length && c1 < table.columns.length;
}

function includesWholeMerges(table, { r0, r1, c0, c1 }) {
  for (let r = 0; r <= r1; r++) {
    for (let c = 0; c <= c1; c++) {
      const cell = table.rows[r].cells[c];
      if (!cell) continue;
      const lastRow = r + (cell.rowSpan ?? 1) - 1;
      const lastColumn = c + (cell.colSpan ?? 1) - 1;
      if (lastRow >= r0 && lastColumn >= c0 && (r < r0 || c < c0 || lastRow > r1 || lastColumn > c1)) return false;
    }
  }
  return true;
}

/** Clear the values of the anchors in a worksheet rectangle, keeping all cell formatting. */
export function clearExcelRange(table, range) {
  if (!validRange(table, range)) return null;
  const { r0, r1, c0, c1 } = range;
  let changed = false;
  const rows = table.rows.map((row, y) => {
    if (y < r0 || y > r1) return row;
    let cells;
    for (let x = c0; x <= c1; x++) {
      const cell = row.cells[x];
      if (!cell || !(cell.displayText || cell.value || cell.richText || cell.formula)) continue;
      cells ??= [...row.cells];
      cells[x] = withCellValue(cell, "", null);
    }
    if (!cells) return row;
    changed = true;
    return { ...row, cells };
  });
  return changed ? withRows(table, rows) : table;
}

function validClipboardGrid(cells, allowsFormula = false) {
  const width = cells?.[0]?.length;
  return Array.isArray(cells) && validSize(cells.length, width)
    && validGrid(cells.map((row, i) => ({ id: `r${i}`, cells: row })), width, allowsFormula);
}

function copiedValue(cell, result, separators, displayOptions) {
  const displayText = excelCalculatedDisplay(result, cell, separators, displayOptions);
  const value = result.type === "number" ? { type: "number", raw: String(result.value) }
    : { type: "text", raw: displayText };
  return { displayText, value };
}

/** Copy the cells, excluding any neighbor covered only by the visual text overflow. */
export function copyExcelRange(table, range, displayOptions) {
  if (!validRange(table, range) || !includesWholeMerges(table, range)) return null;
  const { r0, r1, c0, c1 } = range;
  const cells = table.rows.slice(r0, r1 + 1).map(row => row.cells.slice(c0, c1 + 1));
  const formulas = cells.some(row => row.some(cell => cell?.formula));
  if (!validClipboardGrid(cells, formulas)) return null;
  const calculation = formulas || displayOptions ? calculateExcelTable(table) : null;
  const values = cells.map((row, r) => row.map((cell, c) => cell?.formula
    ? copiedValue(cell, calculation.getCell(r + r0, c + c0), table.numberSeparators, displayOptions)
    : cell && { displayText: displayOptions ? excelNumberDisplayCell(cell, calculation.getCell(r + r0, c + c0), table.numberSeparators, displayOptions).cell.displayText
      : cell.displayText, value: cell.value }));
  const data = JSON.stringify(formulas ? { version: 2, cells, values, r0, c0 } : { version: 1, cells });
  if (data.length > MAX_SOURCE_LENGTH) return null;
  return { data, text: clipboardTableText(values.map(row => row.map(cell => cell?.displayText ?? ""))) };
}

export function pasteCopiedExcelRange(table, rowId, columnId, data, { valuesOnly = false } = {}) {
  if (typeof data !== "string" || data.length > MAX_SOURCE_LENGTH) return { error: "source" };
  let payload;
  try {
    payload = JSON.parse(data);
  } catch {
    return { error: "source" };
  }
  const formulas = payload?.version === 2;
  if ((!formulas && payload?.version !== 1) || !validClipboardGrid(payload.cells, formulas)) return { error: "source" };
  const { cells, r0, c0, values } = payload;
  if (!formulas) {
    return replaceExcelRange(table, rowId, columnId, cells.length, cells[0].length, valuesOnly, () => cells);
  }
  if (!isSupported(table) || !Number.isInteger(r0) || r0 < 0 || r0 + cells.length > MAX_ROWS
    || !Number.isInteger(c0) || c0 < 0 || c0 + cells[0].length > MAX_COLS
    || !validClipboardGrid(values) || values.length !== cells.length || values[0].length !== cells[0].length) {
    return { error: "source" };
  }
  const y = table.rows.findIndex(row => row.id === rowId);
  const x = table.columns.indexOf(columnId);
  return replaceExcelRange(table, rowId, columnId, cells.length, cells[0].length, valuesOnly, () =>
    valuesOnly ? values : cells.map((row, r) => row.map((cell, c) => cell?.formula ? {
      ...cell, formula: copyExcelFormula(table, cell.formula, r + r0, c + c0, r + y, c + x),
    } : cell)));
}

/** Repeat the first row or column while keeping the selection's existing merge layout. */
export function fillExcelRange(table, range, direction) {
  if (!validRange(table, range) || !["down", "right"].includes(direction)) return { error: "source" };
  if (!includesWholeMerges(table, range)) return { error: "merge" };
  const { r0, r1, c0, c1 } = range;
  const down = direction === "down";
  if (down ? r0 === r1 : c0 === c1) return { table };
  const rows = [...table.rows];
  for (let r = r0; r <= r1; r++) {
    const cells = [...rows[r].cells];
    for (let c = c0; c <= c1; c++) {
      const from = table.rows[down ? r0 : r].cells[down ? c : c0];
      const to = cells[c];
      if ((from?.rowSpan ?? 1) !== (to?.rowSpan ?? 1)
        || (from?.colSpan ?? 1) !== (to?.colSpan ?? 1)) return { error: "merge" };
      cells[c] = from?.formula && (down ? r !== r0 : c !== c0) ? {
        ...from,
        formula: copyExcelFormula(table, from.formula, down ? r0 : r, down ? c : c0, r, c),
      } : from;
    }
    rows[r] = { ...rows[r], cells };
  }
  return { table: withRows(table, rows) };
}

/** Replace a rectangle of cells without resizing the destination or changing its IDs. */
export function pasteExcelRange(table, rowId, columnId, block, { valuesOnly = false } = {}) {
  if (!block?.excel || !Array.isArray(block.rows) || block.truncated) return { error: "source" };
  return replaceExcelRange(table, rowId, columnId, block.rows.length, block.cols, valuesOnly, ids =>
    excelTableFromPaste(block, ids)?.rows.map(row => row.cells));
}

/** Import a rectangular clipboard range as literal display strings without inferring numbers. */
export function pasteExcelTextRange(table, rowId, columnId, text) {
  if (text.length > MAX_SOURCE_LENGTH) return { error: "source" };
  const grid = parseClipboardTable(text, MAX_CELLS);
  const width = grid?.[0].length;
  if (!width || grid.some(row => row.length !== width)) return { error: "source" };
  if (grid.length === 1 && width === 1) return { error: "single-cell" };
  return replaceExcelRange(table, rowId, columnId, grid.length, width, true, () =>
    grid.map(row => row.map(displayText => displayText ? { displayText, value: null } : null)));
}

function replaceExcelRange(table, rowId, columnId, height, width, valuesOnly, readCells) {
  if (!isSupported(table)) return { error: "source" };
  const y = table.rows.findIndex(row => row.id === rowId);
  const x = table.columns.indexOf(columnId);
  if (!validSize(height, width)) return { error: "source" };
  const bottom = y + height;
  const right = x + width;
  if (y < 0 || x < 0 || bottom > table.rows.length || right > table.columns.length) {
    return { error: "bounds" };
  }
  const covered = valuesOnly ? new Uint8Array(height * width) : null;
  for (let r = 0; r < bottom; r++) {
    for (let c = 0; c < right; c++) {
      const cell = table.rows[r].cells[c];
      if (!cell) continue;
      const endRow = r + (cell.rowSpan ?? 1);
      const endColumn = c + (cell.colSpan ?? 1);
      if (endRow > y && endColumn > x && (r < y || c < x || endRow > bottom || endColumn > right)) {
        return { error: "merge" };
      }
      if (!covered || r < y || c < x) continue;
      for (let ry = r; ry < endRow; ry++) {
        for (let cx = c; cx < endColumn; cx++) {
          if (ry !== r || cx !== c) covered[(ry - y) * width + cx - x] = 1;
        }
      }
    }
  }
  const source = readCells({
    id: table.id,
    rowIds: table.rows.slice(y, bottom).map(row => row.id),
    columnIds: table.columns.slice(x, right),
  });
  if (!source) return { error: "source" };
  const rows = [...table.rows];
  for (const [offset, row] of source.entries()) {
    const destination = rows[y + offset];
    const cells = [...destination.cells];
    for (const [c, cell] of row.entries()) {
      if (!valuesOnly) {
        cells[x + c] = cell;
      } else if (covered[offset * width + c]) {
        if (cell?.displayText || cell?.value) return { error: "merge" };
      } else if (cell || cells[x + c]) {
        cells[x + c] = withCellValue(cells[x + c], cell?.displayText ?? "", cell?.value ?? null);
      }
    }
    rows[y + offset] = { ...destination, cells };
  }
  return { table: withRows(table, rows) };
}

export function readExcelTable(markdown, id) {
  return isExcelTableId(id) ? findBlock(segment(markdown), id)?.table ?? null : null;
}

export function serializeExcelTable(table, eol = "\n") {
  if (!isSupported(table) || !["\n", "\r\n", "\r"].includes(eol)) return null;
  const json = JSON.stringify(table, null, 2).replaceAll("\n", eol);
  const source = ["```mi-excel-table", json, "```"].join(eol);
  return source.length <= MAX_SOURCE_LENGTH ? source : null;
}

/** Replace one unambiguous table with the same ID, preserving every other block and separator. */
export function replaceExcelTable(markdown, id, replacement) {
  if (!isExcelTableId(id) || replacement?.id !== id) return null;
  const document = segment(markdown);
  const match = findBlock(document, id);
  if (!match) return null;
  const eol = match.block.src.match(/\r\n?|\n/)[0];
  const source = serializeExcelTable(replacement, eol);
  if (source === null) return null;
  match.block.src = source;
  return joinBlocks(document);
}
