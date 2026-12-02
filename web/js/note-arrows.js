// Typed "->" / "<-" become "→" / "←" in the note body (V-021). Narrow on purpose. It converts only when ALL hold:
//  - the pair is completed by a real key press (keydown, then beforeinput insertText of that same single character),
//    so programmatic insertText, paste, drop, IME composition and replacing a selection are never touched;
//  - both pair characters sit in the same inline run (same parent element), so a pair that straddles a bold/link
//    boundary is left as typed instead of destroying formatting; the arrow takes the run's format;
//  - neither character is inside code, a link, an Excel cell or a comment, and the text before the pair on that line
//    (across inline nodes) has no "-" right before it ("-->", "--->") and no URL / Windows or UNC path token.
// Undo gives back the two typed characters with the caret folded after them; redo converts again.

const SKIP = "code, pre, a, [data-excel-id], [data-excel-row], .md-comment";
const PAIRS = { ">": ["->", "→"], "-": ["<-", "←"] };
const HISTORY = "mi-arrow-history:";
let nextConversion = 0;

/** Pure rule on the line text before the pair. */
export function allowedBefore(rest, arrow) {
  if (arrow === "→" && rest.endsWith("-")) return false; // "-->", "--->": comment end and dash rules stay as typed
  const token = rest.split(/\s/).pop();
  return !/:\/\/|^www\.|[A-Za-z]:[\\/]|^\\\\/.test(token); // URL, drive path, UNC path
}

/** Pure rule used by the unit test: `before` includes the typed character. Returns the arrow or null. */
export function arrowFor(before, typed) {
  const hit = PAIRS[typed];
  if (!hit || !before.endsWith(hit[0])) return null;
  return allowedBefore(before.slice(0, -2), hit[1]) ? hit[1] : null;
}

function blockOf(ed, node) {
  let el = node.parentElement;
  while (el && el !== ed && getComputedStyle(el).display.startsWith("inline")) el = el.parentElement;
  return el || ed;
}

/** The characters of the block up to the caret as [{node, index}], across inline nodes. A soft line break (<br>) or a
 *  nested block boundary is a {sep} entry, so a pair or a URL token never reaches across lines. */
function lineChars(ed, node, offset) {
  const block = blockOf(ed, node);
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const chars = [];
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (t.nodeType === 1) {
      if (t.tagName === "BR" || !getComputedStyle(t).display.startsWith("inline")) chars.push({ sep: true });
      continue;
    }
    const end = t === node ? offset : t.data.length;
    for (let i = 0; i < end; i++) chars.push({ node: t, index: i });
    if (t === node) break;
  }
  return chars;
}
const charOf = (c) => (c.sep ? "\n" :c.node.data[c.index]);

/** Wires the listeners to `ed`; returns an unbind function. */
export function bindArrows(ed) {
  let key = null;      // the real key press waiting for its beforeinput
  let ready = null;    // decided at beforeinput: the typed character that may complete a pair
  const conversions = new Map(); // transient comment identity -> conversion; never part of stored Markdown
  let historySource = null;
  let busy = false;

  // A transient comment gives the native replacement an identity that travels with its undo/redo transaction.
  // The Markdown serializer ignores it. Content equality alone cannot distinguish
  // an unrelated edit that happens to recreate an old conversion's text.
  const historyMarkers = () => {
    const markers = new Set(), walk = document.createTreeWalker(ed, NodeFilter.SHOW_COMMENT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (node.data.startsWith(HISTORY)) markers.add(node.data.slice(HISTORY.length));
    }
    return markers;
  };

  const onKeydown = (e) => {
    key = !e.isComposing && e.keyCode !== 229 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 ? e.key : null;
  };
  const onBefore = (e) => {
    if (busy) return;
    historySource = e.inputType === "historyUndo" || e.inputType === "historyRedo" ? historyMarkers() : null;
    const typed = key;
    key = null;
    ready = null;
    if (busy || e.isComposing || e.inputType !== "insertText" || typed === null || e.data !== typed || !PAIRS[typed]) return;
    const sel = getSelection();
    if (!sel.isCollapsed || !sel.anchorNode || !ed.contains(sel.anchorNode)) return; // replacing a selection stays plain
    ready = typed;
  };
  const onInput = (e) => {
    if (busy) return;
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
      // Only our own replacement's undo/redo may repair its selected pair. An unrelated replacement or formatting
      // transaction must keep Chromium's restored selection, even if its text also happens to be an arrow pair.
      const sel = getSelection();
      const restored = historyMarkers();
      // Chromium may replay the inserted inline size as computed px. Retain the authored pt unit (V-020), only on
      // the text node owned by a live conversion; arbitrary computed sizes are not added to the Markdown allowlist.
      for (const [id, entry] of conversions) {
        if (restored.has(id) && entry.size && ed.contains(entry.node)) entry.node.parentElement.style.fontSize = entry.size;
      }
      if (historySource !== null && !sel.isCollapsed && ed.contains(sel.anchorNode)
          && (sel.toString() === "->" || sel.toString() === "<-")) {
        const owns = [...historySource].some((id) => !restored.has(id) && conversions.get(id)?.pair === sel.toString());
        if (owns) sel.collapseToEnd();
      }
      historySource = null;
      return;
    }
    const typed = ready;
    ready = null;
    if (typed === null || e.inputType !== "insertText" || e.data !== typed) return;
    const sel = getSelection();
    const node = sel.anchorNode;
    if (!sel.isCollapsed || !node || node.nodeType !== 3 || !ed.contains(node)) return;
    const chars = lineChars(ed, node, sel.anchorOffset);
    if (chars.length < 2) return;
    const [a, b] = chars.slice(-2);
    const [pair, arrow] = PAIRS[typed];
    if (a.sep || b.sep || a.node.data[a.index] + b.node.data[b.index] !== pair) return;
    if (a.node.parentElement !== b.node.parentElement) return; // pair crosses a format or link boundary: leave as typed
    if (a.node.parentElement.closest(SKIP)) return;
    const rest = chars.slice(0, -2).map(charOf).join("");
    if (!allowedBefore(rest, arrow)) return;
    // Replace through the editing command (not by assigning text): the typed run's format, the caret and Ctrl+Z behave
    // like a normal edit. If the browser refuses, put the caret back exactly where it was and leave the text alone.
    const caret = document.createRange();
    caret.setStart(node, sel.anchorOffset);
    caret.collapse(true);
    const range = document.createRange();
    range.setStart(a.node, a.index);
    range.setEnd(b.node, b.index + 1);
    busy = true;
    let done = false;
    const id = String(++nextConversion);
    // insertHTML does not inherit the native typing style reliably. Carry the actual inline ancestors into the
    // replacement, up to (but excluding) the block, so bold/size/color remain identical to the typed pair.
    const fragment = document.createElement("div");
    fragment.append(document.createComment(HISTORY + id), document.createTextNode(arrow));
    const block = blockOf(ed, a.node);
    let size = "";
    for (let inline = a.node.parentElement; inline && inline !== block && inline !== ed; inline = inline.parentElement) {
      if (!size && inline.style.fontSize.endsWith("pt")) size = inline.style.fontSize;
      const wrapper = inline.cloneNode(false);
      wrapper.append(...fragment.childNodes);
      fragment.append(wrapper);
    }
    try {
      sel.removeAllRanges();
      sel.addRange(range);
      done = document.execCommand("insertHTML", false, fragment.innerHTML);
    } catch { done = false; }
    if (!done || !sel.isCollapsed) {
      sel.removeAllRanges();
      sel.addRange(caret);
    }
    busy = false;
    if (done) {
      const node = sel.anchorNode?.nodeType === 3 ? sel.anchorNode : null;
      if (size && node && ed.contains(node)) node.parentElement.style.fontSize = size;
      conversions.set(id, { pair, size, node });
    }
  };
  ed.addEventListener("keydown", onKeydown, true);
  ed.addEventListener("beforeinput", onBefore);
  ed.addEventListener("input", onInput);
  return () => {
    ed.removeEventListener("keydown", onKeydown, true);
    ed.removeEventListener("beforeinput", onBefore);
    ed.removeEventListener("input", onInput);
  };
}
