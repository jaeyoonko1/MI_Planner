import test from "node:test";
import assert from "node:assert/strict";
import { applyExcelCellStyles, styleExcelDocument } from "../js/excel-cell-styles.js";
import { readExcelTable, serializeExcelTable } from "../js/excel-table-block.js";

const cell = { displayText: "12%", value: { type: "number", raw: ".12" }, numberFormat: "0%",
  width: "50px", height: "20px", styles: { border: "1px solid black", "font-style": "italic" },
  richText: [[{ text: "12%", styles: { color: "red", "font-style": "italic" } }]],
  fillPattern: { pattern: "gray-50", foreground: "#ff0000" } };
const table = { version: 1, id: "sample", columns: ["a","b","c"], rows: [
  { id: "header", cells: [{ ...cell, colSpan: 2 }, null, null] },
  { id: "body", cells: [cell, null, null] }, { id: "last", cells: [null, null, null] }] };
const rect = (r0,r1,c0,c1) => ({ r0,r1,c0,c1 });
const full = rect(0,2,0,2);
const action = { kind: "table", preset: "blue", header: true, bands: true };
const edge = positions => ({ kind: "border", positions, color: "#123456", line: "dashed", width: 2 });
const apply = (ranges, op) => applyExcelCellStyles(table, ranges, op);
test("header and stripes roundtrip while keeping rich runs and numeric values", () => {
  const snapshot = JSON.stringify(table);
  const result = apply([full], action).table;
  assert.deepEqual(readExcelTable(serializeExcelTable(result), result.id), result);
  const cells = result.rows.map(row => row.cells[0]);
  assert.deepEqual(cells.map(c => c.styles["background-color"]), ["#264b76", "#eaf1f9", "#ffffff"]);
  assert.equal(cells[0].richText[0][0].styles["font-style"], "italic");
  assert.equal(cells[0].richText[0][0].styles.color, undefined);
  assert.deepEqual(cells[0].value, cell.value);
  assert.equal(cells[0].numberFormat, "0%");
  assert.equal(result.rows[0].cells[1], null);
  assert.equal(JSON.stringify(table), snapshot);
});
test("outer and inside edges follow merged bounds and leave unrelated edges intact", () => {
  const bounds = rect(0,1,0,1);
  const result = apply([bounds], edge(["horizontal","vertical"])).table;
  const top = result.rows[0].cells[0].styles;
  assert.equal(top["border-bottom"], "2px dashed #123456");
  assert.equal(top["border-right"], cell.styles.border);
  assert.equal(result.rows[1].cells[1].styles["border-left"], top["border-bottom"]);
  assert.equal(result.rows[0].cells[1], null);
  const outer = apply([bounds], edge(["left","right","top","bottom"])).table;
  assert.equal(outer.rows[0].cells[0].styles["border-bottom"], cell.styles.border);
  assert.equal(outer.rows[1].cells[0].styles["border-bottom"], top["border-bottom"]);
  assert.equal(outer.rows[1].cells[2], null);
});
test("touching a merge selects its anchor and unsupported half edges reject atomically", () => {
  const covered = rect(0,0,1,1);
  assert.equal(apply([covered], edge(["right"])).table.rows[0].cells[0].styles["border-right"], "2px dashed #123456");
  assert.equal(apply([covered, rect(1,1,1,1)], edge(["bottom"])).error, "partial-edge");
  assert.equal(apply([rect(-1,0,0,0)], action).error, "range");
  assert.equal(apply([full], { ...edge(["top"]), color: "url(x)" }).error, "action");
});
test("clear scopes preserve excluded fields, formula, dimensions, and merged identity", () => {
  const v2 = structuredClone(table);
  v2.version = 2;
  const input = v2.rows[0].cells[0];
  const formula = v2.rows[2].cells[2] = { displayText: "", value: null };
  formula.formula = { source: "=A2", references: [{ rowId: "body", columnId: "a" }] };
  for (const target of ["border","fill","text","all"]) {
    const edited = applyExcelCellStyles(v2,[full],{kind:"clear",target}).table;
    assert.deepEqual(edited.rows[2].cells[2].formula, formula.formula);
    const output = edited.rows[0].cells[0];
    for (const key of ["width","height","displayText","value","formula","colSpan"]) assert.deepEqual(output[key],input[key]);
    assert.equal(output.numberFormat, target === "all" ? undefined : input.numberFormat);
    assert.equal(!!output.fillPattern, !["fill","all"].includes(target));
    assert.equal(!!output.styles?.border, !["border","all"].includes(target));
    assert.equal(!!output.richText?.[0][0].styles.color, !["text","all"].includes(target));
  }
});
test("pattern and multi-table edits affect only selected cells and keep other fences byte-for-byte", () => {
  const fence = "\r\n\r\n~~~mi-excel-conditional\r\n{}\r\n~~~\n\n";
  const second = { ...table, id: "second" };
  const before = serializeExcelTable(table) + fence + serializeExcelTable(second);
  const targets = ["sample","second"].map(tableId => ({ tableId, range: rect(1,1,2,2) }));
  const pattern = { kind: "pattern", pattern: "thin-diag-cross", color: "#223344" };
  const { markdown } = styleExcelDocument(before, targets, pattern);
  assert.ok(markdown.includes(fence));
  for (const {tableId} of targets) {
    const updated = readExcelTable(markdown,tableId);
    assert.equal(updated.rows[1].cells[2].fillPattern.foreground, pattern.color);
    assert.deepEqual(updated.rows[0], table.rows[0]);
  }
  assert.ok(styleExcelDocument(before, [...targets,{ tableId:"unknown",range:full }], pattern).error);
  assert.equal(styleExcelDocument(markdown,targets,pattern).markdown, markdown);
});

test("disjoint selections keep holes, and separate row groups start their own header", () => {
  const ranges = [rect(0,0,2,2), rect(2,2,2,2)];
  const edited = apply(ranges, action).table;
  assert.equal(edited.rows[0].cells[2].styles["background-color"], "#264b76");
  assert.equal(edited.rows[1].cells[2], null);
  assert.equal(edited.rows[2].cells[2].styles["background-color"], "#264b76");
  const plain = apply([full], { ...action, header:false, bands:false }).table;
  assert.equal(plain.rows[0].cells[0].styles["background-color"], "#ffffff");
  assert.equal(plain.rows[1].cells[0].styles["font-weight"], "normal");
});
