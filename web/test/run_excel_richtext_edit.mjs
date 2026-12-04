import assert from "node:assert/strict";
import { copyCharacterFormat, formatCharacters, replaceCharacters } from "../js/excel-richtext-edit.js";
import { copyExcelRange, pasteCopiedExcelRange, readExcelTable, serializeExcelTable } from "../js/excel-table-block.js";
import { formatExcelClipboardHtml } from '../js/excel-clipboard.js';
import { mdToHtml } from '../js/mdconv.js';
import { planPaste } from '../js/paste-doc.js';

const styles = { "font-weight": "bold", "text-decoration-line": "line-through" };
const cell = { displayText: "한👩‍🔬\n\né끝", value: { type: "text", raw: "원문" }, numberFormat: "@",
  richText: [[{ text: "한", styles }, { text: "👩‍🔬", styles: { color: "red" } }], [],
    [{ text: "é끝", styles: {} }]] };
const unchanged = structuredClone(cell);
const formatted = formatCharacters(cell, 2, 9, "doubleUnderline");
assert.deepEqual(cell, unchanged);
assert.equal(formatted.richText[0][0].styles["text-underline-style"], undefined);
assert.equal(formatted.richText[0][1].text, "👩‍🔬");
assert.equal(formatted.richText[0][1].styles.color, "red");
assert.equal(formatted.richText[2][0].text, "é");
assert.equal(formatted.richText[2][1].text, "끝");
assert.deepEqual(formatted.richText[1], []);
assert.deepEqual(formatted.value, unchanged.value);
assert.equal(formatted.numberFormat, "@");
assert.equal(formatCharacters(cell, 1, 1, "bold"), cell);
assert.equal(formatCharacters(cell, 6, 8, "italic"), cell);
assert.equal(formatCharacters(cell, 0, 1, "bold").richText[0][0].styles["font-weight"], "normal");
assert.equal(formatCharacters(cell, 0, 1, "underline").richText[0][0].styles["text-decoration-line"], "line-through underline");
assert.equal(formatCharacters(formatted, 2, 6, "doubleUnderline").richText[0][1].styles["text-decoration-line"], "none");
const copied = copyCharacterFormat(cell, 0, 6);
assert.equal(formatCharacters(cell, 1, 6, "pasteFormat", copied).richText[0][1].styles["font-weight"], "bold");
for (const [key, value] of [["font-size", "14pt"], ["font-family", "맑은 고딕"], ["color", "#135790"]])
  assert.equal(formatCharacters(cell, 0, 1, key, value).richText[0][0].styles[key], value);
assert.throws(() => formatCharacters(cell, 0, 1, "color", "url(x)"));
assert.throws(() => formatCharacters({ ...cell, displayText: "다름" }, 0, 1, "italic"));
const sized = formatCharacters(formatCharacters(cell, 0, 1, "grow"), 0, 1, "shrink");
assert.equal(sized.richText[0][0].styles["font-size"], "11pt");
const inserted = replaceCharacters(formatted, 2, 5, "가\n나");
assert.equal(inserted.displayText, "한가\n나\n\né끝");
assert.equal(inserted.richText[1][0].styles.color, "red");
assert.deepEqual(inserted.value, unchanged.value);
const metadata = { displayText: "AB", value: null, richText: [[{ text: "AB", styles: {}, script: "sup" }]] };
assert.equal(formatCharacters(metadata, 1, 2, "italic").richText[0][1].script, "sup");
const table = { version: 1, id: "t", columns: ["c"], rows: [{ id: "r", cells: [formatted] }] };
assert.deepEqual(readExcelTable(serializeExcelTable(table), "t"), table);
const copiedRange = copyExcelRange(table, { r0: 0, r1: 0, c0: 0, c1: 0 });
const other = { ...table, id: "other", rows: [{ id: "r", cells: [{ displayText: "", value: null }] }] };
assert.deepEqual(pasteCopiedExcelRange(other, "r", "c", copiedRange.data).table.rows[0].cells[0], formatted);
console.log("Excel character formatting, Unicode, metadata, multiline editing and v1 round trip passed");

const linked = { displayText: 'AB', value: null, richText: [[{ text: 'AB', styles: {}, href: 'https://example.invalid/a', script: 'sup' }]] };
const linkedTable = { version: 1, id: 'linked', columns: ['c'], rows: [{ id: 'r', cells: [linked] }] };
const scripted = formatCharacters(linked, 1, 2, 'subscript');
assert.equal(scripted.richText[0][0].script, 'sup');
assert.equal(scripted.richText[0][1].script, 'sub');
assert.equal(scripted.richText[0][1].href, linked.richText[0][0].href);
assert.deepEqual(readExcelTable(serializeExcelTable(linkedTable), 'linked'), linkedTable);
assert.match(mdToHtml(serializeExcelTable(linkedTable)), /<a[^>]*><sup>/);
const html = formatExcelClipboardHtml(linkedTable, { r0: 0, r1: 0, c0: 0, c1: 0 });
const plan = planPaste({ html, keepSingleExcelCell: true });
assert.equal(plan.block.excel.cells[0].richText[0][0].href, linked.richText[0][0].href);
assert.equal(plan.block.excel.cells[0].richText[0][0].script, 'sup');
for (const patch of [{ href: 'javascript:alert(1)' }, { href: 'https://example.invalid/\\bad' }, { script: 'script' }, { unknown: true }]) {
  const invalid = structuredClone(linkedTable);
  Object.assign(invalid.rows[0].cells[0].richText[0][0], patch);
  assert.equal(serializeExcelTable(invalid), null);
}
console.log('Linked/script runs preserve strict storage, view and clipboard round trips; unsafe/unknown fields rejected');
