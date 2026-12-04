import { editExcelCellInput, resizeExcelAxis, serializeExcelTable } from './excel-table-block.js';
import { isExcelStyle, isExcelDimension } from './paste-excel.js';

export function columnName(index) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

function validRange(table, range) {
  return serializeExcelTable(table) !== null && range
    && ['r0', 'r1', 'c0', 'c1'].every(k => Number.isInteger(range[k]))
    && range.r0 >= 0 && range.c0 >= 0 && range.r1 >= range.r0 && range.c1 >= range.c0
    && range.r1 < table.rows.length && range.c1 < table.columns.length;
}

export function rangeAnchors(table, range) {
  if (!validRange(table, range)) return null;
  const anchors = [];
  for (let r = 0; r <= range.r1; r++) for (let c = 0; c <= range.c1; c++) {
    const cell = table.rows[r].cells[c];
    if (!cell) continue;
    const bottom = r + (cell.rowSpan ?? 1) - 1, right = c + (cell.colSpan ?? 1) - 1;
    if (bottom < range.r0 || right < range.c0) continue;
    if (r < range.r0 || c < range.c0 || bottom > range.r1 || right > range.c1) return null;
    anchors.push([r, c]);
  }
  return anchors;
}

export function formatExcelRange(table, range, patch, { clear = false } = {}) {
  const anchors = rangeAnchors(table, range);
  if (!anchors || !patch || !Object.entries(patch).every(([k, v]) => v === null || isExcelStyle(k, v))) return { error: 'style' };
  const next = structuredClone(table);
  // Blank, uncovered cells also receive the selected format.
  const covered = new Set();
  for (const [r, c] of anchors) {
    const cell = table.rows[r].cells[c];
    for (let y = r; y < r + (cell.rowSpan ?? 1); y++) for (let x = c; x < c + (cell.colSpan ?? 1); x++) covered.add(`${y}:${x}`);
  }
  const positions = [...anchors];
  for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) {
    if (!covered.has(`${r}:${c}`)) positions.push([r, c]);
  }
  for (const [r, c] of positions) {
    const cell = next.rows[r].cells[c] ?? { displayText: '', value: null };
    const styles = clear ? {} : { ...cell.styles };
    if (Object.hasOwn(patch, 'text-decoration-line')) { delete styles['text-decoration']; delete styles['text-underline-style']; }
    for (const [k, v] of Object.entries(patch)) { if (v === null) delete styles[k]; else styles[k] = v; }
    cell.styles = styles;
    if (clear) {
      delete cell.richText; delete cell.fillPattern; delete cell.numberFormat;
    } else if (cell.richText) {
      // The renderer paints run decorations separately from the cell, so propagate typography.
      cell.richText = cell.richText.map(line => line.map(run => {
        const styles = { ...run.styles };
        if (Object.hasOwn(patch, 'text-decoration-line')) { delete styles['text-decoration']; delete styles['text-underline-style']; }
        for (const [k, v] of Object.entries(patch)) {
          if (!/^(?:font-|color$|text-decoration|text-underline-style)/.test(k)) continue;
          if (v === null) delete styles[k]; else styles[k] = v;
        }
        return { ...run, styles };
      }));
    }
    next.rows[r].cells[c] = cell;
  }
  return serializeExcelTable(next) ? { table: next } : { error: 'limit' };
}

export function mergeExcelRange(table, range, { unmerge = false, center = false } = {}) {
  const anchors = rangeAnchors(table, range);
  if (!anchors) return { error: 'merge' };
  const next = structuredClone(table);
  if (unmerge) {
    for (const [r, c] of anchors) {
      const cell = next.rows[r].cells[c];
      const { rowSpan = 1, colSpan = 1 } = cell;
      for (let y = r; y < r + rowSpan; y++) for (let x = c; x < c + colSpan; x++) {
        if (y !== r || x !== c) next.rows[y].cells[x] = { displayText: '', value: null, styles: { ...cell.styles } };
      }
      delete cell.rowSpan; delete cell.colSpan;
    }
  } else {
    if (anchors.some(([r, c]) => (r !== range.r0 || c !== range.c0)
      && (table.rows[r].cells[c].displayText !== '' || table.rows[r].cells[c].value !== null || table.rows[r].cells[c].formula))) return { error: 'content' };
    const first = next.rows[range.r0].cells[range.c0] ?? { displayText: '', value: null };
    for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) next.rows[r].cells[c] = null;
    first.rowSpan = range.r1 - range.r0 + 1; first.colSpan = range.c1 - range.c0 + 1;
    if (center) first.styles = { ...first.styles, 'text-align': 'center' };
    next.rows[range.r0].cells[range.c0] = first;
  }
  return serializeExcelTable(next) ? { table: next } : { error: 'limit' };
}

export function sizeExcelRange(table, range, axis, size) {
  if (!validRange(table, range) || !['row', 'column'].includes(axis) || !isExcelDimension(size) || parseFloat(size) <= 0) return { error: 'size' };
  const next = structuredClone(table);
  if (axis === 'row') for (let r = range.r0; r <= range.r1; r++) {
    next.rows[r].height = size;
    for (const cell of next.rows[r].cells) if (cell) delete cell.height;
  }
  else {
    next.columnWidths = { ...next.columnWidths };
    for (let c = range.c0; c <= range.c1; c++) next.columnWidths[next.columns[c]] = size;
  }
  return serializeExcelTable(next) ? { table: next } : { error: 'limit' };
}

export function aggregateExcelRange(table, range, fn, newRowId) {
  if (!rangeAnchors(table, range) || !['SUM', 'AVERAGE', 'COUNT', 'MIN', 'MAX'].includes(fn)) return { error: 'range' };
  const row = range.r1 + 1, column = range.c0;
  let next = table;
  if (row === table.rows.length) next = resizeExcelAxis(table, { axis: 'row', index: row, count: 1, ids: [newRowId] }).table;
  if (!next) return { error: 'limit' };
  const cell = next.rows[row].cells[column];
  if (cell && (cell.displayText !== '' || cell.value !== null || cell.formula)) return { error: 'destination' };
  const source = `=${fn}(${columnName(range.c0)}${range.r0 + 1}:${columnName(range.c1)}${range.r1 + 1})`;
  const updated = editExcelCellInput(next, next.rows[row].id, next.columns[column], source);
  return updated ? { table: updated } : { error: 'merge' };
}
