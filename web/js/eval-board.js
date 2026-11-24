// Evaluation board screen (P4-04): fixed-width native table, delegated events (D-30), toggle chips (D-12).
import { api } from "./api.js";
import {
  UNASSIGNED, buildBoard, cellAt, cellsByStage, equipmentProgress, formatValue, lotProgress,
  stageCounts, visibleRows,
} from "./eval-board-model.js";
import { createPanel } from "./eval-panel.js";
import { badgeHtml, createEntityEditor, miniTag } from "./eval-entity.js";
import {
  KIND_LABEL, applyEntity, applyStatusChanges, entityName, entitySentence, findEntity, statusMessage, statusMeta,
  statusOf, statusTargets, undoTargets,
} from "./eval-entity-model.js";
import { openSaveAsTemplate } from "./eval-templates.js";
import { openMosPaste } from "./mos-paste.js";
import { undoMoves } from "./mos-paste-model.js";
import {
  allIds, applyChanged, columnIds, locate, lotIds, mergeSelection, pruneSelection, rectIds, rowIds,
} from "./eval-select-model.js";
import { boardNow, cellWait, formatThreshold, formatWait, waitSentence, waitSummary } from "./eval-wait-model.js";
import { toast } from "./toast.js";
import { registerContext } from "./contextmenu.js";
import { boardMenu } from "./eval-menu.js";
import { chipRow, el, emptyState, errorState, skeleton, store, svg } from "./ui.js";

const STATE = { active: "진행 중", done: "완료", hold: "보류" };
const VIEWS = [["equipment", "설비별"], ["lot", "Lot별"], ["stage", "단계별"]];
const VIEW_UNIT = { equipment: "행", lot: "개 Lot", stage: "개 단계" };
const STAGE_CAP = 120;
const PREFS_KEY = "mi.board.prefs";

const esc = (text) => String(text).replace(/[&<>"']/g, (ch) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const num = (n) => n.toLocaleString("ko-KR");

// Status badge that doubles as the button opening the edit popover (V-005). Kept out of the roving grid tab order;
// keyboard users reach it with E / L on a cell or from the cell panel.
function editButton(kind, item) {
  const label = entitySentence(kind, item);
  return `<button type="button" class="eb-stbtn" tabindex="-1" data-edit="${kind}" data-id="${item.id}" aria-haspopup="dialog"` +
    ` title="${esc(label)} — 눌러서 상태·이름 수정" aria-label="${esc(label)}, 편집">${badgeHtml(kind, statusOf(item))}</button>`;
}

// Stage colors come from the template; they paint bars and tints only. Text always names the stage.
const HEX = /^#[0-9a-fA-F]{6}$/;
function stageStyle(board) {
  const style = el("style");
  style.textContent = board.stages.map((stage, i) => `.eb .st-${i}{--stage:${HEX.test(stage.color) ? stage.color : "#8f9bb5"}}`).join(" ");
  return style;
}

function segments(board, counts) {
  const parts = board.stages.map((stage, i) => ({ cls: "st-" + i, label: stage.label, n: counts.get(stage.key) }));
  parts.push({ cls: "st-n", label: "미배정", n: counts.get(UNASSIGNED) });
  return parts.filter((part) => part.n > 0).map((part) =>
    `<i class="${part.cls}" style="flex-grow:${part.n}" title="${esc(part.label)} ${num(part.n)}칸"></i>`).join("");
}

// Longest wait + per-stage warnings. The counts only appear while the warning chip is on.
function waitBlock(board, warnOn) {
  const waits = waitSummary(board, board.cells, boardNow(board));
  if (!waits.longest) return null;
  const box = el("div", "eb-waitsum");
  box.setAttribute("aria-label", "대기 시간 요약");
  const { longest } = waits;
  const row = board.rowByWafer.get(longest.cell.wafer_id);
  const where = `${board.equipment[board.columnById.get(longest.cell.equipment_id)].name} · ${row.lot.lot_no} ${row.wafer.wafer_no}`;
  const head = el("p", "eb-wline");
  head.append(svg("clock"), el("span", "", "가장 오래 기다리는 칸"), el("b", "", formatWait(longest.hours)),
    el("small", "", `${longest.stage.label} · ${where}`));
  box.append(head);
  const rows = waits.stages.filter((item) => warnOn && (item.warn || item.alert));
  if (warnOn) {
    const total = el("p", "eb-wline");
    total.append(svg(waits.alert ? "alert" : "clock"),
      el("span", "", waits.warn || waits.alert ? "대기 경고" : "대기 경고 없음"));
    if (waits.warn || waits.alert) {
      const warn = el("b", "wn1", `경고 ${num(waits.warn)}칸`);
      const alert = el("b", "wn2", `심각 ${num(waits.alert)}칸`);
      total.append(warn, alert);
    }
    box.append(total);
  }
  if (rows.length) {
    const list = el("ul", "eb-wstages");
    for (const item of rows) {
      const li = el("li");
      li.append(el("span", "", item.stage.label), el("small", "",
        `${item.alert ? `심각 ${num(item.alert)} · ` : ""}${item.warn ? `경고 ${num(item.warn)} · ` : ""}최장 ${formatWait(item.max)} · 기준 ${formatThreshold(item.stage.warn_hours)}`));
      list.append(li);
    }
    box.append(list);
  }
  return box;
}

function summary(board, onRefresh, warnOn = true, onMos = null) {
  const { evaluation } = board;
  const total = stageCounts(board);
  const box = el("section", "eb-summary");
  box.setAttribute("aria-label", "평가 진행 요약");
  const head = el("div", "eb-sum-head");
  const big = el("div", "eb-big");
  big.setAttribute("aria-label", `진행률 ${total.percent}퍼센트`);
  big.innerHTML = `<b>${total.percent}</b><span>%</span>`;
  const text = el("div", "eb-sum-text");
  const last = board.stages[board.stages.length - 1].label;
  const stateBtn = el("button", "eb-state " + evaluation.status);
  stateBtn.type = "button";
  stateBtn.dataset.edit = "evaluation";
  stateBtn.dataset.id = String(evaluation.id);
  stateBtn.setAttribute("aria-haspopup", "dialog");
  const stateMeta = statusMeta("evaluation", evaluation.status);
  stateBtn.setAttribute("aria-label", `평가 상태 ${stateMeta.label}, 편집`);
  stateBtn.title = "평가 상태 수정";
  stateBtn.append(svg(stateMeta.icon), document.createTextNode(STATE[evaluation.status] || evaluation.status));
  text.append(
    stateBtn,
    el("p", "eb-line", `${num(total.done)} / ${num(total.active)}칸 ${last}`),
    el("p", "eb-sub", `설비 ${evaluation.equipment_count} · Lot ${evaluation.lot_count} · 웨이퍼 ${evaluation.wafer_count} · 제외 ${num(evaluation.excluded_count)}칸`),
  );
  const refresh = el("button", "btn sm quiet eb-refresh", "새로고침");
  refresh.type = "button";
  refresh.prepend(svg("refresh"));
  refresh.addEventListener("click", onRefresh);
  const exportLink = el("a", "btn sm quiet eb-export", "엑셀 내보내기");
  exportLink.href = `/api/evaluations/${evaluation.id}/export.xlsx`;
  exportLink.setAttribute("download", "");
  exportLink.title = "칸 목록·설비별 단계·요약을 .xlsx 파일로 저장해요";
  exportLink.prepend(svg("download"));
  const saveMaster = el("button", "btn sm quiet eb-master", "새 마스터로 저장");
  saveMaster.type = "button";
  saveMaster.title = "이 평가의 단계·값 항목을 템플릿으로 복사해요";
  saveMaster.prepend(svg("copy"));
  saveMaster.addEventListener("click", () => openSaveAsTemplate(evaluation));
  const mos = el("button", "btn sm eb-mos", "상태 시스템에서 붙여넣기");
  mos.type = "button";
  mos.title = "상태 시스템 화면에서 복사한 표로 단계를 한꺼번에 갱신해요 (미리보기 후 확인)";
  mos.prepend(svg("paste"));
  mos.addEventListener("click", () => onMos?.());
  head.append(big, text, el("span", "grow"), mos, exportLink, saveMaster, refresh);
  const bar = el("div", "eb-bar");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", "단계별 분포: " + [...board.stages, { key: UNASSIGNED, label: "미배정" }]
    .map((stage) => `${stage.label} ${total.counts.get(stage.key)}칸`).join(", "));
  bar.innerHTML = segments(board, total.counts);
  const legend = el("ul", "eb-legend");
  legend.innerHTML = board.stages.map((stage, i) =>
    `<li class="st-${i}"><i></i>${esc(stage.label)}<b>${num(total.counts.get(stage.key))}</b></li>`).join("") +
    `<li class="st-n"><i></i>미배정<b>${num(total.counts.get(UNASSIGNED))}</b></li>`;
  box.append(head, bar, legend);
  const waits = waitBlock(board, warnOn);
  if (waits) box.append(waits);
  return box;
}

function toolbar(board, prefs, onChange, limits) {
  const bar = el("div", "eb-tools");
  const group = (label, node) => {
    const wrap = el("div", "fgroup");
    wrap.append(el("span", "k", label), node);
    return wrap;
  };
  const views = chipRow(VIEWS, prefs.view, (value) => onChange({ view: value }));
  views.setAttribute("aria-label", "보기 방식");
  bar.append(group("보기", views));
  if (prefs.view === "equipment") {
    const shows = chipRow([["stage", "단계"], ...board.fields.map((f) => [f.key, f.label])],
      prefs.show, (value) => onChange({ show: value }));
    shows.setAttribute("aria-label", "칸에 표시할 내용");
    bar.append(group("칸 표시", shows));
  }
  const remain = el("button", "chip", "남은 것만");
  remain.type = "button";
  remain.setAttribute("aria-pressed", String(prefs.remaining));
  remain.title = "마지막 단계에 도달한 칸과 제외한 칸을 숨겨요";
  remain.addEventListener("click", () => onChange({ remaining: !prefs.remaining }));
  const wrap = el("div", "fgroup");
  wrap.append(remain);
  bar.append(wrap);
  const warn = el("button", "chip", "대기 경고");
  warn.type = "button";
  warn.prepend(svg("clock"));
  warn.setAttribute("aria-pressed", String(prefs.warn));
  warn.title = "단계에 오래 머문 칸을 아이콘·시간·색으로 표시해요";
  warn.addEventListener("click", () => onChange({ warn: !prefs.warn }));
  const limitsBtn = el("button", "chip", "경고 기준");
  limitsBtn.type = "button";
  limitsBtn.setAttribute("aria-expanded", String(limits.open()));
  limitsBtn.setAttribute("aria-controls", "eb-limits");
  limitsBtn.title = "단계마다 몇 시간이 지나면 경고할지 정해요";
  limitsBtn.addEventListener("click", () => limits.toggle());
  const w2 = el("div", "fgroup");
  w2.append(warn, limitsBtn);
  bar.append(w2);
  return bar;
}

const WAIT_ICON = ["", "clock", "alert"];
const iconHtml = (id) => `<svg class="i" aria-hidden="true"><use href="#${id}"></use></svg>`;

function cellLabel(board, row, column, cell, field, value, waitText = "") {
  const head = `${row.lot.lot_no} 웨이퍼 ${row.wafer.wafer_no} · ${board.equipment[column].name}`;
  if (cell.excluded) return head + " · 제외";
  const stage = board.stageIndex.has(cell.stage_key) ? board.stages[board.stageIndex.get(cell.stage_key)].label : "미배정";
  return head + " · " + stage + (field ? ` · ${field.label} ${value || "없음"}` : "") + (waitText ? " · " + waitText : "");
}

function matrixView(board, prefs) {
  const rows = visibleRows(board, prefs.remaining);
  const field = prefs.show === "stage" ? null : board.fields.find((f) => f.key === prefs.show) || null;
  const progress = equipmentProgress(board);
  const nowMs = boardNow(board);
  const head = board.equipment.map((item, c) => {
    const p = progress[c];
    return `<th scope="col" class="eb-col"><button type="button" class="eb-hbtn" tabindex="-1" data-sel="col" data-c="${c}"` +
      ` title="${esc(item.name)}의 모든 칸 선택 (Ctrl·Shift: 추가)" aria-label="${esc(item.name)} 열 전체 선택"><span class="eb-eq">${esc(item.name)}</span></button>` +
      (item.vendor ? `<small>${esc(item.vendor)}</small>` : "") + editButton("equipment", item) +
      `<span class="eb-mini" aria-hidden="true"><i style="width:${p.percent}%"></i></span>` +
      `<small class="eb-pct">${num(p.done)}/${num(p.active)} · ${p.percent}%</small></th>`;
  }).join("");
  let html = `<table class="eb-table" role="grid" aria-multiselectable="true" aria-label="평가 현황판 (설비별)"` +
    ` aria-rowcount="${rows.length + 1}" aria-colcount="${board.columns + 1}">` +
    `<thead><tr><th scope="col" class="eb-corner"><button type="button" class="eb-hbtn" tabindex="-1" data-sel="all"` +
    ` title="표시 중인 모든 칸 선택 (Ctrl+A)" aria-label="모든 칸 선택">Lot · 웨이퍼</button></th>${head}</tr></thead>`;
  let lastLot = null;
  rows.forEach((row, r) => {
    if (row.lot !== lastLot) {
      if (lastLot) html += "</tbody>";
      const p = lotProgress(board, row.lot);
      html += `<tbody data-lot="${row.lot.id}"><tr class="eb-band"><th scope="rowgroup" colspan="${board.columns + 1}">` +
        `<span><button type="button" class="eb-hbtn" tabindex="-1" data-sel="lot" data-lot="${row.lot.id}"` +
        ` title="${esc(row.lot.lot_no)}의 모든 칸 선택" aria-label="${esc(row.lot.lot_no)} 전체 선택"><b>${esc(row.lot.lot_no)}</b></button>` +
        editButton("lot", row.lot) + `<small>${num(p.done)}/${num(p.active)} 완료</small></span></th></tr>`;
      lastLot = row.lot;
    }
    html += `<tr><th scope="row" class="eb-row"><button type="button" class="eb-hbtn" tabindex="-1" data-sel="row" data-r="${r}"` +
      ` title="이 웨이퍼의 모든 설비 칸 선택" aria-label="웨이퍼 ${esc(row.wafer.wafer_no)} 행 전체 선택">${esc(row.wafer.wafer_no)}</button></th>`;
    for (let c = 0; c < board.columns; c++) {
      const cell = cellAt(board, row.index, c);
      if (!cell) { html += `<td class="eb-cell ex" aria-hidden="true"></td>`; continue; }
      const stageI = board.stageIndex.get(cell.stage_key);
      const cls = cell.excluded ? "ex" : stageI === undefined ? "st-n" : "st-" + stageI;
      const stageLabel = stageI === undefined ? "미배정" : board.stages[stageI].label;
      const value = field && !cell.excluded ? formatValue(field, cell.values[field.key]) : "";
      const text = cell.excluded ? "제외" : field ? value || "—" : stageLabel;
      const info = prefs.warn ? cellWait(board, cell, nowMs) : null;
      const level = info ? info.level : 0;
      const label = cellLabel(board, row, c, cell, field && !cell.excluded ? field : null, value, level ? waitSentence(info, true) : "");
      html += `<td role="gridcell" tabindex="-1" aria-selected="false" class="eb-cell ${cls}${field && !value && !cell.excluded ? " blank" : ""}${level ? " w" + level : ""}"` +
        ` data-r="${r}" data-c="${c}" data-id="${cell.id}" aria-label="${esc(label)}" title="${esc(label)}">` +
        `<span class="eb-t">${esc(text)}</span>` +
        (level ? `<span class="eb-w" aria-hidden="true">${iconHtml(WAIT_ICON[level])}${esc(info.text)}</span>` : "") + `</td>`;
    }
    html += "</tr>";
  });
  html += lastLot ? "</tbody></table>" : "</table>";
  return { html, rows };
}

function lotWarnings(board, lot, equipmentId, nowMs) {
  const ids = new Set(lot.wafers.map((wafer) => wafer.id));
  const out = { warn: 0, alert: 0 };
  for (const cell of board.cells) {
    if (cell.equipment_id !== equipmentId || !ids.has(cell.wafer_id)) continue;
    const info = cellWait(board, cell, nowMs);
    if (info?.level === 1) out.warn++;
    else if (info?.level === 2) out.alert++;
  }
  return out;
}

function lotView(board, prefs) {
  const nowMs = boardNow(board);
  const head = board.equipment.map((item) => `<th scope="col" class="eb-col"><span class="eb-eq">${esc(item.name)}</span>` +
    (item.vendor ? `<small>${esc(item.vendor)}</small>` : "") + editButton("equipment", item) + "</th>").join("");
  let html = `<table class="eb-table eb-lots" aria-label="평가 현황판 (Lot별)"><thead><tr>` +
    `<th scope="col" class="eb-corner">Lot</th>${head}</tr></thead><tbody>`;
  let shown = 0;
  for (const lot of board.lots) {
    const total = lotProgress(board, lot);
    if (!total.active || (prefs.remaining && total.done === total.active)) continue;
    shown++;
    html += `<tr><th scope="row" class="eb-row lot"><button type="button" class="eb-lotbtn" data-lot="${lot.id}"` +
      ` title="${esc(lot.lot_no)}의 웨이퍼별 상태 보기"><b>${esc(lot.lot_no)}</b>` +
      `<small>${num(total.done)}/${num(total.active)} · ${total.percent}%</small></button>` +
      editButton("lot", lot) + `</th>`;
    for (const item of board.equipment) {
      const p = lotProgress(board, lot, item.id);
      if (!p.active) { html += `<td class="eb-cell ex"><span class="eb-t">제외</span></td>`; continue; }
      const warned = prefs.warn ? lotWarnings(board, lot, item.id, nowMs) : { warn: 0, alert: 0 };
      const wText = warned.alert || warned.warn
        ? `대기 ${warned.alert ? `심각 ${warned.alert}칸` : ""}${warned.alert && warned.warn ? ", " : ""}${warned.warn ? `경고 ${warned.warn}칸` : ""}` : "";
      const label = `${lot.lot_no} · ${item.name}: ${p.done}/${p.active}칸 완료` + (wText ? " · " + wText : "");
      const worst = warned.alert ? 2 : warned.warn ? 1 : 0;
      html += `<td class="eb-cell lotcell${worst ? " w" + worst : ""}" title="${esc(label)}">` +
        `<span class="eb-seg" aria-hidden="true">${segments(board, p.counts)}</span>` +
        `<span class="eb-t"><span class="sr-only">${esc(label)}</span><span aria-hidden="true">${num(p.done)}/${num(p.active)}</span></span>` +
        (worst ? `<span class="eb-w" aria-hidden="true">${iconHtml(WAIT_ICON[worst])}${num(warned.alert + warned.warn)}</span>` : "") + `</td>`;
    }
    html += "</tr>";
  }
  return { html: html + "</tbody></table>", shown };
}

// Equipment / Lot status shows in the stage list only when it is not the default "진행".
function tagsHtml(equipment, lot) {
  const tags = [["설비", "equipment", equipment], ["Lot", "lot", lot]].filter(([, , item]) => statusOf(item) !== "active")
    .map(([label, kind, item]) => miniTag(label, kind, statusOf(item)).outerHTML);
  return tags.length ? `<span class="eb-tags">${tags.join("")}</span>` : "";
}

function stageView(board, prefs, state) {
  const nowMs = boardNow(board);
  const groups = cellsByStage(board, prefs.remaining);
  const keys = [...board.stages.map((s, i) => [s.key, s.label, "st-" + i]), [UNASSIGNED, "미배정", "st-n"]]
    .filter(([key]) => key !== UNASSIGNED || groups.get(key).length);
  const host = el("div", "eb-stages");
  for (const [key, label, cls] of keys) {
    const items = [...groups.get(key)].sort((a, b) =>
      (cellWait(board, b.cell, nowMs)?.hours ?? -1) - (cellWait(board, a.cell, nowMs)?.hours ?? -1)); // longest wait first
    const shown = state.open.has(key) ? items : items.slice(0, STAGE_CAP);
    const column = el("section", "eb-stage " + cls);
    column.setAttribute("aria-label", `${label} ${items.length}칸`);
    const list = shown.map(({ cell, row, column: c }, i) => {
      const info = cellWait(board, cell, nowMs);
      const level = prefs.warn && info ? info.level : 0;
      return `<li role="option" aria-selected="false" tabindex="${i ? -1 : 0}" data-id="${cell.id}"${level ? ` class="w${level}"` : ""}` +
        (info ? ` aria-label="${esc(`${board.equipment[c].name} ${row.lot.lot_no} ${row.wafer.wafer_no} · ${waitSentence(info, prefs.warn)}`)}"` : "") +
        `><b>${esc(board.equipment[c].name)}</b><span>${esc(row.lot.lot_no)} · ${esc(row.wafer.wafer_no)}</span>` +
        tagsHtml(board.equipment[c], row.lot) +
        (info ? `<em class="eb-w${level ? "" : " plain"}" aria-hidden="true">${level ? iconHtml(WAIT_ICON[level]) : ""}${esc(info.text)}</em>` : "") + `</li>`;
    }).join("");
    column.innerHTML = `<header><i></i><h3>${esc(label)}</h3><b>${num(items.length)}</b></header>` +
      `<ul role="listbox" aria-multiselectable="true" aria-label="${esc(label)} 칸 목록">${list || '<li class="none" role="presentation">해당하는 칸이 없어요</li>'}</ul>`;
    if (items.length > shown.length) {
      const more = el("button", "btn sm quiet", `${num(items.length - shown.length)}개 더 보기`);
      more.type = "button";
      more.addEventListener("click", () => { state.open.add(key); state.repaint(); });
      column.append(more);
    }
    host.append(column);
  }
  return { host, empty: keys.every(([key]) => !groups.get(key).length) };
}

const activate = (node, mode, panel = false) => node.dispatchEvent(new CustomEvent("board-cell", {
  bubbles: true,
  detail: { id: Number(node.dataset.id), r: node.dataset.r === undefined ? undefined : Number(node.dataset.r),
    c: node.dataset.c === undefined ? undefined : Number(node.dataset.c), mode, panel },
}));
const additive = (event) => event.ctrlKey || event.metaKey || event.shiftKey;

// Roving tabindex grid; one set of delegated listeners for the whole table (D-30).
// Selection rules: click = this cell, Ctrl/Cmd+click = toggle, Shift+click/arrows = rectangle from the anchor,
// drag = rectangle, Space = toggle, Enter = select + open panel, Ctrl+A = all, Esc = clear, headers = lines.
// `h` is the board's selection controller (see renderBoard).
function bindGrid(scroll, rows, h) {
  const cells = new Map();
  let rowCount = 0, columns = 0;
  for (const td of scroll.querySelectorAll("td[data-r]")) {
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    cells.set(r + ":" + c, td);
    rowCount = Math.max(rowCount, r + 1);
    columns = Math.max(columns, c + 1);
  }
  const pos = (td) => ({ r: Number(td.dataset.r), c: Number(td.dataset.c) });
  let current = (h.focusId() && scroll.querySelector(`td[data-id="${h.focusId()}"]`)) || cells.get("0:0") || null;
  if (current) current.tabIndex = 0;
  const select = (td) => {
    if (current && current !== td) current.tabIndex = -1;
    td.tabIndex = 0;
    current = td;
    h.setFocusId(Number(td.dataset.id));
  };
  const focus = (td) => { if (td) { select(td); td.focus(); td.scrollIntoView({ block: "nearest", inline: "nearest" }); } };
  scroll.addEventListener("focusin", (event) => {
    const td = event.target.closest?.("td[data-r]");
    if (td) select(td);
  });

  scroll.addEventListener("keydown", (event) => {
    const td = event.target.closest?.("td[data-r]");
    if (!td || event.altKey || event.isComposing || event.keyCode === 229) return;
    const { r, c } = pos(td);
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && event.key.toLowerCase() === "a") { event.preventDefault(); h.line("all", 0, "replace"); return; }
    if (event.key === "Escape") { if (h.hasSelection()) { event.preventDefault(); h.clear(); } return; }
    if (!mod && !event.shiftKey && (event.key === "e" || event.key === "E" || event.key === "l" || event.key === "L")) {
      event.preventDefault();
      h.edit(event.key.toLowerCase() === "e" ? "equipment" : "lot", td);
      return;
    }
    if (event.key === "Enter") { event.preventDefault(); activate(td, "replace", true); return; }
    if (event.key === " ") { event.preventDefault(); activate(td, "toggle"); return; }
    let move;
    if (mod && event.shiftKey && event.key.startsWith("Arrow")) {
      move = { ArrowLeft: [r, 0], ArrowRight: [r, columns - 1], ArrowUp: [0, c], ArrowDown: [rowCount - 1, c] }[event.key];
    } else {
      move = {
        ArrowLeft: [r, c - 1], ArrowRight: [r, c + 1], ArrowUp: [r - 1, c], ArrowDown: [r + 1, c],
        PageUp: [Math.max(0, r - 10), c], PageDown: [Math.min(rowCount - 1, r + 10), c],
        Home: mod ? [0, 0] : [r, 0], End: mod ? [rowCount - 1, columns - 1] : [r, columns - 1],
      }[event.key];
    }
    if (!move) return;
    event.preventDefault();
    const target = cells.get(move[0] + ":" + move[1]);
    if (!target) return;
    focus(target);
    if (event.shiftKey) h.rect(h.anchor() || { r, c }, pos(target), { anchorAt: { r, c } });
    else if (!mod && h.isOpen()) activate(target, "replace");
  });

  // Mouse: drag a rectangle (preview while moving, commit on release), then swallow the click it ends with.
  let drag = null;
  let swallow = false;
  scroll.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || additive(event)) return;
    const td = event.target.closest?.("td[data-id]");
    if (!td || td.dataset.r === undefined) return;
    drag = { start: pos(td), last: pos(td), moved: false };
    window.addEventListener("pointerup", () => {
      if (drag?.moved) {
        swallow = true;
        setTimeout(() => { swallow = false; }, 0);
        h.rect(drag.start, drag.last, { anchorAt: drag.start, drag: true });
      }
      drag = null;
    }, { once: true });
  });
  scroll.addEventListener("pointerover", (event) => {
    if (!drag) return;
    const td = event.target.closest?.("td[data-r]");
    if (!td) return;
    const p = pos(td);
    if (!drag.moved && p.r === drag.start.r && p.c === drag.start.c) return;
    drag.moved = true;
    drag.last = p;
    h.rect(drag.start, p, { preview: true });
  });

  scroll.addEventListener("click", (event) => {
    const head = event.target.closest?.("[data-sel]");
    if (head) {
      const mode = additive(event) ? "toggle" : "replace";
      const kind = head.dataset.sel;
      h.line(kind, kind === "col" ? Number(head.dataset.c) : kind === "row" ? Number(head.dataset.r) : Number(head.dataset.lot), mode);
      return;
    }
    const td = event.target.closest?.("td[data-id]");
    if (!td || swallow) return;
    select(td);
    if (event.shiftKey && td.dataset.r !== undefined && h.anchor()) h.rect(h.anchor(), pos(td), {});
    else activate(td, event.ctrlKey || event.metaKey || event.shiftKey ? "toggle" : "replace");
  });
}

// Stage view: one roving tab stop per list; same click/Space/Enter/Esc rules as the grid.
function bindList(host, h) {
  host.addEventListener("keydown", (event) => {
    if (event.altKey || event.isComposing || event.keyCode === 229) return;
    const li = event.target.closest?.("li[data-id]");
    if (!li) return;
    if (event.key === "Escape") { if (h.hasSelection()) { event.preventDefault(); h.clear(); } return; }
    const items = [...li.parentElement.querySelectorAll("li[data-id]")];
    const i = items.indexOf(li);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      const next = items[Math.max(0, Math.min(items.length - 1, to))];
      items.forEach((node) => { node.tabIndex = -1; });
      next.tabIndex = 0;
      next.focus();
      if (h.isOpen() && !event.ctrlKey) activate(next, "replace");
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(li, event.key === " " ? "toggle" : "replace", event.key === "Enter");
    }
  });
  host.addEventListener("click", (event) => {
    const li = event.target.closest?.("li[data-id]");
    if (li) activate(li, additive(event) ? "toggle" : "replace");
  });
}

function loadPrefs(board) {
  const saved = store.get(PREFS_KEY, {}) || {};
  const view = VIEWS.some(([key]) => key === saved.view) ? saved.view : "equipment";
  const show = saved.show === "stage" || board.fields.some((f) => f.key === saved.show) ? saved.show : "stage";
  return { view, show, remaining: saved.remaining === true, warn: saved.warn !== false };
}

export async function renderBoard(host, page, onError) {
  host.replaceChildren(skeleton(5));
  let board;
  const evaluationId = page.meta.eval_id;
  try {
    board = buildBoard(await api.evaluationBoard(evaluationId));
  } catch (error) {
    host.replaceChildren(errorState(error.message, onError));
    return;
  }
  const prefs = loadPrefs(board);
  const root = el("div", "eb");
  const status = el("p", "sr-only");
  status.setAttribute("role", "status");
  const stageState = { open: new Set(), repaint: () => paint() };
  const sel = { ids: [], anchor: null, lastId: null, focusId: null, token: 0 };
  let busy = false;
  let summaryEl = summary(board, () => reload(), prefs.warn, () => startMos());
  const body = el("div", "eb-body");
  const rowsNow = () => visibleRows(board, prefs.remaining);
  const announce = (text) => { status.textContent = text; };

  // ---- selection -------------------------------------------------------------------------------

  const editor = createEntityEditor({
    host: root,
    board: () => board,
    release: () => focusGrid(),
    commit: (kind, id, patch) => commitEntity(kind, id, patch),
    setStatus: (kind, id, status) => setStatuses(kind, [id], status, { quiet: false }),
  });

  const panel = createPanel({
    board: () => board,
    warnOn: () => prefs.warn,
    editEntity: (anchor, kind, id) => editor.open(anchor, kind, id),
    setStatuses: (kind, ids, status) => setStatuses(kind, ids, status),
    setExcluded: (ids, excluded) => setExcluded(ids, excluded),
    moveCells: (moves, opts) => moveCells(moves, opts),
    saveCell: async (id, patch) => {
      const res = await api.patchEvalCell(id, patch);
      const cell = board.byId.get(id);
      if (cell) { cell.values = res.values; cell.note = res.note; }
      if (patch.values && prefs.view === "equipment" && prefs.show in patch.values) repaint();
      return res;
    },
    loadHistory: (id) => api.evalCellHistory(id),
    selectScope: (kind) => selectScope(kind),
    clear: () => clearSelection(true),
    release: () => focusGrid(),
  });

  function syncSelection() {
    const set = new Set(sel.ids);
    for (const node of root.querySelectorAll("[data-id]")) {
      const on = set.has(Number(node.dataset.id));
      if (node.classList.contains("sel") !== on) {
        node.classList.toggle("sel", on);
        node.setAttribute("aria-selected", String(on));
      }
    }
  }

  async function setSelection(ids, opts = {}) {
    const token = ++sel.token;
    await panel.flush(); // finish saving the cell we are leaving
    if (token !== sel.token) return;
    sel.ids = ids;
    if (opts.anchor !== undefined) sel.anchor = opts.anchor;
    if (opts.lastId !== undefined) sel.lastId = opts.lastId;
    syncSelection();
    panel.show(ids, { skipped: opts.skipped || 0 });
    root.classList.toggle("has-panel", ids.length > 0);
    if (!opts.quiet) {
      const only = ids.length === 1 && board.byId.get(ids[0])?.excluded;
      announce(!ids.length ? "선택을 해제했어요." : only ? "제외한 칸이에요." : `${num(ids.length)}칸 선택됨`
        + (opts.skipped ? ` · 제외한 ${num(opts.skipped)}칸은 건너뜀` : ""));
    }
    if (opts.focusPanel) panel.focusStage();
  }

  function focusGrid() {
    const target = root.querySelector(`[data-id="${sel.focusId}"]`) || root.querySelector("td[data-r]");
    target?.focus({ preventScroll: true });
  }

  function clearSelection(focus) {
    sel.anchor = null;
    setSelection([]).then(() => { if (focus) focusGrid(); });
  }

  const activeIds = () => sel.ids.filter((id) => board.byId.get(id) && !board.byId.get(id).excluded);

  function selectLine(kind, arg, mode) {
    const rows = rowsNow();
    const found = kind === "col" ? columnIds(board, rows, arg) : kind === "row" ? rowIds(board, rows[arg])
      : kind === "lot" ? lotIds(board, rows, arg) : allIds(board, rows);
    const ids = [...mergeSelection(new Set(activeIds()), found.ids, mode === "toggle" ? "toggle" : "replace")];
    setSelection(ids, { skipped: found.skipped, lastId: found.ids[0] ?? sel.lastId });
  }

  function selectScope(kind) {
    const at = locate(board, sel.lastId ?? sel.ids[sel.ids.length - 1]);
    if (!at) return;
    if (kind === "all") selectLine("all", 0, "replace");
    else if (kind === "column") selectLine("col", at.column, "replace");
    else if (kind === "lot") selectLine("lot", at.row.lot.id, "replace");
    else {
      const found = rowIds(board, at.row);
      setSelection(found.ids, { skipped: found.skipped, lastId: sel.lastId });
    }
  }

  // Controller handed to the grid and list bindings.
  const handlers = {
    edit(kind, td) {
      const cell = board.byId.get(Number(td.dataset.id));
      const id = kind === "lot" ? board.rowByWafer.get(cell?.wafer_id)?.lot.id : cell?.equipment_id;
      if (!id) return;
      const anchor = root.querySelector(`[data-edit="${kind}"][data-id="${id}"]`) || td;
      editor.open(anchor, kind, id);
    },
    focusId: () => sel.focusId,
    setFocusId: (id) => { sel.focusId = id; },
    hasSelection: () => sel.ids.length > 0,
    isOpen: () => panel.isOpen(),
    anchor: () => sel.anchor,
    clear: () => clearSelection(false),
    line: selectLine,
    rect(a, b, opts = {}) {
      const found = rectIds(board, rowsNow(), a, b);
      if (opts.preview) { sel.ids = found.ids; syncSelection(); return; }
      if (opts.anchorAt && (!sel.anchor || opts.drag)) sel.anchor = opts.anchorAt;
      setSelection(found.ids, { skipped: found.skipped, lastId: found.ids[found.ids.length - 1] ?? sel.lastId });
    },
  };

  root.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-edit]");
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    editor.open(btn, btn.dataset.edit, Number(btn.dataset.id));
  }, true);
  root.addEventListener("dblclick", (event) => {
    const head = event.target.closest?.('[data-sel="col"], [data-sel="lot"]');
    if (!head) return;
    const kind = head.dataset.sel === "lot" ? "lot" : "equipment";
    const id = kind === "lot" ? Number(head.dataset.lot) : board.equipment[Number(head.dataset.c)]?.id;
    if (id) editor.open(head, kind, id, { focus: "name" });
  });

  root.addEventListener("board-cell", (event) => {
    const { id, r, c, mode, panel: focusPanel } = event.detail;
    const cell = board.byId.get(id);
    if (!cell) return;
    if (cell.excluded) {
      if (mode === "replace") setSelection([id], { anchor: null, lastId: id });
      else announce("제외한 칸은 선택에 넣을 수 없어요.");
      return;
    }
    const ids = [...mergeSelection(new Set(activeIds()), [id], mode === "replace" ? "replace" : "toggle")];
    setSelection(ids, { anchor: r === undefined ? undefined : { r, c }, lastId: id, focusPanel });
  });

  // ---- stage moves + undo --------------------------------------------------------------------------

  async function runMoves(moves) {
    const same = moves.every((move) => move.stage_key === moves[0].stage_key);
    const result = await api.moveEvalCells(evaluationId, same
      ? { cell_ids: moves.map((move) => move.cell_id), stage_key: moves[0].stage_key } : { moves });
    applyChanged(board, result.changed, result.at);
    return result;
  }

  function failure(error) {
    const stale = error.status === 404 || error.status === 409;
    panel.status(error.message, true);
    announce(error.message);
    toast(error.message, { error: true, ...(stale ? { action: { label: "새로고침", run: reload } } : {}) });
  }

  async function moveCells(moves, { label }) {
    if (busy || !moves.length) return;
    busy = true;
    panel.setBusy(true);
    try {
      const result = await runMoves(moves);
      const changed = result.changed.length;
      refreshAfterChange();
      if (!changed) {
        const text = moves.length === 1 ? "이미 이 단계예요." : "모든 칸이 이미 이 단계예요.";
        panel.status(text);
        announce(text);
        toast(text);
        return;
      }
      const skipped = result.unchanged.length ? ` · ${num(result.unchanged.length)}칸은 이미 같은 단계` : "";
      const message = `${num(changed)}칸을 ${label} 단계로 옮겼어요${skipped}`;
      panel.status(message);
      announce(message);
      const back = result.changed.map((item) => ({ cell_id: item.id, stage_key: item.from }));
      toast(message, { ms: 10000, action: { label: "되돌리기", run: () => undo(back, changed) } });
    } catch (error) {
      failure(error);
    } finally {
      busy = false;
      panel.setBusy(false);
      panel.refresh();
    }
  }

  // 상태 시스템 paste (P4-08): the dialog already showed the dry run; this is the one atomic write + undo.
  function startMos() {
    openMosPaste({
      board,
      apply: async (moves) => {
        const result = await api.moveEvalCells(evaluationId, { moves });
        await reload();
        const changed = result.changed.length;
        const message = changed ? `상태 시스템 내용으로 ${num(changed)}칸의 단계를 갱신했어요` : "바뀐 칸이 없어요";
        announce(message);
        toast(message, changed ? { ms: 12000, action: { label: "되돌리기", run: async () => {
          await runMoves(undoMoves(result.changed));
          await reload();
          announce(`${num(changed)}칸을 되돌렸어요.`);
          toast(`${num(changed)}칸을 되돌렸어요`);
        } } } : {});
        return result;
      },
    });
  }

  async function undo(moves, count) {
    if (busy) return;
    busy = true;
    panel.setBusy(true);
    try {
      await runMoves(moves);
      refreshAfterChange();
      announce(`${num(count)}칸을 되돌렸어요.`);
      toast(`${num(count)}칸을 되돌렸어요`);
    } catch (error) {
      failure(error);
    } finally {
      busy = false;
      panel.setBusy(false);
      panel.refresh();
    }
  }

  // ---- equipment / Lot / evaluation attributes + exclusion (V-005) ------------------------------------

  let attrBusy = false;
  // Errors for attribute edits: the popover shows its own message, so only stale/blocked states toast then.
  function attrFailure(error) {
    announce(error.message);
    if (editor.isOpen() && error.status !== 404) return;
    toast(error.message, { error: true, ...(error.status === 404 ? { action: { label: "새로고침", run: reload } } : {}) });
  }

  // One undoable edit. `forward`/`back` are API patches; the model is updated only after the server confirmed.
  async function commitEntity(kind, id, patch, { undoing = false } = {}) {
    if (kind === "evaluation") return setEvaluation(patch.status, { undoing });
    const item = findEntity(board, kind, id);
    if (!item) throw new Error("설비 또는 Lot을 찾을 수 없어요. 현황판을 새로 불러와 주세요.");
    const before = {};
    for (const key of Object.keys(patch)) before[key] = key === "name" ? entityName(kind, item) : item[key] ?? (key === "status" ? "active" : "");
    const body = { ...patch };
    if (kind === "lot" && "name" in body) { body.lot_no = body.name; delete body.name; }
    let res;
    try {
      res = await (kind === "lot" ? api.patchEvalLot : api.patchEvalEquipment)(evaluationId, id, body);
    } catch (error) {
      attrFailure(error);
      throw error;
    }
    applyEntity(board, kind, id, { name: res.name, status: res.status, note: res.note, ...(kind === "equipment" ? { vendor: res.vendor } : {}) });
    refreshAfterChange();
    const label = `${KIND_LABEL[kind]} ${res.name}`;
    const message = undoing ? `${label} · 되돌렸어요` : `${label} · 저장했어요`;
    announce(message);
    toast(message, undoing ? {} : { ms: 8000, action: { label: "되돌리기", run: () => commitEntity(kind, id, before, { undoing: true }) } });
    return res;
  }

  async function setEvaluation(status, { undoing = false } = {}) {
    const before = board.evaluation.status;
    if (before === status) return;
    try {
      await api.setEvaluationStatus(evaluationId, status);
    } catch (error) {
      attrFailure(error);
      throw error;
    }
    board.evaluation.status = status;
    replaceSummary();
    const label = statusMeta("evaluation", status).label;
    const message = undoing ? `평가를 ${label} 상태로 되돌렸어요` : `평가를 ${label} 상태로 바꿨어요`;
    announce(message);
    toast(message, undoing ? {} : { ms: 8000, action: { label: "되돌리기", run: () => setEvaluation(before, { undoing: true }) } });
  }

  // Status of many equipment/Lots in one request (header popover = 1 target, cell panel = many). Undo sends the reverse.
  async function setStatuses(kind, ids, status, { undoing = false } = {}) {
    if (kind === "evaluation") return setEvaluation(status);
    if (attrBusy || !ids.length) return;
    attrBusy = true;
    try {
      const result = await api.setEvalStatuses(evaluationId, statusTargets(kind, ids, status));
      applyStatusChanges(board, result.changed);
      refreshAfterChange();
      panel.refresh();
      const changed = result.changed.length;
      if (!changed) {
        const same = `이미 ${statusMeta(kind, status).label} 상태예요.`;
        announce(same);
        toast(same);
        return;
      }
      const message = undoing ? `${num(changed)}개를 되돌렸어요` : statusMessage(kind, changed, status)
        + (result.unchanged.length ? ` · ${num(result.unchanged.length)}개는 이미 같은 상태` : "");
      announce(message);
      const back = undoTargets(result.changed);
      toast(message, undoing ? {} : { ms: 10000, action: { label: "되돌리기", run: async () => {
        const res = await api.setEvalStatuses(evaluationId, back);
        applyStatusChanges(board, res.changed);
        refreshAfterChange();
        panel.refresh();
        const text = `${num(res.changed.length)}개를 되돌렸어요`;
        announce(text);
        toast(text);
      } } });
    } catch (error) {
      attrFailure(error);
      throw error;
    } finally {
      attrBusy = false;
    }
  }

  // Exclude / include cells. The server keeps the stage and restarts the wait clock on re-include (D-09).
  async function setExcluded(ids, excluded) {
    if (attrBusy || !ids.length) return;
    attrBusy = true;
    try {
      const result = await api.excludeEvalCells(evaluationId, ids, excluded);
      const changed = result.changed;
      await reload({ keepIds: excluded ? [] : ids });
      if (!changed.length) {
        const same = excluded ? "이미 제외한 칸이에요." : "이미 평가에 포함된 칸이에요.";
        announce(same);
        toast(same);
        return;
      }
      const message = excluded ? `${num(changed.length)}칸을 평가에서 제외했어요` : `${num(changed.length)}칸을 평가에 포함했어요`;
      announce(message);
      toast(message, { ms: 10000, action: { label: "되돌리기", run: async () => {
        await api.excludeEvalCells(evaluationId, changed, !excluded);
        await reload({ keepIds: excluded ? changed : [] });
        const text = `${num(changed.length)}칸을 되돌렸어요`;
        announce(text);
        toast(text);
      } } });
    } catch (error) {
      attrFailure(error);
    } finally {
      attrBusy = false;
    }
  }

  // ---- warning thresholds (stored with this evaluation's stages, never per cell) -----------------------

  const limitsHost = el("div", "eb-limits-host");
  const limits = {
    isOpen: false,
    open: () => limits.isOpen,
    toggle() {
      limits.isOpen = !limits.isOpen;
      limitsHost.replaceChildren(...(limits.isOpen ? [limitsEditor()] : []));
      root.querySelector(".eb-tools")?.replaceWith(toolbar(board, prefs, change, limits));
      if (limits.isOpen) limitsHost.querySelector("input")?.focus();
    },
  };

  function limitsEditor() {
    const box = el("section", "eb-limits");
    box.id = "eb-limits";
    box.setAttribute("aria-label", "단계별 경고 기준");
    box.append(el("h3", "", "단계별 경고 기준"),
      el("p", "eb-hint", "단계에 이 시간보다 오래 머물면 경고, 2배를 넘으면 심각으로 표시해요. 비워 두면 그 단계는 경고하지 않아요. 마지막 단계는 대기하지 않아요."));
    const list = el("div", "eb-lrows");
    const inputs = [];
    board.stages.slice(0, -1).forEach((stage, i) => {
      const row = el("label", "eb-lrow st-" + i);
      const input = el("input", "eb-input");
      input.type = "text";
      input.inputMode = "decimal";
      input.autocomplete = "off";
      input.placeholder = "끔";
      input.value = stage.warn_hours ? String(stage.warn_hours) : "";
      input.dataset.key = stage.key;
      input.setAttribute("aria-label", `${stage.label} 경고 기준(시간)`);
      row.append(el("i"), el("span", "", stage.label), input, el("small", "", "시간"));
      inputs.push(input);
      list.append(row);
    });
    const status = el("p", "eb-lstatus");
    status.setAttribute("role", "status");
    const save = el("button", "btn sm pri", "저장");
    save.type = "button";
    const close = el("button", "btn sm quiet", "닫기");
    close.type = "button";
    close.addEventListener("click", () => { limits.toggle(); root.querySelector(".eb-tools button[aria-controls]")?.focus(); });
    const submit = async () => {
      const payload = {};
      for (const input of inputs) {
        const text = input.value.trim().replace(/,/g, "");
        const value = text === "" ? null : Number(text);
        if (value !== null && !(Number.isFinite(value) && value > 0 && value <= 8760)) {
          input.setAttribute("aria-invalid", "true");
          input.focus();
          status.textContent = "경고 기준은 0보다 크고 8,760시간 이하의 숫자로 적어 주세요.";
          return;
        }
        input.removeAttribute("aria-invalid");
        payload[input.dataset.key] = value;
      }
      save.disabled = true;
      status.textContent = "저장 중…";
      try {
        const res = await api.setEvalWarnHours(evaluationId, payload);
        board.stages = res.stages;
        board.evaluation.stages = res.stages;
        replaceSummary();
        repaint();
        status.textContent = "저장했어요.";
        announce("경고 기준을 저장했어요.");
        panel.refresh();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    save.addEventListener("click", submit);
    box.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && event.target.matches("input")) { event.preventDefault(); submit(); }
      else if (event.key === "Escape") { event.stopPropagation(); close.click(); }
    });
    const actions = el("div", "eb-lactions");
    actions.append(save, close, status);
    box.append(list, actions);
    return box;
  }

  // ---- rendering ---------------------------------------------------------------------------------------

  function replaceSummary() {
    const next = summary(board, () => reload(), prefs.warn, () => startMos());
    summaryEl.replaceWith(next);
    summaryEl = next;
    editor.refresh();
  }

  // Repaint after a data change without losing scroll position or keyboard focus.
  function repaint() {
    const scroll = root.querySelector(".eb-scroll");
    const at = scroll ? [scroll.scrollLeft, scroll.scrollTop] : null;
    const focused = document.activeElement?.closest?.("[data-id]")?.dataset.id;
    paint();
    const next = root.querySelector(".eb-scroll");
    if (at && next) { next.scrollLeft = at[0]; next.scrollTop = at[1]; }
    if (focused) root.querySelector(`[data-id="${focused}"]`)?.focus({ preventScroll: true });
  }

  function refreshAfterChange() {
    replaceSummary();
    repaint();
  }

  async function reload({ keepIds } = {}) {
    try {
      board = buildBoard(await api.evaluationBoard(evaluationId));
      replaceSummary();
      paint();
      const keep = keepIds?.length ? pruneSelection(board, keepIds) : pruneSelection(board, sel.ids);
      await setSelection(keep, { quiet: true });
      announce("현황판을 새로 불러왔어요.");
    } catch (error) {
      announce("");
      root.querySelector(".eb-view")?.replaceChildren(errorState(error.message, reload));
    }
  }

  function doneState() {
    return emptyState({
      title: prefs.remaining ? "남은 평가가 없어요" : "표시할 칸이 없어요",
      desc: prefs.remaining ? "모든 칸이 마지막 단계에 도달했어요." : "이 평가에는 평가할 조합이 없어요.",
      icon: "check",
      action: prefs.remaining ? { label: "전체 보기", run: () => change({ remaining: false }) } : undefined,
    });
  }

  function change(patch) {
    const focusLabel = root.querySelector(".eb-tools")?.contains(document.activeElement) ? document.activeElement.textContent : null;
    Object.assign(prefs, patch);
    store.set(PREFS_KEY, prefs);
    stageState.open.clear();
    sel.anchor = null;
    if ("warn" in patch) { replaceSummary(); panel.refresh(); }
    const count = paint();
    if ("warn" in patch) announce(prefs.warn ? "대기 경고를 켰어요." : "대기 경고를 껐어요.");
    else announce(`${VIEWS.find(([key]) => key === prefs.view)[1]} 보기 · ${num(count)}${VIEW_UNIT[prefs.view]}${prefs.remaining ? " · 남은 것만" : ""}`);
    if (focusLabel) {
      [...root.querySelectorAll(".eb-tools button")].find((b) => b.textContent === focusLabel)?.focus({ preventScroll: true });
    }
  }

  function paint() {
    const t0 = performance.now();
    const view = el("div", "eb-view");
    let count = 0;
    if (prefs.view === "equipment") {
      const { html, rows } = matrixView(board, prefs);
      count = rows.length;
      if (!rows.length) view.append(doneState());
      else {
        const scroll = el("div", "eb-scroll");
        scroll.innerHTML = html;
        view.append(scroll);
        bindGrid(scroll, rows, handlers);
      }
    } else if (prefs.view === "lot") {
      const { html, shown } = lotView(board, prefs);
      count = shown;
      if (!shown) view.append(doneState());
      else {
        const scroll = el("div", "eb-scroll");
        scroll.innerHTML = html;
        scroll.addEventListener("click", (event) => {
          const btn = event.target.closest(".eb-lotbtn");
          if (!btn) return;
          change({ view: "equipment" });
          const band = root.querySelector(`tbody[data-lot="${btn.dataset.lot}"]`);
          band?.querySelector("th")?.scrollIntoView({ block: "start" });
          band?.querySelector("td[data-r]")?.focus();
        });
        view.append(scroll);
      }
    } else {
      stageState.repaint = () => paint();
      const { host: stages, empty } = stageView(board, prefs, stageState);
      view.append(empty ? doneState() : stages);
      if (!empty) bindList(stages, handlers);
      count = stages.children.length;
    }
    root.querySelector(".eb-tools")?.replaceWith(toolbar(board, prefs, change, limits));
    const old = root.querySelector(".eb-view");
    if (old) old.replaceWith(view); else body.prepend(view);
    syncSelection();
    root.dataset.paintMs = String(Math.round(performance.now() - t0));
    return count;
  }

  // V-010: right click / Shift+F10 on a cell, stage item, header or status badge
  registerContext(root, (ctx) => boardMenu({
    board: () => board, sel, activeIds, setSelection, selectLine, moveCells, setStatuses, setExcluded, editor, root,
  }, ctx.target));

  body.append(panel.el);
  root.append(stageStyle(board), summaryEl, toolbar(board, prefs, change, limits), limitsHost, status, body);
  paint();
  const content = page.content && page.content.trim();
  if (content) {
    const notes = el("section", "eb-notes");
    notes.append(el("h3", "", "평가 메모"), el("div", "content", content));
    root.append(notes);
  }
  host.replaceChildren(root);
  await focusLinkedCell();

  // "#/page/<board>?cell=ID" (the 오늘 screen's "밀린 단계") opens the board with that cell selected.
  async function focusLinkedCell() {
    const want = Number(new URLSearchParams(location.hash.split("?")[1] || "").get("cell"));
    const cell = want ? board.byId.get(want) : null;
    if (!cell || cell.excluded) return;
    if (prefs.view !== "equipment") { prefs.view = "equipment"; paint(); } // not saved: a one-time jump
    await setSelection([want], { lastId: want, quiet: true });
    const node = root.querySelector(`td[data-id="${want}"]`) || root.querySelector(`[data-id="${want}"]`);
    node?.scrollIntoView({ block: "center", inline: "center" });
    node?.focus({ preventScroll: true });
    const where = root.querySelector(`[data-id="${want}"]`)?.getAttribute("aria-label");
    announce(where ? `${where} 칸을 선택했어요.` : "칸을 선택했어요.");
  }
}
