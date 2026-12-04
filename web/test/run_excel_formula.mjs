import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calculateExcelTable, checkExcelCondition, excelCalculatedDisplay, excelFormulaSource,
} from "../js/excel-formula.js";
import {
  clearExcelRange, copyExcelRange, copyExcelTable, editExcelCellInput, fillExcelRange, pasteCopiedExcelRange,
  pasteExcelTextRange, readExcelTable, replaceExcelTable, resizeExcelAxis, serializeExcelTable, sortExcelRows,
} from "../js/excel-table-block.js";

const rows = ["first", "second", "third", "fourth", "fifth"];
const columns = ["alpha", "beta", "gamma", "delta", "epsilon"];
const empty = () => ({
  version: 1, id: "formula-test", columns: [...columns],
  rows: rows.map(id => ({ id, cells: columns.map(() => null) })),
});
const edit = (table, r, c, value) => {
  const result = editExcelCellInput(table, table.rows[r].id, table.columns[c], value);
  assert.ok(result);
  return result;
};
const values = (...entries) => entries.reduce((table, args) => edit(table, ...args), empty());
const num = value => ({ type: "number", value });
const err = code => ({ type: "error", code });
const get = (table, r, c) => calculateExcelTable(table).getCell(r, c);
const original = (table, r, c) => excelFormulaSource(table, table.rows[r].cells[c].formula);

const dependencyChain = (length, { reverse = true, extra = '' } = {}) => ({
  version: 2, id: 'chain-limit', columns: ['a'], rows: Array.from({ length }, (_, index) => {
    const literal = reverse ? index === length - 1 : index === 0;
    const target = reverse ? index + 1 : index - 1;
    return { id: `r${index}`, cells: [literal ? { displayText: '1', value: { type: 'number', raw: '1' } } : {
      displayText: '', value: null, formula: { source: `=A${target + 1}+1${extra}`, references: [{ rowId: `r${target}`, columnId: 'a' }] },
    }] };
  }),
});

test('keeps expression depth separate from the documented 128 formula dependency limit', () => {
  assert.deepEqual(get(dependencyChain(101), 0, 0), num(101));
  assert.deepEqual(get(dependencyChain(129), 0, 0), num(129));
  assert.deepEqual(get(dependencyChain(130), 0, 0), err('#LIMIT!'));
  assert.deepEqual(get(dependencyChain(130, { reverse: false }), 129, 0), err('#LIMIT!'));
});

test('does not cache a caller-dependent LIMIT on an otherwise short dependency', () => {
  const calculation = calculateExcelTable(dependencyChain(200));
  assert.deepEqual(calculation.getCell(0, 0), err('#LIMIT!'));
  assert.deepEqual(calculation.getCell(128, 0), num(72));
  assert.deepEqual(calculation.getCell(128, 0), calculateExcelTable(dependencyChain(72)).getCell(0, 0));
});

test('evaluates bounded deep expressions across a valid chain without growing the AST call stack', () => {
  assert.deepEqual(get(dependencyChain(101, { extra: '+0'.repeat(100) }), 0, 0), num(101));
});

test("recalculates dependencies, honors precedence, and never replaces source with a stale result", () => {
  const table = values([0, 0, "4"], [0, 1, "=A1*2 + (3 - 1)"], [0, 2, "=B1 / -2"], [0, 3, "=C1"]);
  assert.deepEqual(get(table, 0, 3), num(-5));
  const edited = edit(table, 0, 0, "9");
  assert.deepEqual(get(edited, 0, 3), num(-10));
  assert.equal(original(edited, 0, 1), "=A1*2 + (3 - 1)");
  assert.deepEqual(edited.rows[0].cells[1].value, null);
  assert.deepEqual(get(table, 0, 3), num(-5));
});

test("ignores text and empty cells in aggregates while preserving numeric zero, raw dates and locale text", () => {
  const table = values([0, 0, "0"], [1, 0, "2.5"], [2, 0, "2,5"], [3, 0, "2026-12-04"],
    [0, 1, "=SUM(A5:A1, 3e0)"], [1, 1, "=AVERAGE(A1:A5)"], [2, 1, "=COUNT(A1:A5)"],
    [3, 1, "=MIN(A1:A5)"], [4, 1, "=MAX(A1:A5)"], [0, 2, "=A3+1"], [1, 2, "=A5+1"],
    [2, 2, "=A5"], [3, 2, "=AVERAGE(A3:A5)"]);
  table.rows[0].cells[3] = { displayText: "2026-12-04", numberFormat: "yyyy-mm-dd", value: { type: "number", raw: "46360" } };
  table.rows[0].cells[4] = { displayText: "1,25", value: { type: "number", raw: "1.25" } };
  const calc = calculateExcelTable(table);
  assert.deepEqual(rows.map((_, r) => calc.getCell(r, 1)), [5.5, 1.25, 2, 0, 2.5].map(num));
  assert.deepEqual(calc.getCell(0, 2), err("#VALUE!"));
  assert.deepEqual(calc.getCell(1, 2), num(1));
  assert.deepEqual(calc.getCell(2, 2), num(0));
  assert.deepEqual(calc.getCell(3, 2), err("#DIV/0!"));
  assert.deepEqual(calc.getCell(3, 0), { type: "text", value: "2026-12-04" });
  assert.deepEqual(calc.getCellById("first", "delta"), num(46360));
  assert.deepEqual(calc.getCell(0, 4), num(1.25));
});

test("formats calculated numbers using only supported display codes and explicit separators", () => {
  assert.equal(excelCalculatedDisplay(num(0.125), { numberFormat: "0.0%" }, { decimal: "," }), "12,5%");
  assert.equal(excelCalculatedDisplay(num(1234.25), { numberFormat: "#,##0.00" }, { thousands: ".", decimal: "," }), "1.234,25");
  assert.equal(excelCalculatedDisplay(num(2), { numberFormat: "0.000" }), "2.000");
  assert.equal(excelCalculatedDisplay(num(46360), { numberFormat: "yyyy-mm-dd" }), "46360");
  assert.equal(excelCalculatedDisplay(err("#DIV/0!"), { numberFormat: "0%" }), "#DIV/0!");
});

test("separates errors from literal text and bounds grammar and dependency work", () => {
  const table = values([0, 0, "=B1"], [0, 1, "=A1"], [0, 2, "=A1+1"], [0, 3, "=A99"],
    [0, 4, "=1/0"], [1, 0, "=NOPE(1)"], [1, 1, "=1+"], [1, 2, "=Other!A1"],
    [1, 3, "=A1+A2"], [1, 4, "=#REF!"], [2, 0, "='#REF!"], [2, 1, "#DIV/0!"],
    [2, 2, "=1e999"], [2, 3, "=" + "(".repeat(33) + "1" + ")".repeat(33)]);
  const calc = calculateExcelTable(table);
  assert.deepEqual(columns.map((_, c) => calc.getCell(0, c)),
    ["#CYCLE!", "#CYCLE!", "#CYCLE!", "#REF!", "#DIV/0!"].map(err));
  assert.deepEqual(columns.map((_, c) => calc.getCell(1, c)),
    ["#NAME?", "#FORMULA!", "#UNSUPPORTED!", "#CYCLE!", "#REF!"].map(err));
  assert.deepEqual(calc.getCell(2, 1), { type: "text", value: "#DIV/0!" });
  assert.deepEqual(calc.getCell(2, 2), err("#NUM!"));
  assert.deepEqual(calc.getCell(2, 3), err("#LIMIT!"));
  const nested = { version: 2, id: "long-chain", columns: ["a"], rows: Array.from({ length: 160 }, (_, r) =>
    ({ id: `r${r}`, cells: [r === 159 ? { displayText: "1", value: { type: "number", raw: "1" } } : {
      displayText: "", value: null, formula: { source: `=A${r + 2}`, references: [{ rowId: `r${r + 1}`, columnId: "a" }] },
    }] })) };
  assert.deepEqual(get(nested, 0, 0), err("#LIMIT!"));
  for (const row of nested.rows.slice(0, -1)) row.cells[0].formula.source += "+0".repeat(100);
  assert.deepEqual(get(nested, 0, 0), err("#LIMIT!"));
});

test("bounds aggregate cell visits across the whole calculation and condition snapshot", () => {
  const large = {
    version: 2, id: "bounded", columns: Array.from({ length: 10 }, (_, c) => `c${c}`),
    rows: Array.from({ length: 1000 }, (_, r) => ({ id: `r${r}`, cells: Array(10).fill(null) })),
  };
  const formula = {
    source: "=SUM(A1:I1000)",
    references: [{ rowId: "r0", columnId: "c0" }, { rowId: "r999", columnId: "c8" }],
  };
  for (const row of large.rows.slice(0, 30)) row.cells[9] = { displayText: "", value: null, formula };
  const calc = calculateExcelTable(large);
  assert.deepEqual(calc.getCell(0, 9), num(0));
  assert.deepEqual(calc.getCell(29, 9), err("#LIMIT!"));
  const target = { row: 0, column: 0, anchor: { row: 0, column: 0 } };
  let result;
  for (let i = 0; i < 30; i++) result = calc.evaluateCondition("=SUM(A1:I1000)=0", target);
  assert.deepEqual(result, err("#LIMIT!"));
});

test("copy and fill shift relative coordinates and retain mixed and absolute locks", () => {
  const table = values([0, 0, "1"], [0, 1, "2"], [1, 0, "3"], [1, 1, "4"], [1, 2, "=A1+$A2+B$1+$B$2"]);
  const data = copyExcelRange(table, { r0: 1, r1: 1, c0: 2, c1: 2 });
  assert.equal(data.text, "10");
  const pasted = pasteCopiedExcelRange(table, rows[2], columns[3], data.data).table;
  assert.equal(original(pasted, 2, 3), "=B2+$A3+C$1+$B$2");
  assert.deepEqual(get(pasted, 2, 3), num(8));
  const only = pasteCopiedExcelRange(table, rows[2], columns[3], data.data, { valuesOnly: true }).table;
  assert.equal(only.rows[2].cells[3].formula, undefined);
  assert.deepEqual(get(only, 2, 3), num(10));
  const down = fillExcelRange(table, { r0: 1, r1: 2, c0: 2, c1: 2 }, "down").table;
  assert.equal(original(down, 2, 2), "=A2+$A3+B$1+$B$2");
  const right = fillExcelRange(table, { r0: 1, r1: 1, c0: 2, c1: 3 }, "right").table;
  assert.equal(original(right, 1, 3), "=B1+$A2+C$1+$B$2");
  const invalid = pasteCopiedExcelRange(table, rows[0], columns[0], data.data).table;
  assert.deepEqual(get(invalid, 0, 0), err("#REF!"));
});

test("insert expands a range, delete shrinks its endpoint, and deleted single targets stay broken", () => {
  const table = values([0, 0, "5"], [1, 0, "7"], [2, 0, "9"], [0, 1, "=SUM($A$1:$A$3)"], [0, 2, "=A2"]);
  const inserted = resizeExcelAxis(table, { axis: "row", index: 1, count: 1, ids: ["new-row"] }).table;
  assert.equal(original(inserted, 0, 1), "=SUM($A$1:$A$4)");
  assert.equal(original(inserted, 0, 2), "=A3");
  const deleted = resizeExcelAxis(inserted, { axis: "row", index: 2, count: 2 }).table;
  assert.equal(original(deleted, 0, 1), "=SUM($A$1:$A$2)");
  assert.deepEqual(get(deleted, 0, 1), num(5));
  assert.equal(original(deleted, 0, 2), "=#REF!");
  assert.deepEqual(get(deleted, 0, 2), err("#REF!"));
  const moved = resizeExcelAxis(deleted, { axis: "column", index: 0, count: 1, ids: ["new-col"] }).table;
  assert.equal(original(moved, 0, 2), "=SUM($B$1:$B$2)");
  const removed = resizeExcelAxis(moved, { axis: "column", index: 1, count: 1 }).table;
  assert.deepEqual(get(removed, 0, 1), err("#REF!"));
});

test("sorts calculated numbers and retains single targets and contiguous range members by stable IDs", () => {
  const table = values([0, 0, "Header"], [1, 0, "=3"], [2, 0, "=1"], [3, 0, "=2"],
    [0, 1, "=A2"], [0, 2, "=SUM(A2:A5)"]);
  const sorted = sortExcelRows(table, "alpha", 1);
  assert.deepEqual(sorted.rows.map(row => row.id), ["first", "third", "fourth", "second", "fifth"]);
  assert.equal(original(sorted, 0, 1), "=A4");
  assert.equal(original(sorted, 0, 2), "=SUM(A2:A5)");
  assert.deepEqual(get(sorted, 0, 1), num(3));
  assert.deepEqual(get(sorted, 0, 2), num(6));
  const split = edit(table, 0, 2, "=SUM(A2:A3)");
  assert.equal(sortExcelRows(split, "alpha", 1), null);
});

test("restores either serialized snapshot, preserves neighbors and remaps copied stable IDs", () => {
  const base = values([0, 0, "4"], [0, 1, "=A1"], [1, 1, "'=A1"]);
  const restored = edit(base, 0, 0, "8");
  const before = "Intro\n\r\n" + serializeExcelTable(base, "\r\n") + "\r\n\r\nTail\n";
  const after = replaceExcelTable(before, base.id, restored);
  assert.equal(replaceExcelTable(after, base.id, base), before);
  assert.equal(readExcelTable(after, base.id).version, 2);
  assert.deepEqual(get(readExcelTable(before, base.id), 0, 1), num(4));
  assert.deepEqual(get(readExcelTable(after, base.id), 0, 1), num(8));
  assert.deepEqual(get(base, 1, 1), { type: "text", value: "=A1" });
  const exported = pasteExcelTextRange(base, rows[1], columns[2], "=A1\t=1+2").table;
  assert.deepEqual(get(exported, 1, 2), { type: "text", value: "=A1" });
  const cleared = clearExcelRange(base, { r0: 0, r1: 0, c0: 1, c1: 1 });
  assert.equal(cleared.version, 1);
  const copied = copyExcelTable(base, before, {
    id: "formula-copy", rowIds: rows.map(id => "r-" + id), columnIds: columns.map(id => "c-" + id),
  });
  assert.deepEqual(get(edit(copied, 0, 0, "12"), 0, 1), num(12));
  assert.equal(readExcelTable(serializeExcelTable(base) + "\n\n" + serializeExcelTable(base), base.id), null);
});

test("conditions share computed cells, use anchor offsets and keep booleans and errors separate", () => {
  const table = values([0, 0, "1"], [1, 0, "=A1+1"], [1, 1, "OK"], [1, 2, "=1/0"]);
  const calc = calculateExcelTable(table);
  const target = { row: 1, column: 1, anchor: { row: 0, column: 1 } };
  const condition = source => calc.evaluateCondition(source, target);
  const bool = value => ({ type: "boolean", value });
  assert.equal(checkExcelCondition('=AND($A1>=2, B1="OK", NOT($A$1<>1))'), null);
  assert.deepEqual(condition('=AND($A1>=2, B1="OK", NOT($A$1<>1))'), bool(true));
  assert.deepEqual(condition('=OR($A1<2, $A$1>1, FALSE)'), bool(false));
  assert.deepEqual(condition("=$A1"), err("#VALUE!"));
  assert.deepEqual(condition("=AND(1, TRUE)"), err("#VALUE!"));
  assert.deepEqual(condition('=$A1="2"'), err("#VALUE!"));
  assert.deepEqual(condition("=C1>=2"), err("#DIV/0!"));
  assert.deepEqual(condition("=A5=0"), err("#REF!"));
  assert.equal(checkExcelCondition("=Other!A1"), "#UNSUPPORTED!");
  assert.equal(checkExcelCondition("=NOT(TRUE,FALSE)"), "#FORMULA!");
  assert.equal(checkExcelCondition("=UNKNOWN(1)"), "#NAME?");
});
