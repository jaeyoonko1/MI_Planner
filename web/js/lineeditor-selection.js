import { splitLine, styledChars, visibleIndex } from "./lineeditor-format.js";

function indexedLines(value) {
  let start = 0;
  return value.split("\n").map((raw) => {
    const at = start;
    start += raw.length + 1;
    return { ...splitLine(raw), at, end: start - 1 };
  });
}

function rawPoint(view, lines, node, offset) {
  if (!node || !view.contains(node)) return null;
  if (node === view) {
    const row = view.children[offset];
    return row ? lines[+row.dataset.idx].at + lines[+row.dataset.idx].head.length : lines.at(-1).end;
  }
  const row = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(".le-line");
  if (!row) return null;
  const { at, head, body } = lines[+row.dataset.idx];
  const text = row.querySelector(".le-text");
  if (!text.contains(node)) return at + head.length + (node === row && offset > Array.from(row.children).indexOf(text) ? body.length : 0);
  const range = document.createRange();
  range.selectNodeContents(text);
  range.setEnd(node, offset);
  const column = range.toString().length;
  const chars = styledChars(body);
  // The two sides of a formatting boundary can have the same visible column.
  const preferLeft = node.nodeType === Node.TEXT_NODE && offset === node.length;
  const previous = column && preferLeft ? chars[column - 1]?.z : undefined;
  return at + head.length + (previous ?? chars[column]?.a ?? body.length);
}

export function readJournalSelection(view, v, range) {
  const selection = range ? null : getSelection();
  if (!range && !selection?.rangeCount) return null;
  const lines = indexedLines(v);
  const a = rawPoint(view, lines, range ? range.startContainer : selection.anchorNode,
    range ? range.startOffset : selection.anchorOffset);
  const b = rawPoint(view, lines, range ? range.endContainer : selection.focusNode,
    range ? range.endOffset : selection.focusOffset);
  return a === null || b === null ? null : { v, s: Math.min(a, b), e: Math.max(a, b), backward: a > b };
}

function domPoint(view, lines, pos) {
  const rows = Array.from(view.children);
  const row = rows.find((el) => lines[+el.dataset.idx].end >= pos) || rows.at(-1);
  const { at, head, body } = lines[+row.dataset.idx];
  const text = row.querySelector(".le-text");
  const raw = pos - at - head.length;
  let column = visibleIndex(body, raw);
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const next = walker.nextNode();
    if (column < node.length || (!next && column <= node.length)) return [node, column];
    if (column === node.length && raw === styledChars(body)[visibleIndex(body, raw) - 1]?.z) return [node, column];
    column -= node.length;
    node = next;
  }
  return [text, 0];
}

export function placeJournalSelection(view, { v, s, e, backward }) {
  const lines = indexedLines(v);
  const a = domPoint(view, lines, s);
  const b = s === e ? a : domPoint(view, lines, e);
  getSelection()?.setBaseAndExtent(...(backward ? b : a), ...(backward ? a : b));
}
