import assert from "node:assert/strict";
import test from "node:test";
import { excelConditionalCellValue, matchesExcelCondition, createExcelConditionalStyles } from "../js/excel-conditional.js";
import { copyExcelConditional, readExcelConditional, replaceExcelConditional, serializeExcelConditional } from "../js/excel-conditional-block.js";
import { excelConditionalRangeLabel, parseExcelConditionalRange } from "../js/excel-conditional-range.js";
import { excelConditionalOverlay } from "../js/excel-conditional-view.js";
import { copyExcelRange, copyExcelTable, editExcelCell, pasteCopiedExcelRange, readExcelTable, reorderExcelRows, resizeExcelAxis, serializeExcelTable } from "../js/excel-table-block.js";

test("numeric comparisons use the typed value and inclusive range endpoints", () => {
  const condition = { kind: "number", operator: "between", operands: [0.125, 0.5] };
  const value = excelConditionalCellValue({ displayText: "12,5%", value: { type: "number", raw: "0.125" } });
  assert.equal(matchesExcelCondition(condition, value), true);
  assert.equal(matchesExcelCondition(condition, { type: "number", value: 0.5 }), true);
  assert.equal(matchesExcelCondition(condition, { type: "number", value: 0 }), false);
  assert.equal(matchesExcelCondition(condition, { type: "text", value: "0.125" }), false);
});

test("text matching is case-insensitive and literal", () => {
  const comparison = { kind: "text", operator: "contains", text: "A.[" };
  assert.equal(matchesExcelCondition(comparison, { type: "text", value: "Batch a.[2]" }), true);
  assert.equal(matchesExcelCondition(comparison, { type: "text", value: "Batch ab[2]" }), false);
});

test("covered cells, blanks, typed error-like text, and errors remain distinct", () => {
  const blank = { kind: "blank" };
  const error = { kind: "error" };
  assert.equal(matchesExcelCondition(blank, null), false);
  assert.equal(matchesExcelCondition(blank, excelConditionalCellValue(null)), true);
  assert.equal(matchesExcelCondition(blank, excelConditionalCellValue({ displayText: "" })), true);
  assert.equal(matchesExcelCondition(blank, { type: "text", value: "" }), true);
  assert.equal(matchesExcelCondition(blank, { type: "text", value: " " }), false);
  assert.equal(matchesExcelCondition(error, excelConditionalCellValue({ displayText: "#REF!" })), false);
  assert.equal(matchesExcelCondition(error, { type: "error", value: "#REF!" }), true);
  assert.equal(matchesExcelCondition(error,
    excelConditionalCellValue({ displayText: "#REF!", value: { type: "text", raw: "#REF!" } })), false);
});

test("custom conditions delegate evaluation and accept a true result only", () => {
  const condition = { kind: "formula", formula: "=A1>0" };
  const value = { type: "number", value: 3 };
  assert.equal(matchesExcelCondition(condition, value), false);
  assert.equal(matchesExcelCondition(condition, value, formula => ({ type: "boolean", value: formula === "=A1>0" })), true);
  assert.equal(matchesExcelCondition(condition, value, () => true), false);
  assert.equal(matchesExcelCondition(condition, value, () => ({ type: "number", value: 1 })), false);
  assert.equal(matchesExcelCondition(condition, value, () => ({ type: "error", code: "#REF!" })), false);
});

const number = value => ({ displayText: String(value), value: { type: "number", raw: String(value) } });
const table = {
  version: 1, id: "values", columns: ["name", "reading", "notes"],
  rows: [
    { id: "first", cells: [number(1), { ...number(50), styles: { color: "#123456" } }, null] },
    { id: "second", cells: [number(2), number(40), null] },
    { id: "third", cells: [number(3), number(30), null] },
  ],
};
const baseRule = {
  id: "high", rowIds: ["first", "second"], columnIds: ["reading"],
  condition: { kind: "number", operator: "gt", operands: [35] },
  style: { "background-color": "#af2635" }, enabled: true, stopIfTrue: false,
};

test("rule fence insert, update and deletion retain table and surrounding mixed-EOL Markdown", () => {
  const original = "\r\n# Heading\r\n\r\n" + serializeExcelTable(table, "\r\n") + "\n\n<!-- another column -->\nNotes\n";
  const added = replaceExcelConditional(original, table.id, [baseRule]);
  assert.ok(added);
  assert.deepEqual(readExcelConditional(added, table.id).definition, { version: 1, tableId: table.id, rules: [baseRule] });
  assert.match(added, /mi-excel-conditional\r\n/);
  assert.deepEqual(readExcelTable(added, table.id), table);
  const changed = replaceExcelConditional(added, table.id, [{ ...baseRule, rowIds: ["first"], enabled: false }]);
  assert.equal(readExcelConditional(changed, table.id).definition.rules[0].enabled, false);
  assert.equal(replaceExcelConditional(changed, table.id, []), original);
});

test("unsupported or duplicate definitions reserve their table identity and remain untouched", () => {
  const document = serializeExcelTable(table);
  const good = serializeExcelConditional({ version: 1, tableId: table.id, rules: [baseRule] });
  const unsupported = good.replace('"version":1', '"version":2');
  for (const source of [document + "\n\n" + unsupported, [document, good, good].join("\n\n")]) {
    assert.deepEqual(readExcelConditional(source, table.id), { status: "unsupported" });
    assert.equal(replaceExcelConditional(source, table.id, [baseRule]), null);
  }
  assert.equal(replaceExcelConditional(good, table.id, [baseRule]), null);
  assert.equal(replaceExcelConditional([document, document].join("\n\n"), table.id, [baseRule]), null);
  assert.equal(replaceExcelConditional(document, table.id, [{ ...baseRule, style: { color: "red;display:none" } }]), null);
});

test("removing the source table leaves its rules inert and undo restores them by table ID", () => {
  const document = serializeExcelTable(table);
  const before = replaceExcelConditional(document, table.id, [baseRule]);
  const orphan = before.slice(document.length + 2);
  assert.equal(readExcelConditional(orphan, table.id).status, "ready");
  assert.equal(excelConditionalOverlay(orphan, table), undefined);
  assert.deepEqual(excelConditionalOverlay(before, table)(0, 1), baseRule.style);
});

test("render-time overlays update with values and preserve all original styles", () => {
  const originalStyles = table.rows[0].cells[1].styles;
  const low = {
    ...baseRule, id: "low", style: { "background-color": "#272722", "font-weight": "bold" },
  };
  assert.deepEqual(createExcelConditionalStyles(table, [baseRule, low])(0, 1), {
    "background-color": "#af2635", "font-weight": "bold",
  });
  assert.deepEqual(createExcelConditionalStyles(table, [{ ...baseRule, stopIfTrue: true }, low])(0, 1), baseRule.style);
  assert.deepEqual(createExcelConditionalStyles(table, [{ ...baseRule, enabled: false }, low])(0, 1), low.style);
  const changed = editExcelCell(table, "first", "reading", { displayText: "5", value: { type: "number", raw: "5" } });
  assert.deepEqual(createExcelConditionalStyles(changed, [baseRule, low])(0, 1), {});
  assert.strictEqual(table.rows[0].cells[1].styles, originalStyles);
  assert.deepEqual(originalStyles, { color: "#123456" });
});

test("priority uses typed calculated results and preserves a condition error code", () => {
  const error = { ...baseRule, id: "error", condition: { kind: "error" }, style: { color: "#ee1133" } };
  const custom = { ...baseRule, id: "custom", condition: { kind: "formula", formula: "=$A1>0" } };
  const seen = [];
  const read = createExcelConditionalStyles(table, [custom, error], {
    cellValue: row => row === 0 ? { type: "error", code: "#CYCLE!" } : { type: "number", value: 0 },
    evaluateFormula: (formula, { row, column, anchor }) => {
      assert.equal(formula, "=$A1>0");
      assert.deepEqual(anchor, { row: 0, column: 1 });
      assert.equal(column, 1);
      return row === 0 ? { type: "error", code: "#CYCLE!" } : { type: "boolean", value: true };
    },
    onFormulaError: code => seen.push(code),
  });
  assert.deepEqual(read(0, 1), { color: "#ee1133" });
  assert.deepEqual(read(1, 1), custom.style);
  assert.deepEqual(seen, ["#CYCLE!"]);
});

test("sort, insert and delete keep exact membership by ID and do not reactivate a missing anchor", () => {
  const sorted = reorderExcelRows(table, ["third", "first", "second"]);
  const inserted = resizeExcelAxis(sorted, { axis: "row", index: 2, count: 1, ids: ["new-row"] }).table;
  const removed = resizeExcelAxis(inserted, { axis: "row", index: 1, count: 1 }).table;
  assert.equal(excelConditionalRangeLabel(inserted, baseRule), "B2, B4");
  assert.deepEqual(parseExcelConditionalRange(inserted, "B2, B4"), { rowIds: ["first", "second"], columnIds: ["reading"] });
  assert.deepEqual(createExcelConditionalStyles(inserted, [baseRule])(2, 1), {});
  assert.deepEqual(createExcelConditionalStyles(removed, [baseRule])(2, 1), baseRule.style);
  const custom = { ...baseRule, condition: { kind: "formula", formula: "=A1>0" } };
  const seen = [];
  const overlay = createExcelConditionalStyles(removed, [custom], {
    evaluateFormula: () => assert.fail("missing anchor cannot be evaluated"),
    onFormulaError: code => seen.push(code),
  });
  assert.deepEqual(overlay(2, 1), {});
  assert.deepEqual(seen, ["#REF!"]);
});

test("whole-table copy remaps stable references with a fresh rule ID and no source mutation", () => {
  const definition = { version: 1, tableId: table.id, rules: [baseRule] };
  const destination = copyExcelTable(table, "", {
    id: "result", rowIds: ["a", "b", "c"], columnIds: ["d", "e", "f"],
  });
  const copied = copyExcelConditional(definition, table, destination, () => "new-rule");
  assert.deepEqual(copied, {
    version: 1, tableId: "result", rules: [{ ...baseRule, id: "new-rule", rowIds: ["a", "b"], columnIds: ["e"] }],
  });
  assert.deepEqual(definition.rules[0], baseRule);
});

test("range copy retains base formatting and values-only paste retains the destination formatting", () => {
  const styled = { ...baseRule, style: { color: "#ee1133" } };
  const source = replaceExcelConditional(serializeExcelTable(table), table.id, [styled]);
  const current = readExcelTable(source, table.id);
  assert.deepEqual(createExcelConditionalStyles(current, [styled])(0, 1), { color: "#ee1133" });
  const copied = copyExcelRange(current, { r0: 0, r1: 0, c0: 1, c1: 1 });
  assert.equal(copied.text, "50");
  assert.deepEqual(JSON.parse(copied.data).cells[0][0].styles, { color: "#123456" });
  const result = pasteCopiedExcelRange(current, "third", "reading", copied.data, { valuesOnly: true });
  assert.equal(result.table.rows[2].cells[1].displayText, "50");
  assert.equal(result.table.rows[2].cells[1].styles, undefined);
  assert.equal(readExcelConditional(source, table.id).definition.rules.length, 1);
});

test("a removed column never spills a rule onto the column moved into its place", () => {
  const next = resizeExcelAxis(table, { axis: "column", index: 1, count: 1 }).table;
  assert.deepEqual(next.columns, ["name", "notes"]);
  assert.equal(excelConditionalRangeLabel(next, baseRule), "");
  assert.deepEqual(createExcelConditionalStyles(next, [baseRule])(0, 1), {});
  assert.deepEqual(createExcelConditionalStyles(table, [baseRule])(0, 1), baseRule.style);
});

test("the range editor rejects out-of-table, non-product and partial-merge selections", () => {
  const merged = {
    ...table, rows: [{ ...table.rows[0], cells: [{ ...number(1), colSpan: 2 }, null, null] }, ...table.rows.slice(1)],
  };
  assert.equal(parseExcelConditionalRange(merged, "A1"), null);
  assert.equal(parseExcelConditionalRange(merged, "C1, B2"), null);
  assert.equal(parseExcelConditionalRange(merged, "A1:D2"), null);
  assert.deepEqual(parseExcelConditionalRange(merged, "$B$1:$A$2"),
    { rowIds: ["first", "second"], columnIds: ["name", "reading"] });
});
