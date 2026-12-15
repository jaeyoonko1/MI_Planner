import { MARK_ORDER } from "./lineeditor-core.js";

const LIST = "ul,ol";
const LINE = "li,div,p,h1,h2,h3";

function lineAt(root, node, offset, end) {
  if (node === root) {
    const child = root.childNodes[end ? offset - 1 : offset];
    return child?.nodeType === 1
      ? child.matches(LIST) ? (end ? [...child.querySelectorAll("li")].at(-1) : child.querySelector("li")) : child
      : null;
  }
  const el = node.nodeType === 1 ? node : node.parentElement;
  return el.closest("li") || [...root.children].find(child => child.contains(el));
}

function selectedLines(root) {
  const selection = getSelection();
  if (!selection?.rangeCount) return [];
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return [];
  if ([...root.querySelectorAll("[data-raw],.fold-hid")].some(node => range.intersectsNode(node))) return [];
  const first = lineAt(root, range.startContainer, range.startOffset, false);
  const last = lineAt(root, range.endContainer, range.endOffset, true);
  const lines = [...root.querySelectorAll(LINE)].filter(line =>
    (line.parentElement === root || line.matches("li")) && !line.closest("[data-raw],.fold-hid")
  );
  const a = lines.indexOf(first);
  const b = lines.indexOf(last);
  if (a < 0 || b < a) return [];
  const end = b > a && range.endContainer !== root && range.endOffset === 0 ? b : b + 1;
  return lines.slice(a, end);
}

const mark = line => line.dataset.m || "";
const setMark = (line, value) => {
  if (value) line.dataset.m = value;
  else delete line.dataset.m;
};

function markedItems(root) {
  let lines = selectedLines(root);
  if (!lines.length) return lines;
  if (lines.some(line => line.parentElement.tagName !== "UL")) {
    document.execCommand("insertUnorderedList");
    lines = selectedLines(root);
  }
  return lines.filter(line => line.parentElement.tagName === "UL");
}

function listGroups(lines) {
  const selected = new Set(lines);
  const groups = new Map();
  for (const line of lines) {
    const list = line.parentElement;
    if (!line.matches("li") || !list.matches(LIST)) continue;
    let owner = list.parentElement.closest("li");
    while (owner && !selected.has(owner)) owner = owner.parentElement.closest("li");
    if (owner) continue;
    if (!groups.has(list)) groups.set(list, []);
    groups.get(list).push(line);
  }
  return groups;
}

function sublist(owner, tagName) {
  let list = [...owner.children].at(-1);
  if (list?.tagName !== tagName) {
    list = document.createElement(tagName);
    owner.append(list);
  }
  return list;
}

function setDepth(line, depth) {
  if (depth) {
    line.dataset.indent = depth;
    line.style.setProperty("--note-depth", Math.min(depth, 10));
  } else {
    delete line.dataset.indent;
    line.style.removeProperty("--note-depth");
  }
}

function shiftList(rootList, selected, deeper) {
  const rows = [];
  function collect(list, base, inherited) {
    for (const li of [...list.children]) {
      if (!li.matches("li")) continue;
      const depth = base + paragraphDepth(li);
      const shift = inherited || (selected.has(li) && (deeper || depth > 0) ? (deeper ? 1 : -1) : 0);
      rows.push({ li, depth: depth + shift, shift, type: list.tagName });
      for (const child of [...li.children].filter(n => n.matches(LIST))) collect(child, depth + 1, shift);
    }
  }
  collect(rootList, Number(rootList.dataset.baseDepth) || 0, 0);
  if (!rows.some(row => row.shift)) return false;
  const base = rows.reduce((min, row) => Math.min(min, row.depth), rows[0].depth);
  rootList.dataset.baseDepth = base;
  rootList.style.setProperty("--note-depth", Math.min(base, 10));
  const stack = [];
  let top = rootList;
  for (const row of rows) {
    for (const child of [...row.li.children].filter(n => n.matches(LIST))) child.remove();
    while (stack.length && stack.at(-1).depth >= row.depth) stack.pop();
    const parent = stack.at(-1);
    if (!parent && top.tagName !== row.type) {
      const next = document.createElement(row.type);
      next.dataset.baseDepth = base;
      next.style.setProperty("--note-depth", Math.min(base, 10));
      top.after(next);
      top = next;
    }
    const list = parent ? sublist(parent.li, row.type) : top;
    list.append(row.li);
    setDepth(row.li, row.depth - (parent ? parent.depth + 1 : base));
    stack.push(row);
  }
  return true;
}

function moveItems(items, up) {
  const adjacent = up ? items[0].previousElementSibling : items.at(-1).nextElementSibling;
  if (!adjacent?.matches("li")) return false;
  if (up) adjacent.before(...items);
  else adjacent.after(...items);
  return true;
}

export const paragraphDepth = line => Number(line?.dataset.indent) || 0;

function shiftParagraphs(root, lines, deeper) {
  let changed = false;
  for (const line of lines) {
    if (line.parentElement !== root || !line.matches("div,p")) continue;
    const depth = paragraphDepth(line);
    const next = Math.max(0, depth + (deeper ? 1 : -1));
    if (next === depth) continue;
    setDepth(line, next);
    changed = true;
  }
  return changed;
}

export const plainLine = node => node?.matches("div:not([data-raw]),p");

function movePlainTree(root, blocks, first, up) {
  const depth = paragraphDepth(blocks[first]);
  const endOfTree = (start) => {
    let end = start + 1;
    while (plainLine(blocks[end]) && paragraphDepth(blocks[end]) > depth) end++;
    return end;
  };
  const end = endOfTree(first);
  if (up) {
    let prev = first - 1;
    while (plainLine(blocks[prev]) && paragraphDepth(blocks[prev]) > depth) prev--;
    if (plainLine(blocks[prev]) && paragraphDepth(blocks[prev]) === depth) {
      blocks[prev].before(...blocks.slice(first, end));
      return true;
    }
    return depth || end > first + 1 ? false : null;
  }
  if (!plainLine(blocks[end])) return depth || end > first + 1 ? false : null;
  if (paragraphDepth(blocks[end]) !== depth) return false;
  const anchor = blocks[endOfTree(end)] || null;
  for (const line of blocks.slice(first, end)) root.insertBefore(line, anchor);
  return true;
}

const headingLevel = node => /^H[1-3]$/.test(node.tagName) ? Number(node.tagName[1]) : 0;

function moveTopBlocks(root, lines, up) {
  if (!lines.length || lines.some(line => line.parentElement !== root)) return false;
  const blocks = [...root.children];
  const first = blocks.indexOf(lines[0]);
  const last = blocks.indexOf(lines.at(-1));
  const level = headingLevel(lines[0]);
  if (lines.length === 1 && plainLine(lines[0])) {
    const moved = movePlainTree(root, blocks, first, up);
    if (moved !== null) return moved;
  }
  if (lines.length === 1 && level) {
    const endOfSection = (start) => {
      let end = start + 1;
      while (end < blocks.length && (!headingLevel(blocks[end]) || headingLevel(blocks[end]) > level)) end++;
      return end;
    };
    const end = endOfSection(first);
    if (up) {
      let prev = first - 1;
      while (prev >= 0 && (!headingLevel(blocks[prev]) || headingLevel(blocks[prev]) > level)) prev--;
      if (prev < 0 || headingLevel(blocks[prev]) !== level) return false;
      blocks[prev].before(...blocks.slice(first, end));
    } else {
      if (end >= blocks.length || headingLevel(blocks[end]) !== level) return false;
      const anchor = blocks[endOfSection(end)] || null;
      for (const block of blocks.slice(first, end)) root.insertBefore(block, anchor);
    }
    return true;
  }
  const adjacent = blocks[up ? first - 1 : last + 1];
  if (!adjacent || headingLevel(adjacent) || lines.some(headingLevel) || last - first + 1 !== lines.length) return false;
  if (up) adjacent.before(...lines);
  else adjacent.after(...lines);
  return true;
}

function preserveSelection(edit) {
  const selection = getSelection();
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const changed = edit();
  if (changed && anchorNode?.isConnected && focusNode?.isConnected) {
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
  return changed;
}

export function runNoteLineAction(root, action, recordBullet) {
  const lines = selectedLines(root);
  if (action === "bullet") {
    if (!lines.length) return false;
    const supported = lines.every(line => plainLine(line) || line.parentElement.tagName === "UL");
    if (!supported) return document.execCommand("insertUnorderedList");
    const turnOff = lines.every(line => line.matches("li:not([data-plain])"));
    const selection = getSelection();
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    const entries = lines.map(line => {
      const list = plainLine(line) ? document.createElement("ul") : null;
      const item = list ? document.createElement("li") : line;
      if (list) {
        const depth = paragraphDepth(line);
        list.dataset.baseDepth = depth;
        list.style.setProperty("--note-depth", Math.min(depth, 10));
        for (const key of ["i", "gap", "end", "pre"]) {
          if (key in line.dataset) list.dataset[key] = line.dataset[key];
        }
        list.append(item);
      }
      return { line, list, item, plain: item.hasAttribute("data-plain"), mark: item.dataset.m };
    });
    function apply(forward) {
      if (!entries.every(({ line, list, item }) => root.contains(list && forward ? line : item))) return false;
      for (const { line, list, item, plain, mark } of entries) {
        if (list) {
          if (forward) {
            item.append(...line.childNodes);
            line.replaceWith(list);
          } else {
            line.append(...item.childNodes);
            list.replaceWith(line);
          }
        }
        item.toggleAttribute("data-plain", forward ? turnOff : plain);
        if (!forward && mark !== undefined) item.dataset.m = mark;
        else delete item.dataset.m;
      }
      const restore = node => forward ? entries.find(entry => entry.line === node)?.item || node : node;
      const anchor = restore(anchorNode), focus = restore(focusNode);
      if (root.contains(anchor) && root.contains(focus)) {
        selection.setBaseAndExtent(anchor, Math.min(anchorOffset, anchor.length ?? anchor.childNodes.length),
          focus, Math.min(focusOffset, focus.length ?? focus.childNodes.length));
      }
      return true;
    }
    apply(true);
    recordBullet?.(apply);
    return true;
  }
  if (["cycle", "done", "star", "check"].includes(action)) {
    const items = markedItems(root);
    const allChecked = items.every(item => item.hasAttribute("data-m"));
    const allStarred = items.every(item => mark(item) === "*");
    for (const item of items) {
      item.removeAttribute("data-plain");
      const current = mark(item);
      if (action === "cycle") setMark(item, MARK_ORDER[(MARK_ORDER.indexOf(current) + 1) % MARK_ORDER.length]);
      if (action === "done") setMark(item, current === "x" ? " " : "x");
      if (action === "star") setMark(item, allStarred ? "" : "*");
      if (action === "check") setMark(item, allChecked ? "" : current || " ");
    }
    return items.length > 0;
  }
  if (["indent", "outdent"].includes(action)) {
    return preserveSelection(() => {
      let changed = shiftParagraphs(root, lines, action === "indent");
      const selected = new Set(lines);
      for (const list of [...root.children].filter(n => n.matches(LIST))) {
        if (lines.some(line => list.contains(line))) changed = shiftList(list, selected, action === "indent") || changed;
      }
      return changed;
    });
  }
  if (["up", "down"].includes(action)) {
    const groups = listGroups(lines);
    if (!groups.size) return preserveSelection(() => moveTopBlocks(root, lines, action === "up"));
    if (groups.size !== 1 || lines.some(line => !line.matches("li"))) return false;
    const [items] = groups.values();
    return preserveSelection(() => moveItems(items, action === "up"));
  }
  return false;
}
