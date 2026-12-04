import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatExcelClipboardHtml, onRangeCopy, unwrapClipboardHtml, writeExcelClipboard } from "../js/excel-clipboard.js";
import { copyExcelRange, editExcelCellInput, excelTableFromPaste, readExcelTable, serializeExcelTable } from "../js/excel-table-block.js";
import { pasteNotes } from "../js/paste-html.js";
import { planPaste } from "../js/paste-doc.js";

const cell = (displayText, fields) => ({ displayText, value: null, ...fields });
const number = (displayText, raw, numberFormat) => cell(displayText, { value: { type: "number", raw }, numberFormat });
const text = (displayText) => cell(displayText, { value: { type: "text", raw: displayText } });
const table = {
  version: 1,
  id: "table",
  columns: ["a", "b", "c", "d"],
  columnWidths: { b: "81px", c: "114px" },
  rows: [
    { id: "r1", height: "26pt", cells: [
      text("Outside"), number("2026-12-04", "46360", 'yyyy\\-mm\\-dd'),
      number("12.5%", "0.125", "0.0%"), null,
    ] },
    { id: "r2", cells: [
      text("Outside"), cell("한글\n둘째 줄", {
        colSpan: 2,
        styles: { "font-family": '"맑은 고딕"', "background-color": "#D9EAF7", border: "1px solid #123456" },
        richText: [[{ text: "한글", styles: { "font-weight": "bold" } }], [{ text: "둘째 줄", styles: {} }]],
      }), null, text("001 <&>"),
    ] },
    { id: "r3", cells: [
      text("Outside"), text("=1+1"), number("-1,234.50", "-1234.5", '#,##0.00;[Red]-#,##0.00'), null,
    ] },
  ],
};
const selection = { r0: 0, r1: 2, c0: 1, c1: 3 };

function parseRange(html) {
  const plan = planPaste({ html, keepSingleExcelCell: true });
  assert.equal(plan?.kind, "table");
  assert.equal(plan.via, "html");
  assert.ok(plan.block.excel);
  return plan.block;
}

test("exports just the selected grid as Office HTML, with raw numbers, merges, formatting and trailing blanks", () => {
  const html = formatExcelClipboardHtml(table, selection);
  assert.doesNotMatch(html, /Outside|x:fmla=/);
  assert.match(html, /x:str="=1\+1"/);
  assert.match(html, /001 &lt;&amp;&gt;/);
  const block = parseRange(html);
  assert.equal(block.cols, 3);
  assert.equal(block.rows.length, 3);
  assert.deepEqual(block.excel.columnWidths, ["81px", "114px", null]);
  assert.equal(block.excel.rowHeights[0], "26pt");
  const [date, percent, blank, merged, label, literal, decimal, lastBlank] = block.excel.cells;
  assert.deepEqual(date.value, { type: "number", raw: "46360" });
  assert.equal(date.displayText, "2026-12-04");
  assert.match(date.numberFormat, /yyyy/);
  assert.equal(percent.value.raw, "0.125");
  assert.equal(blank.displayText, "");
  assert.equal(merged.colSpan, 2);
  assert.equal(merged.displayText, "한글\n둘째 줄");
  assert.equal(merged.styles.border, "1px solid #123456");
  assert.equal(merged.styles["background-color"], "#D9EAF7");
  assert.equal(merged.styles["font-family"], '"맑은 고딕"');
  assert.equal(merged.richText[0][0].styles["font-weight"], "bold");
  assert.equal(label.value.raw, "001 <&>");
  assert.deepEqual(literal.value, { type: "text", raw: "=1+1" });
  assert.equal(decimal.value.raw, "-1234.5");
  assert.match(decimal.numberFormat, /;\[Red\]/);
  assert.equal(lastBlank.col, 2);
  const stable = excelTableFromPaste(block, { id: "copy", rowIds: ["x", "y", "z"], columnIds: ["i", "j", "k"] });
  assert.deepEqual(readExcelTable(serializeExcelTable(stable), "copy"), JSON.parse(JSON.stringify(stable)));
});

test("keeps visible geometry, links and formulas aligned after hidden rows and columns are projected", () => {
  const block = parseRange('<table xmlns:x="urn:schemas-microsoft-com:office:excel">'
    + '<col style="width:55px"><col style="display:none"><col style="width:77px">'
    + '<tr style="display:none"><td x:fmla="=1">hidden</td><td></td><td></td></tr>'
    + '<tr><td><a href="https://example.invalid/fixture">한글</a></td><td x:fmla="=2">hidden</td>'
    + '<td x:fmla="=RC[-1]+3" x:num="5">5</td></tr><tr><td>tail</td><td></td><td></td></tr></table>');
  assert.deepEqual(block.excel.formulas, [{ row: 0, col: 1, source: "=RC[-1]+3" }]);
  assert.deepEqual(block.excel.links, [{ row: 0, col: 0, targets: ["https://example.invalid/fixture"] }]);
  assert.deepEqual(block.excel.columnWidths, ["55px", "77px"]);
  assert.deepEqual(block.rows.map(row => row.map(({ plain }) => plain)), [["한글", "5"], ["tail", ""]]);
});

test("uses UTF-8 byte offsets for CF_HTML and discards its transport header and trailing bytes", () => {
  const html = formatExcelClipboardHtml(table, selection);
  const header = "Version:1.0\r\nStartHTML:0000000000\r\nEndHTML:0000000000\r\nStartFragment:0000000000\r\n"
    + "EndFragment:0000000000\r\nSourceURL:file:///synthetic.xlsx\r\n";
  const size = (value) => Buffer.byteLength(value, "utf8");
  const start = size(header);
  const begin = html.indexOf("<!--StartFragment-->") + "<!--StartFragment-->".length;
  const end = html.indexOf("<!--EndFragment-->");
  const offsets = [start, start + size(html), start + size(html.slice(0, begin)), start + size(html.slice(0, end))];
  let index = 0;
  const wrapped = header.replace(/0000000000/g, () => String(offsets[index++]).padStart(10, "0")) + html + "\0ignored";
  assert.equal(unwrapClipboardHtml(wrapped), html);
  assert.equal(parseRange(wrapped).excel.cells[3].displayText, "한글\n둘째 줄");
  assert.equal(unwrapClipboardHtml("Version:1.0\nStartHTML:-1\nEndHTML:-1\n" + html + "\0ignored"), html);
  assert.equal(planPaste({
    html: wrapped.replace(/EndHTML:\d+/, "EndHTML:9999999999"), text: "A\tB\r\nC\t",
  }).via, "tsv");
  assert.equal(unwrapClipboardHtml("Version:1.0\n<p>normal HTML</p>"), "Version:1.0\n<p>normal HTML</p>");
  assert.equal(unwrapClipboardHtml('<p>Version:1.0</p>'), '<p>Version:1.0</p>');
});

test("keeps formula source and cached value distinct without activating inbound formula or unsafe links", () => {
  const block = parseRange('<table xmlns:x="urn:schemas-microsoft-com:office:excel"><tr>'
    + '<td x:num="3" x:fmla="=SUM(RC[-2]:RC[-1])">3.00</td>'
    + '<td x:str x:fmla="=HYPERLINK(&quot;file:///synthetic.xlsx&quot;)">cache</td>'
    + '<td><a href="https://example.invalid/label">표 링크</a><a href="javascript:alert(1)"> 금지</a></td>'
    + '</tr></table>');
  assert.deepEqual(block.excel.formulas, [
    { row: 0, col: 0, source: "=SUM(RC[-2]:RC[-1])" },
    { row: 0, col: 1, source: '=HYPERLINK("file:///synthetic.xlsx")' },
  ]);
  assert.equal(block.excel.cells[0].value.raw, "3");
  assert.equal(block.excel.cells[0].displayText, "3.00");
  assert.equal(block.excel.cells[1].value.raw, "cache");
  assert.deepEqual(block.excel.links, [{ row: 0, col: 2, targets: ["https://example.invalid/label"] }]);
  assert.match(pasteNotes(block, { preserveMerges: true }).join(" "), /수식.*값/);
  assert.deepEqual(block.excel.rejectedLinks, [{ row: 0, col: 2, count: 1 }]);
  assert.match(pasteNotes(block, { preserveMerges: true }).join(" "), /링크 1개.*보안/);
  assert.deepEqual(block.excel.cells[2].richText[0].flatMap(({ href }) => href ? [href] : []), ["https://example.invalid/label"]);
});

test("keeps ambiguous native Excel spaces and reports missing raw types", () => {
  const html = readFileSync(new URL("./fixtures/v050-native-blanks.html", import.meta.url), "utf8");
  const block = parseRange(html);
  const cells = block.excel.cells;
  // Captured in one Ctrl+C: styled blank, entered U+3000, entered U+0020, formula returning "".
  assert.deepEqual([1, 2, 4].map(index => cells[index].displayText), ["　", "　", "　"]);
  assert.equal(cells[3].displayText, " ");
  assert.ok([1, 2, 4, 5].every(index => cells[index].value === null));
  assert.equal(cells[5].displayText, "001");
  assert.match(pasteNotes(block).join(" "), /자료형.*표시값/);
  const stored = excelTableFromPaste(block, {
    id: "spaces", rowIds: ["r"], columnIds: ["a", "b", "c", "d", "e", "f"],
  });
  const roundTrip = parseRange(formatExcelClipboardHtml(stored, { r0: 0, r1: 0, c0: 0, c1: 5 }));
  assert.deepEqual(roundTrip.excel.cells.map(c => c.displayText), cells.map(c => c.displayText));
  assert.deepEqual(roundTrip.excel.cells.map(c => c.value), cells.map(c => c.value));
});

test("does not warn about a link that survives in the Excel cell", () => {
  const block = parseRange('<table xmlns:x="urn:schemas-microsoft-com:office:excel"><tr>'
    + '<td><a href="https://example.invalid/fixture">합성 링크</a></td><td>001</td></tr></table>');
  assert.equal(block.excel.cells[0].richText[0][0].href, "https://example.invalid/fixture");
  assert.doesNotMatch(pasteNotes(block, { preserveMerges: true }).join(" "), /링크/);
});

test("recopies explicit ASCII spaces in plain and formatted cell text", () => {
  const href = "https://example.invalid/fixture";
  const plain = " a  b \nc d";
  const richText = [[
    { text: " prefix ", styles: {} },
    { text: " a  b ", styles: { "font-weight": "bold" }, href },
    { text: " suffix ", styles: {} },
  ]];
  const rich = richText[0].map(run => run.text).join("");
  const single = { version: 1, id: "spaces", columns: ["a", "b"], rows: [
    { id: "r", cells: [cell(plain), { ...text(rich), richText }] },
  ] };
  const range = { r0: 0, r1: 0, c0: 0, c1: 1 };
  const data = new Map();
  assert.equal(onRangeCopy({ clipboardData: { setData: data.set.bind(data) }, table: single, range }), true);
  const block = parseRange(data.get("text/html"));
  const [plainCell, richCell] = block.excel.cells;
  assert.equal(plainCell.displayText, plain);
  assert.equal(plainCell.value, null);
  assert.equal(richCell.displayText, rich);
  assert.deepEqual(richCell.value, { type: "text", raw: rich });
  const linked = richCell.richText[0].filter(run => run.href === href);
  assert.equal(linked.map(run => run.text).join(""), " a  b ");
  assert.ok(linked.every(run => run.styles["font-weight"] === "bold"));
  assert.doesNotMatch(pasteNotes(block, { preserveMerges: true }).join(" "), /링크/);

  const stored = excelTableFromPaste(block, { id: "recopy", rowIds: ["r"], columnIds: ["a", "b"] });
  const recopied = parseRange(formatExcelClipboardHtml(stored, range));
  assert.deepEqual(recopied.excel.cells.map(c => c.displayText), [plain, rich]);
  assert.deepEqual(recopied.excel.links, [{ row: 0, col: 1, targets: [href] }]);
});

test("separates unknown display, explicit literal text, typed numbers, and app formula results", () => {
  const single = { version: 1, id: "types", columns: ["a", "b", "c", "d", "e", "f", "g"], rows: [
    { id: "r", cells: [
      cell("001"), cell("=1+1"), text("001"),
      number("2026-12-04", "46360", "yyyy-mm-dd"), number("0", "0"), cell(""),
      cell("12,5%", { numberFormat: "0.0%" }),
    ] },
  ] };
  const edited = editExcelCellInput(single, "r", "f", "=SUM(E1,2)");
  const range = { r0: 0, r1: 0, c0: 0, c1: 6 };
  const html = formatExcelClipboardHtml(edited, range);
  assert.doesNotMatch(html, /x:fmla|SUM\(/);
  assert.match(html, /x:num="46360"/);
  assert.match(html, /x:num="0"/);
  assert.match(html, /x:num="2"/);
  assert.match(html, /x:str="=1\+1"/);
  const cells = parseRange(html).excel.cells;
  assert.equal(cells[0].value, null);
  assert.equal(cells[0].displayText, "001");
  assert.deepEqual(cells[2].value, { type: "text", raw: "001" });
  assert.deepEqual(cells[5].value, { type: "number", raw: "2" });
  assert.equal(cells[6].value, null);
  assert.equal(cells[6].displayText, "12,5%");
  assert.equal(copyExcelRange(edited, range).text.split("\t")[5], "2");
});

test("keeps internal MIME and TSV and lets the caller handle write denial before committing a cut", () => {
  const contents = copyExcelRange(table, selection);
  const data = new Map();
  writeExcelClipboard({ setData: data.set.bind(data) }, table, selection, contents);
  assert.equal(data.get("application/x-mi-excel-range"), contents.data);
  assert.equal(data.get("text/plain"), contents.text);
  assert.match(data.get("text/html"), /<table/);
  assert.throws(() => writeExcelClipboard({ setData() { throw new Error("denied"); } }, table, selection, contents), /denied/);
  const before = structuredClone(table);
  assert.equal(onRangeCopy({ clipboardData: { setData: data.set.bind(data) }, table, range: selection, cut: true }), true);
  assert.deepEqual(onRangeCopy({ table, range: selection, cut: true }), { error: "clipboard" });
  assert.deepEqual(onRangeCopy({ clipboardData: { setData: data.set.bind(data) }, table,
    range: { r0: 1, r1: 1, c0: 1, c1: 1 }, cut: true }), { error: "source" });
  assert.deepEqual(onRangeCopy({ clipboardData: { setData(type) { if (type === "text/html") throw Error("denied"); } },
    table, range: selection, cut: true }), { error: "clipboard" });
  assert.deepEqual(table, before);
});

test("projects a large HTML range with an explicit size notice", () => {
  const row = "<tr>" + "<td>1</td>".repeat(61) + "</tr>";
  const block = parseRange('<table xmlns:x="urn:schemas-microsoft-com:office:excel">' + row.repeat(167) + "</table>");
  assert.deepEqual(block.truncated, { rows: 167, cols: 61, keptRows: 166, keptCols: 60 });
  assert.match(pasteNotes(block)[0], /167행.*61열.*166행.*60열/);
});
