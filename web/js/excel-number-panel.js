import { prepareExcelNumberFormat } from './excel-number-document.js';
import { readExcelNumberContext } from './excel-number-context.js';

const presets = [['일반', 'General'], ['숫자', '#,##0.00'], ['백분율', '0.0%'], ['통화', '₩#,##0'],
  ['회계', '₩ #,##0.00;₩ (#,##0.00);₩ "-";@'], ['분수', '# ??/??'], ['지수', '0.00E+00'],
  ['날짜', 'yyyy-mm-dd'], ['날짜·시각', 'yyyy-mm-dd hh:mm:ss'], ['누적 시간', '[h]:mm:ss'], ['텍스트', '@']];
function element(tag, text) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; return node; }
const frozen = state => JSON.stringify([state?.markdown, state?.tableId, state?.range, state?.targets, state?.editing]);

export function openExcelNumberPanel(context) {
  const state = context.getState();
  if (!state?.table || state.editing) return { error: '셀 편집을 마친 뒤 다시 여세요.' };
  const expected = frozen(state), metadata = readExcelNumberContext(state.markdown, state.tableId);
  const dialog = element('dialog'); dialog.className = 'excel-number-panel'; dialog.setAttribute('aria-label', '숫자 표시 형식');
  dialog.append(element('h2', '숫자 표시 형식'), element('p', '원래 값·수식은 유지하고 표시만 바꿔요. 날짜 체계는 표별로 직접 확인한 값만 저장해요.'));
  const presetLabel = element('label', '형식 예시'), preset = element('select'); preset.setAttribute('aria-label', '표시 형식 예시');
  const custom = element('option', '사용자 지정'); custom.value = ''; preset.append(custom);
  for (const [label, code] of presets) { const option = element('option', label); option.value = code; preset.append(option); }
  presetLabel.append(preset);
  const formatLabel = element('label', '표시 형식 코드'), format = element('input'); format.setAttribute('aria-label', '표시 형식 코드');
  format.maxLength = 512; format.value = state.cell?.numberFormat ?? 'General'; formatLabel.append(format);
  const dateLabel = element('label', '문서에 저장할 날짜 체계'), date = element('select'); date.setAttribute('aria-label', '표 날짜 체계');
  for (const [key, label] of [['', '미상 · 추정하지 않음'], ['1900', '1900 · 직접 확인'], ['1904', '1904 · 직접 확인']]) {
    const option = element('option', label); option.value = key; date.append(option);
  }
  date.value = metadata.dateSystem === null ? '' : String(metadata.dateSystem); date.disabled = metadata.status === 'unsupported'; dateLabel.append(date);
  const output = element('output'); output.setAttribute('aria-live', 'polite');
  const error = element('p'); error.className = 'excel-number-error'; error.setAttribute('role', 'alert');
  const footer = element('footer'), cancel = element('button', '닫기'), saveContext = element('button', '날짜 체계만 저장'), apply = element('button', '선택 셀에 적용');
  footer.append(cancel, saveContext, apply); dialog.append(presetLabel, formatLabel, dateLabel, output, error, footer);
  let dateChanged = false, prepared;
  function command(contextOnly) {
    const result = contextOnly ? {} : { numberFormat: format.value };
    if (dateChanged || contextOnly) result.dateSystem = date.value ? Number(date.value) : null;
    return result;
  }
  function update() {
    prepared = prepareExcelNumberFormat(state, command(false));
    error.textContent = prepared.error ?? (metadata.status === 'unsupported' ? '날짜 체계 기록이 모호해요. 원문은 보존하고 일반 숫자 형식만 적용할 수 있어요.' : '');
    apply.disabled = !!prepared.error;
    saveContext.disabled = date.disabled || !dateChanged;
    output.textContent = (dateChanged ? '날짜 체계 변경은 숨긴 셀을 포함한 표 전체의 날짜 표시에 적용돼요. 값·수식은 유지해요.\n' : '')
      + (prepared.samples ?? []).map(sample => `${sample.address[0] + 1}행 ${sample.address[1] + 1}열 · ${sample.raw} → ${sample.display}`).join('\n');
  }
  preset.onchange = () => { if (preset.value) { format.value = preset.value; update(); } };
  format.oninput = update; date.onchange = () => { dateChanged = true; update(); };
  async function commit(contextOnly) {
    if (frozen(context.getState()) !== expected) { error.textContent = '원문이나 선택이 바뀌었어요. 창을 닫고 다시 여세요.'; return; }
    const result = prepareExcelNumberFormat(state, command(contextOnly));
    if (result.error) { error.textContent = result.error; return; }
    apply.disabled = saveContext.disabled = cancel.disabled = true; dialog.oncancel = event => event.preventDefault();
    try {
      const done = await context.commit(result.markdown, { expected: state.markdown, label: '숫자 표시 형식' });
      if (done === false || done?.error) { error.textContent = done?.error ?? '본문이 바뀌어 적용하지 않았어요.'; return; }
      dialog.close();
    } finally { cancel.disabled = false; dialog.oncancel = null; }
  }
  apply.onclick = () => { commit(false).catch(e => { error.textContent = e.message; }); };
  saveContext.onclick = () => { commit(true).catch(e => { error.textContent = e.message; }); };
  cancel.onclick = () => dialog.close(); dialog.onclose = () => { dialog.remove(); context.focus?.(); };
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter' || event.target.tagName === 'BUTTON') return;
    event.preventDefault(); if (!apply.disabled) apply.click();
  });
  document.body.append(dialog); update(); dialog.showModal(); return dialog;
}
