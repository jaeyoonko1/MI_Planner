import {
  clearExcelRange, copyExcelRange, editExcelCellInput, EXCEL_RANGE_TYPE, fillExcelRange,
  pasteCopiedExcelRange, pasteExcelRange, pasteExcelTextRange, readExcelTable, replaceExcelTable, reorderExcelRows, resizeExcelAxis, sortExcelRows,
} from "./excel-table-block.js";
import { registerContext } from "./contextmenu.js";
import { mdToHtml } from "./mdconv.js";
import { normalizeRange } from "./note-table-range.js";
import { hidePasteChip, showPasteChip } from "./paste-chip.js";
import { planPaste } from "./paste-doc.js";
import { toast } from "./toast.js";
import { aggregateExcelRange, formatExcelRange, mergeExcelRange, sizeExcelRange } from './excel-ribbon-model.js';
import { mountExcelRibbon } from './note-excel-ribbon.js';
import { onRangeCopy, formatExcelClipboardHtml } from './excel-clipboard.js';
import { excelClipboardNotes } from './paste-html.js';
import { excelFormulaSource } from './excel-formula.js';
import { openExcelFormulaPanel } from './excel-formula-panel.js';
import { openNoteExcelChart } from './note-excel-chart.js';
import { openExcelConditional } from './excel-conditional-dialog.js';
import { conditionalFormulaAccess } from './excel-formula-access.js';
import { applyObservedExcelFormulas } from './excel-clipboard-formula.js';
import { copyExcelBundle } from './excel-bundle-copy.js';
import { openExcelCellStyles } from './excel-cell-styles-panel.js';
import { openRichTextEditor } from './excel-richtext-edit.js';
import { excelEditableTextCell, replaceExcelDisplay } from './excel-number-presentation.js';
import { openExcelNumberPanel } from './excel-number-panel.js';
import { excelNumberDisplayOptions } from './excel-number-context.js';
import { openExcelQueryPanel } from './excel-table-query-panel.js';
import { queryView } from './excel-table-query.js';
import { excelQueryStore, isExcelQueryMetadata, revealExcelQueryBody } from './excel-query-state.js';
import { openExcelOperationsPanel } from './excel-table-operations-panel.js';
import { prepareExcelOperation } from './excel-operation-document.js';
import { readExcelVisibility } from './excel-table-visibility.js';

let copiedCharacterFormat;

const directions = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const structureCommands = [
  [
    { key: "ArrowUp", hint: "↑", label: "위에 행 삽입", icon: "row-above", axis: "row", side: "before" },
    { key: "ArrowDown", hint: "↓", label: "아래에 행 삽입", icon: "row-below", axis: "row", side: "after" },
    { key: "Delete", hint: "Delete", label: "행 삭제", icon: "trash", axis: "row" },
  ],
  [
    { key: "ArrowLeft", hint: "←", label: "왼쪽에 열 삽입", icon: "col-left", axis: "column", side: "before" },
    { key: "ArrowRight", hint: "→", label: "오른쪽에 열 삽입", icon: "col-right", axis: "column", side: "after" },
    { key: "Backspace", hint: "Backspace", label: "열 삭제", icon: "trash", axis: "column" },
  ],
];

function cellBounds(cell) {
  const r0 = cell.parentElement.rowIndex;
  const c0 = Number(cell.dataset.excelX);
  return { r0, c0, r1: r0 + cell.rowSpan - 1, c1: c0 + cell.colSpan - 1 };
}

function gridCellAt(table, row, column) {
  for (let r = row; r >= 0; r--) {
    for (const cell of table.rows[r].cells) {
      const left = Number(cell.dataset.excelX);
      if (left <= column && column < left + cell.colSpan && row < r + cell.rowSpan) return cell;
    }
  }
  return null;
}

const intersects = (a, b) => a.r0 <= b.r1 && a.r1 >= b.r0 && a.c0 <= b.c1 && a.c1 >= b.c0;

function expandAcrossMerges(range, cells) {
  const merges = cells.filter(({ cell }) => cell.rowSpan > 1 || cell.colSpan > 1);
  let expanded;
  do {
    expanded = false;
    for (const { bounds } of merges) {
      if (!intersects(range, bounds)) continue;
      if (bounds.r0 >= range.r0 && bounds.r1 <= range.r1 && bounds.c0 >= range.c0 && bounds.c1 <= range.c1) continue;
      range.r0 = Math.min(range.r0, bounds.r0);
      range.r1 = Math.max(range.r1, bounds.r1);
      range.c0 = Math.min(range.c0, bounds.c0);
      range.c1 = Math.max(range.c1, bounds.c1);
      expanded = true;
    }
  } while (expanded);
}

export function fitExcelText(root) {
  const fits = [...root.querySelectorAll(".note-excel-fit")];
  for (const fit of fits) fit.firstElementChild.style.zoom = "";
  // Measure the full line after clearing previous zoom, then write all scales together.
  const scales = fits.map(fit => {
    const available = fit.getBoundingClientRect().width;
    const indent = getComputedStyle(fit).textIndent;
    const inset = Math.max(0, Number.parseFloat(indent) || 0) * (indent.endsWith("%") ? available / 100 : 1);
    const width = fit.firstElementChild.getBoundingClientRect().width;
    const usable = available - inset;
    return usable > 0.5 && width > usable ? (usable - 0.5) / width : 1;
  });
  fits.forEach((fit, index) => {
    if (scales[index] < 1) fit.firstElementChild.style.zoom = scales[index];
  });
}

function measureColumnWidths(grid, { c0, c1 }) {
  const samples = [];
  for (const cell of grid.querySelectorAll("td")) {
    const column = Number(cell.dataset.excelX);
    if (column < c0 || column > c1 || cell.colSpan > 1 || !cell.textContent.trim()) continue;
    const wrapper = cell.firstElementChild;
    const content = wrapper?.matches(".note-excel-fit, .note-excel-overflow[data-align]")
      ? wrapper.firstElementChild : wrapper?.matches(".note-excel-overflow") ? wrapper : cell;
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.className = "note-excel-width-probe";
    if (content === cell) probe.style.whiteSpace = cell.style.whiteSpace;
    probe.append(...Array.from(content.childNodes, node => node.cloneNode(true)));
    cell.append(probe);
    const box = probe.firstElementChild?.matches(".note-excel-oriented") ? probe.firstElementChild : probe;
    samples.push({ cell, column, probe, box });
  }

  // Batch DOM writes and reads. Measure the unscaled runs and explicit line breaks.
  const widths = new Map();
  for (const { cell, column, box } of samples) {
    const style = getComputedStyle(cell);
    const indent = Math.max(0, Number.parseFloat(style.textIndent) || 0);
    const fraction = style.textIndent.endsWith("%") ? indent / 100 : 0;
    if (fraction >= 1) continue;
    const textWidth = box.getBoundingClientRect().width + (fraction ? 0 : indent);
    const insets = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
    let width = Math.ceil(textWidth / (1 - fraction) + insets);
    if (/^(?:normal|pre-wrap|pre-line)$/i.test(cell.style.whiteSpace)) {
      // A wrapped cell can shrink to fit, but does not make its column wider by itself.
      width = Math.min(width, Math.ceil(cell.getBoundingClientRect().width));
    }
    widths.set(column, Math.max(1, width, widths.get(column) ?? 0));
  }
  for (const { probe } of samples) probe.remove();
  return widths;
}

export function mountNoteExcel(block, { documentMarkdown, changed, commitDocument, documentHistory, ribbonHost, viewKey, extensions = {} }) {
  const commands = { formula: openExcelFormulaPanel, chart: openNoteExcelChart,
    'conditional-format': openExcelConditional, 'cell-styles': openExcelCellStyles, 'number-format': openExcelNumberPanel, ...extensions };
  const id = block.dataset.excelId;
  const undo = [];
  const redo = [];
  let active;
  let anchor;
  let field;
  let richEditor;
  let composing = false;
  let dragging = false;
  let selection;
  let painted = new Set();
  let ribbon;
  let explicitTargets = null;
  let selectionInvalid = false;
  let projectionSignature, projection, appliedProjection;
  let clearQueryReveal = () => {};
  const views = excelQueryStore(viewKey, message => toast(message, { error: true }));
  let documentRoot = block.closest('.note-layout') ?? block.parentElement;
  const currentBlock = () => documentRoot.querySelector(`[data-excel-id="${CSS.escape(id)}"]`);

  const grid = () => block.querySelector(":scope > .note-excel-grid");
  const location = cell => [cell.dataset.excelRow, cell.dataset.excelColumn];
  const selectorFor = ([row, column]) => `[data-excel-row="${row}"][data-excel-column="${column}"]`;
  function focusPosition(position) {
    const target = currentBlock()?.querySelector(selectorFor(position));
    if (target) { target.tabIndex = 0; target.focus(); }
  }
  const cellAt = (table, [row, column]) => table.rows.find(item => item.id === row).cells[table.columns.indexOf(column)];
  function select(cell, focus = true, start = cell) {
    explicitTargets = null; selectionInvalid = false;
    if (active && active !== cell) active.tabIndex = -1;
    active = cell;
    anchor = start;
    active.tabIndex = 0;
    paintSelection();
    if (focus) active.focus();
    ribbon?.activate();
  }

  function paintSelection() {
    if (selectionInvalid || !active) {
      for (const cell of painted) { delete cell.dataset.edge; cell.removeAttribute('aria-selected'); }
      painted = new Set();
      selection = active ? cellBounds(active) : null;
      return;
    }
    if (explicitTargets) {
      const ids = new Set(explicitTargets.map(item => item.rowId + '/' + item.columnId));
      const cells = [...grid().querySelectorAll('td')].filter(cell => ids.has(location(cell).join('/')));
      for (const cell of painted) if (!cells.includes(cell)) { delete cell.dataset.edge; cell.removeAttribute('aria-selected'); }
      for (const cell of cells) { cell.setAttribute('aria-selected', 'true'); cell.dataset.edge = 'tblr'; }
      painted = new Set(cells);
      if (cells.length) {
        const boxes = cells.map(cellBounds);
        selection = { r0: Math.min(...boxes.map(b => b.r0)), c0: Math.min(...boxes.map(b => b.c0)),
          r1: Math.max(...boxes.map(b => b.r1)), c1: Math.max(...boxes.map(b => b.c1)) };
      }
      return;
    }
    const first = cellBounds(anchor);
    const last = cellBounds(active);
    selection = normalizeRange([first.r0, first.c0], [last.r0, last.c0]);
    const selected = new Set();
    if (anchor !== active) {
      const cells = [...grid().querySelectorAll("td")].map(cell => ({ cell, bounds: cellBounds(cell) }));
      expandAcrossMerges(selection, cells);
      for (const { cell, bounds } of cells) {
        if (!intersects(selection, bounds)) continue;
        const edge = (bounds.r0 === selection.r0 ? "t" : "") + (bounds.r1 === selection.r1 ? "b" : "")
          + (bounds.c0 === selection.c0 ? "l" : "") + (bounds.c1 === selection.c1 ? "r" : "");
        if (cell.dataset.edge !== edge) cell.dataset.edge = edge;
        if (!painted.has(cell)) cell.setAttribute("aria-selected", "true");
        selected.add(cell);
      }
    } else {
      selection = last;
    }
    for (const cell of painted) {
      if (selected.has(cell)) continue;
      delete cell.dataset.edge;
      cell.removeAttribute("aria-selected");
    }
    painted = selected;
  }

  function show(source, { position, range = false, start = position, layout = false, coords }, focus = true) {
    const template = document.createElement("template");
    const projectedSource = replaceExcelTable(documentMarkdown(), id, readExcelTable(source, id));
    template.innerHTML = mdToHtml(source, undefined, false, projectedSource ?? documentMarkdown());
    const selector = selectorFor(position);
    const table = grid();
    const replacementGrid = template.content.querySelector(".note-excel-grid");
    if (layout) {
      table.style.cssText = replacementGrid.style.cssText;
      table.toggleAttribute("data-excel-fixed", replacementGrid.hasAttribute("data-excel-fixed"));
      table.querySelector("colgroup").replaceWith(replacementGrid.querySelector("colgroup"));
    }
    if (range || layout) {
      // A range can change which coordinates have a visible cell.
      table.tBodies[0].replaceWith(replacementGrid.tBodies[0]);
    } else {
      // Keep the cells mounted. A blur may be moving focus to the next cell.
      const replacement = template.content.querySelector(selector);
      const cell = table.querySelector(selector);
      cell.style.cssText = replacement.style.cssText;
      cell.replaceChildren(...replacement.childNodes);
      // A value entered into an empty cell can clip text from either side.
      for (const sibling of cell.parentElement.cells) {
        if (sibling === cell) continue;
        const next = replacement.parentElement.cells[sibling.cellIndex];
        if (sibling.firstElementChild?.classList.contains("note-excel-overflow")
          || next.firstElementChild?.classList.contains("note-excel-overflow")) {
          sibling.replaceChildren(...next.childNodes);
        }
      }
    }
    fitExcelText(range || layout ? table : table.querySelector(selector));
    block.querySelector(":scope > pre > code").textContent = template.content.querySelector("pre > code").textContent;
    block.dataset.src = source;
    if (coords) select(gridCellAt(table, ...coords), focus);
    else if (range || layout || focus) {
      const target = table.querySelector(selector) || gridCellAt(table, selection.r0, selection.c0);
      select(target, focus, table.querySelector(selectorFor(start)) || target);
    }
    changed();
    ribbon?.update();
  }

  function remember(entry, focus = true) {
    undo.push(entry);
    if (undo.length > 20) undo.shift();
    redo.length = 0;
    show(entry.after, entry, focus);
  }

  function restore(from, to, reverse) {
    const entry = from.at(-1);
    const expected = reverse ? entry?.after : entry?.before;
    if (!entry || block.dataset.src !== expected || !readExcelTable(documentMarkdown(), id)) return;
    from.pop();
    to.push(entry);
    show(reverse ? entry.before : entry.after, reverse ? { ...entry, coords: null } : entry);
  }

  function editStructure({ axis, side }) {
    const current = getState();
    if (!current || current.noSelection || !completeSelection(current) || current.projected) {
      toast('전체 행·열 변경은 숨김과 필터를 해제하고 연속 범위를 다시 선택하세요.'); return;
    }
    const table = readExcelTable(documentMarkdown(), id);
    if (!table || field) return;
    const byRow = axis === "row";
    const { r0, r1, c0, c1 } = selection;
    const first = byRow ? r0 : c0;
    const last = byRow ? r1 : c1;
    const index = side === "after" ? last + 1 : first;
    const count = last - first + 1;
    const ids = side ? Array.from({ length: count }, () => crypto.randomUUID()) : undefined;
    const result = resizeExcelAxis(table, { axis, index, count, ids });
    const before = block.dataset.src;
    const after = result.table && replaceExcelTable(before, id, result.table);
    if (!after) {
      const message = {
        last: "표에는 행과 열이 하나 이상 있어야 해요.",
        merge: "병합 셀에 걸친 행이나 열을 모두 선택해 주세요.",
        limit: "표의 크기 한도를 넘었어요.",
      }[result.error] ?? "행이나 열 변경을 저장할 수 없어요.";
      toast(message, { error: true });
      return;
    }
    const bounds = cellBounds(active);
    const coords = byRow ? [Math.min(index, result.table.rows.length - 1), bounds.c0]
      : [bounds.r0, Math.min(index, result.table.columns.length - 1)];
    remember({ before, after, position: location(active), start: location(anchor), layout: true, coords });
  }

  function sortRows(column, direction) {
    const table = readExcelTable(documentMarkdown(), id);
    if (!table || field) return;
    const sorted = sortExcelRows(table, table.columns[column], direction);
    if (!sorted) {
      toast("정렬하면 세로 병합 셀이 나뉘어요. 병합을 확인해 주세요.", { error: true });
      return;
    }
    if (sorted === table) return;
    const before = block.dataset.src;
    const after = replaceExcelTable(before, id, sorted);
    if (!after) {
      toast("정렬한 표를 저장할 수 없어요.", { error: true });
      return;
    }
    // Keep the same active cell, and collapse the selection because sorted rows can separate it.
    remember({ before, after, position: location(active), range: true });
  }

  function autoFitColumns() {
    const table = readExcelTable(documentMarkdown(), id);
    if (!table || field || !block.hasAttribute("data-excel-visible")) return;
    const element = grid();
    const measured = measureColumnWidths(element, selection);
    if (!measured.size) {
      toast("선택한 열에 너비를 맞출 셀 값이 없어요.");
      return;
    }
    saveColumnWidths(table, measured);
  }

  function saveColumnWidths(table, measured) {
    const element = grid();
    const columnWidths = { ...table.columnWidths };
    if (!element.hasAttribute("data-excel-fixed")) {
      // Establish a fixed layout while keeping other columns at their displayed widths.
      element.querySelectorAll("col").forEach((col, index) => {
        columnWidths[table.columns[index]] = `${Math.max(1, col.getBoundingClientRect().width)}px`;
      });
    }
    for (const [index, width] of measured) columnWidths[table.columns[index]] = `${width}px`;
    const before = block.dataset.src;
    const after = replaceExcelTable(before, id, { ...table, columnWidths });
    if (!after) {
      toast("열 너비를 저장할 수 없어요. 표의 크기 한도를 확인해 주세요.", { error: true });
      return;
    }
    if (before !== after) remember({ before, after, position: location(active), start: location(anchor), layout: true });
  }

  function resizeColumn(event) {
    const handle = event.target.closest(".note-excel-resize");
    if (!handle || !event.isPrimary || event.button !== 0 || field
      || !block.hasAttribute("data-excel-visible")) return;
    const table = readExcelTable(documentMarkdown(), id);
    if (!table) return;
    event.preventDefault();

    const element = grid();
    const columns = element.querySelectorAll("col");
    const cell = handle.parentElement;
    const column = cellBounds(cell).c1;
    const before = block.dataset.src;
    const startWidth = columns[column].getBoundingClientRect().width;
    const minWidth = Math.min(16, Math.round(startWidth) || 1);
    const blockRect = block.getBoundingClientRect();
    const startScroll = block.scrollLeft;
    const edge = cell.getBoundingClientRect().right - blockRect.left - block.clientLeft + startScroll;
    const guide = document.createElement("span");
    guide.className = "note-excel-resize-guide";
    guide.setAttribute("aria-hidden", "true");
    guide.hidden = true;
    block.append(guide);
    element.setPointerCapture(event.pointerId);
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let moved = false;

    const delta = e => e.clientX - event.clientX + block.scrollLeft - startScroll;
    const width = e => Math.max(minWidth, Math.round(startWidth + delta(e)));
    const finish = () => {
      listeners.abort();
      guide.remove();
    };
    element.addEventListener("pointermove", e => {
      if (e.pointerId !== event.pointerId) return;
      moved ||= Math.abs(delta(e)) >= 3;
      if (!moved) return;
      guide.hidden = false;
      guide.style.left = `${edge + width(e) - startWidth - 1}px`;
    }, options);
    element.addEventListener("pointerup", e => {
      if (e.pointerId !== event.pointerId) return;
      const next = width(e);
      finish();
      if (!moved || next === Math.round(startWidth) || field || before !== block.dataset.src
        || !readExcelTable(documentMarkdown(), id)) return;
      saveColumnWidths(table, [[column, next]]);
    }, options);
    for (const type of ["pointercancel", "lostpointercapture"]) {
      element.addEventListener(type, e => {
        if (e.pointerId === event.pointerId) finish();
      }, options);
    }
  }

  function saveCell(table, position, displayText, focus = true) {
    const before = block.dataset.src;
    const updated = editExcelCellInput(table, ...position, displayText, excelNumberDisplayOptions(documentMarkdown(), id));
    const after = updated && replaceExcelTable(before, id, updated);
    if (!after) {
      toast("셀 값을 저장할 수 없어요. 표의 크기 한도를 확인해 주세요.", { error: true });
      return;
    }
    if (before !== after) remember({ before, after, position: active ? location(active) : position,
      range: table.version === 2 || updated.version === 2, layout: table.version === 2 || updated.version === 2 }, focus);
  }

  function editCharacters(cell) {
    if (field || !block.hasAttribute('data-excel-visible')) return;
    documentRoot = block.closest('.note-layout') ?? block.parentElement;
    const table = readExcelTable(documentMarkdown(), id);
    const value = table && cellAt(table, location(cell));
    if (!table || value?.formula) {
      toast('수식 셀은 F2나 수식 편집에서 원문을 바꾸세요. 계산 결과에는 문자 서식을 저장하지 않아요.');
      return;
    }
    select(cell);
    try {
      richEditor = openRichTextEditor(cell, {
        getState,
        commit: (next, options) => !!commitDocument?.(next, { ...options,
          location: { tableId: id, rowId: cell.dataset.excelRow, columnId: cell.dataset.excelColumn } }),
      }, {
        editableCell: excelEditableTextCell,
        projectDraft: (draft, target) => target.value?.type === 'text' ? replaceExcelDisplay({ ...draft, value: target.value }, target.displayText, target.numberFormat) : draft,
        resolveText({ table, rowId, columnId, text }) {
          const next = editExcelCellInput(table, rowId, columnId, text, excelNumberDisplayOptions(documentMarkdown(), id));
          return next ? { table: next } : { error: '값이나 수식 원문을 확인하세요. 초안은 유지했어요.' };
        },
        reportError: message => toast(message, { error: true }),
        label: `Excel ${cell.parentElement.rowIndex + 1}행 ${Number(cell.dataset.excelX) + 1}열 문자 선택`,
        isRibbonTarget: target => !!target && !!ribbon?.root.contains(target),
        close({ focus }) {
          field = null; richEditor = null; composing = false;
          ribbon?.update();
          if (focus) focusPosition(location(cell));
        },
      });
      field = richEditor.field;
      field.addEventListener('compositionstart', () => { composing = true; ribbon?.update(); });
      field.addEventListener('compositionend', () => { composing = false; ribbon?.update(); });
      ribbon?.update();
    } catch (error) {
      toast(error.message, { error: true });
    }
  }

  function edit(cell) {
    if (field || !block.hasAttribute("data-excel-visible")) return;
    const table = readExcelTable(documentMarkdown(), id);
    if (!table) return;
    select(cell);
    const position = location(cell);
    const sourceCell = cellAt(table, position);
    if (!sourceCell?.formula && sourceCell?.value?.type !== 'number') { editCharacters(cell); return; }
    const previous = block.dataset.src;
    const contents = [...cell.childNodes];
    const input = document.createElement("textarea");
    input.className = "note-table-cell note-excel-field";
    input.rows = 1;
    input.spellcheck = false;
    input.setAttribute("aria-label", `Excel ${cell.parentElement.rowIndex + 1}행 ${Number(cell.dataset.excelX) + 1}열 표시 값`);
    input.title = "Enter 확정 · Esc 취소 · Alt+Enter 줄바꿈";
    input.value = sourceCell?.formula ? excelFormulaSource(table, sourceCell.formula)
      : sourceCell?.value?.type === 'number' ? sourceCell.value.raw : sourceCell?.displayText ?? '';
    const initial = input.value;

    function finish(commit, focus) {
      if (field !== input) return;
      field = null;
      cell.replaceChildren(...contents);
      ribbon?.update();
      if (focus) select(cell);
      if (!commit || initial === input.value) return;
      const current = readExcelTable(documentMarkdown(), id);
      if (block.dataset.src !== previous || !current) {
        toast("표가 바뀌었거나 같은 ID의 표가 있어 셀을 저장하지 못했어요.", { error: true });
        return;
      }
      // Direct editor input is the explicit formula/typed-number entry; clipboard text stays literal.
      saveCell(current, position, input.value, focus);
    }

    input.addEventListener("input", event => event.stopPropagation());
    input.addEventListener('compositionstart', () => { composing = true; ribbon?.update(); });
    input.addEventListener('compositionend', () => { composing = false; ribbon?.update(); });
    input.addEventListener("paste", event => event.stopPropagation());
    input.addEventListener("blur", () => finish(true, false));
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false, true);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (event.altKey) input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
        else finish(true, true);
      }
    });
    field = input;
    ribbon?.update();
    cell.replaceChildren(input);
    input.focus();
    input.select();
  }

  grid().setAttribute("role", "grid");
  grid().setAttribute("aria-multiselectable", "true");
  select(grid().querySelector("td"), false);
  const viewNotice = document.createElement('div'); viewNotice.className = 'excel-query-notice';
  viewNotice.contentEditable = 'false'; viewNotice.hidden = true;
  const viewMessage = document.createElement('span'), resetView = document.createElement('button');
  resetView.type = 'button'; resetView.textContent = '필터 초기화';
  resetView.addEventListener('click', event => {
    event.stopPropagation(); views.set(id, { header: true, filters: [] }); projectionSignature = null;
    applyProjection(); ribbon?.update();
  });
  viewNotice.append(viewMessage, resetView); block.append(viewNotice);
  function projected(markdown, table) {
    const view = views.get(id), signature = markdown + '\0' + JSON.stringify(view);
    if (signature !== projectionSignature) {
      const visibility = readExcelVisibility(markdown, table);
      projection = queryView({ markdown, tableId: id,
        hiddenRowIds: visibility.error ? table.rows.map(row => row.id) : visibility.hiddenRowIds,
        hiddenColumnIds: visibility.error ? table.columns : visibility.hiddenColumnIds }, view);
      projection.metadataError = visibility.error;
      projectionSignature = signature;
    }
    return projection;
  }
  function applyProjection() {
    if (!block.isConnected || field) return;
    if (!block.hasAttribute('data-excel-visible')) { viewNotice.hidden = true; return; }
    const markdown = documentMarkdown(), table = readExcelTable(markdown, id);
    if (!table) return;
    const view = projected(markdown, table), rows = new Set(view.visibleRowIds), columns = new Set(view.visibleColumnIds);
    if (appliedProjection && JSON.stringify(appliedProjection) !== JSON.stringify([view.visibleRowIds, view.visibleColumnIds])) {
      selectionInvalid = true; explicitTargets = [];
    }
    appliedProjection = [view.visibleRowIds, view.visibleColumnIds];
    for (const [r, row] of [...grid().rows].entries()) {
      row.hidden = !rows.has(table.rows[r]?.id);
      for (const cell of row.cells) cell.hidden = !columns.has(cell.dataset.excelColumn);
    }
    const cols = [...grid().querySelectorAll('colgroup > col')];
    for (const [c, col] of cols.entries()) col.hidden = !columns.has(table.columns[c]);
    if (grid().hasAttribute('data-excel-fixed')) {
      grid()._sourceWidth ??= grid().style.width;
      grid().style.width = view.hiddenColumnIds.length
        ? `calc(${cols.filter((_, c) => columns.has(table.columns[c])).map(col => col.style.width || '0px').join(' + ') || '0px'})`
        : grid()._sourceWidth;
    }
    for (const spill of grid().querySelectorAll('.note-excel-overflow')) {
      spill._sourceClip ??= spill.style.clipPath;
      spill.style.clipPath = view.hiddenColumnIds.length ? 'inset(0px)' : spill._sourceClip;
    }
    viewNotice.hidden = !view.projected;
    resetView.hidden = !!view.metadataError;
    viewMessage.textContent = view.metadataError ? '숨김 기록을 확인할 수 없어 편집 대상을 비웠어요. 원문 기록을 확인하세요.'
      : `${view.visibleRowIds.length}/${table.rows.length}행 · ${view.visibleColumnIds.length}/${table.columns.length}열 표시 · 필터 제외 ${view.filteredRowIds.length}행 · 수동 숨김 ${view.hiddenRowIds.length}행/${view.hiddenColumnIds.length}열`;
    if (active && !active.isConnected) {
      const rebound = grid().querySelector(selectorFor(location(active)));
      if (rebound && rows.has(rebound.dataset.excelRow) && columns.has(rebound.dataset.excelColumn)) {
        const start = anchor && grid().querySelector(selectorFor(location(anchor)));
        const previousTargets = explicitTargets, wasInvalid = selectionInvalid;
        select(rebound, false, start ?? rebound);
        explicitTargets = previousTargets; selectionInvalid = wasInvalid;
      }
    }
    if (!active || !active.isConnected || !rows.has(active.dataset.excelRow) || !columns.has(active.dataset.excelColumn)) {
      const previous = active ? cellBounds(active) : { r0: 0, c0: 0 };
      const candidates = [...grid().querySelectorAll('td')].filter(cell => rows.has(cell.dataset.excelRow) && columns.has(cell.dataset.excelColumn));
      candidates.sort((a, b) => Math.abs(cellBounds(a).r0 - previous.r0) + Math.abs(cellBounds(a).c0 - previous.c0)
        - Math.abs(cellBounds(b).r0 - previous.r0) - Math.abs(cellBounds(b).c0 - previous.c0));
      const hadFocus = active === document.activeElement;
      if (candidates[0]) select(candidates[0], hadFocus);
      else { active = null; anchor = null; }
      selectionInvalid = true; explicitTargets = []; paintSelection();
    }
    paintSelection();
  }
  const getState = () => {
    if (!block.isConnected) return null;
    const markdown = documentMarkdown();
    const table = readExcelTable(markdown, id);
    if (!table || !block.isConnected) return null;
    const view = projected(markdown, table);
    const validActive = active && view.visibleRowIds.includes(active.dataset.excelRow) && view.visibleColumnIds.includes(active.dataset.excelColumn);
    const cell = validActive ? cellAt(table, location(active)) : null;
    const targets = !selectionInvalid && validActive ? (explicitTargets ?? [...grid().querySelectorAll('td')]
      .filter(cell => view.visibleRowIds.includes(cell.dataset.excelRow) && view.visibleColumnIds.includes(cell.dataset.excelColumn)
        && intersects(selection, cellBounds(cell)))
      .map(cell => ({ rowId: cell.dataset.excelRow, columnId: cell.dataset.excelColumn }))) : [];
    const inputValue = cell?.formula ? excelFormulaSource(table, cell.formula)
      : cell?.value?.raw ?? cell?.displayText ?? '';
    return { markdown, table, tableId: id, rowId: validActive ? active.dataset.excelRow : null, columnId: validActive ? active.dataset.excelColumn : null,
      displayOptions: excelNumberDisplayOptions(markdown, id),
      range: selectionInvalid ? null : { ...selection }, targets, noSelection: !targets.length, ...view,
      isQueryMetadata: entry => isExcelQueryMetadata(markdown, entry),
      cell, inputValue, editing: !!field, richEditing: !!richEditor,
      characterStyles: richEditor?.copyFormat(), composing };
  };
  function completeSelection(state) {
    if (!state?.range || state.noSelection) return false;
    const ids = new Set(state.targets.map(item => item.rowId + '/' + item.columnId));
    return [...grid().querySelectorAll('td')].filter(cell => intersects(state.range, cellBounds(cell)))
      .every(cell => ids.has(location(cell).join('/')));
  }
  function changesHiddenCells(before, after, view) {
    for (const row of before.rows) for (const columnId of before.columns) {
      if (view.visibleRowIds.includes(row.id) && view.visibleColumnIds.includes(columnId)) continue;
      const next = after.rows.find(item => item.id === row.id);
      const c = after.columns.indexOf(columnId);
      if (!next || c < 0 || JSON.stringify(row.cells[before.columns.indexOf(columnId)]) !== JSON.stringify(next.cells[c])) return true;
    }
    return false;
  }
  function clearTargets(state) {
    let table = state.table;
    for (const target of state.targets) {
      const cell = grid().querySelector(selectorFor([target.rowId, target.columnId]));
      table = cell && table && clearExcelRange(table, cellBounds(cell));
    }
    return { table };
  }
  function queryContext() {
    return { getState, getView: () => views.get(id),
      setView: (tableId, view) => {
        if (tableId !== id) throw new Error('표가 바뀌었어요. 다시 여세요.');
        views.set(id, view); projectionSignature = null; applyProjection(); ribbon?.update();
      },
      focus: () => active?.focus(),
      selectTargets: hits => {
        const state = getState();
        const cells = hits.map(hit => grid().querySelector(selectorFor([hit.rowId, hit.columnId])));
        if (!state || !cells.length || cells.some(cell => !cell || cell.hidden || cell.parentElement.hidden)) throw new Error('보이는 대상을 다시 확인하세요.');
        select(cells[0], false); explicitTargets = hits.map(({ rowId, columnId }) => ({ rowId, columnId })); paintSelection(); ribbon?.update();
      },
      clearReveal: () => clearQueryReveal(),
      revealTarget: (hit, { keepSelection = false } = {}) => {
        clearQueryReveal();
        if (hit.rowId && hit.columnId) {
          const target = grid().querySelector(selectorFor([hit.rowId, hit.columnId]));
          if (!target || target.hidden || target.parentElement.hidden) throw new Error('표시 대상을 다시 확인하세요.');
          if (keepSelection) {
            target.classList.add('excel-query-hit');
            clearQueryReveal = () => target.classList.remove('excel-query-hit');
          } else {
            select(target, false); selectionInvalid = true; explicitTargets = []; paintSelection();
            ribbon?.update();
          }
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } else clearQueryReveal = revealExcelQueryBody(block.closest('.note-layout') ?? block.parentElement, documentMarkdown(), hit);
      },
      commit: (next, options) => {
        const state = getState();
        if (!state || state.markdown !== options.expected) return false;
        const after = readExcelTable(next, id);
        if (!after) return false;
        const reordered = options.label === '다중 기준 정렬' && reorderExcelRows(state.table, after.rows.map(row => row.id));
        if (reordered ? JSON.stringify(reordered) !== JSON.stringify(after) : changesHiddenCells(state.table, after, state)) return false;
        return !!commitDocument?.(next, { ...options,
          location: state.rowId ? { tableId: id, rowId: state.rowId, columnId: state.columnId } : undefined });
      },
    };
  }
  function operationsContext() {
    return {
      getState: () => {
        const state = getState();
        return state && { ...state, targets: {
          rowIds: [...new Set(state.targets.map(p => p.rowId))], columnIds: [...new Set(state.targets.map(p => p.columnId))],
          cells: state.targets,
        } };
      },
      focus: () => active?.focus(),
      prepareOperation: prepareExcelOperation,
      commit: (markdown, options) => {
        const state = getState();
        if (!state || state.markdown !== options.expected) return false;
        return commitDocument?.(markdown, { ...options,
          location: { tableId: id, rowId: state.rowId, columnId: state.columnId, clearSelection: true } }) ?? false;
      },
    };
  }
  function commitTable(result) {
    const state = getState();
    if (state && result?.table && changesHiddenCells(state.table, result.table, state)) {
      toast('숨은 셀에 영향을 주는 작업은 적용하지 않았어요. 필터나 선택을 확인하세요.', { error: true }); return false;
    }
    if (!result?.table) {
      toast(result?.error === 'content' ? '다른 셀에 값이 있어 병합하지 않았어요. 값을 옮긴 뒤 다시 시도하세요.'
        : result?.error === 'destination' ? '선택 범위 아래 셀에 값이 있어 합계를 넣지 않았어요. 빈 셀을 확보하세요.'
        : '선택한 범위에 적용할 수 없어요. 병합 범위·입력 값·표 크기를 확인하세요.', { error: true });
      return false;
    }
    const before = block.dataset.src;
    const after = replaceExcelTable(before, id, result.table);
    if (!after) return false;
    if (after !== before) remember({ before, after, position: location(active), start: location(anchor), range: true, layout: true });
    ribbon?.update();
    return true;
  }
  function execute(command, value) {
    if (composing) return;
    applyProjection(); ribbon?.update();
    if (command === 'character-edit') { editCharacters(active); return; }
    if (richEditor) {
      if (command === 'undo' || command === 'redo') { richEditor[command](); return; }
      if (command === 'copy-character-format') {
        copiedCharacterFormat = richEditor.copyFormat();
        if (!copiedCharacterFormat) toast('먼저 서식을 복사할 문자를 선택하세요.');
        return;
      }
      if (command === 'paste-character-format') {
        if (copiedCharacterFormat) richEditor.format('pasteFormat', copiedCharacterFormat);
        else toast('먼저 문자를 선택하고 문자 서식 복사를 누르세요.');
        return;
      }
      const mark = command === 'toggle' ? { 'font-weight': 'bold', 'font-style': 'italic', 'text-decoration-line': 'underline' }[value[0]]
        : command === 'double-underline' ? 'doubleUnderline' : command;
      if (['bold', 'italic', 'underline', 'doubleUnderline', 'font-family', 'font-size', 'color', 'superscript', 'subscript', 'grow', 'shrink'].includes(mark)) {
        if (!richEditor.format(mark, value)) toast('먼저 서식을 바꿀 문자를 선택하세요.');
        ribbon?.update(); return;
      }
      if (!richEditor.finish(true, false)) return;
      if (!block.isConnected) { currentBlock()?._excelExecute?.(command, value); return; }
      if (command === 'finish-character-edit') return;
    }
    if (['copy-character-format', 'paste-character-format', 'superscript', 'subscript', 'grow', 'shrink', 'finish-character-edit'].includes(command)) {
      toast('문자 선택 편집을 연 뒤 문자를 선택해 사용하세요.'); return;
    }
    field?.blur();
    const state = getState();
    if (!state || field) return;
    const { table, range, cell } = state;
    if (command === 'query') { openExcelQueryPanel(queryContext(), value); return; }
    if (command === 'operations') { openExcelOperationsPanel(operationsContext()); return; }
    if (state.noSelection && !['undo', 'redo', 'duplicate-bundle'].includes(command)) {
      toast('편집 대상이 없어요. 보이는 셀을 다시 선택하세요.'); return;
    }
    if (!completeSelection(state) && ['fill', 'merge', 'structure', 'aggregate', 'cell-styles', 'chart', 'conditional-format', 'copy', 'cut', 'paste', 'paste-plain'].includes(command)) {
      toast('이 명령은 보이는 연속 범위에서 사용하세요. 숨은 셀이나 비연속 선택을 포함해 범위를 넓히지 않았어요.'); return;
    }
    if (['copy', 'cut', 'paste', 'paste-plain'].includes(command)) { clipboardCommand(command, state); return; }
    if (command === 'duplicate-bundle') {
      const copy = copyExcelBundle(state.markdown, id);
      if (!copy || !commitDocument?.(copy.markdown, { expected: state.markdown,
        location: { tableId: copy.table.id, rowId: copy.table.rows[0].id, columnId: copy.table.columns[0] } })) {
        toast('표와 연결을 복제할 수 없어요. 중복 ID·지원하지 않는 규칙·날짜 체계 기록·본문 변경을 확인하세요.', { error: true });
      }
      return;
    }
    if (command === 'undo' || command === 'redo') {
      if (documentHistory?.[command]()) return;
      restore(command === 'undo' ? undo : redo, command === 'undo' ? redo : undo, command === 'undo'); return;
    }
    if (command === 'structure') { editStructure(value); return; }
    if (command === 'sort') { sortRows(cellBounds(active).c0, value); return; }
    if (command === 'autofit') { autoFitColumns(); return; }
    if (command === 'value') { saveCell(table, location(active), value); return; }
    if (Object.hasOwn(commands, command)) {
      commands[command]({ getState, focus: () => active?.focus(), commitTable,
        conditionalFormulaAccess: table => conditionalFormulaAccess(table, excelNumberDisplayOptions(documentMarkdown(), table.id)),
        commit: (markdown, options) => {
          const current = getState();
          return !!current && !!commitDocument?.(markdown, { ...options,
            location: { tableId: current.tableId, rowId: current.rowId, columnId: current.columnId } });
        } }); return;
    }
    let result;
    if (command === 'aggregate') result = aggregateExcelRange(table, range, value, crypto.randomUUID());
    else if (command === 'fill') result = fillExcelRange(table, range, value);
    else if (command === 'clear') result = clearTargets(state);
    else if (command === 'merge') result = mergeExcelRange(table, range, value);
    else if (command === 'size') {
      if (value.axis === 'column') {
        saveColumnWidths(table, Array.from({ length: range.c1 - range.c0 + 1 }, (_, i) => [range.c0 + i, parseFloat(value.size)]));
        return;
      }
      result = sizeExcelRange(table, range, value.axis, value.size);
    }
    else {
      let patch;
      if (command === 'toggle') {
        const [key, on, off] = value; patch = { [key]: cell?.styles?.[key] === on ? off : on };
        if (key === 'text-decoration-line') patch['text-decoration-style'] = 'solid';
      }
      else if (command === 'double-underline') patch = { 'text-decoration-line': 'underline', 'text-decoration-style': 'double' };
      else if (command === 'border') {
        if (!value) return;
        patch = Object.fromEntries(['top', 'right', 'bottom', 'left'].map(side => [`border-${side}`, value === 'all' || value === side ? '1px solid #8f9bb5' : 'none']));
        patch.border = null;
      } else if (command === 'indent') patch = { 'padding-left': `${Math.max(0, Math.min(200, (parseFloat(cell?.styles?.['padding-left']) || 0) + value * 12))}px` };
      else patch = command === 'clear-format' ? {} : { [command]: value };
      let next = table;
      for (const target of state.targets) {
        const cell = grid().querySelector(selectorFor([target.rowId, target.columnId]));
        next = cell && formatExcelRange(next, cellBounds(cell), patch, { clear: command === 'clear-format' }).table;
        if (!next) break;
      }
      result = { table: next };
    }
    commitTable(result);
  }
  async function clipboardCommand(command, state) {
    const current = () => {
      const now = getState();
      return now && block.dataset.excelActive && now.markdown === state.markdown && now.rowId === state.rowId
        && now.columnId === state.columnId && JSON.stringify(now.range) === JSON.stringify(state.range)
        && JSON.stringify(now.targets) === JSON.stringify(state.targets);
    };
    try {
      if (command === 'copy' || command === 'cut') {
        const contents = copyExcelRange(state.table, state.range, state.displayOptions);
        if (!contents || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Ctrl+C 또는 Ctrl+X로 다시 시도하세요.');
        const data = { 'text/plain': new Blob([contents.text], { type: 'text/plain' }),
          'text/html': new Blob([formatExcelClipboardHtml(state.table, state.range, state.displayOptions)], { type: 'text/html' }) };
        const internal = 'web ' + EXCEL_RANGE_TYPE;
        if (ClipboardItem.supports?.(internal)) data[internal] = new Blob([contents.data], { type: EXCEL_RANGE_TYPE });
        await navigator.clipboard.write([new ClipboardItem(data)]);
        if (command === 'cut') {
          if (!current()) { toast('복사했지만 선택이나 본문이 바뀌어 원본은 지우지 않았어요.'); return; }
          commitTable({ table: clearExcelRange(state.table, state.range) });
        }
        return;
      }
      if (!navigator.clipboard?.read) throw new Error('Ctrl+V로 다시 시도하세요.');
      const items = await navigator.clipboard.read();
      const data = new DataTransfer();
      for (const item of items) for (const type of item.types) {
        const internal = type === 'web ' + EXCEL_RANGE_TYPE;
        if (type !== 'text/plain' && (command === 'paste-plain' || type !== 'text/html' && !internal)) continue;
        data.setData(internal ? EXCEL_RANGE_TYPE : type, await (await item.getType(type)).text());
      }
      if (!current()) { toast('선택이나 본문이 바뀌어 붙여넣지 않았어요. 다시 실행하세요.'); return; }
      if (!data.types.length) { toast('붙여넣을 표나 텍스트가 없어요.'); return; }
      active.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    } catch (error) {
      toast(`클립보드를 사용할 수 없어요 · ${error.message || '키보드 단축키로 다시 시도하세요.'}`, { error: true });
    }
  }
  ribbon = mountExcelRibbon(block, { getState, execute,
    leave: target => { if (richEditor && !field?.contains(target)) richEditor.finish(true, false); },
    extensionReason: command => Object.hasOwn(commands, command) ? '' : '해당 전용 기능은 아직 연결되지 않았어요. 지원 완료로 처리하지 않아요.' }, ribbonHost);
  block._excelExecute = execute;
  block._excelRibbonUpdate = () => { applyProjection(); ribbon.update(); };
  block._excelRestoreFocus = position => {
    applyProjection();
    const original = position.rowId && position.columnId && grid().querySelector(selectorFor([position.rowId, position.columnId]));
    const from = original ? cellBounds(original) : { r0: 0, c0: 0 };
    const candidates = [...grid().querySelectorAll('td')].filter(cell => !cell.hidden && !cell.parentElement.hidden);
    candidates.sort((a, b) => Math.abs(cellBounds(a).r0 - from.r0) + Math.abs(cellBounds(a).c0 - from.c0)
      - Math.abs(cellBounds(b).r0 - from.r0) - Math.abs(cellBounds(b).c0 - from.c0));
    if (candidates[0]) select(candidates[0]);
    if (position.clearSelection) { selectionInvalid = true; explicitTargets = []; paintSelection(); }
    ribbon.activate(); ribbon.update();
  };
  block._excelQueryCleanup = () => clearQueryReveal();
  block._tableHistory = {
    editing: () => !!field,
    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
    undo: () => restore(undo, redo, true),
    redo: () => restore(redo, undo, false),
  };
  registerContext(block, ({ target }) => {
    const cell = target.closest("td[data-excel-row]");
    if (!cell || cell.hidden || cell.parentElement.hidden || field || !block.hasAttribute("data-excel-visible")) return null;
    if (selectionInvalid || !intersects(selection, cellBounds(cell))) select(cell);
    const groups = structureCommands.map(group => group.map(command => ({
      label: command.label, icon: command.icon, keys: "Alt+Shift+" + command.hint,
      danger: !command.side, run: () => editStructure(command),
    })));
    const column = cellBounds(cell).c0;
    const sort = {
      label: `${column + 1}열 정렬 · 첫 행 고정`, icon: "sort-asc",
      disabled: grid().rows.length < 3 && "정렬할 본문 행이 부족해요",
      items: [
        { label: "오름차순", icon: "sort-asc", run: () => sortRows(column, 1) },
        { label: "내림차순", icon: "sort-desc", run: () => sortRows(column, -1) },
      ],
    };
    return [[{ label: "열 너비 자동 맞춤", run: autoFitColumns }, sort], ...groups];
  });
  block.addEventListener("focusin", event => {
    applyProjection();
    if (event.target !== active && event.target.matches("td[data-excel-row]") && !event.target.hidden && !event.target.parentElement.hidden) select(event.target, false);
    ribbon?.update();
  });
  block.addEventListener("pointerdown", resizeColumn);
  block.addEventListener('pointerdown', event => {
    const cell = event.target.closest('td[data-excel-row]');
    if (event.button !== 0 || !richEditor || !cell || field?.parentElement === cell) return;
    event.preventDefault(); event.stopPropagation();
    const position = location(cell);
    if (richEditor.finish(true, false)) focusPosition(position);
  }, true);
  block.addEventListener("mousedown", event => {
    dragging = false;
    applyProjection();
    const cell = event.target.closest("td[data-excel-row]");
    if (cell && (cell.hidden || cell.parentElement.hidden)) return;
    if (richEditor && cell && field?.parentElement !== cell) {
      event.preventDefault();
      const position = location(cell);
      if (richEditor.finish(true, false)) focusPosition(position);
      return;
    }
    if (event.button === 2 && !event.ctrlKey && cell && !field && intersects(selection, cellBounds(cell))) {
      event.preventDefault(); // Keep the selected columns when opening their context menu.
      return;
    }
    if (event.button !== 0 || !cell || field?.parentElement === cell || event.target.closest(".note-excel-resize")) return;
    event.preventDefault();
    select(cell, true, event.shiftKey ? anchor : cell);
    dragging = true;
  });
  block.addEventListener("mousemove", event => {
    if (!(event.buttons & 1)) dragging = false;
    if (!dragging) return;
    const cell = event.target.closest("td[data-excel-row]");
    if (cell && cell !== active) select(cell, true, anchor);
  });
  block.addEventListener("mouseup", () => { dragging = false; });
  block.addEventListener("focusout", event => {
    if (!block.contains(event.relatedTarget)) dragging = false;
  });
  block.addEventListener("dblclick", event => {
    const cell = event.target.closest("td[data-excel-row]");
    if (!cell || event.target.closest(".note-excel-resize")) return;
    event.stopPropagation();
    edit(cell);
  });
  function transferRange(event) {
    if (field || !block.hasAttribute("data-excel-visible") || !event.target.closest("td[data-excel-row]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!completeSelection(getState())) {
      toast('클립보드를 바꾸지 않았어요. 보이는 연속 범위를 다시 선택하세요.'); return;
    }
    if (!event.clipboardData) return;
    const cut = event.type === "cut";
    const table = readExcelTable(documentMarkdown(), id);
    if (!table) {
      toast(cut ? "선택한 범위를 잘라낼 수 없어요. 표 상태와 크기를 확인해 주세요."
        : "선택한 범위를 복사할 수 없어요. 표 상태와 크기를 확인해 주세요.", { error: true });
      return;
    }
    const before = block.dataset.src;
    const cleared = cut ? clearExcelRange(table, selection) : table;
    const after = cleared === table ? before : cleared && replaceExcelTable(before, id, cleared);
    if (!after) {
      toast("선택한 범위를 잘라낼 수 없어요. 표 상태와 크기를 확인해 주세요.", { error: true });
      return;
    }
    const copied = onRangeCopy({ clipboardData: event.clipboardData, table, range: selection, cut,
      displayOptions: excelNumberDisplayOptions(documentMarkdown(), id) });
    if (copied !== true) {
      toast(copied.error === 'source' ? '선택 범위를 복사할 수 없어요. 병합과 범위를 확인하세요.' : '클립보드에 쓸 수 없어요.', { error: true });
      return;
    }
    if (before !== after) {
      remember({ before, after, position: location(active), range: anchor !== active, start: location(anchor) });
    }
  }
  block.addEventListener("copy", transferRange);
  block.addEventListener("cut", transferRange);
  block.addEventListener("paste", event => {
    const cell = event.target.closest("td[data-excel-row]");
    if (!cell) return;
    event.stopPropagation();
    event.preventDefault();
    if (field || !block.hasAttribute("data-excel-visible")) return;
    const viewState = getState();
    if (!viewState || viewState.noSelection) { toast('보이는 셀을 다시 선택한 뒤 붙여넣으세요.'); return; }
    const payload = event.clipboardData?.getData(EXCEL_RANGE_TYPE);
    const html = !payload && event.clipboardData?.getData("text/html");
    const plan = html && planPaste({ html, keepSingleExcelCell: true });
    const excel = plan?.kind === "table" && plan.block.excel;
    const text = event.clipboardData?.getData("text/plain") ?? "";
    const table = readExcelTable(documentMarkdown(), id);
    if (!table) {
      toast("표가 바뀌었거나 같은 ID의 표가 있어 붙여넣지 못했어요.", { error: true });
      return;
    }
    const position = location(cell);
    const paste = payload
      ? options => pasteCopiedExcelRange(table, ...position, payload, options)
      : excel && (options => pasteExcelRange(table, ...position, plan.block, options));
    const result = paste ? paste() : pasteExcelTextRange(table, ...position, text);
    let notesBlock = plan?.block;
    if (excel && result.table) {
      const applied = applyObservedExcelFormulas(result.table, plan.block, { r0: cell.parentElement.rowIndex, c0: Number(cell.dataset.excelX) });
      result.table = applied.table; notesBlock = applied.notesBlock;
    }
    if (result.table && changesHiddenCells(table, result.table, viewState)) {
      toast('붙여넣기가 숨은 셀에 닿아 적용하지 않았어요. 필터나 붙일 범위를 확인하세요.', { error: true }); return;
    }
    const before = block.dataset.src;
    const after = result.table && replaceExcelTable(before, id, result.table);
    if (!after) {
      const message = {
        bounds: "붙여넣을 범위가 표를 벗어나요.",
        merge: paste ? "붙여넣을 범위가 기존 병합 셀의 일부만 덮어요."
          : "붙여넣을 텍스트 범위가 기존 병합 셀과 겹쳐요.",
        source: "붙여넣을 범위의 크기와 각 행의 열 수를 확인해 주세요.",
        "single-cell": "일반 텍스트를 붙여넣으려면 F2로 셀을 여세요.",
      }[result.error] ?? "범위 전체를 붙여넣을 수 없어요. 복사한 범위와 표 크기를 확인해 주세요.";
      toast(message, { error: result.error !== "single-cell" });
      return;
    }
    if (before === after) return;
    const values = paste ? paste({ valuesOnly: true }) : null;
    const valuesSource = values?.table && replaceExcelTable(before, id, values.table);
    const notes = excel ? excelClipboardNotes(notesBlock) : [];
    if (values?.error === "merge") notes.push("기존 병합에 값이 겹쳐 이 범위는 값만 붙일 수 없어요.");
    else if (paste && !valuesSource) notes.push("표 크기 한도로 이 범위는 값만 붙일 수 없어요.");
    const entry = { before, after, position, range: true };
    const pastedView = JSON.stringify(views.get(id));
    remember(entry);
    function isCurrent() {
      return block.isConnected && !field && undo.at(-1) === entry && block.dataset.src === entry.after
        && JSON.stringify(views.get(id)) === pastedView
        && readExcelTable(documentMarkdown(), id);
    }
    showPasteChip({
      message: excel ? `Excel ${plan.block.rows.length}행 × ${plan.block.cols}열 붙여넣기`
        : payload ? "복사한 Excel 범위를 붙여넣었어요." : "텍스트 범위를 표에 붙여넣었어요.",
      notes,
      canFormat: Boolean(valuesSource && valuesSource !== after) || undefined,
      plainLabel: "값만",
      format: true,
      onFormat: (format) => {
        if (!isCurrent()) {
          hidePasteChip();
          return false;
        }
        entry.after = format ? after : valuesSource;
        show(entry.after, entry, false);
      },
      onUndo: () => {
        if (isCurrent()) restore(undo, redo, true);
      },
    });
  });
  block.addEventListener("keydown", event => {
    const cell = event.target.closest("td[data-excel-row]");
    if (!cell || !block.hasAttribute("data-excel-visible")) return;
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    const mod = event.ctrlKey || event.metaKey;
    if (event.altKey) {
      const command = event.shiftKey && !mod && !field && structureCommands.flat()
        .find(item => item.key === event.key);
      if (command) {
        event.preventDefault();
        editStructure(command);
      }
      return;
    }
    const key = event.key.toLowerCase();
    if (mod && !event.shiftKey && ['b', 'i', 'u'].includes(key)) {
      event.preventDefault();
      const style = { b: ['font-weight', 'bold', 'normal'], i: ['font-style', 'italic', 'normal'],
        u: ['text-decoration-line', 'underline', 'none'] }[key];
      execute('toggle', style);
      return;
    }
    const fill = mod && !event.shiftKey && (key === "d" || key === "r");
    if (mod && !fill) return;
    const current = getState();
    if (!current) { event.preventDefault(); toast('표 원문이 바뀌었어요. 현재 표를 다시 여세요.'); return; }
    if (current?.noSelection && (fill || event.key === 'Delete' || event.key === 'F2' || event.key === 'Enter' || event.key.length === 1)) {
      event.preventDefault(); toast('편집 대상이 비워졌어요. 보이는 셀을 다시 선택하세요.'); return;
    }
    if (event.key === "F2" || event.key === "Enter") {
      event.preventDefault();
      edit(cell);
    } else if (fill || (event.key === "Delete" && !event.shiftKey)) {
      event.preventDefault();
      if (!fill && current?.targets?.length) { commitTable(clearTargets(current)); return; }
      if (!completeSelection(current)) { toast('숨은 셀을 포함한 비연속 범위에는 채우지 않았어요.'); return; }
      const table = readExcelTable(documentMarkdown(), id);
      const result = table && (fill ? fillExcelRange(table, selection, key === "d" ? "down" : "right")
        : { table: clearExcelRange(table, selection) });
      if (!result?.table) {
        const message = result?.error === "merge" ? "병합 모양이 같은 행이나 열에만 채울 수 있어요."
          : "표가 바뀌었거나 같은 ID의 표가 있어 선택 범위를 수정하지 못했어요.";
        toast(message, { error: true });
        return;
      }
      if (result.table === table) return;
      const before = block.dataset.src;
      const after = replaceExcelTable(before, id, result.table);
      if (!after) {
        toast("범위 변경을 저장할 수 없어요. 표의 크기 한도를 확인해 주세요.", { error: true });
        return;
      }
      if (before === after) return;
      remember({ before, after, position: location(cell), range: anchor !== cell, start: location(anchor) });
    } else if (event.key === "Escape" && anchor !== cell) {
      event.preventDefault();
      select(cell);
    } else if (!mod && event.key.length === 1 && !event.altKey) {
      event.preventDefault();
      edit(cell);
      if (richEditor) richEditor.replaceSelection(event.key);
      else if (field) { field.value = event.key; field.setSelectionRange(field.value.length, field.value.length); }
    } else if (Object.hasOwn(directions, event.key)) {
      event.preventDefault();
      const [dx, dy] = directions[event.key];
      const bounds = cellBounds(cell);
      const x = dx > 0 ? current.sourceColumns.find(c => c > bounds.c1)
        : dx < 0 ? current.sourceColumns.findLast(c => c < bounds.c0) : bounds.c0;
      const y = dy > 0 ? current.sourceRows.find(r => r > bounds.r1)
        : dy < 0 ? current.sourceRows.findLast(r => r < bounds.r0) : bounds.r0;
      const table = grid();
      if (x === undefined || y === undefined || y >= table.rows.length) return;
      const target = gridCellAt(table, y, x);
      if (target) select(target, true, event.shiftKey ? anchor : target);
    }
  });
}
