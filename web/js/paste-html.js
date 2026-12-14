// Clipboard HTML -> note blocks (V-001). Pure functions: no DOM, no network, so Node can test them.
//
// The browser never gives us a DOM we trust for Excel / OneNote clipboard HTML (it is full of MS Office markup, class
// based styles in <style>, conditional comments), so this module has its own tolerant tokenizer. Output is a small block
// model; the note editor decides where to put the blocks.
//
// V-007 (OneNote paste) extends this file:
//   * `parseHtml` / `styleOf` / `collectRuns` / `runsToMarkdown` are the shared building blocks (inline styles -> runs ->
//     the same markdown the note format stores: **bold** *italic* ~~strike~~ <u> <mark> <span style="color">).
//   * add a block parser with `registerBlockParser(name, fn)`; `htmlToBlocks` runs every parser over the document and
//     returns the first non-null result. A parser gets `(doc, ctx)` and returns `{ type, ... }` or null.
// Blocks today: `{ type: "table", ... }` (see `tableBlockFromGrid`).

import { BASE_PX, COLORS, HLS, SIZES, markdownUrl } from "./mdconv.js";
import { imgSuffix } from "./memocore.js";
import { EXCEL_HTML_NS, unwrapClipboardHtml } from "./excel-clipboard.js";
import { HTML_NAMED_REFERENCES, MAX_HTML_REFERENCE_LENGTH } from "./html-named-references.js";
import { cellSource, parseClipboardTable } from "./note-table-model.js";
import { excelCellMetadata, excelColumnLayout, excelNumberSeparators, excelRowHeights, excelTextStyles, isExcelStyle, sameExcelTextStyles, visibilityIsCollapsed, isExcelTextLink } from "./paste-excel.js";

// ---------------------------------------------------------------- limits --
export const PASTE_LIMITS = { cells: 10000, rows: 1000, cols: 60 };
export const PASTE_IMAGE_LIMIT = 30;

// ---------------------------------------------------------------- tokenizer --
const VOID = new Set(["br", "col", "hr", "img", "meta", "link", "input", "wbr", "area", "base", "param", "source", "track"]);
const RAW_TEXT = new Set(["style", "script"]);
const CELL = new Set(["td", "th"]);
const ROW_GROUP = new Set(["thead", "tbody", "tfoot"]);
const TABLE_CONTAINERS = new Set(["table", "caption", "colgroup", "tr", ...ROW_GROUP, ...CELL]);
const INLINE_CONTAINERS = new Set(["span", "font", "b", "strong", "i", "em", "cite", "u", "ins", "s", "strike", "del", "a", "mark", "sup", "sub"]);
// opening tag -> tags it implicitly closes (only while they are open inside the same table / list)
const CLOSES = {
  td: ["td", "th"], th: ["td", "th"],
  colgroup: ["colgroup"],
  tr: ["td", "th", "tr", "colgroup"],
  thead: ["td", "th", "tr", "thead", "tbody", "tfoot", "colgroup"],
  tbody: ["td", "th", "tr", "thead", "tbody", "tfoot", "colgroup"],
  tfoot: ["td", "th", "tr", "thead", "tbody", "tfoot", "colgroup"],
  li: ["li"], p: ["p"], option: ["option"],
};
const SCOPE = { td: "table", th: "table", colgroup: "table", tr: "table", thead: "table", tbody: "table", tfoot: "table", li: "ul|ol", p: "" };

// HTML interprets numeric references in this range using the Windows-1252 substitutions.
const LEGACY_NUMERIC = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

export function decodeEntities(text, inAttribute = false) {
  return text.replace(/&(?:(#x[0-9a-f]+|#\d+);?|([a-z][a-z0-9]*;?))/gi, (whole, numeric, name, offset) => {
    if (numeric) {
      const code = numeric[1].toLowerCase() === "x" ? parseInt(numeric.slice(2), 16) : parseInt(numeric.slice(1), 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\uFFFD";
      if (code >= 0x80 && code <= 0x9f) return LEGACY_NUMERIC[code - 0x80];
      return String.fromCodePoint(code);
    }
    // HTML takes the longest matching name, including legacy names without a semicolon.
    for (let length = Math.min(name.length, MAX_HTML_REFERENCE_LENGTH); length > 0; length--) {
      const reference = name.slice(0, length);
      if (!Object.hasOwn(HTML_NAMED_REFERENCES, reference)) continue;
      const end = length + 1;
      // In attributes a legacy name remains literal before an ASCII letter, digit, or '='.
      if (inAttribute && !reference.endsWith(";") && /[a-z0-9=]/i.test(text.charAt(offset + end))) return whole;
      return HTML_NAMED_REFERENCES[reference] + whole.slice(end);
    }
    return whole;
  });
}

function readAttributes(source) {
  const attrs = Object.create(null);
  // HTML separates attributes with ASCII whitespace. Unicode spaces can be part of a value or name.
  const re = /([^\t\n\f\r =/>"']+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    const name = match[1].toLowerCase();
    // HTML keeps the first occurrence of each attribute, including empty values.
    if (!Object.hasOwn(attrs, name)) attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "", true);
  }
  return attrs;
}

/** Tolerant HTML parser. Returns `{ root, styles }` (`styles` = all <style> text, for class rules). */
export function parseHtml(html) {
  // Normalize source line endings before decoding text and attribute character references.
  html = html.replace(/\r\n?/g, "\n");
  const root = { tag: "#root", attrs: {}, children: [], parent: null };
  let current = root;
  let styles = "";
  const tagRe = /<!--[\s\S]*?-->|<![^>]*>|<\/\s*([a-z][^\s>/]*)\s*>|<([a-z][^\s>/]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  let last = 0;
  const addText = (text) => {
    if (text) current.children.push({ text: decodeEntities(text), parent: current });
  };
  const inScope = (tag, scopeTags) => {
    for (let node = current; node && node.tag !== "#root"; node = node.parent) {
      if (node.tag === tag) return node;
      if (scopeTags && scopeTags.split("|").includes(node.tag)) return null;
    }
    return null;
  };
  let match;
  while ((match = tagRe.exec(html))) {
    addText(html.slice(last, match.index));
    last = tagRe.lastIndex;
    if (match[1]) { // closing tag
      const name = match[1].toLowerCase();
      const open = inScope(name, "");
      if (open) current = open.parent;
      continue;
    }
    if (!match[2]) continue; // comment / conditional comment / doctype
    const name = match[2].toLowerCase();
    const attrs = readAttributes(match[3] || "");
    // HTML table and formatting elements stay open even with a trailing slash. Office XML can self-close.
    const selfClosed = !TABLE_CONTAINERS.has(name) && !INLINE_CONTAINERS.has(name) && /\/\s*$/.test(match[3] || "");
    if (RAW_TEXT.has(name)) {
      const close = new RegExp("</" + name + "\\s*>", "i");
      const rest = html.slice(last);
      const end = close.exec(rest);
      const body = end ? rest.slice(0, end.index) : rest;
      if (name === "style") styles += "\n" + body;
      last += end ? end.index + end[0].length : rest.length;
      tagRe.lastIndex = last;
      continue;
    }
    // A new table section may close an open cell, its row, and its section.
    for (const closing of CLOSES[name] || []) {
      const open = inScope(closing, SCOPE[name]);
      if (open) current = open.parent;
    }
    const node = { tag: name, attrs, children: [], parent: current };
    current.children.push(node);
    if (!VOID.has(name) && !selfClosed) current = node;
  }
  addText(html.slice(last));
  return { root, styles };
}

export function* walk(node) {
  yield node;
  for (const child of node.children || []) yield* walk(child);
}

export const textOf = (node) => node.text ?? (node.children || []).map(textOf).join("");

// ---------------------------------------------------------------- CSS --
function stripCssComments(css, stylesheet) {
  // Keep strings and escapes intact. Office's HTML wrapper markers only delimit stylesheets.
  const nameChar = /[\w\u0080-\uffff-]/;
  return css.replace(/("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S])|(?:\/\*[\s\S]*?\*\/)+|(<!--|-->)/g,
    (match, literal, wrapper, offset) => {
      if (literal !== undefined) return literal;
      if (wrapper !== undefined) return stylesheet ? "" : wrapper;
      if (!stylesheet) return " ";
      // Comments separate identifiers but do not break compound selectors such as td/**/.result.
      return nameChar.test(css.charAt(offset - 1)) && nameChar.test(css.charAt(offset + match.length)) ? " " : "";
    });
}

// Unicode spaces such as NBSP are identifier characters in CSS.
const trimCssWhitespace = (value) => value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");

function parseDeclarations(css) {
  const decl = Object.create(null);
  const important = new Set();
  // Excel format strings can contain quoted section separators and escaped semicolons.
  const declarations = css.match(/(?:\\[\s\S]|"(?:(?:\\[\s\S])|[^"\\])*"|'(?:(?:\\[\s\S])|[^'\\])*'|[^;"'\\])+/g) || [];
  for (const part of declarations) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    const name = decodeCssName(trimCssWhitespace(part.slice(0, at))).toLowerCase();
    const raw = trimCssWhitespace(part.slice(at + 1));
    const priority = raw.includes("!") ? Array.from(raw.matchAll(PRIORITY_TOKENS)).at(-1) : undefined;
    const hasPriority = decodeCssName(priority?.groups.name ?? "").toLowerCase() === "important";
    const unprioritized = hasPriority ? trimCssWhitespace(raw.slice(0, priority.index)) : raw;
    if (!name || !unprioritized) continue;
    const whiteSpace = name === "white-space" ? parseWhiteSpace(unprioritized) : null;
    if (name === "white-space" && !whiteSpace) continue;
    const properties = whiteSpace
      ? WHITE_SPACE_PROPERTIES.map((property, index) => [property, whiteSpace[index]])
      : [[name, parsePropertyValue(name, unprioritized)]];
    for (const [property, value] of properties) {
      if (!value || (!hasPriority && important.has(property))) continue;
      decl[property] = value;
      if (hasPriority) important.add(property);
    }
  }
  return { decl, important };
}

function splitSelectors(source) {
  const selectors = [];
  const closing = [];
  let start = 0;
  // Commas in pseudo-class arguments, attribute selectors, and escaped names stay inside their selector.
  const tokens = /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[(),\[\]]/g;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token === "(" || token === "[") closing.push(token === "(" ? ")" : "]");
    else if (token === ")" || token === "]") {
      if (closing.pop() !== token) return [];
    } else if (token === "," && !closing.length) {
      selectors.push(source.slice(start, match.index));
      start = match.index + 1;
    }
  }
  if (closing.length) return [];
  selectors.push(source.slice(start));
  return selectors;
}

const CSS_ESCAPE = String.raw`\\(?:([0-9a-f]{6}|[0-9a-f]{1,5}(?![0-9a-f]))[\t\n\f\r ]?|([^\n\f\r0-9a-f]))`;
// Only an unescaped bang followed by an identifier outside a string can set priority.
const PRIORITY_TOKENS = new RegExp(
  String.raw`"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|${CSS_ESCAPE}|![\t\n\f\r ]*(?<name>(?:[\w\u0080-\uffff-]|${CSS_ESCAPE})+)[\t\n\f\r ]*$`, "gi",
);
const CSS_CLASS = String.raw`\.(?:[\w\u0080-\uffff-]|${CSS_ESCAPE})*`;
const CLASS_TOKENS = new RegExp(CSS_CLASS, "gi");
const NAME_ESCAPES = new RegExp(CSS_ESCAPE, "gi");
const SIMPLE_SELECTOR = new RegExp(
  String.raw`^[\t\n\f\r ]*([a-z][a-z0-9]*)?((?:${CSS_CLASS})*)[\t\n\f\r ]*$`, "i",
);
const CSS_KEYWORD = String.raw`(?:[a-z-]|${CSS_ESCAPE})+`;
const DISPLAY_VALUE = new RegExp(String.raw`^${CSS_KEYWORD}(?:[\t\n\f\r ]+${CSS_KEYWORD}){0,2}$`, "i");
const CSS_KEYWORDS = new RegExp(CSS_KEYWORD, "gi");
const DISPLAY_OUTER = new Set(["block", "inline"]);
const DISPLAY_INNER = new Set(["flow", "flow-root", "table", "flex", "grid", "ruby", "math"]);
const DISPLAY_SINGLE = new Set([
  "none", "contents", "list-item", "inline-block", "inline-table", "inline-flex", "inline-grid",
  "table-row-group", "table-header-group", "table-footer-group", "table-row", "table-cell",
  "table-column-group", "table-column", "table-caption", "ruby-text", "-webkit-box", "-webkit-inline-box",
  "initial", "inherit", "unset", "revert", "revert-layer",
]);

function decodeCssName(name) {
  return name.replace(NAME_ESCAPES, (_, hex, char) => {
    if (!hex) return char;
    const code = parseInt(hex, 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
      ? "\ufffd"
      : String.fromCodePoint(code);
  });
}

function parseDisplay(value) {
  // Preserve deferred values. The clipboard parser does not resolve CSS substitutions.
  if (/^(?:var|env|attr)\([\s\S]*\)$/i.test(value)) return value;
  if (!DISPLAY_VALUE.test(value)) return "";
  const tokens = Array.from(value.matchAll(CSS_KEYWORDS), ([word]) => decodeCssName(word).toLowerCase());
  const [first] = tokens;
  if (tokens.length === 1 && (DISPLAY_SINGLE.has(first) || DISPLAY_OUTER.has(first) || DISPLAY_INNER.has(first))) return first;

  const outer = tokens.filter((word) => DISPLAY_OUTER.has(word));
  const inner = tokens.filter((word) => DISPLAY_INNER.has(word));
  const list = tokens.includes("list-item");
  if (outer.length > 1 || inner.length > 1 || outer.length + inner.length + Number(list) !== tokens.length) return "";
  if (list && inner.length && inner[0] !== "flow" && inner[0] !== "flow-root") return "";
  return tokens.join(" ");
}

const WHITE_SPACE_VALUE = new RegExp(String.raw`^${CSS_KEYWORD}(?:[\t\n\f\r ]+${CSS_KEYWORD})?$`, "i");
const SINGLE_CSS_KEYWORD = new RegExp(String.raw`^${CSS_KEYWORD}$`, "i");
const WHITE_SPACE_PROPERTIES = ["white-space-collapse", "text-wrap-mode"];
const CSS_WIDE_KEYWORDS = new Set(["initial", "inherit", "unset", "revert", "revert-layer"]);
const VISIBILITY_KEYWORDS = new Set(["visible", "hidden", "collapse", ...CSS_WIDE_KEYWORDS]);
const WHITE_SPACE_MODES = new Map([
  ["normal", ["collapse", "wrap"]],
  ["nowrap", ["collapse", "nowrap"]],
  ["pre", ["preserve", "nowrap"]],
  ["pre-wrap", ["preserve", "wrap"]],
  ["pre-line", ["preserve-breaks", "wrap"]],
  ["break-spaces", ["break-spaces", "wrap"]],
]);
const WHITE_SPACE_BY_COLLAPSE = new Map([
  ["collapse", ["normal", "nowrap"]],
  ["preserve", ["pre-wrap", "pre"]],
  ["preserve-breaks", ["pre-line", null]],
  ["break-spaces", ["break-spaces", null]],
]);

function parseWhiteSpace(value) {
  // Preserve deferred values. The clipboard parser does not resolve CSS substitutions.
  if (/^(?:var|env|attr)\([\s\S]*\)$/i.test(value)) return [value, value];
  if (!WHITE_SPACE_VALUE.test(value)) return null;
  const tokens = Array.from(value.matchAll(CSS_KEYWORDS), ([word]) => decodeCssName(word).toLowerCase());
  const [first, second] = tokens;
  if (!second && CSS_WIDE_KEYWORDS.has(first)) return [first, first];
  if (!second) {
    if (WHITE_SPACE_MODES.has(first)) return WHITE_SPACE_MODES.get(first);
    if (WHITE_SPACE_BY_COLLAPSE.has(first)) return [first, "wrap"];
    return first === "wrap" ? WHITE_SPACE_MODES.get("normal") : null;
  }
  const [collapse, wrap] = WHITE_SPACE_BY_COLLAPSE.has(first) ? [first, second] : [second, first];
  return WHITE_SPACE_BY_COLLAPSE.has(collapse) && (wrap === "wrap" || wrap === "nowrap") ? [collapse, wrap] : null;
}

function parsePropertyValue(name, value) {
  if (name === "display") return parseDisplay(value);
  if (name === "direction") {
    const keyword = SINGLE_CSS_KEYWORD.test(value) ? decodeCssName(value).toLowerCase() : "";
    return /^(?:ltr|rtl|initial|inherit|unset)$/.test(keyword) ? keyword : "";
  }
  if (name === "text-align" || name === "vertical-align") {
    let keyword = SINGLE_CSS_KEYWORD.test(value) ? decodeCssName(value).toLowerCase() : "";
    if (name === "text-align" && /^-webkit-(?:left|right|center)$/.test(keyword)) {
      keyword = keyword.slice("-webkit-".length);
    }
    // Keep these legacy values available to the stored format and HTML hints.
    if (name === "vertical-align" && /^(?:center|justify)$/.test(keyword)) return "";
    if (name === "vertical-align" && /^(?:super|sub)$/.test(keyword)) return keyword;
    const supported = isExcelStyle(name, keyword) || /^(?:initial|inherit|unset)$/.test(keyword);
    return supported ? keyword : "";
  }
  if (name === "visibility") {
    if (/^(?:var|env|attr)\([\s\S]*\)$/i.test(value)) return value;
    if (!SINGLE_CSS_KEYWORD.test(value)) return "";
    const keyword = decodeCssName(value).toLowerCase();
    return VISIBILITY_KEYWORDS.has(keyword) ? keyword : "";
  }
  if (!WHITE_SPACE_PROPERTIES.includes(name)) return value;
  if (/^(?:var|env|attr)\([\s\S]*\)$/i.test(value)) return value;
  if (!WHITE_SPACE_VALUE.test(value)) return "";
  const keyword = decodeCssName(value).toLowerCase();
  if (CSS_WIDE_KEYWORDS.has(keyword)) return keyword;
  const valid = name === "white-space-collapse" ? WHITE_SPACE_BY_COLLAPSE.has(keyword) : keyword === "wrap" || keyword === "nowrap";
  return valid ? keyword : "";
}

/** Interprets the simple tag and class selectors used by spreadsheet exports. */
export function parseStyleSheet(css) {
  const rules = [];
  const clean = stripCssComments(css, true);
  // Escaped selector punctuation and quoted Excel formats can contain literal braces.
  const re = /((?:\\[\s\S]|[^{}@\\])+)\{((?:\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^{}"'\\])*)\}/g;
  let match;
  while ((match = re.exec(clean))) {
    const selectors = [];
    for (const selector of splitSelectors(match[1])) {
      const simple = SIMPLE_SELECTOR.exec(selector);
      if (!simple) continue;
      const tag = simple[1]?.toLowerCase() || "";
      const names = Array.from(simple[2].matchAll(CLASS_TOKENS), (match) => match[0].slice(1));
      // A malformed simple selector invalidates the entire comma-separated rule.
      if ((!tag && !names.length) || names.some((name) => !/^(?:--|-?[a-z_\u0080-\uffff\\])/i.test(name))) {
        selectors.length = 0;
        break;
      }
      const classes = names.map(decodeCssName);
      selectors.push({ tag, classes, specificity: classes.length * 2 + Number(Boolean(tag)) });
    }
    if (selectors.length) {
      const declarations = parseDeclarations(match[2]);
      for (const selector of selectors) rules.push({ ...selector, ...declarations });
    }
  }
  return rules;
}

/** Declared style of one element, using the cascade for the supported selectors. */
export function styleOf(node, rules = []) {
  if (!node.attrs) return {};
  if (node.style) return node.style;
  // HTML class tokens are separated by ASCII whitespace only.
  const classes = (node.attrs.class || "").split(/[\t\n\f\r ]+/).filter(Boolean);
  const merged = {};
  const winners = new Map();
  const apply = ({ decl, important }, specificity) => {
    for (const [name, value] of Object.entries(decl)) {
      const hasPriority = important.has(name);
      const winner = winners.get(name);
      if (winner && (winner.hasPriority === hasPriority
        ? winner.specificity > specificity
        : winner.hasPriority)) continue;
      winners.set(name, { hasPriority, specificity });
      merged[name] = value;
    }
  };
  for (const rule of rules) {
    if (rule.tag && rule.tag !== node.tag) continue;
    if (rule.classes.every((name) => classes.includes(name))) apply(rule, rule.specificity);
  }
  if (node.attrs.style) {
    const css = node.attrs.style;
    apply(parseDeclarations(css.includes("/*") ? stripCssComments(css, false) : css), Infinity);
  }
  if (node.attrs.align && !merged["text-align"]) merged["text-align"] = node.attrs.align.toLowerCase();
  node.style = merged;
  return merged;
}

// ---------------------------------------------------------------- colors --
const NAMED_COLORS = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], yellow: [255, 255, 0], lime: [0, 255, 0],
  blue: [0, 0, 255], green: [0, 128, 0], orange: [255, 165, 0], gray: [128, 128, 128], grey: [128, 128, 128],
  silver: [192, 192, 192], navy: [0, 0, 128], maroon: [128, 0, 0], purple: [128, 0, 128], teal: [0, 128, 128],
  aqua: [0, 255, 255], cyan: [0, 255, 255], fuchsia: [255, 0, 255], magenta: [255, 0, 255], olive: [128, 128, 0],
  pink: [255, 192, 203], brown: [165, 42, 42], gold: [255, 215, 0], violet: [238, 130, 238], lightgreen: [144, 238, 144],
  lightblue: [173, 216, 230], lightyellow: [255, 255, 224], lightgray: [211, 211, 211], lightgrey: [211, 211, 211],
  darkblue: [0, 0, 139], darkgreen: [0, 100, 0], darkred: [139, 0, 0], coral: [255, 127, 80], salmon: [250, 128, 114],
};

export function parseColor(value) {
  const v = String(value || "").trim().toLowerCase();
  if (!v || /^(inherit|initial|transparent|none|auto|windowtext|window|currentcolor|windowframe)$/.test(v)) return null;
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return [...m[1]].map((h) => parseInt(h + h, 16));
  m = /^#([0-9a-f]{6})/.exec(v);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(v);
  if (m) return m[4] !== undefined && parseFloat(m[4]) === 0 ? null : [+m[1], +m[2], +m[3]];
  return NAMED_COLORS[v] || null;
}

const distance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const nearest = (rgb, presets) => presets.reduce((best, hex) => {
  const d = distance(rgb, parseColor(hex));
  return d < best.d ? { hex, d } : best;
}, { hex: presets[0], d: Infinity }).hex;
function hueOf([r, g, b]) {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b) || 1;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
const chroma = (rgb) => Math.max(...rgb) - Math.min(...rgb);
const nearestHue = (rgb, presets) => presets.reduce((best, hex) => {
  const diff = Math.abs(hueOf(parseColor(hex)) - hueOf(rgb));
  const d = Math.min(diff, 360 - diff);
  return d < best.d ? { hex, d } : best;
}, { hex: presets[0], d: Infinity }).hex;

/** Text color -> nearest note preset; the default text color and near-black/near-white map to "no color". */
export function textPreset(value) {
  const rgb = parseColor(value);
  if (!rgb) return "";
  if (chroma(rgb) < 28 && Math.max(...rgb) < 90) return ""; // black / dark gray = the normal text color
  if (chroma(rgb) < 28 && Math.min(...rgb) > 235) return ""; // white text is invisible on our light highlights; drop
  const hex = chroma(rgb) >= 40 ? nearestHue(rgb, COLORS.slice(1, 6)) : nearest(rgb, COLORS); // a dark navy is blue, not green
  return hex === COLORS[0] ? "" : hex;
}

/** Cell fill -> highlight preset with the closest hue (pale fills keep their color family). White and grays (headers, banding) are dropped: a gray bar is not a highlight. */
export function highlightPreset(value) {
  const rgb = parseColor(value);
  if (!rgb || chroma(rgb) < 30) return "";
  const hue = hueOf(rgb);
  return HLS.reduce((best, hex) => {
    const diff = Math.abs(hueOf(parseColor(hex)) - hue);
    const d = Math.min(diff, 360 - diff);
    return d < best.d ? { hex, d } : best;
  }, { hex: HLS[0], d: Infinity }).hex;
}

// ---------------------------------------------------------------- inline runs --
export const baseStyle = () => ({ b: false, i: false, u: false, s: false, color: "", bg: "" });

export function applyStyle(ctx, node, rules) {
  const next = { ...ctx };
  const tag = node.tag;
  if (tag === "b" || tag === "strong") next.b = true;
  if (tag === "i" || tag === "em" || tag === "cite") next.i = true;
  if (tag === "u" || tag === "ins") next.u = true;
  if (tag === "s" || tag === "strike" || tag === "del") next.s = true;
  if (tag === "font" && node.attrs.color) next.color = textPreset(node.attrs.color);
  if (tag === "a") next.href = safeHref(node.attrs.href);
  if (ctx.excelStyles) {
    const script = tag === 'sup' ? 'sup' : tag === 'sub' ? 'sub' : styleOf(node, rules)['vertical-align'];
    if (script === 'super' || script === 'sup') next.script = 'sup';
    else if (script === 'sub') next.script = 'sub';
    else if (script === 'baseline') delete next.script;
  }
  if (tag === "mark") next.bg = highlightPreset(styleOf(node, rules).background) || HLS[0];
  const css = styleOf(node, rules);
  const weight = css["font-weight"];
  if (weight) next.b = /^(bold|bolder)$/i.test(weight) || Number(weight) >= 600;
  const fontStyle = css["font-style"];
  if (fontStyle) next.i = /italic|oblique/i.test(fontStyle);
  const deco = (css["text-decoration"] || "") + " " + (css["text-decoration-line"] || "");
  if (deco.trim()) {
    next.u = /underline/.test(deco);
    next.s = /line-through/.test(deco);
  }
  if (css.color) next.color = textPreset(css.color);
  if (ctx.px !== undefined) applySize(next, ctx, node, css); // documents only: tables keep the V-001 behaviour
  const fill = css["background-color"] || css.background || css["mso-highlight"];
  if (fill && !/^(none|transparent)$/i.test(fill.trim())) next.bg = highlightPreset(fill.split(/\s+/)[0]) || (tag === "td" || tag === "th" ? "" : next.bg);
  if (next.href) { next.u = false; next.color = ""; } // the default link look is not a style the user chose
  return next;
}

// ---- font size (V-007): px is the inherited computed size, `size` the note preset (0 = the normal text size)
const SIZE_KEYWORDS = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };
const FONT_TAG_PX = [0, 10, 13, 16, 18, 24, 32, 48];

export function cssPx(value, parentPx) {
  const v = String(value || "").trim().toLowerCase();
  if (SIZE_KEYWORDS[v]) return SIZE_KEYWORDS[v];
  if (v === "larger") return parentPx * 1.2;
  if (v === "smaller") return parentPx / 1.2;
  const m = /^([\d.]+)\s*(pt|px|em|rem|%|in|cm|mm|pc)?$/.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!(n > 0)) return null;
  const px = { pt: n * 4 / 3, px: n, em: n * parentPx, rem: n * 16, "%": n * parentPx / 100, in: n * 96, cm: n * 37.8, mm: n * 3.78, pc: n * 16 }[m[2] || "px"];
  return px > 1 && px < 400 ? px : null;
}

/** Computed px -> nearest note size preset, scaled so the document's own body size reads as the normal size. */
export function sizePreset(px, ref) {
  const scaled = px * BASE_PX / ref;
  const best = SIZES.reduce((a, size) => (Math.abs(size - scaled) < Math.abs(a - scaled) ? size : a), SIZES[0]);
  return best === BASE_PX ? 0 : best;
}

function applySize(next, ctx, node, css) {
  let px = ctx.px;
  if (node.tag === "font" && /^[1-7]$/.test(node.attrs.size || "")) px = FONT_TAG_PX[+node.attrs.size];
  if (css["font-size"]) px = cssPx(css["font-size"], ctx.px) || px;
  next.px = px;
  next.size = px === ctx.px ? ctx.size : sizePreset(px, ctx.ref || 16);
}

const SAFE_HREF = /^(https?:|mailto:|onenote:|ftp:|file:\/\/|\\)/i;
/** Only link schemes that cannot run code; everything else (javascript:, data:, vbscript:) is dropped. */
export function safeHref(value) {
  const v = String(value || "").trim();
  if (!v || /[\u0000-\u001f]/.test(v)) return "";
  return SAFE_HREF.test(v) ? v : "";
}

const BLOCK_TAGS = /^(p|div|li|ul|ol|tr|h[1-6]|blockquote|pre|center)$/;

function hasBlockBoundary(tag, display) {
  if (!display || display.includes("(")) return BLOCK_TAGS.test(tag);
  const words = display.split(" ");
  if (words.includes("block")) return true;
  if (words.includes("inline") || /^(?:contents|initial|unset)$|^inline-/.test(display)) return false;
  if (words.includes("flow") || words.includes("flow-root")) return true;
  return BLOCK_TAGS.test(tag);
}

export function isDisplayed(node, css) {
  // An explicit display value may override the browser's default for hidden elements.
  return css.display ? !/^none$/i.test(css.display) : !Object.hasOwn(node.attrs, "hidden");
}

function whiteSpaceOf(node, css, inherited) {
  const nowrap = CELL.has(node.tag) && Object.hasOwn(node.attrs, "nowrap");
  const hint = nowrap ? WHITE_SPACE_MODES.get("nowrap") : node.tag === "pre" ? WHITE_SPACE_MODES.get("pre") : undefined;
  const declared = WHITE_SPACE_PROPERTIES.map((name) => css[name]);
  if (!declared.some(Boolean)) return hint ?? inherited;
  const initial = WHITE_SPACE_MODES.get("normal");
  return declared.map((value, index) => {
    if (value === "initial") return initial[index];
    if (value === "inherit" || value === "unset") return inherited?.[index] ?? initial[index];
    if (WHITE_SPACE_BY_COLLAPSE.has(value) || value === "wrap" || value === "nowrap") return value;
    return hint?.[index] ?? inherited?.[index] ?? initial[index];
  });
}

function excelDirectionOf(node, css, inherited) {
  if (css.direction === "initial") return "ltr";
  if (css.direction === "inherit" || css.direction === "unset") return inherited;
  const direction = css.direction ?? node.attrs.dir?.toLowerCase();
  return isExcelStyle("direction", direction) ? direction : inherited;
}

function excelAlignmentOf(css, inherited) {
  const alignment = css["text-align"];
  if (alignment === "initial") return "start";
  if (alignment === "inherit" || alignment === "unset") return inherited ?? "start";
  return isExcelStyle("text-align", alignment) ? alignment : inherited;
}

function excelVerticalAlignmentOf(css, hint, inherited, defaultParent) {
  const alignment = css["vertical-align"] ?? hint?.toLowerCase();
  if (alignment === "initial" || alignment === "unset") return "baseline";
  if (alignment === "inherit") return inherited ?? defaultParent;
  return isExcelStyle("vertical-align", alignment) ? alignment : inherited;
}

function storedWhiteSpace(whiteSpace) {
  if (!whiteSpace) return undefined;
  const [collapse, wrap] = whiteSpace;
  const [wrapping, nowrap] = WHITE_SPACE_BY_COLLAPSE.get(collapse);
  // Prefer preserving the source text when no legacy mode also preserves its wrapping.
  return wrap === "nowrap" ? nowrap ?? wrapping : wrapping;
}

function visibilityHidesText(visibility, inherited = false) {
  if (visibility === "hidden" || visibility === "collapse") return true;
  if (visibility === "visible" || visibility === "initial") return false;
  return inherited;
}

function addBlockBoundary(out, textHidden, excelStyles) {
  if (excelStyles) {
    out.push({ br: true, blockBoundary: true, textHidden });
    return;
  }
  const last = out[out.length - 1];
  if (last && (!last.br || (!textHidden && last.textHidden))) out.push({ br: true, textHidden });
}

/**
 * Walk an element and produce runs: `{ text, ...style }` plus `{ br: true }` for line breaks.
 * `ctx` is the inherited style. Explicit line breaks follow the inherited white-space mode.
 */
export function collectRuns(node, ctx, rules, out = [], state = {}) {
  const collapse = state.whiteSpace?.[0] ?? "collapse";
  const keepBreaks = collapse !== "collapse" || ctx.excelSpaceRun;
  const preserveSpaces = Boolean(ctx.excelStyles) && keepBreaks && collapse !== "preserve-breaks";
  const textStyle = preserveSpaces || state.textHidden
    ? { ...ctx, ...(preserveSpaces ? { preserveSpaces } : {}), ...(state.textHidden ? { textHidden: true } : {}) }
    : ctx;
  for (const child of node.children || []) {
    if (child.text !== undefined) {
      // Invisible characters can be part of a spreadsheet value or provide a wrap opportunity.
      let text = ctx.excelStyles ? child.text : child.text.replace(/[\u200b\ufeff]/g, "");
      if (ctx.excelSpaceRun) text = text.replace(/\u00a0/g, " ");
      if (!keepBreaks) text = text.replace(/[ \t\r\n\f]+/g, " ");
      else {
        text = text.replace(/\r\n?/g, "\n");
        if (collapse === "preserve-breaks") text = text.replace(/[ \t\f]+/g, " ");
      }
      if (text) {
        if (keepBreaks && text.includes("\n")) {
          text.split("\n").forEach((part, index) => {
            if (index) out.push({ br: true, preserveAtEdge: Boolean(ctx.excelStyles), textHidden: state.textHidden });
            if (part) out.push({ text: part, ...textStyle });
          });
        } else {
          out.push({ text, ...textStyle });
        }
      }
      continue;
    }
    const css = styleOf(child, rules);
    // Keep Excel's clipped suffix when it belongs to an already visible cell value.
    if (!isDisplayed(child, css) && (child !== state.excelOverflow || !out.some((run) => !run.textHidden && run.text?.trim()))) continue;
    const textHidden = ctx.excelStyles && visibilityHidesText(css.visibility, state.textHidden);
    if (child.tag === "br") {
      const preserveAtEdge = Boolean(ctx.excelStyles) && css["mso-data-placement"]?.toLowerCase() === "same-cell";
      out.push({ br: true, preserveAtEdge, textHidden });
      continue;
    }
    if (child.tag === "img" && state.image && !textHidden) { // documents (V-007): the callback returns `{ image }`, `{ tag }` or null
      const run = state.image(child);
      if (run) out.push(run);
      continue;
    }
    if (["style", "script", "head", "xml", "o:p", "img", "col", "input", "meta", "link", "title", "object", "iframe", "svg", "canvas", "template", "noscript"].includes(child.tag)) continue;
    if (/mso-hide:\s*all/i.test(child.attrs.style || "")) continue;
    if (/mso-list:\s*ignore/i.test(child.attrs.style || "")) continue; // Word's own bullet / number text
    if (child.tag === "span" && /mso-tab-count/i.test(child.attrs.style || "")) { // a typed tab: collapsed to one space
      out.push({ text: " ", ...ctx, ...(textHidden ? { textHidden: true } : {}) });
      continue;
    }
    const nextCtx = applyStyle(ctx, child, rules);
    if (ctx.excelStyles) {
      nextCtx.excelStyles = excelTextStyles(child, css, ctx.excelStyles);
      if (/^yes$/i.test(css["mso-spacerun"] ?? "")) nextCtx.excelSpaceRun = true;
      if (child.tag === "a") {
        const rejected = child.attrs.href?.trim() && !isExcelTextLink(nextCtx.href);
        nextCtx.excelRejectedLink = rejected ? child : undefined;
        if (rejected) nextCtx.href = "";
      }
    }
    const block = ctx.excelStyles ? hasBlockBoundary(child.tag, css.display) : BLOCK_TAGS.test(child.tag);
    if (block) addBlockBoundary(out, textHidden, ctx.excelStyles);
    collectRuns(child, nextCtx, rules, out, { whiteSpace: whiteSpaceOf(child, css, state.whiteSpace), image: state.image, textHidden });
    if (block) addBlockBoundary(out, textHidden, ctx.excelStyles);
  }
  return out;
}

const sameStyle = (a, b) => a.b === b.b && a.i === b.i && a.u === b.u && a.s === b.s && a.color === b.color && a.bg === b.bg
  && a.size === b.size && a.href === b.href;
const sameExcelRunStyle = (a, b) => a.script === b.script && a.href === b.href && sameExcelTextStyles(a.excelStyles, b.excelStyles);
const isMark = (run) => run.image || run.tag; // document runs that are not text: kept apart, never trimmed or merged

/** Trim collapsible whitespace and merge neighbours with the same style. Returns an array of lines. */
export function runsToLines(runs, stylesMatch = sameStyle, keepNonbreakingSpaces = false) {
  const lines = [[]];
  let layoutRuns = [];
  let previousBlockBoundary = false;
  let firstPreservedLine = Infinity;
  let lastPreservedLine = -1;
  const canMerge = (a, b) => a && !isMark(a) && !isMark(b)
    && a.preserveSpaces === b.preserveSpaces && stylesMatch(a, b);
  const flushLayoutLine = () => {
    const first = layoutRuns[0];
    const last = layoutRuns[layoutRuns.length - 1];
    if (first && !isMark(first) && !first.preserveSpaces) first.text = first.text.replace(/^ +/, "");
    if (last && !isMark(last) && !last.preserveSpaces) last.text = last.text.replace(/ +$/, "");

    // Hidden content still participates in layout whitespace, but contributes no visible text.
    const line = lines[lines.length - 1];
    for (const run of layoutRuns) {
      if (run.textHidden || (!isMark(run) && !run.text)) continue;
      const prev = line[line.length - 1];
      if (canMerge(prev, run)) prev.text += run.text;
      else line.push(run);
    }
    layoutRuns = [];
  };
  for (const run of runs) {
    if (run.br) {
      flushLayoutLine();
      if (run.textHidden) continue;
      // Block edges coalesce across collapsed whitespace, but an explicit break still starts a line.
      if (run.blockBoundary && previousBlockBoundary) continue;
      previousBlockBoundary = Boolean(run.blockBoundary);
      if (run.preserveAtEdge) {
        firstPreservedLine = Math.min(firstPreservedLine, lines.length - 1);
        lastPreservedLine = lines.length;
      }
      lines.push([]);
      continue;
    }
    if (isMark(run)) { previousBlockBoundary = false; layoutRuns.push({ ...run }); continue; }
    let text = keepNonbreakingSpaces ? run.text : run.text.replace(/\u00a0/g, " ");
    const prev = layoutRuns[layoutRuns.length - 1];
    if (prev && !isMark(prev) && !prev.preserveSpaces && !run.preserveSpaces && prev.text.endsWith(" ")) {
      text = text.replace(/^ +/, "");
    }
    if (!text) continue;
    if (!run.textHidden && (run.preserveSpaces || /[^ ]/.test(text))) previousBlockBoundary = false;
    if (canMerge(prev, run) && prev.textHidden === run.textHidden) prev.text += text;
    else layoutRuns.push({ ...run, text });
  }
  flushLayoutLine();
  let start = 0;
  let end = lines.length;
  while (end - 1 > lastPreservedLine && !lines[end - 1].length) end--;
  while (start < end && start < firstPreservedLine && !lines[start].length) start++;
  return lines.slice(start, end);
}

const ESCAPABLE_TAG = /<(?=\/?(?:u|mark|span)[\s>])/g;
const LINK_OPENER = /\[(?=\[|[^\[\]\r\n]*\]\((?:https?:|mailto:|onenote:|ftp:|files\/))/gi;
/** Text that must not be read as markup when it is stored verbatim inside a cell. */
export function escapeInline(text) {
  return text
    .replace(/\\(?=[\\*`~<\[])/g, "\\\\")
    .replace(/([*`])/g, "\\$1")
    .replace(/~(?=~)|(?<=~)~/g, "\\~")
    .replace(ESCAPABLE_TAG, "\\<")
    .replace(LINK_OPENER, "\\[");
}

function wrapRun(run) {
  const [, lead, core, trail] = /^( *)([\s\S]*?)( *)$/.exec(run.text);
  if (!core) return escapeInline(run.text);
  let out = escapeInline(core);
  if (run.b) out = `**${out}**`;
  if (run.i) out = `*${out}*`;
  if (run.s) out = `~~${out}~~`;
  if (run.u) out = `<u>${out}</u>`;
  if (run.bg) out = HLS[0] === run.bg ? `<mark>${out}</mark>` : `<mark style="background:${run.bg}">${out}</mark>`;
  const css = [];
  if (run.color) css.push(`color:${run.color}`);
  if (run.size) css.push(`font-size:${run.size}px`);
  if (css.length) out = `<span style="${css.join(";")}">${out}</span>`;
  return lead + out + trail;
}

const hasStyle = (run) => run.b || run.i || run.u || run.s || run.color || run.bg || run.size;
const runMarkdown = (run, format) => (format && hasStyle(run) ? wrapRun(run) : escapeInline(run.text));

function linkMarkdown(runs, format) {
  const href = runs[0].href;
  const raw = runs.map((run) => run.text).join("");
  if (!raw.trim()) return "";
  const [, lead, , trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
  const text = runs.map((run) => runMarkdown({
    ...run, text: run.text.replace(/[[\]]/g, (ch) => (ch === "[" ? "(" : ")")),
  }, format)).join("").trim();
  if (raw.trim() === href.trim()) return lead + escapeInline(href.trim()) + trail; // the link text is the address
  return lead + `[${text}](${markdownUrl(href)})` + trail;
}

function imageMarkdown(image, refs) {
  const rel = refs?.get(image.src);
  if (!rel) return "";
  const alt = String(image.alt || "").replace(/[\]\[\r\n]+/g, " ").trim().slice(0, 80);
  return `![${/automatically generated|자동 생성|^(image|picture|그림|이미지)$/i.test(alt) ? "" : alt}](${rel})${imgSuffix(image.width)}`;
}

function lineMarkdown(line, format, refs) {
  let out = "";
  for (let i = 0; i < line.length;) {
    const run = line[i];
    if (run.image) { out += imageMarkdown(run.image, refs); i++; continue; }
    if (run.tag) { i++; continue; }
    if (format && run.href) {
      let j = i;
      while (j < line.length && !isMark(line[j]) && line[j].href === run.href) j++;
      out += linkMarkdown(line.slice(i, j), format);
      i = j;
      continue;
    }
    out += runMarkdown(run, format);
    i++;
  }
  return out;
}

/** Lines of runs -> markdown text (lines joined by "\n"). With `format: false` only the text is kept. `refs`: image src -> stored file. */
export function runsToMarkdown(lines, format = true, refs = null) {
  return lines.map((line) => lineMarkdown(line, format, refs)).join("\n");
}

// ---------------------------------------------------------------- table --
const MAX_SPAN = 1000;
function parseSpan(value) {
  // HTML integer parsing skips ASCII whitespace and consumes the leading digits.
  const match = /^[\t\n\f\r ]*([+-]?[0-9]+)/.exec(value ?? "");
  if (!match) return 1;
  const count = Number(match[1]);
  return count < 0 ? 1 : Math.min(count, MAX_SPAN);
}

const columnSpanOf = (value) => parseSpan(value) || 1;

function rowsOfTable(table, isVisible) {
  const sections = { thead: [], tbody: [], tfoot: [] };
  const visit = (node, group, rows) => {
    for (const child of node.children || []) {
      if (child.tag === "tr") {
        rows.push({ node: child, group });
      } else if (ROW_GROUP.has(child.tag)) {
        if (isVisible(child)) visit(child, child, sections[child.tag]);
        // Loose rows on either side of a section belong to separate implicit bodies.
        group = {};
      } else if (child.tag && child.tag !== "table" && !CELL.has(child.tag) && child.children) {
        visit(child, group, rows);
      }
    }
  };
  visit(table, {}, sections.tbody);
  // Match Chromium's table row order even when the footer precedes the body in the markup.
  return sections.thead.concat(sections.tbody, sections.tfoot);
}

const alignOf = (css) => {
  const a = String(css["text-align"] || "").toLowerCase();
  return a === "center" ? "center" : a === "right" || a === "end" ? "right" : a === "left" ? "left" : "";
};

export function excelOverflowOf(cell) {
  // Excel's HTML export uses a plain hidden span for the clipped tail of a visible cell value.
  const tail = cell.children.findLast((child) => child.text === undefined || child.text.trim());
  if (tail?.tag !== "span" || Object.keys(tail.attrs).length !== 1) return null;
  if (!/^\s*display\s*:\s*none\s*;?\s*$/i.test(tail.attrs.style || "")) return null;
  if (!tail.children.length || tail.children.some((child) => child.text === undefined)) return null;
  return tail;
}

/**
 * <table> node -> grid block. Merged cells are expanded: a horizontal merge leaves blank cells, a vertical merge
 * repeats the value (so a sort keeps the group label). Returns the block model used by `tableBlockToSource`.
 */
export function tableFromNode(tableNode, rules, limits = PASTE_LIMITS, excel = false) {
  const isVisible = (node) => isDisplayed(node, styleOf(node, rules));
  // Clipboard fragments can retain wrappers that supply inherited table styles.
  const tableAncestors = [];
  for (let node = tableNode; node; node = node.parent) tableAncestors.push(node);
  let tableWhiteSpace;
  let tableDirection;
  let tableAlignment;
  let tableCollapsed = false;
  let tableTextHidden = false;
  for (const node of tableAncestors.reverse()) {
    const css = styleOf(node, rules);
    tableWhiteSpace = whiteSpaceOf(node, css, tableWhiteSpace);
    if (excel) {
      tableAlignment = excelAlignmentOf(css, tableAlignment);
      tableDirection = excelDirectionOf(node, css, tableDirection);
      tableCollapsed = visibilityIsCollapsed(css.visibility, tableCollapsed);
      tableTextHidden = visibilityHidesText(css.visibility, tableTextHidden);
    }
  }
  // A collapsed group contributes no visible rows, even if a child row overrides visibility.
  const sourceRows = rowsOfTable(tableNode, (group) => {
    const css = styleOf(group, rules);
    return isDisplayed(group, css) && (!excel || !visibilityIsCollapsed(css.visibility, tableCollapsed));
  }).filter(({ group }) => !tableCollapsed || group.tag).map(({ node, group }) => {
    const css = styleOf(node, rules);
    const collapsed = excel && visibilityIsCollapsed(css.visibility);
    return { node, group, css, collapsed, visible: !collapsed && isDisplayed(node, css) };
  });
  const rows = excel ? sourceRows : sourceRows.filter(({ visible }) => visible);
  const visibleRows = rows.flatMap(({ visible }, index) => visible ? [index] : []);
  const keptRows = visibleRows.slice(0, limits.rows);
  const lastKeptRow = keptRows.at(-1) ?? -1;
  const grid = [];
  const occupied = []; // occupied[r][c] points to the original cell
  // Track source geometry beyond the output limit without collecting cell content there.
  const occupiedUntil = [];
  const spanWidths = [];
  let totalCols = 0;
  let merged = 0;
  const picturedCells = new Map();
  let groupEnd = 0;
  let groupWhiteSpace = tableWhiteSpace;
  let groupTextHidden = tableTextHidden;
  let groupDirection = tableDirection;
  let groupAlignment = tableAlignment;
  const tableVerticalAlignment = excel ? excelVerticalAlignmentOf(styleOf(tableNode, rules), undefined, undefined, "baseline") : undefined;
  let groupVerticalAlignment;
  rows.forEach(({ node: rowNode, group, css: rowCss, collapsed, visible: rowVisible }, r) => {
    if (r === groupEnd) {
      groupEnd = r + 1;
      while (rows[groupEnd]?.group === group) groupEnd++;
      const groupCss = group.tag ? styleOf(group, rules) : {};
      groupWhiteSpace = group.tag ? whiteSpaceOf(group, groupCss, tableWhiteSpace) : tableWhiteSpace;
      groupTextHidden = visibilityHidesText(groupCss.visibility, tableTextHidden);
      groupDirection = excel && group.tag ? excelDirectionOf(group, groupCss, tableDirection) : tableDirection;
      groupAlignment = excel && group.tag ? excelAlignmentOf(groupCss, tableAlignment) : tableAlignment;
      // Chromium inherits vertical alignment on rows and cells, with row groups defaulting to middle.
      groupVerticalAlignment = excel
        ? excelVerticalAlignmentOf(groupCss, group.attrs?.valign, undefined, tableVerticalAlignment ?? "baseline")
        : undefined;
    }
    const rowWhiteSpace = whiteSpaceOf(rowNode, rowCss, groupWhiteSpace);
    const rowTextHidden = visibilityHidesText(rowCss.visibility, groupTextHidden);
    const rowDirection = excel ? excelDirectionOf(rowNode, rowCss, groupDirection) : undefined;
    const rowAlignment = excel ? excelAlignmentOf(rowCss, groupAlignment) : undefined;
    const rowVerticalAlignment = excel
      ? excelVerticalAlignmentOf(rowCss, rowNode.attrs.valign, groupVerticalAlignment, "middle")
      : undefined;
    let c = 0;
    const cells = rowNode.children.filter((node) => CELL.has(node.tag) && isVisible(node));
    for (const cellNode of cells) {
      while (occupiedUntil[c] > r) c++;
      const css = styleOf(cellNode, rules);
      const layoutColspan = columnSpanOf(cellNode.attrs.colspan);
      // Excel uses layout-only colspans for overflow, Center Across Selection and blank cells.
      const layoutOnly = excel && /(?:^|\s)colspan(?:\s|$)/i.test(css["mso-ignore"] ?? "");
      const colspan = layoutOnly ? 1 : layoutColspan;
      // Zero spans the rest of the row group. Positive spans also stop at its boundary.
      const span = parseSpan(cellNode.attrs.rowspan);
      const rowEnd = span === 0 ? groupEnd : Math.min(r + span, groupEnd);
      const rowspan = rowEnd - r;
      if (colspan > 1 || rowspan > 1) merged++;
      if (rowEnd > r + 1) {
        for (let col = c; col < c + colspan; col++) {
          occupiedUntil[col] = Math.max(occupiedUntil[col] ?? 0, rowEnd);
        }
        for (let row = r + 1; row < rowEnd; row++) {
          spanWidths[row] = Math.max(spanWidths[row] ?? 0, c + colspan);
        }
      }
      // Keep the span's source coordinates even when Chromium gives its collapsed anchor zero height.
      if (!collapsed && r <= lastKeptRow && (rowVisible || rowspan > 1)) {
        const textHidden = excel && visibilityHidesText(css.visibility, rowTextHidden);
        const origin = { r, c, colspan, rowspan, node: cellNode, textHidden };
        const ctx = applyStyle(baseStyle(), cellNode, rules);
        if (excel) ctx.excelStyles = excelTextStyles(cellNode, css);
        const excelOverflow = excel ? excelOverflowOf(cellNode) : null;
        const collectPicture = node => {
          if (!node.attrs.src || !isVisible(node)) return null;
          const pictures = picturedCells.get(origin) || { nodes: [], total: 0 };
          pictures.total++;
          if (pictures.nodes.length < PASTE_IMAGE_LIMIT) pictures.nodes.push(node.attrs);
          picturedCells.set(origin, pictures);
          return null;
        };
        const whiteSpace = whiteSpaceOf(cellNode, css, rowWhiteSpace);
        // Leave the stored mode unset when the source has no declaration.
        origin.whiteSpace = storedWhiteSpace(whiteSpace);
        const runs = collectRuns(cellNode, ctx, rules, [], { excelOverflow, whiteSpace, textHidden, image: collectPicture });
        origin.lines = runsToLines(runs);
        if (excel) origin.rejectedLinks = new Set(runs
          .filter(run => !run.textHidden && run.excelRejectedLink && run.text?.trim()).map(run => run.excelRejectedLink)).size;
        const centerAcross = /^center-across$/i.test(css["text-align"] ?? "");
        if (layoutOnly && layoutColspan > 1 && (centerAcross || cellNode.attrs["x:num"] === undefined)) {
          origin.displaySpan = layoutColspan;
        }
        if (excel) {
          origin.direction = excelDirectionOf(cellNode, css, rowDirection);
          origin.alignment = excelAlignmentOf(css, rowAlignment);
          origin.verticalAlignment = excelVerticalAlignmentOf(css, cellNode.attrs.valign, rowVerticalAlignment, "middle");
          const hasRichText = runs.some((run) => !run.br && !run.textHidden && !sameExcelRunStyle(run, ctx));
          if (hasRichText || runs.some((run) => run.text?.includes("\u00a0"))) {
            // Keep nonbreaking spaces in structured Excel cells, including when a style boundary splits the padding.
            origin.excelLines = runsToLines(runs, sameExcelRunStyle, true);
          }
          if (hasRichText) {
            origin.richText = origin.excelLines
              .map((line) => line.map(({ text, excelStyles, script, href }) => ({
                text, styles: excelStyles, ...(script ? { script } : {}), ...(isExcelTextLink(href) ? { href } : {}),
              })));
          }
        }
        origin.align = alignOf(css);
        for (let dr = 0; dr < rowspan && r + dr <= lastKeptRow; dr++) {
          for (let dc = 0; dc < colspan; dc++) {
            (occupied[r + dr] ||= [])[c + dc] = origin;
          }
        }
      }
      c += layoutColspan;
    }
    if (rowVisible) totalCols = Math.max(totalCols, c, spanWidths[r] ?? 0);
  });
  // Excel rowspans count hidden rows, and hidden columns still contain ordinary cells.
  // Lay out merges in source coordinates, then project both axes into the note grid.
  const excelColumns = excel ? excelColumnLayout(tableNode, totalCols, (node) => styleOf(node, rules), columnSpanOf, tableCollapsed) : [];
  const visibleColumns = [];
  let visibleCount = 0;
  for (let sourceCol = 0; sourceCol < totalCols; sourceCol++) {
    if (excelColumns[sourceCol]?.hidden) continue;
    visibleCount++;
    if (visibleColumns.length < limits.cols) visibleColumns.push(sourceCol);
  }
  const cols = visibleColumns.length;
  for (const [r, sourceRow] of keptRows.entries()) {
    const row = [];
    for (let c = 0; c < cols; c++) {
      const from = occupied[sourceRow]?.[visibleColumns[c]];
      if (!from) { row.push({ md: "", plain: "", align: "" }); continue; }
      if (c > 0 && visibleColumns[c - 1] >= from.c) {
        row.push({ md: "", plain: "", align: from.align });
        continue;
      }
      row.push({
        md: runsToMarkdown(from.lines, true),
        plain: runsToMarkdown(from.lines, false),
        align: from.align,
        repeated: r > 0 && keptRows[r - 1] >= from.r,
      });
    }
    grid.push(row);
  }
  const block = finishBlock(grid, { merged: excel ? 0 : merged, totalRows: visibleRows.length, totalCols: visibleCount });
  if (picturedCells.size) {
    const pictures = [];
    let total = 0;
    for (let row = 0; row < block.rows.length; row++) {
      for (let col = 0; col < block.cols; col++) {
        const cell = occupied[keptRows[row]]?.[visibleColumns[col]];
        const group = picturedCells.get(cell);
        if (!group) continue;
        picturedCells.delete(cell); // a picture in a merged cell has a single origin
        total += group.total;
        for (const attrs of group.nodes.slice(0, PASTE_IMAGE_LIMIT - pictures.length)) {
          pictures.push({ row, col, src: attrs.src, alt: attrs.alt || "", width: attrs["data-w"] });
        }
      }
    }
    if (pictures.length) {
      block.pictures = pictures;
      block.skippedPictures = total - pictures.length;
    }
  }
  if (excel) {
    const columnWidths = visibleColumns.map((sourceCol) => excelColumns[sourceCol]?.width ?? null);
    const rowHeights = excelRowHeights(keptRows.slice(0, block.rows.length).map((r) => rows[r].node), (node) => styleOf(node, rules));
    const cells = [];
    const formulas = [];
    const links = [];
    const rejectedLinks = [];
    for (let r = 0; r < block.rows.length; r++) {
      const sourceRow = keptRows[r];
      for (let c = 0; c < cols; c++) {
        const from = occupied[sourceRow]?.[visibleColumns[c]];
        if (!from || (r > 0 && keptRows[r - 1] >= from.r) || (c > 0 && visibleColumns[c - 1] >= from.c)) continue;
        let colSpan = 1;
        while (c + colSpan < cols && visibleColumns[c + colSpan] < from.c + from.colspan) colSpan++;
        let rowSpan = 1;
        while (r + rowSpan < block.rows.length && keptRows[r + rowSpan] < from.r + from.rowspan) rowSpan++;
        if (rowSpan > 1 || colSpan > 1) block.merged++;
        const displayText = (from.excelLines ?? from.lines).map((line) => line.map((run) => run.text).join("")).join("\n");
        let overflowRight = 0;
        if (displayText.trim() && from.displaySpan && rowSpan === 1 && colSpan === 1) {
          while (visibleColumns[c + overflowRight + 1] < from.c + from.displaySpan) overflowRight++;
        }
        // These observations belong to the clipboard adapter, outside the strict persisted v1 cell shape.
        const source = from.node.attrs["x:fmla"];
        if (source && !from.textHidden) formulas.push({ row: r, col: c, source });
        const targets = new Set();
        for (const line of from.lines) {
          for (const { href } of line) {
            if (isExcelTextLink(href)) targets.add(href);
          }
        }
        if (targets.size) links.push({ row: r, col: c, targets: [...targets] });
        if (from.rejectedLinks) rejectedLinks.push({ row: r, col: c, count: from.rejectedLinks });
        const css = {
          ...styleOf(from.node, rules), "white-space": from.whiteSpace,
          direction: from.direction, "text-align": from.alignment,
          "vertical-align": from.verticalAlignment,
        };
        cells.push({
          row: r, col: c,
          ...(from.richText ? { richText: from.richText } : {}),
          ...(overflowRight ? { overflowRight } : {}),
          ...excelCellMetadata(from.node.attrs, css, displayText, rowSpan, colSpan, from.textHidden),
        });
      }
    }
    block.excel = {
      columnWidths, rowHeights, numberSeparators: excelNumberSeparators(styleOf(tableNode, rules)), cells,
      ...(formulas.length ? { formulas } : {}), ...(links.length ? { links } : {}),
      ...(rejectedLinks.length ? { rejectedLinks } : {}),
    };
  }
  return block;
}

function finishBlock(grid, info) {
  const cols = Math.max(0, ...grid.map((row) => row.length));
  for (const row of grid) while (row.length < cols) row.push({ md: "", plain: "", align: "" });
  let truncated = null;
  let rows = grid;
  const total = { rows: info.totalRows ?? rows.length, cols: info.totalCols ?? cols };
  if (rows.length * cols > PASTE_LIMITS.cells) {
    const keep = Math.max(2, Math.floor(PASTE_LIMITS.cells / Math.max(cols, 1)));
    rows = rows.slice(0, keep);
  }
  if (rows.length < total.rows || cols < total.cols) {
    truncated = { rows: total.rows, cols: total.cols, keptRows: rows.length, keptCols: cols };
  }
  const aligns = Array.from({ length: cols }, (_, c) => {
    const counts = { left: 0, center: 0, right: 0 };
    let filled = 0;
    rows.slice(1).forEach((row) => {
      if (row[c].md) filled++;
      if (row[c].md && row[c].align) counts[row[c].align]++;
    });
    const top = Object.entries(counts).sort((x, y) => y[1] - x[1])[0];
    return top[1] > filled / 2 && top[0] !== "left" ? top[0] : "";
  });
  let hasFormat = false;
  for (const row of rows) for (const cell of row) if (cell.md !== cell.plain) hasFormat = true;
  hasFormat = hasFormat || aligns.some(Boolean);
  return {
    type: "table", rows, cols, aligns, hasFormat, merged: info.merged || 0, truncated,
    repeated: rows.some((row) => row.some((cell) => cell.repeated)),
  };
}

/** Block model -> GFM table source. `format: false` keeps the text only (no bold/colors/highlights/alignment). */
export function tableBlockToSource(block, { format = true, eol = "\n" } = {}) {
  const field = (cell) => cellSource(format ? cell.md : cell.plain);
  const line = (cells) => "| " + cells.join(" | ") + " |";
  const delimiter = block.aligns.map((a) => (!format ? "---" : a === "center" ? ":---:" : a === "right" ? "---:" : "---"));
  const lines = block.rows.map((row) => line(row.map(field)));
  lines.splice(1, 0, line(delimiter));
  if (lines.length === 2) lines.push(line(Array(block.cols).fill("")));
  return lines.join(eol);
}

// ---------------------------------------------------------------- entry points --
const blockParsers = [];
export function registerBlockParser(name, parse) {
  blockParsers.push({ name, parse });
}

const NON_CLIPBOARD_CONTENT = new Set(["style", "script", "head", "xml", "title", "o:p", "template"]);

function* clipboardContent(node, rules) {
  for (const child of node.children || []) {
    if (child.text !== undefined) {
      if (/[^\s ​﻿]/.test(child.text)) yield child;
      continue;
    }
    if (NON_CLIPBOARD_CONTENT.has(child.tag) || !isDisplayed(child, styleOf(child, rules))) continue;
    if (child.tag === "table" || child.tag === "img") yield child;
    else yield* clipboardContent(child, rules);
  }
}

/** A visible caption or image makes the clipboard fragment a document. */
export function hasContentOutsideTables(root, rules) {
  for (const child of clipboardContent(root, rules)) {
    if (child.tag !== "table") return true;
  }
  return false;
}

export function isExcelHtml({ root, rules }, table) {
  const html = root.children.find((node) => node.tag === "html");
  if (html?.attrs["xmlns:x"]?.toLowerCase() === EXCEL_HTML_NS) return true;
  // Fragment-only clipboards can carry the namespace on the table instead of the document.
  if (table?.attrs["xmlns:x"]?.toLowerCase() === EXCEL_HTML_NS) return true;
  const head = (html || root).children.find((node) => node.tag === "head");
  if ((head || html || root).children.some((node) => node.tag === "meta" && (
    (/^progid$/i.test(node.attrs.name || "") && /^excel\.sheet(?:\.\d+)?$/i.test(node.attrs.content || "")) ||
    (/^generator$/i.test(node.attrs.name || "") && /^microsoft excel(?:\s|$)/i.test(node.attrs.content || ""))
  ))) return true;
  // An exported table fragment can keep the worksheet CSS but omit the document header.
  if (rules.some(({ tag, decl }) => tag === "br" && decl["mso-data-placement"] === "same-cell")
    && rules.some(({ tag, decl }) => tag === "td" && decl["mso-number-format"])) return true;
  // The selection can omit both the header and the worksheet stylesheet.
  return !!table && rowsOfTable(table, () => true).some(({ node }) => node.children.some((cell) =>
    CELL.has(cell.tag) && (Object.hasOwn(cell.attrs, "x:num") || Object.hasOwn(cell.attrs, "x:str"))));
}

registerBlockParser("table", (doc, { keepSingleExcelCell = false } = {}) => {
  const tables = [];
  for (const child of clipboardContent(doc.root, doc.rules)) {
    if (child.tag !== "table") return null;
    tables.push(child);
  }
  for (const table of tables) {
    const excel = isExcelHtml(doc, table);
    const block = tableFromNode(table, doc.rules, PASTE_LIMITS, excel);
    if (!block.rows.length || !block.cols) continue;
    // Only note body paste opts in. Document wrappers and other consumers keep their inline path.
    if (!(excel && keepSingleExcelCell) && [...walk(table)].filter((node) => CELL.has(node.tag)).length < 2) return null;
    return block;
  }
  return null;
});

/** Parse clipboard HTML once, then ask every registered block parser. */
export function htmlToBlocks(html, options) {
  const doc = parseHtml(unwrapClipboardHtml(html));
  doc.rules = parseStyleSheet(doc.styles);
  for (const { parse } of blockParsers) {
    const block = parse(doc, options);
    if (block) return block;
  }
  return null;
}

/** Block -> grid of cell sources (what the note table stores), for pasting into existing cells. */
export function blockSources(block, format = true) {
  return block.rows.map((row) => row.map((cell) => cellSource(format ? cell.md : cell.plain)));
}

/** Tab separated text (what Excel puts in text/plain) -> grid block, or null when it is not tabular. */
export function tsvToBlock(text) {
  if (!/\t/.test(text)) return null;
  const grid = parseClipboardTable(text.replace(/\r\n?/g, "\n"));
  while (grid.length && grid[grid.length - 1].length === 1 && !grid[grid.length - 1][0]) grid.pop();
  if (grid.length < 2) return null;
  let tabbed = 0;
  let cols = 0;
  for (const row of grid) {
    if (row.length > 1) tabbed++;
    cols = Math.max(cols, row.length);
  }
  if (tabbed < grid.length * 0.6) return null; // prose that merely contains a tab
  const cells = grid.slice(0, PASTE_LIMITS.rows).map((row) => row.slice(0, PASTE_LIMITS.cols).map((value) => {
    const plain = escapeInline(value);
    return { md: plain, plain, align: "" };
  }));
  return finishBlock(cells, { merged: 0, totalRows: grid.length, totalCols: cols });
}

/** `{ html, text }` from the clipboard -> a table block (or null). HTML wins; plain TSV is the fallback. */
export function clipboardToTable({ html = "", text = "" }) {
  if (/<table[\s/>]/i.test(html)) {
    const block = htmlToBlocks(html);
    if (block?.type === "table" && block.rows.length) return { block, via: "html" };
  }
  const block = tsvToBlock(text);
  return block ? { block, via: "tsv" } : null;
}

/** One-line description of what was lost, for the paste toast. */
export function pasteNotes(block, { preserveMerges = false, notePictures = false } = {}) {
  const notes = [];
  if (!notePictures && block.pictures?.length) notes.push("셀 안 그림은 노트 본문에 표를 붙이면 셀 주소와 함께 옮길 수 있어요.");
  if (block.merged && !preserveMerges) notes.push("병합 셀 " + block.merged + "개를 풀었어요 (가로는 빈 칸, 세로는 값 반복)");
  if (block.truncated) {
    const t = block.truncated;
    notes.push(t.rows + "행 × " + t.cols + "열 중 앞 " + t.keptRows + "행 × " + t.keptCols + "열만 붙였어요 (한도 "
      + PASTE_LIMITS.cells.toLocaleString("ko-KR") + "칸)");
  }
  notes.push(...excelClipboardNotes(block));
  return notes;
}

export function excelClipboardNotes(block) {
  const notes = [];
  const excel = block.excel;
  if (excel?.formulas?.length) notes.push("Excel 수식은 계산된 값만 붙였어요.");
  if (excel?.rejectedLinks?.length) {
    const count = excel.rejectedLinks.reduce((total, link) => total + link.count, 0);
    notes.push("Excel 링크 " + count + "개는 보안상 표시 글자만 붙였어요.");
  }
  if (excel?.cells?.some(cell => cell.value === null && cell.displayText.trim())) {
    notes.push("Excel 원본 자료형을 확인할 수 없는 셀은 표시값만 붙였어요.");
  }
  return notes;
}
