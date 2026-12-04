import { applyExcelCellStyles, cellStyles, styleExcelDocument, tableStyles } from "./excel-cell-styles.js";
import { serializeExcelTable } from "./excel-table-block.js";
import { mdToHtml } from "./mdconv.js";

const labels = { table: "표 스타일", cell: "셀 스타일", border: "사용자 테두리", pattern: "채움 무늬", clear: "서식 지우기" };
const edges = { top: "위", bottom: "아래", left: "왼쪽", right: "오른쪽", horizontal: "안쪽 가로", vertical: "안쪽 세로" };
const patterns = { none: "무늬 없음", "gray-125": "옅은 점", "gray-50": "바둑판", "thin-horz-stripe": "가로줄",
  "thin-vert-stripe": "세로줄", "thin-diag-stripe": "사선", "thin-diag-cross": "격자" };
const outer = ["top", "bottom", "left", "right"];
const inner = ["horizontal", "vertical"];
const sample = { version: 1, id: "preview", columns: ["a", "b", "c"],
  rows: [["항목", "기준", "결과"], ["시료 A", "12", "12.4"], ["시료 B", "14", "13.8"]].map((row, i) =>
    ({ id: "r" + i, cells: row.map(displayText => ({ displayText, value: null })) })) };
const full = table => ({ r0: 0, r1: table.rows.length - 1, c0: 0, c1: table.columns.length - 1 });

export function mountExcelCellStyles(owner = document) {
  const href = new URL("../css/excel-cell-styles.css", import.meta.url).href;
  if (!Array.from(owner.styleSheets).some(sheet => sheet.href === href) && !owner.querySelector("link[data-excel-cell-styles]")) {
    const link = owner.createElement("link");
    link.rel = "stylesheet"; link.href = href; link.dataset.excelCellStyles = "";
    owner.head.append(link);
  }
}

export function openExcelCellStyles(context, { targets, initial = "table", owner = document } = {}) {
  const state = context.getState();
  if (!state?.table || state.editing || state.composing || !Object.hasOwn(labels, initial)) return null;
  const original = structuredClone(targets ?? [{ tableId: state.tableId, range: state.range }]);
  const expected = state.markdown;
  const active = [state.tableId, state.rowId, state.columnId, ...["r0", "r1", "c0", "c1"].map(k => state.range[k])];
  mountExcelCellStyles(owner);
  function element(tag, parent, text) {
    const el = owner.createElement(tag);
    if (text !== undefined) el.textContent = text;
    parent?.append(el);
    return el;
  }
  function button(parent, title, handler) {
    const b = element("button", parent, title);
    b.type = "button"; b.onclick = handler; return b;
  }
  function select(parent, title, values) {
    const wrap = element("label", parent, title);
    const el = element("select", wrap);
    for (const [id, name] of Object.entries(values)) element("option", el, name).value = id;
    return el;
  }
  function check(parent, title, checked) {
    const wrap = element("label", parent);
    const input = element("input", wrap);
    input.type = "checkbox"; input.checked = checked; wrap.append(title); return input;
  }
  const dialog = element("dialog", owner.body);
  dialog.className = "excel-style-panel"; dialog.setAttribute("aria-label", "표·셀 서식");
  const title = element("header", dialog);
  element("h2", title, "표·셀 서식");
  const scope = select(title, "적용 범위", targets ? { range: "선택 영역" } : { range: "선택 영역", table: "표 전체" });
  const modes = element("nav", dialog); modes.setAttribute("aria-label", "서식 종류");
  let mode = initial, preset, read;
  const tabs = Object.entries(labels).map(([key, label]) => button(modes, label, () => { mode = key; draw(); }));
  const options = element("section", dialog);
  element("h3", dialog, "서식 예시");
  const preview = element("div", dialog); preview.className = "excel-style-preview";
  const status = element("p", dialog); status.setAttribute("role", "status");
  const foot = element("footer", dialog);
  button(foot, "취소", () => dialog.close());
  const apply = button(foot, "적용", () => {
    const current = context.getState();
    const location = current?.range && [current.tableId, current.rowId, current.columnId,
      ...["r0", "r1", "c0", "c1"].map(k => current.range[k])];
    if (!location || current.editing || current.composing || current.markdown !== expected || active.some((v, i) => v !== location[i])) {
      status.textContent = "선택이나 문서가 바뀌었습니다. 패널을 닫고 다시 선택하세요."; return;
    }
    const ranges = scope.value === "table" ? [{ tableId: state.tableId, range: full(state.table) }] : original;
    const result = styleExcelDocument(expected, ranges, read());
    if (result.error) {
      status.textContent = result.error === "partial-edge" ? "병합 셀의 한 변을 나눌 수 없습니다. 범위나 선 위치를 바꾸세요."
        : "선택 범위와 서식 설정을 확인하세요."; return;
    }
    if (result.markdown !== expected && !context.commit(result.markdown, { expected, label: "표·셀 서식" })) {
      status.textContent = "서식을 저장하지 못했습니다. 문서를 확인한 뒤 다시 시도하세요."; return;
    }
    dialog.close();
  });
  // Preview existing direct formatting when removing it, including imported fills.
  const clearSample = structuredClone(sample);
  for (const row of clearSample.rows) for (const cell of row.cells) {
    cell.styles = { ...state.cell?.styles };
    if (state.cell?.fillPattern) cell.fillPattern = { ...state.cell.fillPattern };
  }
  function update() {
    const result = applyExcelCellStyles(mode === "clear" ? clearSample : sample, [full(sample)], read());
    apply.disabled = !!result.error;
    status.textContent = result.error ? "적용할 선 위치를 선택하세요." : "";
    preview.replaceChildren();
    if (result.table) {
      const holder = element("div");
      holder.innerHTML = mdToHtml(serializeExcelTable(result.table));
      const grid = holder.querySelector("table");
      grid.hidden = false;
      grid.querySelectorAll("[tabindex]").forEach(el => el.removeAttribute("tabindex"));
      preview.append(grid);
    }
  }
  function draw() {
    tabs.forEach((tab, i) => tab.setAttribute("aria-pressed", String(Object.keys(labels)[i] === mode)));
    options.replaceChildren();
    const kind = mode;
    if (kind === "table" || kind === "cell") {
      const palette = kind === "table" ? tableStyles : cellStyles;
      preset = Object.keys(palette)[0];
      const gallery = element("div", options); gallery.className = "excel-style-gallery";
      for (const [id, [name, color, ink]] of Object.entries(palette)) {
        const b = button(gallery, name, () => {
          preset = id;
          Array.from(gallery.children).forEach(el => el.setAttribute("aria-pressed", String(el === b)));
          update();
        });
        b.style.setProperty("--sample-fill", color);
        b.style.setProperty("--sample-ink", kind === "table" ? "#ffffff" : ink);
        b.setAttribute("aria-pressed", String(id === preset));
      }
      const header = kind === "table" && check(options, "머리글", true);
      const bands = kind === "table" && check(options, "줄무늬 행", true);
      read = () => ({ kind, preset, header: header.checked, bands: bands.checked });
    } else if (kind === "clear") {
      const target = select(options, "지울 서식", { all: "전체 서식 (표시 형식 포함)", border: "테두리", fill: "채움과 무늬", text: "글꼴과 글자색" });
      read = () => ({ kind, target: target.value });
    } else {
      const wrap = element("label", options, kind === "pattern" ? "무늬 색" : "선 색");
      const color = element("input", wrap); color.type = "color"; color.value = "#64748b";
      if (kind === "pattern") {
        const pattern = select(options, "무늬", patterns); pattern.value = "gray-125";
        read = () => ({ kind, color: color.value, pattern: pattern.value });
      } else {
        const line = select(options, "선 종류", { solid: "실선", dashed: "파선", dotted: "점선", double: "이중선", none: "선 제거" });
        const width = select(options, "선 두께", { 1: "1 px", 2: "2 px", 3: "3 px" });
        const presets = element("div", options); presets.className = "excel-style-row";
        const group = element("div", options); group.className = "excel-style-row";
        const checks = Object.entries(edges).map(([id, name]) => [id, check(group, name, outer.includes(id))]);
        for (const [name, positions] of [["외곽선", outer], ["내부선", inner]]) button(presets, name, () => {
          for (const [id, box] of checks) box.checked = positions.includes(id);
          update();
        });
        read = () => ({ kind, line: line.value, width: Number(width.value), color: color.value,
          positions: checks.filter(([, box]) => box.checked).map(([id]) => id) });
      }
    }
    update();
  }
  options.addEventListener("input", update);
  dialog.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); if (e.key === "Escape" || e.key === "Enter") e.preventDefault(); }
  });
  dialog.addEventListener("close", () => { dialog.remove(); context.focus(); }, { once: true });
  draw(); dialog.showModal(); tabs[Object.keys(labels).indexOf(initial)].focus();
  return dialog;
}
