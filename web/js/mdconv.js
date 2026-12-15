// Markdown (+ allowed inline HTML) <-> editor HTML. Pure functions, no network.
//
// Stored format (D-15, decided in P3-01):
//   blocks : paragraph, # ## ### headings, "- " bullets, "1. " numbers, "- [ ]/[x]" checklist,
//            ![alt](files/name.png) images, optional width {size=small} {size=orig} {width=480} (P2B-10)
//   inline : **bold** *italic* ~~strike~~ `code`, and ONLY these HTML tags:
//            <u>, <mark style="background:#rrggbb">, <span style="color:#rrggbb;font-size:NNpx">
//            Note sizes entered directly use a bounded point value in the same font-size declaration (V-020).
// Anything else is dropped on save (serializer) or shown as plain text (reader).
// Links (V-007): [text](url) is shown as a link (Ctrl+click opens it) and written back the same way; only http(s),
// mailto, onenote and ftp addresses count, anything else stays plain text.
//
// P3-02R (D-20 constraints): the file is cut into blocks (mdblocks.js). Every top-level element remembers the exact
// text it was made from (data-src) and what it serialized to when it was loaded (data-sig). On save an element whose
// serialization still equals data-sig is written from data-src, so a block the user did not touch is never changed by
// a single character, and so are the blank lines between blocks (data-gap). Lists nest (2 spaces per level) and keep the
// journal marks [ ] [x] [*] [!] (li data-m); unknown blocks (code fence, table, quote, comment, rule, ####) are shown
// read-only and written back verbatim.

import { wikiEnd, wikiTokens } from "./wiki-syntax.js";
import { IMG_ATTR_RE, imgCssWidth, imgSuffix, parseImgAttr } from "./memocore.js";
import { listTree, segment } from "./mdblocks.js";
import { inspectExcelTableBlock } from "./excel-table-block.js";
import { calculateExcelTable } from './excel-formula.js';
import { excelNumberDisplayCell } from './excel-number-presentation.js';
import { excelNumberDisplayOptions } from './excel-number-context.js';
import { excelBorderEdges, excelDiagonalStroke, excelPatternedBorder } from "./paste-excel.js";
import { STEP } from "./lineeditor-core.js";
import { noteSizeInPoints } from "./note-format-core.js";
import { cellText, parseNoteTable } from "./note-table-model.js";
import { journalSourceLink } from "./journal-excerpt-links.js";

export const SIZES = [11, 13, 15, 18, 22, 28]; // px presets (6 steps)
export const BASE_PX = 15;
export const COLORS = ["#1f2430", "#d93025", "#e8710a", "#188038", "#1a73e8", "#7b1fa2", "#6b7280"];
export const HLS = ["#fff176", "#a5f3a5", "#a5d8ff", "#ffc9de", "#ffd8a8"];

export const LINK_HREF = /^(?:https?:|mailto:|onenote:|ftp:)[^\s<>"]*$/i;
const LINK_TITLE = "Ctrl+클릭으로 열기";
export function markNoteLink(link) {
  link.dataset.md = "1";
  link.title = LINK_TITLE;
  return link;
}

const LINK_MD = /\[([^\[\]\n]+)\]\(((?:https?:|mailto:|onenote:|ftp:|#\/journal-source\/)[^\s()<>"]*)\)/gi;

/** Link target written into `[text](url)`: nothing that could end the link or be read as markup. */
export function markdownUrl(href) {
  return String(href).trim()
    .replace(/[\s()<>*`|"\\]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"))
    .replace(/~~/g, "%7E%7E");
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s) => esc(s).replace(/"/g, "&quot;").replace(/\r/g, "&#13;");

function pointFontSize(value) {
  const pt = value?.endsWith("pt") ? noteSizeInPoints(value.slice(0, -2)) : null;
  return pt === null ? "" : `${pt}pt`;
}

// ---------------------------------------------------------------- reader --
export function inlineToHtml(text, fileUrl) {
  const hold = [];
  const put = (html) => {
    hold.push(html);
    return `\u0000${hold.length - 1}\u0000`;
  };
  let s = text.replace(/\u0000/g, "");
  // Hold a complete wiki token before Markdown interprets punctuation inside its title.
  // Escapes and inline code beginning outside a link retain their normal precedence.
  const openers = /\\\[{2,}|\\[^\r\n]|\x60[^\x60]+\x60|\[\[/g;
  let protectedText = "", offset = 0, opener;
  while ((opener = openers.exec(s))) {
    if (opener[0] !== "[[") continue;
    const { end, closed } = wikiEnd(s, opener.index);
    if (!closed) continue;
    protectedText += s.slice(offset, opener.index) + put(esc(s.slice(opener.index, end)));
    openers.lastIndex = offset = end;
  }
  s = protectedText + s.slice(offset);
  s = s.replace(/\\(\[{2,}|[\\*`~<>[\]!#\-.+_)|])/g, (_, c) => put(
    c.startsWith("[[") ? '<span data-wiki-literal>' + c + "</span>" : esc(c)
  ));
  s = s.replace(new RegExp(`!\\[([^\\]]*)\\]\\((files\\/[^)\\s]+)\\)(${IMG_ATTR_RE})`, "g"), (_, alt, f, attr) => {
    const w = parseImgAttr(attr);
    const css = imgCssWidth(w);
    return put(`<img src="${escAttr(fileUrl(f))}" data-file="${escAttr(f)}" alt="${escAttr(alt)}"${w ? ` data-w="${w}"` : ""}${css ? ` style="width:${css}"` : ""}>`);
  });
  s = s.replace(/`([^`]+)`/g, (_, c) => put(`<code>${esc(c)}</code>`));
  s = s.replace(LINK_MD, (whole, label, url) => {
    const source = journalSourceLink.test(url);
    if (!source && !LINK_HREF.test(url)) return whole;
    const attrs = source ? 'tabindex="0" title="일지 원문 보기"' : `title="${LINK_TITLE}"`;
    return put(`<a href="${escAttr(url)}" data-md="1" ${attrs}>`) + label + put("</a>");
  });
  s = s.replace(/<(\/?)u>/gi, (_, c) => put(`<${c}u>`));
  // the journal writes a bare <mark> (default yellow); older notes wrote <mark style="background:#rrggbb">.
  // data-s remembers the styled spelling of the default colour so it is written back the way it was read.
  s = s.replace(/<mark style="background:(#[0-9a-fA-F]{6})">/gi, (_, c) =>
    put(`<mark${c.toLowerCase() === HLS[0] ? ' data-s="1"' : ""} style="background:${c}">`));
  s = s.replace(/<mark>/gi, () => put(`<mark style="background:${HLS[0]}">`));
  s = s.replace(/<\/mark>/gi, () => put("</mark>"));
  s = s.replace(/<span style="([^"]*)">/gi, (_, css) => {
    const color = /color:\s*(#[0-9a-fA-F]{6})/.exec(css);
    const value = /(?:^|;)\s*font-size:\s*([^;]+)\s*(?=;|$)/.exec(css)?.[1].trim();
    const size = /^\d{1,2}px$/.test(value) ? value : pointFontSize(value);
    const decl = [color && `color:${color[1]}`, size && `font-size:${size}`].filter(Boolean).join(";");
    return put(decl ? `<span style="${decl}">` : "<span>");
  });
  s = s.replace(/<\/span>/gi, () => put("</span>"));
  s = esc(s)
    .replace(/\*\*\*(.+?)\*\*\*/g, "<b><i>$1</i></b>")
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\*(.+?)\*/g, "<i>$1</i>")
    .replace(/~~(.+?)~~/g, "<s>$1</s>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => hold[+i]);
}

const HEAD_RE = /^(#{1,3})[ \t]+(.*)$/;

function listHtml(nodes, inl, forceType, base = 0) {
  let out = "";
  let i = 0;
  while (i < nodes.length) {
    const t = forceType || nodes[i].type;
    let items = "";
    while (i < nodes.length && (forceType || nodes[i].type === t)) {
      const n = nodes[i++];
      const body = inl(n.text);
      const kids = n.kids.length ? listHtml(n.kids, inl, undefined, n.depth + 1) : "";
      const extra = Math.max(0, n.depth - base);
      const indent = extra ? ` data-indent="${extra}" style="--note-depth:${Math.min(extra, 10)}"` : "";
      items += `<li${n.plain ? " data-plain" : ""}${indent}${n.mark !== null && t === "ul" ? ` data-m="${n.mark}"` : ""}>${body || "<br>"}${kids}</li>`;
    }
    out += `<${t}>${items}</${t}>`;
  }
  return out;
}

const excelLength = (value) => !value || /[a-z]$/i.test(value) ? value : `${value}px`;

function excelStyle(styles) {
  const declarations = Object.entries(styles).filter(([, value]) => value != null);
  return declarations.length ? ` style="${escAttr(declarations.map(([name, value]) => `${name}:${value}`).join(";"))}"` : "";
}

const excelStripes = {
  "horz-stripe": [2, 0],
  "vert-stripe": [2, 90],
  "diag-stripe": [2, 45],
  "reverse-diag-stripe": [2, 135],
  "diag-cross": [1.5, 45, 135],
  "thick-diag-cross": [2, 45, 135],
  "thin-horz-stripe": [1, 0],
  "thin-vert-stripe": [1, 90],
  "thin-diag-stripe": [1, 45],
  "thin-reverse-diag-stripe": [1, 135],
  "thin-horz-cross": [1, 0, 90],
  "thin-diag-cross": [1, 45, 135],
};

function excelFillStyles(fill) {
  if (!fill) return {};
  const { pattern, foreground } = fill; // already validated by inspectExcelTableBlock
  if (Object.hasOwn(excelStripes, pattern)) {
    const [width, ...angles] = excelStripes[pattern];
    const layers = angles.map(angle =>
      `repeating-linear-gradient(${angle}deg, ${foreground} 0 ${width}px, transparent 0 4px)`);
    return { "background-image": layers.join(", ") };
  }
  if (pattern === "gray-50") {
    return {
      "background-image": `conic-gradient(${foreground} 25%, transparent 0 50%, ${foreground} 0 75%, transparent 0)`,
      "background-size": "2px 2px",
    };
  }
  const dotSize = { "gray-0625": "4px 4px", "gray-125": "4px 2px", "gray-25": "2px 2px", "gray-75": "2px 2px" };
  const colors = pattern === "gray-75" ? [foreground, "transparent"] : ["transparent", foreground];
  return {
    "background-image": `conic-gradient(at 1px 1px, ${colors[0]} 270deg, ${colors[1]} 0)`,
    "background-size": dotSize[pattern],
  };
}

function excelUnderlineStyles(value) {
  switch (value?.toLowerCase()) {
    case "double": return { "text-decoration-style": "double" };
    case "single-accounting":
      return { "text-decoration-style": "solid", "text-underline-offset": "0.2em", "text-decoration-skip-ink": "none" };
    case "double-accounting":
      return { "text-decoration-style": "double", "text-underline-offset": "0.2em", "text-decoration-skip-ink": "none" };
    default: return {};
  }
}

function excelCellText(displayText, richText) {
  if (richText) {
    return richText.map((line) => line.map((run) => {
      const decoration = excelUnderlineStyles(run.styles["text-underline-style"]);
      let text = `<span${excelStyle({ ...run.styles, ...decoration })}>${esc(run.text)}</span>`;
      if (run.script === 'sup' || run.script === 'sub') text = `<${run.script}>${text}</${run.script}>`;
      if (run.href) text = `<a href="${escAttr(run.href)}" data-md="1" title="${LINK_TITLE}">${text}</a>`;
      return text;
    }).join("")).join("<br>");
  }
  return esc(displayText).replace(/\r\n?|\n/g, "<br>");
}

function orientExcelText(html, rotation, layout) {
  const angle = Number(rotation);
  let orientation;
  if (layout?.toLowerCase() === "vertical-ideographic") {
    orientation = { "writing-mode": "vertical-rl", "text-orientation": "upright" };
  } else if (Math.abs(angle) === 90) {
    orientation = { "writing-mode": "vertical-rl", "text-orientation": "sideways", rotate: angle > 0 ? "180deg" : null };
  } else if (angle && Math.abs(angle) < 90) {
    // Positive Excel angles ascend as the text advances.
    orientation = { transform: `rotate(${-angle}deg)` };
  }
  return orientation ? `<span class="note-excel-oriented"${excelStyle(orientation)}>${html}</span>` : html;
}

function excelDiagonalBorders(down, up) {
  const paths = [];
  const doubleLines = [];
  for (const [value, path, corner] of [
    [down, "M0 0L100 100", "top right"],
    [up, "M0 100L100 0", "bottom right"],
  ]) {
    const stroke = excelDiagonalStroke(value);
    if (!stroke) continue;
    if (stroke.doubleWidth) {
      // A corner gradient stays perpendicular to the diagonal as the cell resizes.
      const edge = stroke.doubleWidth / 2;
      const gap = stroke.doubleWidth / 6;
      const ink = stroke.stroke;
      const bands = [
        `transparent calc(50% - ${edge}px)`,
        `${ink} calc(50% - ${edge}px) calc(50% - ${gap}px)`,
        `transparent calc(50% - ${gap}px) calc(50% + ${gap}px)`,
        `${ink} calc(50% + ${gap}px) calc(50% + ${edge}px)`,
        `transparent calc(50% + ${edge}px)`,
      ].join(", ");
      const style = excelStyle({ "background-image": `linear-gradient(to ${corner}, ${bands})` });
      doubleLines.push(`<span class="note-excel-double-diagonal" aria-hidden="true"${style}></span>`);
      continue;
    }
    paths.push(`<path d="${path}" vector-effect="non-scaling-stroke"${excelStyle(stroke)}></path>`);
  }
  const svg = paths.length
    ? `<svg class="note-excel-diagonals" aria-hidden="true" focusable="false" viewBox="0 0 100 100" preserveAspectRatio="none">${paths.join("")}</svg>`
    : "";
  return svg + doubleLines.join("");
}

function excelPatternedEdges(styles) {
  const overlays = [];
  for (const name of excelBorderEdges) {
    const pattern = excelPatternedBorder(styles[name]);
    if (!pattern) continue;
    const { width, pixels, ink, segments, slanted } = pattern;
    const side = name.slice("border-".length);
    const horizontal = side === "top" || side === "bottom";
    const angle = (horizontal ? 90 : 180) + (slanted ? 30 : 0);
    let distance = 0;
    const stops = segments.map((length, index) => {
      const start = distance * pixels;
      distance += length;
      return `${index % 2 ? "transparent" : ink} ${start}px ${distance * pixels}px`;
    });
    const overlay = excelStyle({
      [horizontal ? "height" : "width"]: width,
      "background-image": `repeating-linear-gradient(${angle}deg, ${stops.join(", ")})`,
    });
    styles[name] = `${width} solid transparent`;
    overlays.push(`<span class="note-excel-patterned-edge" data-side="${side}" aria-hidden="true"${overlay}></span>`);
  }
  return overlays.join("");
}

function blocksExcelOverflow(cell) {
  if (!cell) return false;
  return !!(cell.displayText || cell.value || cell.fillPattern || cell.styles?.["background-color"]
    || (cell.rowSpan ?? 1) > 1 || (cell.colSpan ?? 1) > 1
    || excelDiagonalStroke(cell.styles?.["mso-diagonal-down"]) || excelDiagonalStroke(cell.styles?.["mso-diagonal-up"])
    || Object.entries(cell.styles ?? {}).some(([name, value]) =>
      /^border(?:-|$)/.test(name) && !/\b(?:none|hidden)\b/i.test(value)));
}

const excelResizeHandle = '<span class="note-excel-resize" aria-hidden="true" title="끌어서 열 너비 조절"></span>';

function excelGridHtml(table, displayOptions) {
  let formatWarning = '';
  if (table.version === 2 || table.rows.some(row => row.cells.some(cell => cell?.value?.type === 'number' && cell.numberFormat))) {
    const calculation = calculateExcelTable(table);
    table = { ...table, rows: table.rows.map((row, y) => ({ ...row, cells: row.cells.map((cell, x) => {
      if (!cell || !cell.formula && !(cell.value?.type === 'number' && cell.numberFormat)) return cell;
      const result = calculation.getCell(y, x);
      const view = excelNumberDisplayCell(cell, result, table.numberSeparators, displayOptions);
      formatWarning ||= view.warning ?? '';
      return view.cell;
    }) })) };
  }
  const width = table.columns.length;
  const covered = new Uint8Array(table.rows.length * width);
  const widths = table.columns.map(id => excelLength(table.columnWidths?.[id]));
  const columns = widths.map(width => `<col${excelStyle({ width })}>`).join("");
  // The fixed layout can use the recorded column widths only when all of them are known.
  const hasColumnWidths = widths.map(Number.parseFloat).every(width => Number.isFinite(width) && width > 0);
  const layout = hasColumnWidths
    ? ` data-excel-fixed${excelStyle({ width: `calc(${widths.join(" + ")})` })}`
    : "";
  const rows = table.rows.map((row, y) => {
    const cells = row.cells.map((cell, x) => {
      if (covered[y * width + x]) return "";
      const location = `tabindex="-1" data-excel-row="${row.id}" data-excel-column="${table.columns[x]}" data-excel-x="${x}"`;
      if (!cell) return `<td ${location}>${excelResizeHandle}</td>`;
      const { rowSpan = 1, colSpan = 1, styles = {} } = cell;
      for (let r = y; r < y + rowSpan; r++) {
        covered.fill(1, r * width + x + (r === y ? 1 : 0), r * width + x + colSpan);
      }
      const dimensions = { width: excelLength(cell.width), height: excelLength(cell.height) };
      const alignment = /^(?:general)?$/i.test(styles["text-align"] ?? "") && cell.value?.type === "number"
        ? { "text-align": "right" } : {};
      const { displayText, richText } = cell;
      const runs = richText?.map((line) => line.map((run) => run.text).join("")).join("\n") === displayText
        ? richText : null;
      const {
        "mso-rotate": rotation, "layout-flow": layout, "mso-text-control": textControl,
        "mso-diagonal-down": diagonalDown, "mso-diagonal-up": diagonalUp, ...renderedStyles
      } = styles;
      const cellStyles = { ...renderedStyles, ...alignment, ...excelFillStyles(cell.fillPattern) };
      const whiteSpace = styles["white-space"]?.toLowerCase();
      if (/(?:^ | {2}| $)/m.test(displayText)) {
        // Imported display text has already had its source whitespace collapsed.
        if (whiteSpace === "normal" || whiteSpace === "pre-line") cellStyles["white-space"] = "pre-wrap";
        if (whiteSpace === "nowrap") cellStyles["white-space"] = "pre";
      }
      if (runs) {
        // A decoration on the cell would also paint runs that explicitly clear it.
        delete cellStyles["text-decoration"];
        delete cellStyles["text-decoration-line"];
      } else {
        Object.assign(cellStyles, excelUnderlineStyles(styles["text-underline-style"]));
      }
      let text = orientExcelText(excelCellText(displayText, runs), rotation, layout);
      const wraps = /^(?:normal|pre-wrap|pre-line|break-spaces)$/i.test(styles["white-space"] ?? "");
      if (hasColumnWidths && textControl?.toLowerCase() === "shrinktofit" && displayText && !/[\r\n]/.test(displayText)
        && !Number(rotation) && !layout && !/^(?:vertical|tb)/i.test(styles["writing-mode"] ?? "")
        && !wraps) {
        text = `<span class="note-excel-fit"><span>${text}</span></span>`;
      }
      let horizontal = cellStyles["text-align"]?.toLowerCase() ?? "";
      const rtl = cellStyles.direction?.toLowerCase() === "rtl";
      if (horizontal === "start") horizontal = rtl ? "right" : "left";
      else if (horizontal === "end") horizontal = rtl ? "left" : "right";
      else if (rtl && (!horizontal || horizontal === "general")) horizontal = "right";
      const centerAcross = horizontal === "center-across";
      if (centerAcross) cellStyles["text-align"] = "center";
      const extendsLeft = horizontal === "center" || horizontal === "right";
      const rightLimit = horizontal === "right" ? 0
        : horizontal === "center" ? width - x - 1
        : /^(?:general|left)?$/.test(horizontal) ? cell.overflowRight ?? 0 : 0;
      const canOverflow = (extendsLeft || rightLimit) && cell.value?.type !== "number" && !/[\r\n]/.test(displayText)
        && !textControl && !Number(rotation) && !layout && !/^(?:vertical|tb)/i.test(styles["writing-mode"] ?? "") && !wraps;
      if (hasColumnWidths && (centerAcross || canOverflow) && rowSpan === 1 && colSpan === 1 && displayText.trim()) {
        const spillInset = (direction, limit) => {
          const spillWidths = [];
          for (let step = 1; step <= limit; step++) {
            const next = x + direction * step;
            if (covered[y * width + next] || blocksExcelOverflow(row.cells[next])) break;
            spillWidths.push(widths[next]);
          }
          return spillWidths.length ? `calc(0px - ${spillWidths.join(" - ")})` : "0px";
        };
        if (centerAcross) {
          const inset = spillInset(1, Math.min(cell.overflowRight ?? 0, width - x - 1));
          if (inset !== "0px") {
            text = `<span class="note-excel-overflow" data-center-across${excelStyle({ "margin-right": inset })}>${text}</span>`;
          }
        } else {
          const left = spillInset(-1, extendsLeft ? x : 0);
          const right = spillInset(1, Math.min(rightLimit, width - x - 1));
          if (extendsLeft || right !== "0px") {
            const clip = `inset(0 ${right} 0 ${left})`;
            const align = extendsLeft ? horizontal : undefined;
            const content = align ? `<span>${text}</span>` : text;
            text = `<span class="note-excel-overflow"${align ? ` data-align="${align}"` : ""}${excelStyle({ "clip-path": clip })}>${content}</span>`;
          }
        }
      }
      const diagonals = excelDiagonalBorders(diagonalDown, diagonalUp);
      const edges = excelPatternedEdges(cellStyles);
      return `<td ${location} rowspan="${rowSpan}" colspan="${colSpan}"${excelStyle({ ...dimensions, ...cellStyles })}>${text}${diagonals}${edges}${excelResizeHandle}</td>`;
    }).join("");
    return `<tr${excelStyle({ height: excelLength(row.height) })}>${cells}</tr>`;
  }).join("");
  const warning = formatWarning ? ` data-excel-number-warning="${escAttr(formatWarning)}"` : '';
  return `<table class="note-excel-grid" aria-label="Excel 표"${layout}${warning} hidden><colgroup>${columns}</colgroup><tbody>${rows}</tbody></table>`;
}

/** A column renders independently, but ID uniqueness is checked across the mounted document. */
export function refreshExcelTableViews(root) {
  const blocks = root.querySelectorAll("[data-excel-id][data-raw]");
  const ids = new Map();
  for (const block of blocks) {
    const id = block.dataset.excelId;
    ids.set(id, ids.has(id) ? null : block);
  }
  for (const block of blocks) {
    const table = block.querySelector(":scope > .note-excel-grid");
    if (!table) continue;
    const unique = ids.get(block.dataset.excelId) === block;
    table.hidden = !unique;
    block.querySelector(":scope > pre").hidden = unique;
    block.toggleAttribute("data-excel-visible", unique);
    block.title = unique && block._tableHistory
      ? "셀 편집 · F2 또는 더블클릭 | 셀 내용 지우기 · Delete"
      : "앱이 편집하지 않는 블록이에요. 파일에는 원문 그대로 남아요.";
  }
}

// Read-only blocks are displayed from parsed data and always serialized from data-src.
const NOTE_TOC = "<!-- mi-note-toc -->";

export function tocHtml(at = ` data-src="${escAttr(NOTE_TOC)}"`) {
  return `<div${at} data-raw="1" data-note-toc contenteditable="false" role="navigation" aria-label="목차">목차</div>`;
}

function rawHtml(b, at, numberMarkdown) {
  if (b.kind === "comment" && b.src === NOTE_TOC) return tocHtml(at);
  const lines = b.src.split(/\r\n?|\n/);
  let inner;
  let excelId = "";
  if (b.kind === "code") {
    const lang = (/^ {0,3}(?:`{3,}|~{3,})\s*(\S*)/.exec(lines[0]) || [])[1] || "";
    const body = lines.slice(1);
    if (body.length && /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(body[body.length - 1])) body.pop();
    inner = `<pre>${lang ? `<span class="rb-tag">${esc(lang)}</span>` : ""}<code>${esc(body.join("\n"))}</code></pre>`;
    const excel = inspectExcelTableBlock(b);
    if (excel) {
      excelId = ` data-excel-id="${escAttr(excel.id)}"`;
      if (excel.table) inner += excelGridHtml(excel.table, excelNumberDisplayOptions(numberMarkdown, excel.id));
    }
  } else if (b.kind === "table") {
    const table = parseNoteTable(b.src);
    if (table) {
      const rowHtml = (row, tag) => Array.from({ length: table.width }, (_, index) =>
        `<${tag}>${esc(cellText(row.cells[index]))}</${tag}>`
      ).join("");
      const head = rowHtml(table.rows[0], "th");
      const body = table.rows.slice(1).map((row) => `<tr>${rowHtml(row, "td")}</tr>`).join("");
      inner = `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    } else {
      inner = `<code class="rb-plain">${esc(b.src)}</code>`;
    }
  } else if (b.kind === "quote") {
    inner = `<blockquote>${lines.map((l) => esc(l.replace(/^ {0,3}> ?/, ""))).join("<br>")}</blockquote>`;
  } else if (b.kind === "hr") {
    inner = "<hr>";
  } else {
    inner = `<code class="rb-plain">${esc(b.src)}</code>`;
  }
  return `<div class="raw"${at}${excelId} data-raw="1" data-k="${b.kind}" contenteditable="false" title="앱이 편집하지 않는 블록이에요. 파일에는 원문 그대로 남아요.">${inner}</div>`;
}

export function mdToHtml(md, fileUrl = (f) => f, journalExcerpt = false, numberMarkdown = md) {
  const seg = segment(md);
  const inl = (t) => inlineToHtml(t, fileUrl);
  // Adjacent paragraphs and bullets can belong to one outline. Keep raw blocks and blank separators intact.
  const blocks = [];
  for (const block of seg.blocks) {
    const last = blocks.at(-1);
    if (!journalExcerpt && last && /^(?:\r\n|\r|\n)$/.test(last.gap)
        && ["list", "p", "mixed"].includes(last.kind) && ["list", "p"].includes(block.kind)
        && (last.kind === "mixed" || last.kind !== block.kind)
        && !/(?:^|\n)\s*\d+[.)](?:\s|$)/.test(last.src) && !/^\s*\d+[.)](?:\s|$)/.test(block.src)
        && (last.kind === "mixed" || /(?:^|\n) {2}/.test(last.src) || /^ {2}/.test(block.src))) {
      last.src += last.gap + block.src;
      last.gap = block.gap;
      last.kind = "mixed";
    } else blocks.push({ ...block });
  }
  const out = blocks.map((b, k) => {
    const at = ` data-src="${escAttr(b.src)}" data-gap="${escAttr(b.gap)}" data-i="${k}"`
      + (k === 0 && seg.pre ? ` data-pre="${escAttr(seg.pre)}"` : "")
      + (k === blocks.length - 1 ? ' data-end="1"' : "");
    if (b.kind === "h") {
      const m = HEAD_RE.exec(b.src.replace(/\s+$/, ""));
      return `<h${m[1].length}${at}>${inl(m[2])}</h${m[1].length}>`;
    }
    if (b.kind === "p") {
      const spaces = b.src.match(/^(?: {2})*/)[0].length;
      const depth = spaces / STEP;
      const indent = depth ? ` data-indent="${depth}" style="--note-depth:${Math.min(depth, 10)}"` : "";
      return `<div${at}${indent}>${inl(b.src.trim())}</div>`;
    }
    if (b.kind === "list" || b.kind === "mixed") {
      const tree = listTree(b.src, b.kind === "mixed");
      const marker = journalExcerpt && /^([ \t]*)(?:(\d+)[.)]|[-*+])/.exec(b.src);
      const depth = !journalExcerpt ? tree.reduce((min, n) => Math.min(min, n.depth), tree[0].depth) : marker ? Math.floor(marker[1].replace(/\t/g, "  ").length / STEP) : 0;
      const visibleDepth = Math.min(depth, 10);
      // The read-only journal preview also renders this markup, outside the note editor stylesheet.
      const previewMargin = journalExcerpt ? ";margin-inline-start:calc(var(--note-depth) * var(--note-list-step, 22px))" : "";
      const indent = depth ? ` data-base-depth="${depth}" style="--note-depth:${visibleDepth}${previewMargin}"` : "";
      const number = marker && marker[2] && /^\d{1,9}$/.test(marker[2]) ? ` start="${marker[2]}"` : "";
      return listHtml(tree, inl, tree[0].type, depth).replace(/^<(ul|ol)>/, `<$1${at}${indent}${number}>`);
    }
    return rawHtml(b, at, numberMarkdown);
  });
  return out.join("") || "<div><br></div>";
}

/** Fills `root` from markdown and records, per block, what it serializes to now (the "untouched" test on save). */
export function loadInto(root, md, fileUrl, journalExcerpt = false) {
  root.innerHTML = mdToHtml(md, fileUrl, journalExcerpt);
  refreshExcelTableViews(root);
  root.dataset.eol = md.match(/\r\n|\r|\n/)?.[0] || "\n";
  for (const n of root.children) {
    if (!n.hasAttribute("data-src") || n.hasAttribute("data-raw")) continue;
    const t = [];
    elementBlocks(n, t);
    n.setAttribute("data-sig", t.map((b) => b.text).join("\n\n"));
  }
}

// ------------------------------------------------------------ serializer --
function hex(c) {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(c || "");
  if (!m) return /^#[0-9a-f]{6}$/i.test(c || "") ? c.toLowerCase() : null;
  if (m[4] !== undefined && +m[4] === 0) return null;
  return "#" + [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, "0")).join("");
}

function escPlain(text, linkLabel = false) {
  const escaped = text.replace(/\u00a0/g, " ").replace(/[\\*`~<]/g, "\\$&");
  return linkLabel ? escaped.replace(/[\[\]]/g, "\\$&") : escaped.replace(/!\[/g, "\\!\\[");
}

function escText(text, linkLabel) {
  // Link delimiters are parsed after escapes, so literal brackets can stay inside the label.
  if (linkLabel) return escPlain(text, true);
  let out = "", offset = 0;
  for (const token of wikiTokens(text, true)) {
    const prefix = text.slice(offset, token.start);
    const escapes = prefix.match(/\\+$/)?.[0].length || 0;
    if (!token.closed) {
      if (escapes % 2) {
        out += escPlain(prefix.slice(0, -1)) + "\\[[";
        offset = token.start + 2;
      }
      continue;
    }
    const literal = text.slice(token.start, token.end);
    out += escapes % 2
      ? escPlain(prefix.slice(0, -1)) + "\\" + literal
      : escPlain(prefix) + literal;
    offset = token.end;
  }
  return out + escPlain(text.slice(offset));
}

// Markdown code is literal. A point size applied inside it needs its own code run.
function inlineCodeMd(node, linkLabel) {
  const text = node.textContent;
  if (!text || text.includes("`")) return escText(text, linkLabel);
  const runs = [];
  function collect(parent, inheritedSize) {
    const size = pointFontSize(parent.style?.fontSize) || inheritedSize;
    for (const child of parent.childNodes) {
      if (child.nodeType === 1) {
        collect(child, size);
      } else if (child.nodeType === 3 && child.data) {
        const last = runs.at(-1);
        if (last?.size === size) last.text += child.data;
        else runs.push({ text: child.data, size });
      }
    }
  }
  collect(node, "");
  return runs.map(({ text, size }) => {
    const code = `\`${text}\``;
    return size ? `<span style="font-size:${size}">${code}</span>` : code;
  }).join("");
}

function inl(node, linkLabel = false) {
  let s = "";
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      s += escText(n.textContent, linkLabel);
      continue;
    }
    if (n.nodeType !== 1) continue;
    const t = n.tagName.toLowerCase();
    if (n.hasAttribute("data-wiki-literal") && /^\[+$/.test(n.textContent)) {
      s += "\\" + n.textContent;
      continue;
    }
    if (t === "br") {
      s += "\n";
      continue;
    }
    if (t === "img") {
      const f = n.getAttribute("data-file");
      if (f) s += `![${(n.getAttribute("alt") || "").replace(/[\]\n]/g, "")}](${f})${imgSuffix(n.getAttribute("data-w"))}`;
      continue;
    }
    if (t === "code") {
      s += inlineCodeMd(n, linkLabel);
      continue;
    }
    if (/^(ul|ol|div|p|h[1-6]|li)$/.test(t)) {
      s += inl(n, linkLabel); // stray nested block inside an inline run
      continue;
    }
    const href = t === "a" ? n.getAttribute("href") || "" : "";
    if (t === "a" && !LINK_HREF.test(href) && !journalSourceLink.test(href)) {
      s += inl(n, linkLabel);
      continue;
    }
    let inner = inl(n, linkLabel || Boolean(href));
    if (!inner) continue;
    const st = n.style || {};
    const fw = st.fontWeight;
    if (t === "b" || t === "strong" || fw === "bold" || +fw >= 600) inner = `**${inner}**`;
    if (t === "i" || t === "em" || st.fontStyle === "italic") inner = `*${inner}*`;
    const deco = st.textDecorationLine || st.textDecoration || "";
    if (t === "s" || t === "strike" || t === "del" || deco.includes("line-through")) inner = `~~${inner}~~`;
    if (t === "u" || deco.includes("underline")) inner = `<u>${inner}</u>`;
    const bg = hex(st.backgroundColor);
    if (bg) {
      // default yellow is the journal's bare <mark>, unless the file spelled it with a style
      inner = bg === HLS[0] && !n.hasAttribute("data-s") ? `<mark>${inner}</mark>` : `<mark style="background:${bg}">${inner}</mark>`;
    }
    const col = hex(st.color);
    const fs = /^(\d{1,2})px$/.exec(st.fontSize)?.[1];
    const size = SIZES.includes(+fs) && +fs !== BASE_PX ? st.fontSize : pointFontSize(st.fontSize);
    const css = [];
    if (col && COLORS.includes(col) && col !== COLORS[0]) css.push(`color:${col}`);
    if (size) css.push(`font-size:${size}`);
    if (css.length) inner = `<span style="${css.join(";")}">${inner}</span>`;
    // Chromium can style the anchor itself when the entire label is selected.
    if (href) inner = `[${inner}](${markdownUrl(href)})`;
    s += inner;
  }
  return s;
}

// Line-start characters that would be read as block markers must be escaped.
const LINE_START = /^(#{1,6}(?:\s|$)|[-+](?:\s|$)|-{3,}\s*$|_{3,}\s*$|[>|])/;
function paragraphText(raw) {
  const lines = raw.split("\n").map((l) => l.replace(/^\s+|\s+$/g, ""));
  return lines
    .filter((l, i) => l || (i > 0 && i < lines.length - 1))
    .map((l) => (LINE_START.test(l) ? "\\" + l : l.replace(/^(\d+)([.)])(\s|$)/, "$1\\$2$3")))
    .join("\n");
}

export const MARK_VALUES = [" ", "x", "*", "!"];

function itemText(li) {
  const body = document.createElement("div");
  const subs = [];
  for (const c of li.childNodes) {
    if (c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName)) subs.push(c);
    else body.append(c.cloneNode(true));
  }
  const text = inl(body).replace(/\s*\n\s*/g, " ").trim();
  if (li.hasAttribute("data-plain")) return { text: paragraphText(text), subs };
  return { text: /^\[[ xX*!]\](\s|$)/.test(text) ? "\\" + text : text, subs };
}

function listLines(list, depth, out) {
  depth += Number(list.dataset.baseDepth) || 0;
  const ordered = list.tagName === "OL";
  let i = 0;
  for (const li of list.children) {
    if (/^(UL|OL)$/.test(li.tagName)) { // a list directly inside a list (browser indent output)
      listLines(li, depth + 1, out);
      continue;
    }
    if (li.tagName !== "LI") continue;
    i++;
    const { text, subs } = itemText(li);
    const m = li.getAttribute("data-m");
    const mark = !ordered && MARK_VALUES.includes(m) ? `[${m}] ` : "";
    const level = depth + (Number(li.dataset.indent) || 0);
    const marker = li.hasAttribute("data-plain") ? "" : (ordered ? `${i}. ` : "- ");
    out.push((" ".repeat(level * STEP) + marker + mark + text).replace(/\s+$/, ""));
    subs.forEach((s) => listLines(s, level + 1, out));
  }
}

const BLOCK_CHILD = /^(div|p|h[1-6]|ul|ol)$/i;

function elementBlocks(n, out) {
  const t = n.tagName.toLowerCase();
  if (/^h[1-6]$/.test(t)) {
    const text = inl(n).replace(/\s*\n\s*/g, " ").trim();
    if (text) out.push({ text: "#".repeat(Math.min(+t[1], 3)) + " " + text });
  } else if (t === "ul" || t === "ol") {
    const lines = [];
    listLines(n, 0, lines);
    if (lines.length) out.push({ text: lines.join("\n"), list: true });
  } else if ([...n.children].some((c) => BLOCK_CHILD.test(c.tagName))) {
    blocks(n, out);
  } else {
    const text = paragraphText(inl(n));
    if (text.trim()) {
      const depth = Number(n.dataset.indent) || 0;
      const prefix = " ".repeat(depth * STEP);
      out.push({ text: prefix ? text.replace(/^/gm, prefix) : text });
    }
  }
}

const BLOCK_TAG = /^(div|p|h[1-6]|ul|ol|blockquote|pre|table)$/;

function blocks(root, out, top = false) {
  let loose = [];
  const flushLoose = () => {
    const wrap = document.createElement("div");
    loose.forEach((n) => wrap.append(n.cloneNode(true)));
    loose = [];
    const text = paragraphText(inl(wrap));
    if (text.trim()) out.push({ text });
  };
  for (const n of root.childNodes) {
    const t = n.nodeType === 1 ? n.tagName.toLowerCase() : "";
    if (!t || !BLOCK_TAG.test(t)) {
      loose.push(n);
      continue;
    }
    flushLoose();
    if (!top) {
      elementBlocks(n, out);
      continue;
    }
    // top level: an untouched block is written from the text it was read from
    const src = n.getAttribute("data-src");
    if (src !== null && n.hasAttribute("data-raw")) {
      out.push({ text: src, el: n, end: true, original: true });
      continue;
    }
    const mine = [];
    elementBlocks(n, mine);
    if (src !== null && n.getAttribute("data-sig") === mine.map((b) => b.text).join("\n\n")) {
      out.push({ text: src, el: n, end: true, original: true });
    } else {
      mine.forEach((b, k) => out.push({ ...b, el: n, end: k === mine.length - 1 }));
    }
  }
  flushLoose();
}

// Blank lines between blocks come from the file when both neighbours are still neighbours; otherwise one blank line.
function assemble(pieces, root) {
  if (!pieces.length) return "";
  const num = (e, a) => (e && e.hasAttribute(a) ? +e.getAttribute(a) : NaN);
  let res = "";
  const eol = root.dataset?.eol || "\n";
  const first = pieces[0].el;
  if (first && num(first, "data-i") === 0 && first.hasAttribute("data-pre")) res += first.getAttribute("data-pre");
  pieces.forEach((p, k) => {
    res += p.original ? p.text : p.text.replace(/\n/g, eol);
    const nx = pieces[k + 1];
    const el = p.el;
    const keep = el && p.end && el.hasAttribute("data-gap");
    if (!nx) res += keep && el.hasAttribute("data-end") ? el.getAttribute("data-gap") : eol;
    else res += keep && nx.el && nx.el !== el && num(nx.el, "data-i") === num(el, "data-i") + 1 ? el.getAttribute("data-gap") : eol + eol;
  });
  return res;
}

export function htmlToMd(root) {
  const pieces = [];
  blocks(root, pieces, true);
  return assemble(pieces, root);
}
