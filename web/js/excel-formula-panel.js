import { excelFormulaSource, MAX_EXCEL_FORMULA_LENGTH } from "./excel-formula.js";
import { editExcelCell, replaceExcelTable } from "./excel-table-block.js";
import { button, openSheet } from "./sheet.js";
import { el } from "./ui.js";

export function openExcelFormulaPanel(context) {
  const state = context.getState();
  if (!state?.table || !state.rowId || !state.columnId || state.editing) return false;
  const { markdown, table, tableId, rowId, columnId, cell } = state;
  const sheet = openSheet({ title: "셀 수식", onClose: () => context.focus() });
  const label = el("label", "field");
  label.append(el("span", "", "수식 원문"));
  const input = el("textarea", "mos-in");
  input.rows = 2;
  input.maxLength = MAX_EXCEL_FORMULA_LENGTH;
  input.spellcheck = false;
  input.value = cell?.formula ? excelFormulaSource(table, cell.formula) : "=";
  label.append(input);
  const help = el("p", "sheet-sub", "예: =SUM(A2:A5)+$B$1 · 사칙연산, SUM, AVERAGE, COUNT, MIN, MAX");
  help.id = sheet.dlg.getAttribute("aria-labelledby") + "-help";
  input.setAttribute("aria-describedby", help.id);
  const feedback = el("p");
  feedback.setAttribute("role", "alert");
  sheet.body.append(label, help, feedback);

  const apply = () => {
    if (!input.value.startsWith("=") || input.value.trim() === "=") {
      feedback.textContent = "=로 시작하는 수식을 입력해 주세요.";
      input.focus();
      return;
    }
    const updated = editExcelCell(table, rowId, columnId, { displayText: "", value: null, formulaSource: input.value });
    const next = updated && replaceExcelTable(markdown, tableId, updated);
    if (!next) {
      feedback.textContent = "수식을 저장할 수 없어요. 셀과 표 크기를 확인해 주세요.";
      return;
    }
    if (next !== markdown && !context.commit(next, { expected: markdown, label: "셀 수식 편집" })) {
      feedback.textContent = "표가 바뀌었어요. 수식을 복사한 뒤 창을 다시 열어 주세요.";
      return;
    }
    sheet.close();
  };
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey) return;
    event.preventDefault();
    apply();
  });
  sheet.foot.append(button("취소", "", sheet.close), button("적용", "pri", apply));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  return true;
}
