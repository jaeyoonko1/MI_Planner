import { inspectExcelConditionalBlock, readExcelConditional } from "./excel-conditional-block.js";
import { createExcelConditionalStyles } from "./excel-conditional.js";
import { readExcelTable } from "./excel-table-block.js";

const overrideProperties = {
  "background-color": "fill",
  color: "ink",
  "font-weight": "weight",
};
const paintedCell = Object.values(overrideProperties).map(part => `td[data-excel-conditional-${part}]`).join(", ");

export function mountExcelConditionalStylesheet(owner = document) {
  const href = new URL("../css/excel-conditional.css", import.meta.url).href;
  if ([...owner.querySelectorAll("link[rel=stylesheet]")].some(link => link.href === href)) return;
  const link = owner.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  owner.head.append(link);
}

/** Supply this resolver to a grid renderer when its spill/layout logic needs conditional fills. */
export function excelConditionalOverlay(markdown, table, formulaAccess) {
  const { definition } = readExcelConditional(markdown, table.id);
  return definition && readExcelTable(markdown, table.id)
    ? createExcelConditionalStyles(table, definition.rules, formulaAccess) : undefined;
}

function paint(cell, styles) {
  for (const [key, part] of Object.entries(overrideProperties)) {
    const property = `--excel-conditional-${part}`;
    cell.toggleAttribute(`data-excel-conditional-${part}`, !!styles?.[key]);
    if (styles?.[key]) cell.style.setProperty(property, styles[key]);
    else cell.style.removeProperty(property);
  }
}

/**
 * Call with the complete current note after mounting a grid or replacing cells.
 * Preserve source styles and limit the overlay to visible, supported table IDs.
 */
export function refreshExcelConditional(root, markdown, formulaAccessForTable) {
  const selector = "[data-raw][data-excel-id]";
  const blocks = root.matches?.(selector) ? [root] : root.querySelectorAll(selector);
  const hasRules = markdown.includes("mi-excel-conditional");
  mountExcelConditionalStylesheet(root.ownerDocument ?? root);
  for (const block of blocks) {
    const grid = block.querySelector(":scope > .note-excel-grid");
    if (!grid) continue;
    const definition = hasRules && readExcelConditional(markdown, block.dataset.excelId).definition;
    const table = definition && readExcelTable(markdown, definition.tableId);
    if (!table || !definition.rules.some(rule => rule.enabled)) {
      for (const cell of grid.querySelectorAll(paintedCell)) paint(cell, null);
      continue;
    }
    const overlay = createExcelConditionalStyles(table, definition.rules, formulaAccessForTable?.(table));
    const rowIndices = new Map(table.rows.map((row, index) => [row.id, index]));
    for (const cell of grid.querySelectorAll("td[data-excel-row][data-excel-x]")) {
      const row = rowIndices.get(cell.dataset.excelRow);
      const column = Number(cell.dataset.excelX);
      const style = row !== undefined && column >= 0 && column < table.columns.length ? overlay(row, column) : null;
      paint(cell, style);
    }
  }
  for (const block of root.querySelectorAll('[data-raw][data-k="code"]:not([data-excel-id])')) {
    const definition = inspectExcelConditionalBlock({ kind: "code", src: block.dataset.src });
    const live = definition && readExcelTable(markdown, definition.tableId)
      && readExcelConditional(markdown, definition.tableId).status === "ready";
    block.toggleAttribute("data-excel-conditional-metadata", !!live);
  }
}
