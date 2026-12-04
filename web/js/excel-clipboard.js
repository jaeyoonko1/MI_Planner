import { copyExcelRange, EXCEL_RANGE_TYPE } from "./excel-table-block.js";
import { isExcelDimension, isExcelNumber, isExcelStyle } from "./paste-excel.js";
import { calculateExcelTable } from './excel-formula.js';
import { excelNumberDisplayCell } from './excel-number-presentation.js';

export const EXCEL_HTML_NS = "urn:schemas-microsoft-com:office:excel";

/** Chromium normally supplies HTML directly. Native captures may include a UTF-8 CF_HTML header. */
export function unwrapClipboardHtml(input) {
  const header = /^\uFEFF?Version:\d+(?:\.\d+)?\r?\n(?:[A-Za-z]+:[^\r\n]*\r?\n)*/i.exec(input.slice(0, 8192));
  if (!header) return input;
  const field = (name) => Number(new RegExp("^" + name + ":(-?\\d+)[ \\t]*\\r?$", "mi").exec(header[0])?.[1]);
  const start = field("StartHTML");
  const end = field("EndHTML");
  if (Number.isNaN(start) && Number.isNaN(end)) return input;
  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(header[0]).length;
  if (start === -1 && end === -1) return input.slice(header[0].length).split("\0", 1)[0];
  const bytes = encoder.encode(input);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < headerBytes || end <= start || end > bytes.length) {
    return "";
  }
  try {
    // Keep the entire HTML context: the fragment itself can be a row or depend on the CSS in the head.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end)).replace(/\0+$/, "");
  } catch {
    return "";
  }
}

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => value.replace(/[&<>"']/g, (char) => entities[char]);

function cssAttribute(styles) {
  return styles.length ? ' style="' + escapeHtml(styles.join(";")) + '"' : "";
}

const cellStyles = (styles = {}) => Object.entries(styles).flatMap(([name, value]) =>
  isExcelStyle(name, value) ? [name + ":" + value] : []);
const dimension = (value) => isExcelDimension(value) ? (/[a-z]$/i.test(value) ? value : value + "px") : "";

function officeCssString(value) {
  if (!value) return "";
  // Preserve Excel's CSS escapes. Quote unquoted custom formats to keep multi-section codes in one declaration.
  if (/^"(?:\\[^\r\n\f]|[^"\\\r\n\f])*"$/.test(value)) return value;
  if (/^'(?:\\[^\r\n\f]|[^'\\\r\n\f])*'$/.test(value)) return value;
  return '"' + value.replace(/\\[^\r\n\f]|\\|["\r\n\f]/g, (token) => {
    if (token.length > 1) return token;
    if (token === "\\") return "\\\\";
    if (token === '"') return '\\"';
    return "\\" + token.charCodeAt(0).toString(16) + " ";
  }) + '"';
}

const lineBreak = '<br style="mso-data-placement:same-cell">';
const clipboardLine = (text) => escapeHtml(text).replace(/^ +| {2,}| +$/g, (spaces) =>
  '<span style="mso-spacerun:yes">' + "&nbsp;".repeat(spaces.length) + "</span>");
const multiline = (text) => text.split(/\r\n?|\n/).map(clipboardLine).join(lineBreak);

function cellHtml(cell, rowSpan, colSpan) {
  if (!cell) return "<td></td>";
  const styles = cellStyles(cell.styles);
  const { displayText, value, richText, numberFormat, fillPattern } = cell;
  const width = dimension(cell.width);
  const height = dimension(cell.height);
  if (width) styles.push("width:" + width);
  if (height) styles.push("height:" + height);
  if (fillPattern) {
    // Model styles and pattern are already validated by the range copy operation.
    styles.push("mso-pattern:" + fillPattern.foreground + " " + fillPattern.pattern);
  }
  const isNumber = value?.type === "number" && isExcelNumber(value.raw);
  const isText = value?.type === "text";
  // An unknown display is a literal for Excel, without asserting that the source supplied x:str.
  // Formula-like displays also need an explicit literal marker when crossing into Office.
  const literal = isText || (!isNumber && /^[=+@-]/.test(displayText.trimStart()));
  if (numberFormat && (isNumber || isText || !displayText)) {
    styles.push("mso-number-format:" + officeCssString(numberFormat));
  } else if (!isNumber && (displayText || isText)) {
    styles.push('mso-number-format:"\\@"');
  }
  const type = isNumber ? ' x:num="' + escapeHtml(value.raw) + '"'
    : literal ? ' x:str="' + escapeHtml(value?.raw ?? displayText) + '"' : "";
  const merge = (rowSpan > 1 ? ' rowspan="' + rowSpan + '"' : "") + (colSpan > 1 ? ' colspan="' + colSpan + '"' : "");
  const runsMatch = richText?.map(line => line.map(run => run.text).join("")).join("\n") === displayText;
  const content = runsMatch
    ? richText.map(line => line.map(run => {
      let text = '<span' + cssAttribute(cellStyles(run.styles)) + '>' + clipboardLine(run.text) + '</span>';
      if (run.script === 'sup' || run.script === 'sub') text = '<' + run.script + '>' + text + '</' + run.script + '>';
      if (run.href) text = '<a href="' + escapeHtml(run.href) + '">' + text + '</a>';
      return text;
    }).join("")).join(lineBreak)
    : multiline(displayText);
  return "<td" + merge + type + cssAttribute(styles) + ">" + content + "</td>";
}

/** Format the same validated rectangle returned by copyExcelRange, without exporting executable formulas. */
export function formatExcelClipboardHtml(table, { r0, r1, c0, c1 }, displayOptions) {
  const calculation = table.version === 2 || displayOptions ? calculateExcelTable(table) : null;
  const columns = table.columns.slice(c0, c1 + 1).map((key) => {
    const width = dimension(table.columnWidths?.[key]);
    return "<col" + cssAttribute(width ? ["width:" + width] : []) + ">";
  });
  const rows = [];
  const width = c1 - c0 + 1;
  const covered = new Uint8Array((r1 - r0 + 1) * width);
  for (let r = r0; r <= r1; r++) {
    const height = dimension(table.rows[r].height);
    const cells = [];
    for (let c = c0; c <= c1; c++) {
      if (covered[(r - r0) * width + c - c0]) continue;
      let cell = table.rows[r].cells[c];
      if ((cell?.formula || displayOptions && cell?.value?.type === 'number' && cell.numberFormat) && calculation) {
        const result = calculation.getCell(r, c);
        cell = excelNumberDisplayCell(cell, result, table.numberSeparators, displayOptions).cell;
        if (cell.formula && result.type !== 'number' && result.type !== 'blank') {
          cell = { ...cell, value: { type: 'text', raw: cell.displayText } };
        }
      }
      const rowSpan = cell?.rowSpan ?? 1;
      const colSpan = cell?.colSpan ?? 1;
      for (let y = r; y < r + rowSpan; y++) {
        const start = (y - r0) * width + c - c0;
        covered.fill(1, start, start + colSpan);
      }
      cells.push(cellHtml(cell, rowSpan, colSpan));
    }
    rows.push("<tr" + cssAttribute(height ? ["height:" + height] : []) + ">" + cells.join("") + "</tr>");
  }
  const separators = table.numberSeparators;
  const styles = [];
  if (separators?.decimal) styles.push("mso-displayed-decimal-separator:" + officeCssString(separators.decimal));
  if (separators?.thousands) styles.push("mso-displayed-thousand-separator:" + officeCssString(separators.thousands));
  return '<html xmlns:x="' + EXCEL_HTML_NS + '"><head><meta charset="utf-8"><meta name="ProgId" content="Excel.Sheet"></head>'
    + '<body><!--StartFragment--><table xmlns:x="' + EXCEL_HTML_NS + '"' + cssAttribute(styles) + '>'
    + "<colgroup>" + columns.join("") + "</colgroup><tbody>" + rows.join("") + "</tbody></table><!--EndFragment--></body></html>";
}

/** Write all three formats in the current copy/cut event. Throws so a failed cut can retain its source. */
export function writeExcelClipboard(clipboard, table, range, contents, displayOptions) {
  const html = formatExcelClipboardHtml(table, range, displayOptions);
  clipboard.setData("text/plain", contents.text);
  clipboard.setData(EXCEL_RANGE_TYPE, contents.data);
  clipboard.setData("text/html", html);
}

/** Called during the native copy/cut event. The caller owns cut undo and any document changes. */
export function onRangeCopy({ clipboardData, table, range, displayOptions }) {
  if (!clipboardData) return { error: "clipboard" };
  const contents = table && copyExcelRange(table, range, displayOptions);
  if (!contents) return { error: "source" };
  try {
    writeExcelClipboard(clipboardData, table, range, contents, displayOptions);
  } catch {
    return { error: "clipboard" };
  }
  return true;
}
