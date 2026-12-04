import {
  isExcelConditionalRule, MAX_EXCEL_CONDITIONAL_RULES, readExcelConditional, replaceExcelConditional,
} from "./excel-conditional-block.js";
import { createExcelConditionalStyles } from "./excel-conditional.js";
import { excelConditionalAddress, excelConditionalRangeLabel, parseExcelConditionalRange } from "./excel-conditional-range.js";
import { mountExcelConditionalStylesheet } from "./excel-conditional-view.js";
import { readExcelTable } from "./excel-table-block.js";
import { isExcelNumber } from "./paste-excel.js";
import { toast } from "./toast.js";

const kinds = {
  number: "숫자 비교", text: "텍스트", blank: "빈 값", error: "계산 오류", formula: "수식",
};
const PREVIEW_CELL_LIMIT = 200;

const operators = {
  number: {
    gt: "보다 큼", gte: "이상", lt: "보다 작음", lte: "이하", eq: "같음", ne: "같지 않음",
    between: "사이 (경계 포함)", notBetween: "범위 밖",
  },
  text: { contains: "포함", eq: "같음" },
};

function ruleTitle(draft) {
  const operator = operators[draft.kind]?.[draft.operator];
  if (draft.kind === "formula") return draft.first || kinds.formula;
  if (!operator) return kinds[draft.kind];
  const values = ["between", "notBetween"].includes(draft.operator) ? `${draft.first} ~ ${draft.second}` : draft.first;
  return values ? `${values} ${operator}` : kinds[draft.kind];
}

function draftRule(table, rule) {
  const { condition, style } = rule;
  const range = excelConditionalRangeLabel(table, rule);
  return {
    rule, range, kind: condition.kind, operator: condition.operator,
    first: condition.operands?.[0]?.toString() ?? condition.text ?? condition.formula ?? "",
    second: condition.operands?.[1]?.toString() ?? "",
    enabled: rule.enabled, stop: rule.stopIfTrue, bold: style["font-weight"] === "bold",
    fill: !!style["background-color"], fillColor: style["background-color"] ?? "#9e2f4a",
    ink: !!style.color, inkColor: style.color ?? "#ffffff",
  };
}

function toRule(table, draft, formulaAccess) {
  const { rule, range, kind, operator, first, second } = draft;
  const ids = range === excelConditionalRangeLabel(table, rule) ? rule : parseExcelConditionalRange(table, range);
  if (!ids) return { error: "표 안의 범위를 입력하고 병합 셀은 전체를 포함해 주세요." };
  const condition = { kind };
  if (kind === "number") {
    const inputs = ["between", "notBetween"].includes(operator) ? [first.trim(), second.trim()] : [first.trim()];
    if (!inputs.every(isExcelNumber)) return { error: "비교할 숫자를 입력해 주세요." };
    condition.operator = operator;
    condition.operands = inputs.map(Number);
    if (condition.operands[0] > condition.operands[1]) return { error: "상한은 하한 이상이어야 해요." };
  } else if (kind === "text") {
    if (!first.length) return { error: "비교할 텍스트를 입력해 주세요." };
    condition.operator = operator;
    condition.text = first;
  } else if (kind === "formula") {
    condition.formula = first.trim();
    if (!condition.formula.startsWith("=") || condition.formula.length < 2) return { error: "=로 시작하는 수식을 입력해 주세요." };
    if (!formulaAccess?.evaluateFormula && condition.formula !== rule.condition.formula) {
      return { error: "수식 규칙 편집에는 수식 엔진 연결이 필요해요." };
    }
    const error = formulaAccess?.checkFormula?.(condition.formula);
    if (error) return { error: `조건 수식을 확인해 주세요. ${error}` };
  }
  const style = {};
  if (draft.fill) style["background-color"] = draft.fillColor;
  if (draft.ink) style.color = draft.inkColor;
  if (draft.bold) style["font-weight"] = "bold";
  if (!Object.keys(style).length) return { error: "적용할 서식을 하나 이상 선택해 주세요." };
  const result = {
    id: rule.id, rowIds: ids.rowIds, columnIds: ids.columnIds, condition, style,
    enabled: draft.enabled, stopIfTrue: draft.stop,
  };
  return isExcelConditionalRule(result) ? { rule: result } : { error: "규칙의 입력 범위 또는 길이를 확인해 주세요." };
}

function selectedIds(table, state) {
  const { range, rowId, columnId } = state;
  if (range) {
    return {
      rowIds: table.rows.slice(range.r0, range.r1 + 1).map(row => row.id),
      columnIds: table.columns.slice(range.c0, range.c1 + 1),
    };
  }
  return { rowIds: [rowId], columnIds: [columnId] };
}

function cellSamples(table, rule) {
  const rows = new Set(rule.rowIds);
  const columns = new Set(rule.columnIds);
  const covered = new Set();
  const samples = [];
  const stride = table.columns.length;
  for (const [y, row] of table.rows.entries()) {
    for (const [x, cell] of row.cells.entries()) {
      if (covered.has(y * stride + x)) continue;
      for (let r = y; r < y + (cell?.rowSpan ?? 1); r++) {
        for (let c = x; c < x + (cell?.colSpan ?? 1); c++) {
          if (r !== y || c !== x) covered.add(r * stride + c);
        }
      }
      if (rows.has(row.id) && columns.has(table.columns[x])) samples.push({ x, y, cell });
    }
  }
  return samples;
}

/**
 * The owning editor supplies the latest Markdown and commits this dialog as one edit.
 * Formula access is optional until a shared engine is mounted.
 */
export function openExcelConditional(context) {
  const visible = document.querySelector(".excel-conditional-dialog[open]");
  if (visible) return false;
  const state = context.getState();
  const table = state && readExcelTable(state.markdown, state.tableId);
  if (!table) return false;
  const initialRules = readExcelConditional(state.markdown, table.id);
  if (initialRules.status === "unsupported") {
    toast("이 표의 조건부 서식 블록이 중복되었거나 지원 버전이 아니에요.", { error: true });
    return false;
  }
  const supportsFormula = !!context.conditionalFormulaAccess?.(table)?.evaluateFormula;
  const drafts = (initialRules.definition?.rules ?? []).map(rule => draftRule(table, rule));
  const target = selectedIds(table, state);
  let selected = 0;
  let previewFrame;
  mountExcelConditionalStylesheet();
  const dialog = document.createElement("dialog");
  dialog.className = "excel-conditional-dialog";
  dialog.setAttribute("aria-labelledby", "excel-conditional-title");
  dialog.innerHTML = `
    <header class="excel-conditional-heading">
      <div><h2 id="excel-conditional-title">조건부 서식</h2><p data-selection></p></div>
      <button type="button" class="ib" data-close aria-label="닫기">×</button>
    </header>
    <form novalidate>
      <div class="excel-conditional-body">
        <div class="excel-conditional-rules">
          <div class="excel-conditional-rule-heading">
            <h3>우선순위</h3>
            <button type="button" class="btn sm ghost" data-add>규칙 추가</button>
          </div>
          <ol aria-label="규칙 우선순위" data-list></ol>
          <div class="excel-conditional-reorder">
            <button type="button" class="btn sm ghost" data-up aria-label="선택 규칙 위로">↑</button>
            <button type="button" class="btn sm ghost" data-down aria-label="선택 규칙 아래로">↓</button>
            <button type="button" class="btn sm ghost" data-duplicate>복제</button>
            <button type="button" class="btn sm ghost danger" data-delete>삭제</button>
          </div>
        </div>
        <div class="excel-conditional-fields" data-fields hidden>
          <label>적용 범위 <input name="range" type="text" inputmode="text" placeholder="A1:B4" spellcheck="false"></label>
          <div class="excel-conditional-pair">
            <label>조건 <select name="kind"></select></label>
            <label data-operators>비교 <select name="operator"></select></label>
          </div>
          <div class="excel-conditional-pair">
            <label data-first><span data-first-label>기준값</span> <input name="first" type="text" maxlength="4096" autocomplete="off"></label>
            <label data-second>상한 <input name="second" type="text" maxlength="64" autocomplete="off"></label>
          </div>
          <fieldset>
            <legend>표시 서식</legend>
            <label><input name="fill" type="checkbox"> 채우기</label>
            <input name="fillColor" type="color" aria-label="채우기 색">
            <label><input name="ink" type="checkbox"> 글자색</label>
            <input name="inkColor" type="color" aria-label="글자색 선택">
            <label><input name="bold" type="checkbox"> 굵게</label>
          </fieldset>
          <div class="excel-conditional-flags">
            <label><input name="enabled" type="checkbox"> 사용</label>
            <label><input name="stop" type="checkbox"> 일치하면 아래 규칙 중지</label>
          </div>
          <section class="excel-conditional-preview" aria-label="미리보기">
            <h3>미리보기</h3>
            <p data-preview-status></p>
            <ol data-samples></ol>
          </section>
        </div>
        <p class="excel-conditional-empty" data-empty>선택한 범위에 적용할 규칙을 추가하세요.</p>
      </div>
      <footer>
        <p data-error role="alert"></p>
        <div>
          <button type="button" class="btn ghost" data-close>취소</button>
          <button type="submit" class="btn excel-conditional-primary">적용</button>
        </div>
      </footer>
    </form>`;
  const get = key => dialog.querySelector(`[data-${key}]`);
  const form = dialog.querySelector("form");
  const controls = form.elements;
  const rangeLabel = excelConditionalRangeLabel(table, target);
  get("selection").textContent = rangeLabel ? `현재 선택 ${rangeLabel}` : "Excel 표";
  const options = (control, entries, value) => {
    control.replaceChildren(...Object.entries(entries).map(([id, label]) => new Option(label, id)));
    control.value = value ?? "";
  };
  const checks = ["fill", "ink", "bold", "enabled", "stop"];
  const fields = ["range", "kind", "operator", "first", "second", "fillColor", "inkColor"];

  function preview() {
    const draft = drafts[selected];
    if (!draft) return;
    // Each preview gets its own condition budget and shares calculation results within that preview.
    const formula = context.conditionalFormulaAccess?.(table);
    const { rule, error } = toRule(table, draft, formula);
    const list = get("samples");
    list.replaceChildren();
    const status = get("preview-status");
    if (error) {
      status.textContent = error;
      return;
    }
    const samples = cellSamples(table, rule);
    if (!samples.length) {
      status.textContent = "참조할 셀이 없어요. 적용 범위를 다시 지정할 수 있어요.";
      return;
    }
    const rules = drafts.flatMap(item => toRule(table, item, formula).rule ?? []);
    const errors = new Set();
    const overlay = createExcelConditionalStyles(table, rules, {
      ...formula, onFormulaError: error => errors.add(error),
    });
    let matched = 0;
    const highlights = [];
    const initial = [];
    const previewed = samples.slice(0, PREVIEW_CELL_LIMIT);
    for (const { x, y, cell } of previewed) {
      const style = overlay(y, x);
      const applied = Object.keys(style).length > 0;
      if (applied) matched++;
      const displayText = formula?.displayText?.(y, x) ?? cell?.displayText;
      const sample = { x, y, style, cell, displayText };
      if (initial.length < 6) initial.push(sample);
      if (applied && highlights.length < 6) highlights.push(sample);
    }
    const diagnostics = errors.size ? ` · 평가 오류 ${[...errors].slice(0, 3).join(", ")}` : "";
    const scope = samples.length === previewed.length ? `범위 ${samples.length}셀` : `앞 ${previewed.length}셀 (전체 ${samples.length}셀)`;
    status.textContent = `${scope} 중 규칙 적용 ${matched}셀` + diagnostics;
    for (const { x, y, style, cell, displayText } of highlights.length ? highlights : initial) {
      const item = document.createElement("li");
      const address = document.createElement("span");
      address.textContent = excelConditionalAddress(y, x);
      const output = document.createElement("span");
      output.textContent = displayText || "빈 값";
      output.title = output.textContent;
      for (const key of ["background-color", "color", "font-weight"]) {
        const value = style[key] ?? cell?.styles?.[key];
        if (value) output.style.setProperty(key, value);
      }
      item.append(address, output);
      list.append(item);
    }
  }

  function updatePreview() {
    cancelAnimationFrame(previewFrame);
    previewFrame = requestAnimationFrame(preview);
  }

  function mapControls(draft) {
    const hasOperator = !!operators[draft.kind];
    options(controls.operator, operators[draft.kind] ?? {}, draft.operator);
    get("operators").hidden = !hasOperator;
    get("first").hidden = !hasOperator && draft.kind !== "formula";
    get("second").hidden = !["between", "notBetween"].includes(draft.operator);
    get("first-label").textContent = draft.kind === "formula" ? "사용자 지정 수식"
      : draft.kind === "text" ? "찾을 텍스트" : get("second").hidden ? "기준값" : "하한";
    controls.first.placeholder = draft.kind === "formula" ? "=A1>0" : "";
    controls.fillColor.disabled = !draft.fill;
    controls.inkColor.disabled = !draft.ink;
  }

  function renderList() {
    get("list").replaceChildren(...drafts.map((draft, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const title = document.createElement("strong");
      const subtitle = document.createElement("span");
      title.textContent = ruleTitle(draft);
      title.title = title.textContent;
      subtitle.textContent = (draft.range || "범위 없음") + (draft.enabled ? "" : " · 사용 안 함");
      subtitle.title = subtitle.textContent;
      button.type = "button";
      button.setAttribute("aria-pressed", String(index === selected));
      button.append(title, subtitle);
      button.onclick = () => {
        selected = index;
        render();
        get("list").children[index]?.firstElementChild.focus();
      };
      item.append(button);
      return item;
    }));
  }

  function render() {
    const draft = drafts[selected];
    get("error").textContent = "";
    get("fields").hidden = !draft;
    get("empty").hidden = !!draft;
    get("add").disabled = drafts.length >= MAX_EXCEL_CONDITIONAL_RULES;
    get("duplicate").disabled = !draft || get("add").disabled;
    get("delete").disabled = !draft;
    get("up").disabled = !draft || selected === 0;
    get("down").disabled = !draft || selected === drafts.length - 1;
    renderList();
    if (!draft) return;
    const availableKinds = { ...kinds };
    if (!supportsFormula && draft.kind !== "formula") delete availableKinds.formula;
    options(controls.kind, availableKinds, draft.kind);
    for (const key of fields) controls[key].value = draft[key] ?? "";
    for (const key of checks) controls[key].checked = draft[key];
    mapControls(draft);
    updatePreview();
  }

  form.addEventListener("input", event => {
    const draft = drafts[selected];
    const name = event.target.name;
    if (!draft || ![...fields, ...checks].includes(name)) return;
    draft[name] = checks.includes(name) ? event.target.checked : event.target.value;
    if (name === "kind") {
      draft.operator = Object.keys(operators[draft.kind] ?? {})[0];
      draft.first = "";
      draft.second = "";
      controls.first.value = "";
      controls.second.value = "";
    }
    mapControls(draft);
    renderList();
    get("error").textContent = "";
    updatePreview();
  });

  get("add").onclick = () => {
    const next = draftRule(table, {
      ...target, id: crypto.randomUUID(), enabled: true, stopIfTrue: false,
      condition: { kind: "number", operator: "gt", operands: [0] },
      style: { "background-color": "#9e2f4a", color: "#ffffff" },
    });
    drafts.push(next);
    selected = drafts.length - 1;
    render();
    controls.kind.focus();
  };
  get("duplicate").onclick = () => {
    const next = structuredClone(drafts[selected]);
    next.rule.id = crypto.randomUUID();
    drafts.splice(selected + 1, 0, next);
    selected++;
    render();
    get("list").children[selected].firstElementChild.focus();
  };
  get("delete").onclick = () => {
    drafts.splice(selected, 1);
    selected = Math.max(0, Math.min(selected, drafts.length - 1));
    render();
    (get("list").children[selected]?.firstElementChild ?? get("add")).focus();
  };
  function move(offset) {
    const [draft] = drafts.splice(selected, 1);
    selected += offset;
    drafts.splice(selected, 0, draft);
    render();
    get("list").children[selected].firstElementChild.focus();
  }
  get("up").onclick = () => move(-1);
  get("down").onclick = () => move(1);
  form.onsubmit = event => {
    event.preventDefault();
    const currentState = context.getState();
    const current = currentState && readExcelTable(currentState.markdown, table.id);
    if (!current || currentState.tableId !== table.id || JSON.stringify(current) !== JSON.stringify(table)
      || JSON.stringify(readExcelConditional(currentState.markdown, table.id)) !== JSON.stringify(initialRules)) {
      get("error").textContent = "표나 규칙이 바뀌었어요. 창을 닫고 현재 표에서 다시 열어 주세요.";
      return;
    }
    const rules = [];
    const formula = context.conditionalFormulaAccess?.(current);
    for (const [index, draft] of drafts.entries()) {
      const { rule, error } = toRule(current, draft, formula);
      if (error) {
        selected = index;
        render();
        get("error").textContent = error;
        controls.range.focus();
        return;
      }
      rules.push(rule);
    }
    const before = currentState.markdown;
    const after = replaceExcelConditional(before, table.id, rules);
    if (after === null || (after !== before && !context.commit(after, { expected: before, label: "조건부 서식" }))) {
      get("error").textContent = "규칙을 적용할 수 없어요. 적용 범위나 문서 상태를 확인해 주세요.";
      return;
    }
    dialog.close();
  };
  for (const button of dialog.querySelectorAll("[data-close]")) button.onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    cancelAnimationFrame(previewFrame);
    dialog.remove();
    context.focus();
  }, { once: true });
  document.body.append(dialog);
  render();
  dialog.showModal();
  (get("list").querySelector("button") ?? get("add")).focus();
  return true;
}
