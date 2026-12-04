import assert from "node:assert/strict";
import { test } from "node:test";
import {
  copyExcelChart, insertExcelChart, readExcelChart, removeExcelChart, replaceExcelChart, serializeExcelChart,
} from "../js/excel-chart-block.js";
import { drawExcelChart, excelChartGeometry } from "../js/excel-chart-plot.js";
import { replaceExcelTable, serializeExcelTable } from "../js/excel-table-block.js";

const number = raw => ({ displayText: String(raw), value: { type: "number", raw: String(raw) } });
const text = displayText => ({ displayText, value: null });
const table = {
  id: "table", version: 1, columns: ["position", "height"],
  rows: [
    { id: "head", cells: [text("위치"), text("높이")] },
    { id: "r1", cells: [number(-1), number(0)] },
    { id: "r2", cells: [number(0), text("#DIV/0!")] },
    { id: "r3", cells: [null, number(3)] },
  ],
};
const chart = {
  id: "chart", version: 1, kind: "bar", source: {
    tableId: table.id, xAxis: "category", xColumnId: "position", yColumnIds: ["height"],
    headerRowId: "head", rowIds: ["r1", "r2", "r3"],
  },
};
const titled = {
  ...chart, version: 2, presentation: { title: '합성 "검사" <b>', xTitle: "위치", yTitle: "높이 (µm)" },
};
const tab = serializeExcelTable(table, "\r\n");
const markdown = `\n# 합성\n\n${tab}\r\n\n<!-- column -->\n\n인접 메모\r\n`;

test("v1 is readable and v2 requires exactly the presentation strings", () => {
  assert.deepEqual(readExcelChart(insertExcelChart(markdown, chart), chart.id)?.definition, chart);
  assert.deepEqual(readExcelChart(insertExcelChart(markdown, titled), chart.id)?.definition, titled);
  assert.equal(serializeExcelChart({ ...titled, version: 1 }), null);
  assert.equal(serializeExcelChart({ ...chart, version: 2 }), null);
  assert.equal(serializeExcelChart({ ...titled, presentation: { ...titled.presentation, scale: "log" } }), null);
  assert.equal(serializeExcelChart({ ...titled, presentation: { ...titled.presentation, xTitle: "X".repeat(121) } }), null);
});

test("insert, replace and delete preserve table bytes, neighboring blocks and mixed line endings", () => {
  const inserted = insertExcelChart(markdown, chart);
  const fence = serializeExcelChart(chart, "\r\n");
  assert.equal(inserted, markdown.replace(tab, `${tab}\r\n\r\n${fence}`));
  const updated = replaceExcelChart(inserted, chart.id, titled);
  const updatedFence = serializeExcelChart(titled, "\r\n");
  assert.equal(updated, inserted.replace(fence, updatedFence));
  assert.equal(removeExcelChart(updated, chart.id), updated.replace(updatedFence, ""));
  assert.equal(insertExcelChart(inserted, chart), null);
  assert.equal(insertExcelChart(markdown, { ...chart, source: { ...chart.source, rowIds: ["missing"] } }), null);
  const duplicate = updated + "\n\n" + serializeExcelChart({ ...chart }).replace('"version": 1', '"version": 7');
  assert.equal(removeExcelChart(duplicate, chart.id), null);
  assert.equal(replaceExcelChart(duplicate, chart.id, chart), null);
});

test("removing the only chart or a boundary chart retains leading and trailing spacing", () => {
  const fence = serializeExcelChart(chart);
  assert.equal(removeExcelChart(`\r\n${fence}\r\n`, chart.id), "\r\n\r\n");
  assert.equal(removeExcelChart(`${fence}\n\n메모`, chart.id), "\n\n메모");
  assert.equal(removeExcelChart(`메모\n\n${fence}`, chart.id), "메모\n\n");
});

test("a paired copy remaps all stable IDs and preserves labels and order", () => {
  const target = {
    id: "copy-chart", tableId: "copy-table", rows: new Map(table.rows.map(row => [row.id, `copy-${row.id}`])),
    columns: new Map(table.columns.map(id => [id, `copy-${id}`])),
  };
  const copy = copyExcelChart(titled, target, markdown);
  assert.deepEqual(copy, {
    ...titled, id: "copy-chart", source: {
      ...chart.source, tableId: "copy-table", xColumnId: "copy-position", yColumnIds: ["copy-height"],
      rowIds: ["copy-r1", "copy-r2", "copy-r3"], headerRowId: "copy-head",
    },
  });
  assert.equal(copyExcelChart(chart, { ...target, id: chart.id }, ""), null);
  assert.equal(copyExcelChart(chart, { ...target, tableId: table.id }, ""), null);
  assert.equal(copyExcelChart(chart, { ...target, rows: new Map([["r1", "copy-r1"]]) }, ""), null);
});

test("source edits, axis gaps and row deletion are reflected without rewriting the chart", () => {
  const inserted = insertExcelChart(markdown, titled);
  const update = replaceExcelTable(inserted, table.id, {
    ...table, rows: [table.rows[0], table.rows[3], table.rows[2], {
      ...table.rows[1], cells: [number(-1), number(-2)],
    }],
  });
  const record = readExcelChart(update, chart.id);
  assert.deepEqual(record.definition, titled);
  assert.deepEqual(record.data.rows.map(row => [row.rowId, row.y[0]]), [["r3", 3], ["r2", null], ["r1", -2]]);
  const geometry = excelChartGeometry("line", record.data);
  assert.equal(geometry.groups[0][1], null);
  assert.equal(geometry.count, 2);
  const restored = readExcelChart(inserted, chart.id);
  assert.equal(restored.data.rows[0].y[0], 0);
  const broken = replaceExcelTable(update, table.id, { ...table, rows: table.rows.slice(0, 3) });
  assert.equal(readExcelChart(broken, chart.id).data.status, "missing-reference");
  const moved = inserted.replace(tab, "") + "\n\n" + tab;
  assert.deepEqual(readExcelChart(moved, chart.id), restored);
});

test("scatter excludes missing X and keeps finite coordinates for very large numbers", () => {
  const data = {
    series: [{}, {}],
    rows: [
      { x: -Number.MAX_VALUE, y: [Number.MAX_VALUE, null] },
      { x: null, y: [0, 100] },
      { x: Number.MAX_VALUE, y: [-Number.MAX_VALUE, 0] },
    ],
  };
  const plot = excelChartGeometry("scatter", data);
  assert.equal(plot.count, 3);
  assert.deepEqual(plot.groups[0], [{ x: 0, y: 1 }, null, { x: 1, y: 0 }]);
  assert.ok(plot.xTicks.every(tick => Number.isFinite(tick.value)));
  assert.ok(plot.yTicks.every(tick => Number.isFinite(tick.value)));
  assert.equal(excelChartGeometry("scatter", { series: [{}], rows: [{ x: null, y: [0] }] }), null);
});

test("large ranges keep every point while bounding the number of printed category labels", () => {
  const plot = excelChartGeometry("bar", {
    series: Array(10).fill({}),
    rows: Array.from({ length: 1000 }, (_, i) => ({ x: `위치 ${i + 1}`, y: Array(10).fill(i) })),
  });
  assert.equal(plot.count, 10000);
  assert.equal(plot.groups[0].length, 1000);
  assert.equal(plot.baseline, 0);
  assert.ok(plot.barWidth > 0);
  assert.deepEqual([plot.xTicks[0].label, plot.xTicks.at(-1).label], ["위치 1", "위치 1000"]);
  assert.equal(plot.xTicks.length, 6);
});

test("canvas draws positive, zero and negative bars while leaving missing values blank", () => {
  const calls = [];
  const ctx = new Proxy({
    fillRect: (...args) => calls.push(args),
    measureText: () => ({ width: 10 }),
  }, {
    get: (target, key) => target[key] ?? (() => {}),
  });
  globalThis.devicePixelRatio = 1;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#ddd", color: "#222", fontFamily: "Arial" });
  const canvas = { clientWidth: 320, clientHeight: 224, getContext: () => ctx };
  const geometry = excelChartGeometry("bar", {
    series: [{}],
    rows: [4, 0, -2, null].map((value, index) => ({ x: String(index), y: [value] })),
  });
  drawExcelChart(canvas, "bar", geometry);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(rect => rect.every(Number.isFinite) && rect[2] > 0));
  assert.ok(calls[0][3] > 2);
  assert.equal(calls[1][3], 2);
  assert.ok(calls[2][3] < 0);
});
