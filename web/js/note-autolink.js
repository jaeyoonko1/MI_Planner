import { LINK_HREF, markNoteLink, markdownUrl } from "./mdconv.js";

const OPENING = /^[([{<"'“‘«]+/u;
const PUNCTUATION = /[.,!?;:…。，！？；：>"'”’»]/u;
const PAIRS = { ")": "(", "]": "[", "}": "{" };
const SKIP = 'a, code, pre, [data-raw], [contenteditable="false"]';
let nextLinkId = 0;

function urlEnd(token) {
  const balance = { "(": 0, "[": 0, "{": 0 };
  for (const char of token) {
    if (Object.hasOwn(balance, char)) balance[char]++;
    else if (PAIRS[char]) balance[PAIRS[char]]--;
  }
  let end = token.length;
  while (end) {
    const char = token[end - 1];
    if (PUNCTUATION.test(char)) end--;
    else if (balance[PAIRS[char]] < 0) { balance[PAIRS[char]]++; end--; }
    else break;
  }
  return end;
}

export function typedLink(text) {
  const token = /\S+$/u.exec(text);
  if (!token) return null;
  const leading = OPENING.exec(token[0])?.[0].length || 0;
  const raw = token[0].slice(leading);
  const end = urlEnd(raw);
  const url = raw.slice(0, end);
  if (!LINK_HREF.test(url) || url.indexOf(":") === url.length - 1 || /[\\\u0000-\u001f\u007f]/u.test(url)) return null;
  try {
    const parsed = new URL(markdownUrl(url));
    if (/^(https?|ftp):$/i.test(parsed.protocol)
        && (!/^[a-z]+:\/\/[^/?#]/i.test(url) || !parsed.hostname || parsed.username || parsed.password)) return null;
  } catch {
    return null;
  }
  return { start: token.index + leading, url, suffix: raw.slice(end) };
}

// Read the last inline character before this text run, stopping at a line break or at the containing block.
function beforeRun(node, stop) {
  while (node && node !== stop) {
    if (!node.previousSibling) { node = node.parentNode; continue; }
    node = node.previousSibling;
    while (node.lastChild) node = node.lastChild;
    if (node.nodeType === Node.TEXT_NODE && node.data) return node.data.at(-1);
    if (node.nodeType === Node.ELEMENT_NODE && node.matches("br,img")) break;
  }
  return " ";
}

export function bindAutoLink(ed) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let space = false, composing = false;
  let beforeUndo = [];
  const autoLinks = () => [...ed.querySelectorAll("a[data-auto-link]")].map(link => link.dataset.autoLink);
  ed.addEventListener("compositionstart", () => { composing = true; space = false; }, options);
  ed.addEventListener("compositionend", () => { composing = false; space = false; }, options);
  ed.addEventListener("keydown", event => {
    space = !composing && !event.isComposing && event.keyCode !== 229 && event.key === " "
      && !event.ctrlKey && !event.altKey && !event.metaKey && !event.repeat;
  }, options);
  ed.addEventListener("keyup", () => { space = false; }, options);
  ed.addEventListener("beforeinput", event => {
    const typed = space;
    space = false;
    if (event.inputType === "historyUndo") {
      beforeUndo = autoLinks();
      return;
    }
    if (!typed || composing || event.isComposing || event.defaultPrevented
        || !event.cancelable || event.inputType !== "insertText" || event.data !== " ") return;

    const selection = getSelection();
    const node = selection?.anchorNode;
    if (!selection?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !ed.contains(node)
        || node.parentElement.closest(SKIP)) return;
    const at = selection.anchorOffset;
    if (at < node.length && /\S/u.test(node.data[at])) return;
    const match = typedLink(node.data.slice(0, at));
    if (!match) return;
    const block = node.parentElement.closest("div, p, li, h1, h2, h3") || ed;
    if (match.start === 0 && /\S/u.test(beforeRun(node, block))) return;

    const link = markNoteLink(document.createElement("a"));
    link.setAttribute("href", markdownUrl(match.url));
    link.textContent = match.url;
    // Chromium restores the replacement selection on undo. Identify this transaction without matching unrelated edits.
    link.dataset.autoLink = ++nextLinkId + ":" + match.url + match.suffix;
    const fragment = document.createElement("div");
    fragment.append(link, document.createTextNode(match.suffix + "\u00a0"));
    const range = document.createRange();
    range.setStart(node, match.start);
    range.setEnd(node, at);
    selection.removeAllRanges();
    selection.addRange(range);
    // Replace the token and add its separator in a single native edit so undo restores the typed text.
    if (document.execCommand("insertHTML", false, fragment.innerHTML)) event.preventDefault();
    else selection.collapse(node, at);
  }, options);
  ed.addEventListener("input", event => {
    const links = beforeUndo;
    beforeUndo = [];
    if (event.inputType !== "historyUndo" || !links.length) return;
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !ed.contains(selection.anchorNode)) return;
    const selected = selection.toString();
    const retained = new Set(autoLinks());
    if (links.some(key => !retained.has(key) && key.slice(key.indexOf(":") + 1) === selected)) selection.collapseToEnd();
  }, options);
  return () => listeners.abort();
}