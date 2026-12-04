import { applyExcelOperation, previewExcelOperation, readExcelVisibility } from "./excel-table-operations.js";

const groups = [
  ["셀 이동", [["insert","right","오른쪽으로 밀어 삽입"],["insert","down","아래로 밀어 삽입"],
    ["delete","left","삭제하고 왼쪽으로 이동"],["delete","up","삭제하고 위로 이동"]]],
  ["채우기", ["fill","series"].flatMap(kind => [["down","아래로"],["up","위로"],["right","오른쪽으로"],["left","왼쪽으로"]]
    .map(([direction,name]) => [kind,direction,name + (kind === "fill" ? " 복사" : " 숫자 계열")]))],
  ["행·열", [["autoHeight","row","행 높이 자동 맞춤"],...["row","column"].flatMap(axis =>
    [["hide","숨기기"],["show","다시 표시"],["showAll","모두 다시 표시"]].map(([kind,name]) =>
      [kind,axis,(axis === "row" ? "행 " : "열 ") + name]))]],
];

const messages = {
  editing:"셀 편집을 마친 뒤 적용하세요.",range:"연속된 원본 범위를 다시 선택하세요.",
  projection:"숨김 또는 필터가 적용된 대상을 포함합니다. 표시 상태와 선택을 확인하세요.",
  merge:"병합에 걸친 작업입니다. 병합을 해제하거나 범위를 줄이세요.",
  last:"표에 표시할 행과 열을 각각 하나 이상 남겨 주세요.",
  visibility:"표의 숨김 기록을 확인할 수 없습니다. 원문을 확인하세요.",
  series:"숫자 원본과 유한한 증가값이 필요합니다.",limit:"표 크기 한도를 넘습니다.",
  stale:"원문 또는 선택이 바뀌었습니다. 창을 닫고 다시 선택하세요.",
  prepare:"참조 갱신 결과를 확인할 수 없습니다.",409:"저장 충돌이 발생했습니다. 현재 초안을 확인하세요.",
};

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function openExcelOperationsPanel(context) {
  const current = context.getState();
  if (!current?.table) return {error:"range"};
  // Snapshot serializable editor state only. The context can also contain live DOM nodes.
  const state = structuredClone(Object.fromEntries(["markdown","table","tableId","rowId","columnId",
    "range","ranges","targets","editing","visibleRowIds","visibleColumnIds"].map(key => [key,current[key]])));
  const dialog = element("dialog");
  dialog.className = "excel-operations-panel";
  dialog.setAttribute("aria-label","셀 작업");
  const title = element("h2","셀 작업");
  const label = element("label","작업");
  const select = element("select");
  select.setAttribute('aria-label', '셀 작업 종류');
  label.append(select);
  const actions = [];
  for (const [name,items] of groups) {
    const group = element("optgroup");
    group.label = name;
    for (const [kind,arg,caption] of items) {
      const option = element("option",caption);
      option.value = String(actions.length);
      group.append(option);
      actions.push({kind,...(["row","column"].includes(arg) ? {axis:arg} : {direction:arg})});
    }
    select.append(group);
  }
  const stepLabel = element("label","증가값");
  const step = element("input");
  step.type = "number"; step.step = "any"; step.value = "1"; stepLabel.append(step);
  step.setAttribute('aria-label', '계열 증가값');
  const hiddenLabel = element("label","복원할 대상");
  const hiddenSelect = element("select");
  hiddenSelect.multiple = true; hiddenLabel.append(hiddenSelect);
  hiddenSelect.setAttribute('aria-label', '복원할 숨김 대상');
  const visibility = readExcelVisibility(state.markdown,state.table);
  const preview = element("output"); preview.setAttribute("aria-live","polite");
  const footer = element("footer"), cancel = element("button","취소"), apply = element("button","적용");
  footer.append(cancel,apply); dialog.append(title,label,stepLabel,hiddenLabel,preview,footer);
  document.body.append(dialog);
  let command;
  function update() {
    command = {...actions[Number(select.value)]};
    stepLabel.hidden = command.kind !== "series";
    hiddenLabel.hidden = command.kind !== "show";
    if (command.kind === "show") {
      if (hiddenSelect.dataset.axis !== command.axis) {
        hiddenSelect.dataset.axis = command.axis;
        hiddenSelect.replaceChildren();
        const byRow = command.axis === "row";
        const original = byRow ? state.table.rows.map(row=>row.id) : state.table.columns;
        for (const id of (byRow ? visibility.hiddenRowIds : visibility.hiddenColumnIds) ?? []) {
          const option = element("option",(original.indexOf(id)+1) + (byRow ? "행" : "열") + " · " + id);
          option.value = id;
          hiddenSelect.append(option);
        }
      }
      command.ids = Array.from(hiddenSelect.selectedOptions,option=>option.value);
    }
    if (command.kind === "series") command.step = step.valueAsNumber;
    if (command.kind === "insert" && state.range) {
      const {r0,r1,c0,c1} = state.range;
      command.ids = Array.from({length:command.direction === "right" ? c1-c0+1 : r1-r0+1},()=>crypto.randomUUID());
    }
    const result = previewExcelOperation(state,command);
    apply.disabled = Boolean(result.error);
    preview.textContent = result.error ? (messages[result.error] ?? "이 범위에서 적용할 수 없습니다.") :
      [["행",result.targets.rowIds],["열",result.targets.columnIds]].filter(([,ids])=>ids.length)
        .map(([name,ids])=>name + " " + ids.length + "개 · " + ids.join(", ")).join("\n") || "복원할 대상이 없습니다.";
  }
  select.onchange = hiddenSelect.onchange = step.oninput = update;
  cancel.onclick = () => dialog.close();
  dialog.onclose = () => {dialog.remove();context.focus?.();};
  apply.onclick = async () => {
    apply.disabled = select.disabled = hiddenSelect.disabled = step.disabled = cancel.disabled = true;
    dialog.oncancel = event => event.preventDefault();
    try {
      const result = await applyExcelOperation(context,state,command);
      if (!result?.error) {dialog.close();return;}
      preview.textContent = messages[result.error] ?? String(result.error);
    } catch (error) {
      preview.textContent = "작업을 적용할 수 없습니다. " + error.message;
    } finally {
      cancel.disabled = false;
      dialog.oncancel = null;
    }
  };
  update(); dialog.showModal(); return dialog;
}
