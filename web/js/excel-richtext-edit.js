import { isExcelStyle, sameExcelTextStyles } from "./paste-excel.js";
import { replaceExcelTable } from "./excel-table-block.js";

const graphemes = new Intl.Segmenter("ko", { granularity: "grapheme" });
const fonts = ["font-family", "font-size", "font-weight", "font-style", "color"];
const lineKeys = ["text-decoration", "text-decoration-line", "text-decoration-style", "text-underline-style"];
const defaults = { "font-family": "맑은 고딕", "font-size": "11pt", "font-weight": "normal", "font-style": "normal" };

function bounds(text, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start > end)
    throw new RangeError("문자 선택 범위를 확인해 주세요.");
  const parts = graphemes.segment(text);
  const left = parts.containing(start)?.index ?? start;
  if (start === end) return [left, left];
  const last = parts.containing(end - 1);
  return [left, last.index + last.segment.length];
}

function runsOf(cell) {
  const lines = cell.richText ?? cell.displayText.split("\n").map(text => [{ text, styles: {} }]);
  const runs = lines.flatMap((line, i) => i ? [{ text: "\n", styles: {} }, ...line] : line);
  if (runs.map(run => run.text).join("") !== cell.displayText)
    throw new Error("표시 값과 문자 서식 원문이 달라 편집할 수 없어요.");
  return runs;
}

function sliceRuns(runs, start, end) {
  let offset = 0;
  const result = [];
  for (const run of runs) {
    const a = Math.max(0, start - offset);
    const b = Math.min(run.text.length, end - offset);
    if (a < b) result.push({ ...run, text: run.text.slice(a, b) });
    offset += run.text.length;
    if (offset >= end) break;
  }
  return result;
}

function toLines(runs, merge = true) {
  const lines = [[]];
  for (const run of runs) {
    run.text.split("\n").forEach((text, index) => {
      if (index) lines.push([]);
      if (!text) return;
      const line = lines.at(-1);
      const prev = line.at(-1);
      // Keep additional metadata from versions supported by the owning reader.
      if (merge && prev && Object.keys(prev).length === 2 && Object.keys(run).length === 2
          && sameExcelTextStyles(prev.styles, run.styles)) prev.text += text;
      else line.push({ ...run, text });
    });
  }
  return lines;
}

function decoration(styles) {
  return (styles["text-decoration-line"] ?? styles["text-decoration"] ?? "").toLowerCase()
    .split(/\s+/).filter(v => ["underline", "line-through", "overline"].includes(v));
}

function hasMark(styles, name) {
  if (name === "bold") return /^(bold|[6-9]00)$/i.test(styles["font-weight"]);
  if (name === "italic") return /^(italic|oblique)$/i.test(styles["font-style"]);
  return decoration(styles).includes("underline") && (name !== "doubleUnderline" ||
    [styles["text-underline-style"], styles["text-decoration-style"], ...(styles["text-decoration"] ?? "").split(/\s+/)].includes("double"));
}

export function copyCharacterFormat(cell, start, end, inherited = {}) {
  [start, end] = bounds(cell.displayText, start, end);
  const run = sliceRuns(runsOf(cell), start, end).find(r => r.text !== "\n");
  if (!run) return null;
  const effective = { ...defaults, ...inherited, ...cell.styles, ...run.styles };
  return Object.fromEntries([...fonts, ...lineKeys].filter(k => effective[k] !== undefined).map(k => [k, effective[k]]));
}

export function formatCharacters(cell, start, end, command, value, inherited = {}) {
  [start, end] = bounds(cell.displayText, start, end);
  if (start === end) return cell;
  const runs = runsOf(cell);
  const selected = sliceRuns(runs, start, end);
  const visible = selected.filter(r => r.text !== "\n");
  if (!visible.length) return cell;
  const effective = run => ({ ...defaults, ...inherited, ...cell.styles, ...run.styles });
  const marks = ["bold", "italic", "underline", "doubleUnderline"];
  const on = !visible.every(r => hasMark(effective(r), command));
  function change(run) {
    if (command === 'superscript' || command === 'subscript') {
      const script = command === 'superscript' ? 'sup' : 'sub';
      const active = visible.every(r => r.script === script);
      const next = { ...run };
      if (active) delete next.script; else next.script = script;
      return next;
    }
    const styles = { ...run.styles };
    const base = effective(run);
    if (fonts.includes(command) && isExcelStyle(command, value)) styles[command] = value;
    else if (command === "grow" || command === "shrink") {
      const size = base["font-size"];
      const pt = parseFloat(size) * (/px$/i.test(size) ? 0.75 : 1);
      styles["font-size"] = Math.max(1, Math.min(409, pt + (command === "grow" ? 1 : -1))) + "pt";
    } else if (marks.includes(command)) {
      if (command === "bold") styles["font-weight"] = on ? "bold" : "normal";
      else if (command === "italic") styles["font-style"] = on ? "italic" : "normal";
      else {
        const lines = new Set(decoration(base));
        if (on) lines.add("underline");
        else lines.delete("underline");
        delete styles["text-decoration"];
        styles["text-decoration-line"] = [...lines].join(" ") || "none";
        styles["text-underline-style"] = on && command === "doubleUnderline" ? "double" : "single";
        styles["text-decoration-style"] = on && command === "doubleUnderline" ? "double" : "solid";
      }
    } else if (command === "pasteFormat" && value && Object.entries(value).every(([k, v]) =>
      [...fonts, ...lineKeys].includes(k) && isExcelStyle(k, v))) {
      for (const k of [...fonts, ...lineKeys]) delete styles[k];
      Object.assign(styles, { "text-decoration-line": decoration(value).join(" ") || "none" }, value);
    } else throw new Error("지원하지 않는 문자 서식이에요.");
    return { ...run, styles };
  }
  const changed = selected.map(run => run.text === "\n" ? run : change(run));
  if (selected.every((r, i) => r.script === changed[i].script && sameExcelTextStyles(r.styles, changed[i].styles))) return cell;
  return { ...cell, richText: toLines([...sliceRuns(runs, 0, start), ...changed,
    ...sliceRuns(runs, end, cell.displayText.length)]) };
}

export function sliceExcelCharacters(cell, start, end) {
  return { ...cell, displayText: cell.displayText.slice(start, end), richText: toLines(sliceRuns(runsOf(cell), start, end)) };
}

// The draft's value is deliberately untouched. Only the value-model owner can resolve a text edit.
export function replaceCharacters(cell, start, end, text, { inherit = true } = {}) {
  [start, end] = bounds(cell.displayText, start, end);
  if (cell.displayText.slice(start, end) === text) return cell;
  const runs = runsOf(cell);
  const prefix = sliceRuns(runs, 0, start);
  const target = inherit ? sliceRuns(runs, start, end)[0] ?? prefix.at(-1) ?? runs[0] : null;
  const displayText = cell.displayText.slice(0, start) + text + cell.displayText.slice(end);
  const next = { ...cell, displayText };
  if (cell.richText) next.richText = toLines([...prefix, { ...target, text, styles: target?.styles ?? {} },
    ...sliceRuns(runs, end, cell.displayText.length)]);
  return next;
}

// Literal matching provides sorted, disjoint offsets in the original text.
export function replaceCharacterMatches(cell, matches, replacement) {
  const runs = runsOf(cell), edited = [];
  let index = 0, offset = 0, consumed = 0;
  function consume(end, keep) {
    let first;
    while (consumed < end) {
      const run = runs[index];
      const next = Math.min(end, offset + run.text.length);
      if (next > consumed) {
        first ??= run;
        if (keep) edited.push({ ...run, text: run.text.slice(consumed - offset, next - offset) });
      }
      consumed = next;
      if (consumed === offset + run.text.length) { index++; offset = consumed; }
    }
    return first;
  }
  for (const match of matches) {
    consume(match.index, true);
    const unchanged = match[0] === replacement;
    const first = consume(match.index + match[0].length, unchanged);
    if (!unchanged && replacement) edited.push({ ...first, text: replacement });
  }
  consume(cell.displayText.length, true);
  return toLines(edited, false);
}

// Host owns document history, persistence and error reporting. Each mount owns only its draft.
export function mountRichTextEditor(host, { cell, submit, close, isRibbonTarget = () => false, label = "셀 내용" }) {
  runsOf(cell);
  const doc = host.ownerDocument;
  const field = doc.createElement("div");
  field.className = "note-excel-rich-field";
  field.contentEditable = "plaintext-only";
  field.spellcheck = false;
  field.setAttribute("role", "textbox");
  field.setAttribute("aria-multiline", "true");
  field.setAttribute("aria-label", label);
  field.title = "Enter 확정 · Esc 취소 · Alt+Enter 줄바꿈";
  const original = [...host.childNodes];
  let draft = cell;
  let selection = [0, cell.displayText.length];
  let composing = false, disposed = false, finishing = false;
  const undo = [], redo = [];
  function inheritedStyle() {
    const style = doc.defaultView.getComputedStyle(field);
    return Object.fromEntries(fonts.map(k => [k, style.getPropertyValue(k)]).filter(([k, v]) => isExcelStyle(k, v)));
  }

  function offset(node, index) {
    const range = doc.createRange();
    range.selectNodeContents(field);
    range.setEnd(node, index);
    return range.toString().length;
  }
  function capture() {
    const s = doc.getSelection();
    if (s?.anchorNode && field.contains(s.anchorNode) && field.contains(s.focusNode))
      selection = [offset(s.anchorNode, s.anchorOffset), offset(s.focusNode, s.focusOffset)];
    return selection;
  }
  function point(index) {
    const walker = doc.createTreeWalker(field, 4);
    let node;
    while ((node = walker.nextNode())) {
      if (index <= node.length) return [node, index];
      index -= node.length;
    }
    return [field, field.childNodes.length];
  }
  function restore() {
    field.focus({ preventScroll: true });
    doc.getSelection().setBaseAndExtent(...point(selection[0]), ...point(selection[1]));
  }
  function paint() {
    const fragment = doc.createDocumentFragment();
    for (const run of runsOf(draft)) {
      if (!run.text) continue;
      const span = doc.createElement("span");
      for (const [key, val] of Object.entries(run.styles))
        if (isExcelStyle(key, val)) span.style.setProperty(key, val);
      if (run.styles["text-underline-style"] === "double") span.style.textDecorationStyle = "double";
      if (run.script === "sup" || run.script === "sub") span.style.verticalAlign = run.script === "sup" ? "super" : "sub";
      span.textContent = run.text;
      fragment.append(span);
    }
    field.replaceChildren(fragment);
    restore();
  }
  function update(next, after) {
    if (draft !== next) {
      undo.push([draft, selection]);
      if (undo.length > 100) undo.shift();
      redo.length = 0;
      draft = next;
    }
    selection = after;
    paint();
  }
  function history(from, to) {
    if (composing || disposed || !from.length) return false;
    to.push([draft, capture()]);
    [draft, selection] = from.pop();
    paint();
    return true;
  }
  function interval() {
    const [a, b] = capture();
    return bounds(draft.displayText, Math.min(a, b), Math.max(a, b));
  }
  function insert(text) {
    const [a, b] = interval();
    update(replaceCharacters(draft, a, b, text), [a + text.length, a + text.length]);
  }
  // Chromium manages live IME composition. Reconcile exactly once, after it releases its DOM.
  function reconcile() {
    const before = draft.displayText, after = field.textContent;
    if (before === after) return;
    const saved = selection;
    const caret = [...capture()];
    const limit = Math.min(...saved, before.length, after.length);
    let a = 0, b = before.length, c = after.length;
    while (a < limit && before[a] === after[a]) a++;
    while (b > a && c > a && before[b - 1] === after[c - 1]) { b--; c--; }
    // An IME can insert inside a cluster. Include both surviving halves in its replacement.
    const insideCluster = b === a && graphemes.segment(before).containing(a)?.index < a;
    const [left, right] = bounds(before, a, insideCluster ? b + 1 : b);
    selection = saved;
    update(replaceCharacters(draft, left, right, after.slice(left, c + right - b)), caret);
  }
  function finish(save = true, focus = true) {
    if (disposed || composing || finishing) return false;
    finishing = true;
    let accepted;
    try {
      accepted = !save || draft === cell || submit({ original: cell, draft, textChanged: cell.displayText !== draft.displayText }) === true;
    } finally {
      finishing = false;
    }
    if (!accepted) {
      restore();
      return false;
    }
    disposed = true;
    if (field.parentNode === host) host.replaceChildren(...original);
    close({ focus, saved: save });
    return true;
  }
  field.addEventListener("beforeinput", event => {
    event.stopPropagation();
    if (composing || event.isComposing) return;
    capture();
    const target = event.getTargetRanges()[0];
    if (event.cancelable && target && (event.inputType === "insertText" || event.inputType === "insertReplacementText"
        || event.inputType.startsWith("delete")) && (event.data !== null || event.inputType.startsWith("delete"))) {
      event.preventDefault();
      const [a, b] = bounds(draft.displayText, offset(target.startContainer, target.startOffset),
        offset(target.endContainer, target.endOffset));
      const text = event.data ?? "";
      const caret = a + text.length;
      update(replaceCharacters(draft, a, b, text), [caret, caret]);
    } else if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
      event.preventDefault();
      insert("\n");
    } else if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      if (event.inputType === "historyUndo") history(undo, redo);
      else history(redo, undo);
    }
  });
  field.addEventListener("compositionstart", () => { capture(); composing = true; });
  field.addEventListener("compositionend", () => { composing = false; reconcile(); });
  field.addEventListener("input", event => {
    event.stopPropagation();
    if (!composing && !event.isComposing) reconcile();
  });
  field.addEventListener("paste", event => {
    event.stopPropagation();
    event.preventDefault();
    if (!composing && event.clipboardData) insert(event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
  });
  field.addEventListener("drop", event => { event.preventDefault(); event.stopPropagation(); });
  field.addEventListener("keydown", event => {
    event.stopPropagation();
    if (composing || event.isComposing || event.keyCode === 229) return;
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ["b", "i", "u"].includes(key)) {
      event.preventDefault();
      applyFormat({ b: "bold", i: "italic", u: "underline" }[key]);
    } else if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(key)) {
      event.preventDefault();
      if (key === "z" && !event.shiftKey) history(undo, redo);
      else history(redo, undo);
    } else if (key === "enter" || key === "escape") {
      event.preventDefault();
      if (key === "enter" && (event.altKey || event.shiftKey)) insert("\n");
      else finish(key === "enter");
    }
  });
  field.addEventListener("focusout", event => {
    capture();
    if (!isRibbonTarget(event.relatedTarget)) finish(true, false);
  });
  function applyFormat(command, value) {
    if (composing || disposed) return false;
    const [a, b] = interval();
    if (a === b) return false;
    const backwards = selection[0] > selection[1];
    update(formatCharacters(draft, a, b, command, value, inheritedStyle()), backwards ? [b, a] : [a, b]);
    return true;
  }
  host.replaceChildren(field);
  paint();
  return {
    field, finish, getDraft: () => draft, isComposing: () => composing,
    replaceSelection(text) {
      if (composing || disposed || typeof text !== 'string') return false;
      insert(text);
      return true;
    },
    copyFormat() {
      return composing || disposed ? null : copyCharacterFormat(draft, ...interval(), inheritedStyle());
    },
    format: applyFormat,
    undo: () => history(undo, redo), redo: () => history(redo, undo),
  };
}

// resolveText is the value owner's synchronous, recalculating table operation.
export function openRichTextEditor(host, context, { resolveText, reportError, editableCell = cell => cell, projectDraft = draft => draft, ...options }) {
  const opening = context.getState();
  const { markdown, table, tableId, rowId, columnId } = opening;
  const cell = editableCell(opening.cell ?? { displayText: "", value: null });
  if (!cell) throw new Error("원문과 문자 서식을 안전하게 분리할 수 없어요.");
  return mountRichTextEditor(host, { ...options, cell,
    submit({ draft, textChanged }) {
      const current = context.getState();
      if (!current || current.markdown !== markdown || current.tableId !== tableId || current.rowId !== rowId || current.columnId !== columnId) {
        reportError("원문이나 선택 셀이 바뀌었어요. 작성 중인 내용을 보관하고 있어요.");
        return false;
      }
      let updated = table;
      if (textChanged) {
        const result = resolveText({ table, rowId, columnId, text: draft.displayText });
        if (!result?.table || result.error) {
          reportError(result?.error || "셀 값을 해석할 수 없어요.");
          return false;
        }
        updated = result.table;
      }
      const x = updated.columns.indexOf(columnId), y = updated.rows.findIndex(row => row.id === rowId);
      const target = updated.rows[y]?.cells[x];
      const projected = target && !target.formula && draft.richText ? projectDraft(draft, target) : null;
      if (!target || (draft.richText && !target.formula && projected?.displayText !== target.displayText)) {
        reportError("계산된 표시 값에 문자 서식을 안전하게 적용할 수 없어요.");
        return false;
      }
      if (projected) {
        const rows = [...updated.rows];
        rows[y] = { ...rows[y], cells: [...rows[y].cells] };
        rows[y].cells[x] = { ...target, richText: projected.richText };
        updated = { ...updated, rows };
      }
      const next = replaceExcelTable(markdown, tableId, updated);
      if (next === null) {
        reportError("표 형식이나 크기 한도를 확인해 주세요.");
        return false;
      }
      return next === markdown || context.commit(next, { expected: markdown, label: "셀 내용 및 문자 서식" });
    },
  });
}
