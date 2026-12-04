import { inspectExcelTableBlock, isExcelTableId, readExcelTable } from "./excel-table-block.js";
import { joinBlocks, segment } from "./mdblocks.js";

const FENCE = "mi-excel-conditional";
const OPEN = /^(`{3,}|~{3,})mi-excel-conditional[ \t]*$/;
const RECORD_LIMIT = 512 * 1024;
const COLOR = /^#[0-9a-f]{6}$/i;
const comparisons = ["eq", "ne", "gt", "gte", "lt", "lte", "between", "notBetween"];
const isRecord = value => Object.getPrototypeOf(value ?? false) === Object.prototype;
const only = (value, keys) => isRecord(value) && Object.keys(value).every(key => keys.includes(key));

export const MAX_EXCEL_CONDITIONAL_RULES = 64;

function validIds(ids, max) {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= max
    && new Set(ids).size === ids.length && [...ids].every(isExcelTableId);
}

function validCondition(condition) {
  switch (condition?.kind) {
    case "number": {
      if (!only(condition, ["kind", "operator", "operands"]) || !comparisons.includes(condition.operator)
        || !Array.isArray(condition.operands)) return false;
      const interval = ["between", "notBetween"].includes(condition.operator);
      const { operands } = condition;
      return operands.length === (interval ? 2 : 1) && [...operands].every(Number.isFinite)
        && (!interval || operands[0] <= operands[1]);
    }
    case "text":
      return only(condition, ["kind", "operator", "text"]) && ["eq", "contains"].includes(condition.operator)
        && typeof condition.text === "string" && condition.text.length > 0 && condition.text.length <= 256;
    case "blank":
    case "error":
      return only(condition, ["kind"]);
    case "formula":
      return only(condition, ["kind", "formula"]) && typeof condition.formula === "string"
        && /^=[^\r\n]+$/.test(condition.formula) && condition.formula.length <= 4096;
    default:
      return false;
  }
}

export function isExcelConditionalRule(rule) {
  return only(rule, ["id", "rowIds", "columnIds", "condition", "style", "enabled", "stopIfTrue"])
    && isExcelTableId(rule.id) && validIds(rule.rowIds, 1000) && validIds(rule.columnIds, 60)
    && rule.rowIds.length * rule.columnIds.length <= 10000
    && typeof rule.enabled === "boolean" && typeof rule.stopIfTrue === "boolean"
    && validCondition(rule.condition)
    && only(rule.style, ["background-color", "color", "font-weight"])
    && Object.keys(rule.style).length > 0
    && Object.entries(rule.style).every(([key, value]) =>
      key === "font-weight" ? value === "bold" : typeof value === "string" && COLOR.test(value));
}

function validDefinition(value) {
  return only(value, ["version", "tableId", "rules"]) && value.version === 1 && isExcelTableId(value.tableId)
    && Array.isArray(value.rules) && value.rules.length <= MAX_EXCEL_CONDITIONAL_RULES
    && [...value.rules].every(isExcelConditionalRule)
    && new Set(value.rules.map(rule => rule.id)).size === value.rules.length;
}

function readPayload(block) {
  if (block.kind !== "code") return null;
  const match = OPEN.exec(block.src.split(/\r\n?|\n/, 1)[0]);
  if (!match) return null;
  const lines = block.src.split(/\r\n?|\n/);
  if (lines.length < 3) return null;
  const close = new RegExp(`^ {0,3}\\${match[1][0]}{${match[1].length},}[ \\t]*$`);
  if (!close.test(lines.at(-1))) return null;
  try {
    return JSON.parse(lines.slice(1, -1).join("\n"));
  } catch {
    return null;
  }
}

export function inspectExcelConditionalBlock(block) {
  if (typeof block?.src !== "string" || block.src.length > RECORD_LIMIT) return null;
  const definition = readPayload(block);
  return validDefinition(definition) ? definition : null;
}

export function serializeExcelConditional(definition, eol = "\n") {
  if (!validDefinition(definition) || !["\n", "\r\n", "\r"].includes(eol)) return null;
  const source = ["```" + FENCE, JSON.stringify(definition), "```"].join(eol);
  return source.length <= RECORD_LIMIT ? source : null;
}

function findDefinition(document, tableId) {
  let entry = null;
  for (const block of document.blocks) {
    const definition = readPayload(block);
    if (definition?.tableId !== tableId) continue;
    if (entry || block.src.length > RECORD_LIMIT || !validDefinition(definition)) return { status: "unsupported" };
    entry = { status: "ready", block, definition };
  }
  return entry ?? { status: "empty" };
}

/** Keep the table identity even for readable future versions, so they reserve their existing slot. */
export function readExcelConditional(markdown, tableId) {
  if (!isExcelTableId(tableId)) return { status: "unsupported" };
  const { status, definition } = findDefinition(segment(markdown), tableId);
  return definition ? { status, definition } : { status };
}

/** Commit against the current note and keep all other block bytes and line endings. */
export function replaceExcelConditional(markdown, tableId, rules) {
  if (!readExcelTable(markdown, tableId)) return null;
  const document = segment(markdown);
  const entry = findDefinition(document, tableId);
  if (entry.status === "unsupported") return null;
  const tableBlock = document.blocks.find(block => inspectExcelTableBlock(block)?.id === tableId);
  const target = entry.block ?? tableBlock;
  const eol = target.src.match(/\r\n?|\n/)[0];
  const definition = { version: 1, tableId, rules };
  const source = serializeExcelConditional(definition, eol);
  if (source === null) return null;
  if (entry.block) {
    if (!rules.length) {
      const index = document.blocks.indexOf(entry.block);
      const previous = document.blocks[index - 1];
      if (previous === tableBlock && previous.gap === eol.repeat(2)) {
        previous.gap = "";
      }
      entry.block.src = "";
    } else {
      entry.block.src = source;
    }
  } else if (rules.length) {
    tableBlock.src += eol.repeat(2) + source;
  }
  const updated = joinBlocks(document);
  const found = readExcelConditional(updated, tableId);
  return found.status === (rules.length ? "ready" : "empty") ? updated : null;
}

/** Whole-table copy remaps only live row/column IDs and assigns new rule identities. */
export function copyExcelConditional(definition, source, destination, newId) {
  if (!validDefinition(definition) || definition.tableId !== source.id || source.id === destination.id
    || source.rows.length !== destination.rows.length || source.columns.length !== destination.columns.length) return null;
  const rows = new Map(source.rows.map((row, index) => [row.id, destination.rows[index].id]));
  const columns = new Map(source.columns.map((id, index) => [id, destination.columns[index]]));
  const rules = definition.rules.flatMap(rule => {
    if (rule.condition.kind === "formula" && (!rows.has(rule.rowIds[0]) || !columns.has(rule.columnIds[0]))) return [];
    const rowIds = rule.rowIds.filter(id => rows.has(id)).map(id => rows.get(id));
    const columnIds = rule.columnIds.filter(id => columns.has(id)).map(id => columns.get(id));
    return rowIds.length && columnIds.length ? [{ ...structuredClone(rule), id: newId(), rowIds, columnIds }] : [];
  });
  const copied = { version: 1, tableId: destination.id, rules };
  return validDefinition(copied) ? copied : null;
}
