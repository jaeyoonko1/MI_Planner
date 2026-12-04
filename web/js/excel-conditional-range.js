function columnName(index) {
  let result = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    result = String.fromCharCode(65 + (n - 1) % 26) + result;
  }
  return result;
}

export function excelConditionalAddress(row, column) {
  return columnName(column) + (row + 1);
}

function coordinate(address) {
  const match = /^\$?([A-Z]{1,2})\$?([1-9]\d{0,3})$/.exec(address);
  if (!match) return null;
  const column = [...match[1]].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0);
  return [Number(match[2]) - 1, column - 1];
}

function intervals(indices) {
  const result = [];
  for (const index of indices) {
    const last = result.at(-1);
    if (last && index === last[1] + 1) last[1] = index;
    else result.push([index, index]);
  }
  return result;
}

export function excelConditionalRangeLabel(table, { rowIds, columnIds }) {
  const rows = new Set(rowIds);
  const columns = new Set(columnIds);
  const rowRuns = intervals(table.rows.flatMap((row, index) => rows.has(row.id) ? [index] : []));
  const colRuns = intervals(table.columns.flatMap((col, index) => columns.has(col) ? [index] : []));
  return rowRuns.flatMap(([r0, r1]) => colRuns.map(([c0, c1]) => {
    const first = excelConditionalAddress(r0, c0);
    return r0 === r1 && c0 === c1 ? first : first + ":" + excelConditionalAddress(r1, c1);
  })).join(", ");
}

/** Ranges remain the product of stable row and column IDs, even if sorting separates their runs. */
export function parseExcelConditionalRange(table, source) {
  if (source.length > 100000) return null;
  const columns = new Set();
  const rows = new Set();
  const cells = new Set();
  const width = table.columns.length;
  let scanned = 0;
  for (const token of source.toUpperCase().split(",")) {
    const corners = token.trim().split(/\s*:\s*/);
    if (corners.length > 2) return null;
    const start = coordinate(corners[0]);
    const finish = coordinate(corners[1] ?? corners[0]);
    if (!start || !finish) return null;
    const [r0, r1] = [start[0], finish[0]].sort((a, b) => a - b);
    const [c0, c1] = [start[1], finish[1]].sort((a, b) => a - b);
    if (r1 >= table.rows.length || c1 >= width) return null;
    scanned += (r1 - r0 + 1) * (c1 - c0 + 1);
    if (scanned > table.rows.length * width * 2) return null;
    for (let row = r0; row <= r1; row++) {
      rows.add(row);
      for (let column = c0; column <= c1; column++) {
        columns.add(column);
        cells.add(row * width + column);
      }
    }
  }
  if (rows.size * columns.size !== cells.size) return null;
  // A partial merge would be styled through its anchor outside the requested range.
  for (const [row, entry] of table.rows.entries()) {
    for (const [column, cell] of entry.cells.entries()) {
      const rowSpan = cell?.rowSpan ?? 1;
      const colSpan = cell?.colSpan ?? 1;
      if (rowSpan === 1 && colSpan === 1) continue;
      let selected = 0;
      for (let y = row; y < row + rowSpan; y++) {
        for (let x = column; x < column + colSpan; x++) {
          if (cells.has(y * width + x)) selected++;
        }
      }
      if (selected && selected !== rowSpan * colSpan) return null;
    }
  }
  return {
    rowIds: table.rows.flatMap((row, index) => rows.has(index) ? [row.id] : []),
    columnIds: table.columns.filter((_, index) => columns.has(index)),
  };
}
