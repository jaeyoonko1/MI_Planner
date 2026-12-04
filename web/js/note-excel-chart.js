import {
  canInsertExcelChart, EXCEL_CHART_LABEL_LIMIT, insertExcelChart, inspectExcelChartBlock,
  readExcelChart, removeExcelChart, replaceExcelChart,
} from "./excel-chart-block.js";
import { resolveExcelChartData } from "./excel-chart-data.js";
import { excelNumberDisplayOptions } from './excel-number-context.js';
import { drawExcelChart, excelChartColor, excelChartGeometry } from "./excel-chart-plot.js";
import { readExcelTable } from "./excel-table-block.js";
import { segment } from "./mdblocks.js";

const kinds = { bar: "막대", line: "꺾은선", scatter: "산점도" };
const labels = {
  "missing-reference": "연결한 행 또는 열이 사라졌어요. 실행 취소로 복원하거나 데이터 범위를 다시 지정하세요.",
  "unavailable-table": "연결한 표를 찾을 수 없거나 같은 ID의 표가 여러 개 있어요.",
};
const defaultPresentation = { title: "", xTitle: "", yTitle: "" };
const dialogs = new WeakMap();
const asCode = src => ({ kind: "code", src });

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className) {
  const node = element("button", className, text);
  node.type = "button";
  return node;
}

function columnName(index) {
  return index < 26 ? String.fromCharCode(65 + index)
    : columnName(Math.floor(index / 26) - 1) + columnName(index % 26);
}

function formatRows(indexes) {
  const intervals = [];
  for (const index of [...indexes].sort((a, b) => a - b)) {
    const last = intervals.at(-1);
    if (last && last[1] + 1 === index) last[1] = index;
    else intervals.push([index, index]);
  }
  return intervals.map(([start, end]) => start === end ? String(start) : `${start}:${end}`).join(", ");
}

function parseRows(text, table) {
  const indexes = new Set();
  for (const interval of text.trim().split(/\s*,\s*/)) {
    const match = /^(\d{1,4})(?:\s*:\s*(\d{1,4}))?$/.exec(interval);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2] ?? start);
    if (start < 1 || end < start || end > table.rows.length) return null;
    for (let row = start; row <= end; row++) indexes.add(row);
  }
  return Array.from(indexes, index => table.rows[index - 1].id);
}

function lookupRows(table, ids) {
  const indexes = new Map(table.rows.map((row, index) => [row.id, index + 1]));
  return ids.map(id => indexes.get(id)).filter(Boolean);
}

function selectionSource(table, { range, rowId, columnId }) {
  const row = table.rows.findIndex(item => item.id === rowId);
  const column = table.columns.indexOf(columnId);
  const { r0, r1, c0, c1 } = range ?? { r0: row, r1: row, c0: column, c1: column };
  if (![r0, r1, c0, c1].every(Number.isInteger) || r0 < 0 || c0 < 0 || r1 < r0 || c1 < c0
    || r1 >= table.rows.length || c1 >= table.columns.length) return null;
  const columns = table.columns.slice(c0, c1 + 1);
  const yColumnIds = columns.slice(1);
  const header = r0 === 0 && r1 > r0 && yColumnIds.length > 0 && table.rows[r0].cells
    .slice(c0 + 1, c1 + 1).every(cell => cell?.displayText.trim() && cell.value?.type !== "number");
  return {
    tableId: table.id, xAxis: "category", xColumnId: columns[0],
    rowIds: table.rows.slice(r0 + Number(header), r1 + 1).map(item => item.id), yColumnIds,
    headerRowId: header ? table.rows[r0].id : null,
  };
}

function remove(context, definition) {
  const { markdown } = context.getState();
  const current = readExcelChart(markdown, definition.id);
  if (JSON.stringify(current?.definition) !== JSON.stringify(definition)) return false;
  const next = removeExcelChart(markdown, definition.id);
  return next !== null && context.commit(next, { expected: markdown, label: "차트 삭제" });
}

function paintPlot(parent, chart, table, canvasObservers, displayOptions) {
  const data = resolveExcelChartData(table, chart.source, displayOptions);
  const geometry = data.status === "ready" ? excelChartGeometry(chart.kind, data) : null;
  const { title, xTitle, yTitle } = chart.presentation ?? defaultPresentation;
  if (!geometry) {
    parent.append(element("p", "note-chart-message",
      labels[data.status] ?? "그릴 수 있는 숫자 데이터가 없어요. 원본 값과 축의 열을 확인하세요."));
    return;
  }
  const plot = element("div", "note-chart-plot");
  if (yTitle) {
    const axis = element("span", "note-chart-y", yTitle);
    axis.title = yTitle;
    plot.append(axis);
  }
  const canvas = element("canvas", "note-chart-canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${title || kinds[chart.kind]} 차트, ${data.series.length}계열, ${geometry.count}값`);
  plot.append(canvas);
  if (xTitle) plot.append(element("span", "note-chart-x", xTitle));
  parent.append(plot);
  const redraw = () => drawExcelChart(canvas, chart.kind, geometry);
  const observer = new ResizeObserver(redraw);
  observer.observe(canvas);
  canvasObservers.set(canvas, { observer, redraw });
  const legend = element("ul", "note-chart-legend");
  for (const [index, series] of data.series.entries()) {
    const key = element("span", "note-chart-swatch");
    key.style.setProperty("--series", excelChartColor(index));
    const letter = columnName(table.columns.indexOf(series.columnId));
    const item = element("li");
    const text = series.label || `${letter}열`;
    item.append(key, element("span", "", text));
    item.title = text;
    legend.append(item);
  }
  parent.append(legend);
  const missing = data.rows.length * data.series.length - geometry.count;
  if (missing > 0) parent.append(element("p", "note-chart-message", `숫자가 없거나 축이 비어 있는 값 ${missing}개를 건너뛰었어요.`));
}

/** Call once for a rendered editor and refresh after complete document or raw block changes. */
export function mountNoteExcelCharts(root, context) {
  const views = new Map();
  const canvasObservers = new Map();
  const theme = new MutationObserver(() => {
    for (const { redraw } of canvasObservers.values()) redraw();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  let previousMarkdown;
  let chartIds;
  let tables;
  function refresh() {
    const { markdown } = context.getState();
    if (typeof markdown !== "string") return;
    const changed = previousMarkdown !== markdown;
    if (changed) {
      previousMarkdown = markdown;
      chartIds = new Map();
      tables = new Map();
      for (const block of segment(markdown).blocks) {
        const chart = inspectExcelChartBlock(block);
        if (!chart) continue;
        chartIds.set(chart.id, chartIds.has(chart.id) ? null : chart.definition);
      }
    }
    for (const [block, view] of views) {
      if (!root.contains(block) || view.source !== block.dataset.src || changed) {
        view.cleanup();
        views.delete(block);
      }
    }
    // Avoid reading large Excel table payloads again when a table or plain fence is mounted.
    for (const block of root.querySelectorAll('[data-raw][data-k="code"]')) {
      if (views.has(block) || !/^(?:`{3,}|~{3,})mi-excel-chart[ \t]*(?:\r|\n)/.test(block.dataset.src ?? "")) continue;
      const local = inspectExcelChartBlock(asCode(block.dataset.src));
      const chart = chartIds.get(local?.id);
      if (!chart) continue;
      const tableId = chart.source.tableId;
      if (!tables.has(tableId)) tables.set(tableId, readExcelTable(markdown, tableId));
      const table = tables.get(tableId);
      const view = element("figure", "note-chart");
      const heading = element("figcaption", "note-chart-heading");
      const title = chart.presentation?.title || `${kinds[chart.kind]} 차트`;
      view.tabIndex = 0;
      view.setAttribute("aria-label", title);
      view.dataset.noteChartId = chart.id;
      const edit = button("편집", "note-chart-button");
      const deleteButton = button("삭제", "note-chart-button note-chart-delete");
      edit.setAttribute("aria-label", `${title} 편집`);
      deleteButton.setAttribute("aria-label", `${title} 삭제`);
      edit.addEventListener("click", () => openNoteExcelChart(context, chart.id));
      const deleteChart = () => {
        if (remove(context, chart)) context.focus();
        else view.querySelector(".note-chart-status").textContent = "차트를 삭제하지 못했어요. 최신 본문에서 다시 시도하세요.";
      };
      deleteButton.addEventListener("click", deleteChart);
      view.addEventListener("keydown", event => {
        if (event.target !== view || event.isComposing || event.keyCode === 229 || event.ctrlKey
          || event.metaKey || event.altKey || !["Enter", "Delete", "Escape"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Enter") openNoteExcelChart(context, chart.id);
        else if (event.key === "Delete") deleteChart();
        else context.focus();
      });
      heading.append(element("strong", "", title), edit, deleteButton);
      const status = element("p", "note-chart-status");
      status.setAttribute("role", "status");
      view.append(heading, status);
      paintPlot(view, chart, table, canvasObservers, excelNumberDisplayOptions(markdown, tableId));
      block.append(view);
      block.classList.add("note-chart-block");
      const rawTitle = block.title;
      block.removeAttribute("title");
      views.set(block, {
        source: block.dataset.src,
        cleanup() {
          const canvas = view.querySelector("canvas");
          canvasObservers.get(canvas)?.observer.disconnect();
          canvasObservers.delete(canvas);
          view.remove();
          block.classList.remove("note-chart-block");
          if (rawTitle) block.title = rawTitle;
        },
      });
    }
  }
  refresh();
  return {
    refresh,
    destroy() {
      theme.disconnect();
      dialogs.get(context)?.remove();
      dialogs.delete(context);
      for (const view of views.values()) view.cleanup();
      views.clear();
    },
  };
}

function addField(parent, label, control) {
  const line = element("label", "note-chart-field");
  line.append(element("span", "", label), control);
  parent.append(line);
}

function option(text, value) {
  const node = element("option", "", text);
  node.value = value;
  return node;
}

export function openNoteExcelChart(context, chartId) {
  const state = context.getState();
  if (typeof state.markdown !== "string" || document.querySelector(".note-chart-dialog[open]")) return false;
  if (!chartId && state.editing) return false;
  const original = chartId ? readExcelChart(state.markdown, chartId)?.definition : null;
  if (chartId && !original) return false;
  const tableId = original?.source.tableId ?? state.tableId;
  const table = readExcelTable(state.markdown, tableId);
  const source = original?.source ?? (table && selectionSource(table, state));
  if (!source) return false;

  const dialog = element("dialog", "note-chart-dialog");
  const heading = original ? "차트 편집" : "차트 만들기";
  dialog.setAttribute("aria-label", heading);
  const form = element("form", "note-chart-form");
  form.append(element("h2", "", heading));
  const presentation = original?.presentation ?? defaultPresentation;
  const displayFields = element("div", "note-chart-fields");
  const title = element("input");
  const xTitle = element("input");
  const yTitle = element("input");
  for (const [key, label, input] of [
    ["title", "차트 제목", title], ["xTitle", "가로축 제목", xTitle], ["yTitle", "세로축 제목", yTitle],
  ]) {
    input.maxLength = EXCEL_CHART_LABEL_LIMIT;
    input.value = presentation[key];
    addField(displayFields, label, input);
  }
  const kind = element("select");
  for (const [value, label] of Object.entries(kinds)) kind.append(option(label, value));
  kind.value = original?.kind ?? "bar";
  addField(displayFields, "차트 유형", kind);
  form.append(displayFields);
  const message = element("p", "note-chart-message");
  message.setAttribute("role", "status");
  const initialData = resolveExcelChartData(table, source, excelNumberDisplayOptions(state.markdown, tableId));
  message.textContent = labels[initialData.status] ?? "";
  let buildSource = () => ({ ...source, xAxis: kind.value === "scatter" ? "number" : "category" });
  if (table) {
    const sourceFields = element("div", "note-chart-fields");
    const rows = element("input");
    const heldRows = lookupRows(table, source.rowIds);
    const rowsText = heldRows.length === source.rowIds.length ? formatRows(heldRows) : "";
    rows.value = rowsText;
    rows.placeholder = "예: 2:10, 12";
    rows.title = "행 번호나 범위를 쉼표로 구분해 입력하세요.";
    rows.maxLength = 6000;
    const header = element("input");
    header.inputMode = "numeric";
    header.placeholder = "없음";
    if (source.headerRowId) header.value = lookupRows(table, [source.headerRowId])[0] ?? "";
    const missingHeader = source.headerRowId != null && !header.value;
    let headerEdited = false;
    header.addEventListener("input", () => { headerEdited = true; });
    const x = element("select");
    const series = element("fieldset", "note-chart-series");
    series.append(element("legend", "", "세로축 계열"));
    const columns = new Set([...source.yColumnIds, ...table.columns]);
    const active = new Set(source.yColumnIds);
    const headerLabel = column => {
      const index = table.columns.indexOf(column);
      if (index < 0) return "삭제된 열";
      const row = table.rows[Number(header.value) - 1];
      const letter = columnName(index);
      const label = row?.cells[index]?.displayText.trim();
      return label ? `${letter} · ${label.slice(0, 60)}` : `${letter}열`;
    };
    if (!table.columns.includes(source.xColumnId)) x.append(option("삭제된 열 · 다시 선택", ""));
    for (const column of table.columns) x.append(option(headerLabel(column), column));
    x.value = table.columns.includes(source.xColumnId) ? source.xColumnId : "";
    for (const column of columns) {
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.checked = active.has(column);
      const label = element("label");
      label.append(checkbox, element("span", "", headerLabel(column)));
      series.append(label);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) active.add(column);
        else active.delete(column);
      });
      header.addEventListener("input", () => { label.lastChild.textContent = headerLabel(column); });
    }
    header.addEventListener("input", () => {
      for (const choice of x.options) {
        if (choice.value) choice.textContent = headerLabel(choice.value);
      }
    });
    addField(sourceFields, `데이터 행 (1–${table.rows.length})`, rows);
    addField(sourceFields, "머리글 행", header);
    addField(sourceFields, "가로축 열", x);
    form.append(sourceFields, series);
    buildSource = () => {
      const rowIds = rowsText && rows.value === rowsText ? source.rowIds : parseRows(rows.value, table);
      const headerValue = header.value.trim();
      const rowNumber = Number(headerValue);
      const headerRowId = headerValue && /^\d{1,4}$/.test(headerValue) ? table.rows[rowNumber - 1]?.id : null;
      if (!rowIds || !x.value || !active.size || [...active].some(column => !table.columns.includes(column))
        || (missingHeader && !headerEdited) || (headerValue && !headerRowId) || rowIds.includes(headerRowId)) return null;
      return {
        tableId, rowIds, headerRowId, xColumnId: x.value, yColumnIds: [...active],
        xAxis: kind.value === "scatter" ? "number" : "category",
      };
    };
  }

  const actions = element("div", "note-chart-actions");
  const cancel = button("취소", "note-chart-button");
  const apply = button(original ? "적용" : "차트 만들기", "note-chart-button note-chart-primary");
  apply.type = "submit";
  actions.append(cancel, apply);
  form.append(message, actions);
  dialog.append(form);
  const activeElement = document.activeElement;
  let committed = false;
  dialog.addEventListener("close", () => {
    dialogs.delete(context);
    dialog.remove();
    if (!committed && activeElement?.isConnected) activeElement.focus();
    else {
      const chartView = [...document.querySelectorAll("[data-note-chart-id]")]
        .find(node => node.dataset.noteChartId === chartId);
      if (chartView) chartView.focus();
      else context.focus();
    }
  });
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const latest = context.getState();
    if (typeof latest.markdown !== "string") return;
    const nextSource = buildSource();
    if (!nextSource) {
      message.textContent = "데이터 행, 머리글 행과 축에 연결할 열을 확인하세요. 세로축 계열을 하나 이상 선택해야 해요.";
      return;
    }
    if (original) {
      const current = readExcelChart(latest.markdown, chartId);
      if (JSON.stringify(current?.definition) !== JSON.stringify(original)) {
        message.textContent = "편집 중 차트가 바뀌었어요. 창을 닫고 다시 여세요.";
        return;
      }
    } else {
      do { chartId = crypto.randomUUID(); } while (!canInsertExcelChart(latest.markdown, chartId));
    }
    if (table) {
      const latestTable = readExcelTable(latest.markdown, tableId);
      const data = resolveExcelChartData(latestTable, nextSource, excelNumberDisplayOptions(latest.markdown, tableId));
      if (data.status !== "ready") {
        message.textContent = labels[data.status];
        return;
      }
    }
    const nextPresentation = { title: title.value.trim(), xTitle: xTitle.value.trim(), yTitle: yTitle.value.trim() };
    if (original && original.kind === kind.value
      && Object.keys(nextPresentation).every(key => nextPresentation[key] === presentation[key])
      && JSON.stringify({ ...source, headerRowId: source.headerRowId ?? null })
        === JSON.stringify({ ...source, ...nextSource, headerRowId: nextSource.headerRowId ?? null })) {
      dialog.close();
      return;
    }
    const usePresentation = Object.values(nextPresentation).some(Boolean);
    const definition = {
      version: usePresentation ? 2 : 1, id: chartId, kind: kind.value, source: nextSource,
      ...(usePresentation ? { presentation: nextPresentation } : {}),
    };
    const next = original ? replaceExcelChart(latest.markdown, chartId, definition)
      : insertExcelChart(latest.markdown, definition);
    if (next === latest.markdown) {
      dialog.close();
      return;
    }
    if (next === null || !context.commit(next, {
      expected: latest.markdown, label: original ? "차트 편집" : "차트 만들기",
    })) {
      message.textContent = "차트 변경을 적용하지 못했어요. 본문 상태를 확인해 주세요.";
      return;
    }
    committed = true;
    dialog.close();
  });
  document.body.append(dialog);
  dialogs.set(context, dialog);
  dialog.showModal();
  return true;
}
