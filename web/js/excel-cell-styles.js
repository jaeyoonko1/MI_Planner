import { readExcelTable, replaceExcelTable } from "./excel-table-block.js";
import { isExcelFillPattern } from "./paste-excel.js";

export const cellStyles = {
  neutral: ["기본", "#ffffff", "#263448", "normal"],
  accent: ["강조", "#dbeafe", "#173c74", "bold"],
  good: ["양호", "#d8f3e7", "#15553d", "normal"],
  attention: ["주의", "#fff0cc", "#624408", "bold"],
};
export const tableStyles = {
  blue: ["청색", "#264b76", "#eaf1f9"],
  teal: ["청록", "#245851", "#e7f3ee"],
  slate: ["회색", "#414b59", "#edf0f3"],
};

const sides = ["top", "right", "bottom", "left"];
const positions = [...sides, "horizontal", "vertical"];
const hex = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

function validate(action) {
  switch (action?.kind) {
    case "table": return Object.hasOwn(tableStyles, action.preset) && typeof action.header === "boolean" && typeof action.bands === "boolean";
    case "cell": return Object.hasOwn(cellStyles, action.preset);
    case "pattern": return action.pattern === "none" || (hex(action.color) && isExcelFillPattern(action.pattern, action.color));
    case "border": return Array.isArray(action.positions) && action.positions.length > 0
      && action.positions.every(position => positions.includes(position)) && hex(action.color)
      && ["solid", "dotted", "dashed", "double", "none"].includes(action.line) && [1, 2, 3].includes(action.width);
    case "clear": return ["all", "border", "fill", "text"].includes(action.target);
    default: return false;
  }
}

function selection(table, ranges) {
  const height = table.rows.length, width = table.columns.length;
  const mask = Array.from({ length: height }, () => new Uint8Array(width));
  if (!Array.isArray(ranges) || !ranges.length) return null;
  for (const range of ranges) {
    if (!range) return null;
    const { r0, r1, c0, c1 } = range;
    if (![r0, r1, c0, c1].every(Number.isInteger) || r0 < 0 || c0 < 0
      || r0 > r1 || c0 > c1 || r1 >= height || c1 >= width) return null;
    for (let y = r0; y <= r1; y++) mask[y].fill(1, c0, c1 + 1);
  }
  const anchors = [];
  for (const [r, row] of table.rows.entries()) for (const [c, cell] of row.cells.entries()) {
    if (!cell && mask[r][c] !== 1) continue;
    const bottom = r + (cell?.rowSpan ?? 1) - 1, right = c + (cell?.colSpan ?? 1) - 1;
    let selected = false;
    for (let y = r; y <= bottom && !selected; y++) selected = mask[y].subarray(c, right + 1).includes(1);
    if (!selected) continue;
    for (let y = r; y <= bottom; y++) mask[y].fill(2, c, right + 1);
    anchors.push({ r, c, bottom, right });
  }
  const starts = new Int32Array(width).fill(-1);
  let index = 0;
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      if (!mask[r][c]) starts[c] = -1;
      else if (starts[c] < 0) starts[c] = r;
    }
    while (index < anchors.length && anchors[index].r === r) {
      const anchor = anchors[index++];
      anchor.start = starts[anchor.c];
    }
  }
  return { mask, anchors };
}

function borderPatch({ r, c, bottom, right }, mask, action) {
  const patch = {};
  for (const side of sides) {
    const horizontal = side === "top" || side === "bottom";
    const outside = horizontal ? (side === "top" ? r - 1 : bottom + 1) : (side === "left" ? c - 1 : right + 1);
    const start = horizontal ? c : r, end = horizontal ? right : bottom;
    let count = 0;
    for (let i = start; i <= end; i++) {
      const inside = horizontal ? mask[outside]?.[i] : mask[i]?.[outside];
      if (action.positions.includes(inside ? (horizontal ? "horizontal" : "vertical") : side)) count++;
    }
    // A merged cell stores only one stroke per entire edge.
    if (count && count !== end - start + 1) return null;
    if (count) patch["border-" + side] = action.line === "none" ? "none"
      : [action.line === "double" ? Math.max(3, action.width) : action.width, "px ", action.line, " ", action.color].join("");
  }
  return patch;
}

function paint(cell, fill, color, weight) {
  const patch = { "background-color": fill, color, "font-weight": weight };
  Object.assign(cell.styles, patch);
  delete cell.fillPattern;
  for (const line of cell.richText ?? []) for (const run of line) {
    for (const key of Object.keys(patch)) delete run.styles[key];
  }
}

function clear(cell, target) {
  for (const key of Object.keys(cell.styles)) {
    if (target === "all" || (target === "fill" && key === "background-color")
      || (target === "border" && /^border(?:-|$)/.test(key))
      || (target === "text" && /^(font-|color$|text-decoration|text-underline)/.test(key))) delete cell.styles[key];
  }
  if (target === "all" || target === "fill") {
    delete cell.fillPattern;
    for (const line of cell.richText ?? []) for (const run of line) delete run.styles["background-color"];
  }
  if (target === "all") { delete cell.richText; delete cell.numberFormat; }
  if (target === "text") for (const line of cell.richText ?? []) for (const run of line) {
    for (const key of Object.keys(run.styles)) if (/^(font-|color$|text-decoration|text-underline)/.test(key)) delete run.styles[key];
  }
}

/** Apply one action to a union of rectangles in a validated, base-layer table. */
export function applyExcelCellStyles(table, ranges, action) {
  if (!validate(action)) return { error: "action" };
  const selected = selection(table, ranges);
  if (!selected) return { error: "range" };
  const next = { ...table, rows: table.rows.map(row => ({ ...row, cells: row.cells.slice() })) };
  for (const anchor of selected.anchors) {
    const { r, c } = anchor;
    const original = next.rows[r].cells[c];
    const cell = original ? structuredClone(original) : { displayText: "", value: null };
    cell.styles ??= {};
    if (action.kind === "border") {
      const patch = borderPatch(anchor, selected.mask, action);
      if (!patch) return { error: "partial-edge" };
      if (Object.keys(patch).length && Object.hasOwn(cell.styles, "border")) {
        for (const side of sides) cell.styles["border-" + side] ??= cell.styles.border;
        delete cell.styles.border;
      }
      Object.assign(cell.styles, patch);
    } else if (action.kind === "cell") {
      paint(cell, ...cellStyles[action.preset].slice(1));
    } else if (action.kind === "table") {
      const [, head, stripe] = tableStyles[action.preset];
      const start = anchor.start;
      const header = action.header && r === start;
      const band = action.bands && (r - start - Number(action.header)) % 2 === 0;
      paint(cell, header ? head : band ? stripe : "#ffffff", header ? "#ffffff" : "#263448", header ? "bold" : "normal");
    } else if (action.kind === "clear") clear(cell, action.target);
    else if (action.pattern === "none") delete cell.fillPattern;
    else cell.fillPattern = { pattern: action.pattern, foreground: action.color };
    if (!Object.keys(cell.styles).length) delete cell.styles;
    if (original || cell.styles || cell.fillPattern) next.rows[r].cells[c] = cell;
  }
  return { table: next };
}

/** Stage all table replacements before the caller makes a single document commit. */
export function styleExcelDocument(markdown, targets, action) {
  if (!Array.isArray(targets) || !targets.length) return { error: "range" };
  let after = markdown;
  const byId = new Map();
  for (const { tableId, range } of targets) {
    if (!byId.has(tableId)) byId.set(tableId, []);
    byId.get(tableId).push(range);
  }
  for (const [id, ranges] of byId) {
    const source = readExcelTable(after, id);
    if (!source) return { error: "table" };
    const result = applyExcelCellStyles(source, ranges, action);
    if (result.error) return result;
    if (JSON.stringify(result.table) === JSON.stringify(source)) continue;
    after = replaceExcelTable(after, id, result.table);
    if (after === null) return { error: "table" };
  }
  return { markdown: after };
}
