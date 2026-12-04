import { joinBlocks, segment } from "./mdblocks.js";
import { inspectExcelTableBlock, isExcelTableId, readExcelTable } from "./excel-table-block.js";
import { isExcelChartSource, readExcelChartData, resolveExcelChartData } from "./excel-chart-data.js";

const OPEN = /^(`{3,}|~{3,})mi-excel-chart[ \t]*$/;
const CHART_KINDS = ["bar", "line", "scatter"];
const MAX_BLOCK_LENGTH = 128 * 1024;
export const EXCEL_CHART_LABEL_LIMIT = 120;

function validPresentation(presentation) {
  return Object.getPrototypeOf(presentation ?? false) === Object.prototype
    && Object.keys(presentation).length === 3
    && ["title", "xTitle", "yTitle"].every(key => Object.hasOwn(presentation, key)
      && typeof presentation[key] === "string" && presentation[key].length <= EXCEL_CHART_LABEL_LIMIT);
}

function validChart(chart) {
  return Object.getPrototypeOf(chart ?? false) === Object.prototype
    && Object.keys(chart).every(key => ["version", "id", "kind", "source", "presentation"].includes(key))
    && (chart.version === 1 && !Object.hasOwn(chart, "presentation")
      || chart.version === 2 && validPresentation(chart.presentation))
    && isExcelTableId(chart.id) && CHART_KINDS.includes(chart.kind)
    && isExcelChartSource(chart.source)
    && chart.source.xAxis === (chart.kind === "scatter" ? "number" : "category");
}

/** Unsupported definitions still reserve their ID. */
export function inspectExcelChartBlock(block) {
  const payload = readPayload(block);
  return isExcelTableId(payload?.id) ? {
    id: payload.id, definition: validChart(payload) ? payload : null,
  } : null;
}

export function isExcelChartFence(block) {
  return block.kind === "code" && OPEN.test(block.src.split(/\r\n?|\n/, 1)[0]);
}

function readPayload(block) {
  if (block.kind !== "code" || block.src.length > MAX_BLOCK_LENGTH) return null;
  const lines = block.src.split(/\r\n?|\n/);
  const match = OPEN.exec(lines[0]);
  if (!match || lines.length < 3) return null;
  const close = new RegExp(`^ {0,3}\\${match[1][0]}{${match[1].length},}[ \\t]*$`);
  if (!close.test(lines.at(-1))) return null;
  try {
    return JSON.parse(lines.slice(1, -1).join("\n"));
  } catch {
    return null;
  }
}

export function serializeExcelChart(chart, eol = "\n") {
  if (!validChart(chart) || !["\n", "\r\n", "\r"].includes(eol)) return null;
  const json = JSON.stringify(chart, null, 2).replaceAll("\n", eol);
  const block = ["```mi-excel-chart", json, "```"].join(eol);
  return block.length <= MAX_BLOCK_LENGTH ? block : null;
}

function findChart(document, id) {
  let match = null;
  for (const block of document.blocks) {
    const definition = readPayload(block);
    if (definition?.id !== id) continue;
    if (match) return null;
    match = { block, definition };
  }
  return match && validChart(match.definition) ? match : null;
}

/** A chart stores references only. Resolve its data anew against the whole note. */
export function readExcelChart(markdown, id) {
  if (!isExcelTableId(id)) return null;
  const match = findChart(segment(markdown), id);
  if (!match) return null;
  const { definition } = match;
  return { definition, data: readExcelChartData(markdown, definition.source) };
}

export function canInsertExcelChart(markdown, id) {
  return isExcelTableId(id) && !segment(markdown).blocks.some(block => readPayload(block)?.id === id);
}

/** Insert after the chart's own source table, retaining the existing separators. */
export function insertExcelChart(markdown, chart) {
  if (!validChart(chart) || !canInsertExcelChart(markdown, chart.id)) return null;
  const table = readExcelTable(markdown, chart.source.tableId);
  if (resolveExcelChartData(table, chart.source).status !== "ready") return null;
  const document = segment(markdown);
  const index = document.blocks.findIndex(block => inspectExcelTableBlock(block)?.id === chart.source.tableId);
  if (index < 0) return null;
  const anchor = document.blocks[index];
  const eol = anchor.src.match(/\r\n?|\n/)[0];
  const src = serializeExcelChart(chart, eol);
  if (!src) return null;
  document.blocks.splice(index + 1, 0, { kind: "code", src, gap: anchor.gap });
  anchor.gap = eol.repeat(2);
  return joinBlocks(document);
}

/** Replace one chart definition while retaining its ID and the rest of the note. */
export function replaceExcelChart(markdown, id, replacement) {
  if (!isExcelTableId(id) || replacement?.id !== id) return null;
  const document = segment(markdown);
  const match = findChart(document, id);
  if (!match) return null;
  const eol = match.block.src.match(/\r\n?|\n/)[0];
  const source = serializeExcelChart(replacement, eol);
  if (source === null) return null;
  match.block.src = source;
  return joinBlocks(document);
}

/** Delete only the target source. Keep every existing separator and neighboring block. */
export function removeExcelChart(markdown, id) {
  if (!isExcelTableId(id)) return null;
  const document = segment(markdown);
  const match = findChart(document, id);
  if (!match) return null;
  const index = document.blocks.indexOf(match.block);
  if (index > 0) document.blocks[index - 1].gap += match.block.gap;
  else document.pre += match.block.gap;
  document.blocks.splice(index, 1);
  return joinBlocks(document);
}

/** For a copied group only: remap every reference or leave the source definition untouched. */
export function copyExcelChart(chart, { id, tableId, rows, columns }, destinationMarkdown) {
  if (!validChart(chart) || id === chart.id || tableId === chart.source.tableId
    || !canInsertExcelChart(destinationMarkdown, id)) return null;
  const source = {
    ...chart.source, tableId,
    rowIds: chart.source.rowIds.map(key => rows.get(key)),
    xColumnId: columns.get(chart.source.xColumnId),
    yColumnIds: chart.source.yColumnIds.map(key => columns.get(key)),
  };
  if (chart.source.headerRowId != null) {
    source.headerRowId = rows.get(chart.source.headerRowId);
    if (source.headerRowId === undefined) return null;
  }
  const copy = { ...chart, id, source };
  return validChart(copy) ? copy : null;
}
