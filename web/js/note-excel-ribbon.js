import { columnName } from './excel-ribbon-model.js';
import { el } from './ui.js';

const RANGE_LABEL = r => `${columnName(r.c0)}${r.r0 + 1}:${columnName(r.c1)}${r.r1 + 1}`;

/** UI only: all commands re-read and commit through the owning table controller. */
export function mountExcelRibbon(block, context, host) {
  const ribbon = el('section', 'excel-ribbon');
  ribbon._excelOwner = block;
  ribbon.contentEditable = 'false';
  ribbon.setAttribute('aria-label', 'Excel 표 홈 리본');
  const heading = el('div', 'excel-ribbon-heading');
  const title = el('strong', '', '표 · 홈');
  const status = el('span', 'excel-ribbon-status'); status.setAttribute('aria-live', 'polite');
  heading.append(title);
  const body = el('div', 'excel-ribbon-groups'); body.setAttribute('role', 'toolbar'); body.setAttribute('aria-label', '선택 셀 명령');
  const controls = [];
  const toggles = [];
  const bindings = [];
  function group(name) {
    const box = el('div', 'excel-ribbon-group'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', name);
    const items = el('div', 'excel-ribbon-items'); box.append(items, el('span', 'excel-ribbon-caption', name)); body.append(box); return items;
  }
  function button(parent, label, command, value, style) {
    const b = el('button', 'excel-ribbon-button', label); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
    b.dataset.command = command;
    b.addEventListener('pointerdown', e => { if (context.getState()?.richEditing) e.preventDefault(); });
    b.addEventListener('click', () => context.execute(command, value)); parent.append(b); controls.push(b);
    if (style) toggles.push({ b, ...style });
    return b;
  }
  function select(parent, label, choices, command) {
    const wrap = el('label', 'excel-ribbon-control'); wrap.append(el('span', 'sr-only', label));
    const input = el('select'); input.setAttribute('aria-label', label);
    for (const [value, text] of choices) { const option = el('option', '', text); option.value = value; input.append(option); }
    input.addEventListener('change', () => context.execute(command, input.value)); wrap.append(input); parent.append(wrap); controls.push(input);
    if (['font-family', 'text-align', 'vertical-align', 'mso-rotate'].includes(command)) bindings.push({ input, key: command, fallback: choices[0][0] });
    return input;
  }
  const clipboard = group('클립보드');
  for (const [label, command] of [['붙여넣기', 'paste'], ['텍스트만 붙여넣기', 'paste-plain'], ['복사', 'copy'], ['잘라내기', 'cut']]) button(clipboard, label, command);
  const font = group('글꼴');
  select(font, '셀 글꼴', [['Malgun Gothic', '맑은 고딕'], ['Arial', 'Arial'], ['Consolas', 'Consolas']], 'font-family');
  const sizeWrap = el('label', 'excel-ribbon-control'); sizeWrap.append(el('span', 'sr-only', '셀 글꼴 크기'));
  const size = el('input'); size.type = 'number'; size.min = '4'; size.max = '96'; size.step = '0.5'; size.value = '11'; size.setAttribute('aria-label', '셀 글꼴 크기');
  size.addEventListener('change', () => { if (size.validity.valid && size.value) context.execute('font-size', `${size.value}pt`); }); sizeWrap.append(size); font.append(sizeWrap); controls.push(size);
  button(font, '굵게', 'toggle', ['font-weight', 'bold', 'normal'], { key: 'font-weight', value: 'bold' });
  button(font, '기울임', 'toggle', ['font-style', 'italic', 'normal'], { key: 'font-style', value: 'italic' });
  button(font, '밑줄', 'toggle', ['text-decoration-line', 'underline', 'none'], { key: 'text-decoration-line', value: 'underline' });
  button(font, '이중 밑줄', 'double-underline');
  for (const [label, command] of [['문자 선택 편집', 'character-edit'], ['문자 편집 확정', 'finish-character-edit'],
    ['문자 서식 복사', 'copy-character-format'], ['문자 서식 적용', 'paste-character-format'],
    ['글자 크게', 'grow'], ['글자 작게', 'shrink'], ['위 첨자', 'superscript'], ['아래 첨자', 'subscript']]) {
    const b = button(font, label, command);
    if (command !== 'character-edit') b.dataset.characterCommand = 'true';
  }
  for (const [label, key, initial] of [['글자색', 'color', '#1d2634'], ['채우기', 'background-color', '#fff3b0']]) {
    const wrap = el('label', 'excel-ribbon-control', label); const input = el('input'); input.type = 'color'; input.value = initial; input.setAttribute('aria-label', label);
    input.addEventListener('change', () => context.execute(key, input.value)); wrap.append(input); font.append(wrap); controls.push(input);
  }
  select(font, '테두리', [['', '테두리…'], ['all', '모든 테두리'], ['bottom', '아래 테두리'], ['none', '테두리 없음']], 'border');
  const alignment = group('맞춤');
  select(alignment, '가로 맞춤', [['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']], 'text-align');
  select(alignment, '세로 맞춤', [['bottom', '아래'], ['middle', '가운데'], ['top', '위']], 'vertical-align');
  button(alignment, '자동 줄 바꿈', 'toggle', ['white-space', 'pre-wrap', 'nowrap'], { key: 'white-space', value: 'pre-wrap' });
  select(alignment, '텍스트 방향', [['0', '방향 0°'], ['45', '45°'], ['-45', '-45°'], ['90', '90°'], ['-90', '-90°']], 'mso-rotate');
  button(alignment, '들여쓰기 −', 'indent', -1); button(alignment, '들여쓰기 +', 'indent', 1);
  button(alignment, '병합·가운데', 'merge', { center: true }); button(alignment, '병합 해제', 'merge', { unmerge: true });
  const cells = group('셀');
  for (const [label, axis, side] of [['행 위 삽입', 'row', 'before'], ['행 아래 삽입', 'row', 'after'], ['열 왼쪽 삽입', 'column', 'before'], ['열 오른쪽 삽입', 'column', 'after'], ['행 삭제', 'row'], ['열 삭제', 'column']]) button(cells, label, 'structure', { axis, side });
  button(cells, '열 자동 맞춤', 'autofit');
  button(cells, '셀 이동·숨김·채우기', 'operations');
  for (const [axis, label] of [['column', '열 너비(px)'], ['row', '행 높이(px)']]) {
    const wrap = el('label', 'excel-ribbon-control', label); const input = el('input'); input.type = 'number'; input.min = '1'; input.max = '2000'; input.setAttribute('aria-label', label);
    input.addEventListener('change', () => { if (input.validity.valid && input.value) context.execute('size', { axis, size: `${input.value}px` }); }); wrap.append(input); cells.append(wrap); controls.push(input);
  }
  const editing = group('편집');
  button(editing, '자동 합계 ↓', 'aggregate', 'SUM');
  select(editing, '선택 범위 집계 · 아래 빈 셀', [['', '빠른 집계…'], ['AVERAGE', '평균 ↓'], ['COUNT', '개수 ↓'], ['MIN', '최소 ↓'], ['MAX', '최대 ↓']], 'aggregate');
  button(editing, '아래로 채우기', 'fill', 'down'); button(editing, '오른쪽 채우기', 'fill', 'right');
  button(editing, '내용 지우기', 'clear'); button(editing, '서식 지우기', 'clear-format');
  button(editing, '오름차순', 'sort', 1); button(editing, '내림차순', 'sort', -1);
  button(editing, '되돌리기', 'undo'); button(editing, '다시 실행', 'redo');
  for (const [label, mode] of [['찾기·바꾸기', 'search'], ['다중 기준 정렬', 'sort'], ['필터', 'filter'], ['이동·조건 선택', 'go']]) button(editing, label, 'query', mode);
  const extensions = group('삽입·규칙');
  button(extensions, '표·연결 차트 복제', 'duplicate-bundle');
  for (const [label, command] of [['차트', 'chart'], ['수식 편집', 'formula'], ['조건부 서식', 'conditional-format'], ['표·셀 서식', 'cell-styles'], ['숫자 표시 형식', 'number-format']]) {
    const b = button(extensions, label, command); b.dataset.extension = command;
  }
  const valueRow = el('form', 'excel-ribbon-value');
  const name = el('span', 'excel-ribbon-address');
  const label = el('label', 'sr-only', '활성 셀 값·수식'); label.htmlFor = `excel-value-${block.dataset.excelId}`;
  const value = el('input'); value.id = label.htmlFor; value.setAttribute('aria-label', '활성 셀 값·수식');
  const apply = el('button', 'excel-ribbon-button', '값 적용'); apply.type = 'submit'; controls.push(value, apply);
  valueRow.append(name, label, value, apply);
  valueRow.addEventListener('submit', e => { e.preventDefault(); context.execute('value', value.value); });
  ribbon.append(heading, body, valueRow, status);
  ribbon.hidden = !!host?.childElementCount;
  if (host) host.append(ribbon); else block.prepend(ribbon);
  for (const event of ['copy', 'cut', 'paste', 'input']) ribbon.addEventListener(event, e => e.stopPropagation());
  function update() {
    const state = context.getState();
    const valid = state && block.hasAttribute('data-excel-visible');
    if (!block.hasAttribute('data-excel-visible')) ribbon.hidden = true;
    const reason = !valid ? '표가 중복되었거나 원문이 바뀌었어요.' : state.composing ? '한글 조합 중 · 조합을 끝낸 뒤 명령을 사용하세요.'
      : state.noSelection ? '편집 대상 없음 · 보이는 셀을 다시 선택하거나 필터를 초기화하세요.'
      : state.richEditing ? '문자 선택 편집 · 글꼴은 선택 문자만, 나머지 명령은 확정 뒤 셀 전체에 적용해요. Enter 확정 · Esc 취소'
      : state.editing ? '수식·숫자 원문 입력 중 · 리본 명령은 입력 확정 뒤 셀 전체에 적용해요.' : '';
    status.textContent = reason || `${RANGE_LABEL(state.range)} · 셀 전체`;
    name.textContent = valid && state.range ? RANGE_LABEL(state.range) : '선택 없음';
    for (const input of controls) {
      input.disabled = !valid || !!state?.composing;
      input.disabled ||= !!state?.noSelection && !['query', 'operations', 'undo', 'redo', 'duplicate-bundle'].includes(input.dataset.command);
      if (input.dataset.characterCommand) input.hidden = !state?.richEditing;
      input.title = reason || input.getAttribute('aria-label') || input.textContent;
    }
    if (valid) {
      const styles = state.characterStyles ?? state.cell?.styles ?? {};
      if (document.activeElement !== value) value.value = state.inputValue ?? state.cell?.displayText ?? '';
      if (document.activeElement !== size) size.value = parseFloat(styles['font-size']) || 11;
      for (const { input, key, fallback } of bindings) {
        const current = styles[key] ?? fallback;
        if ([...input.options].some(option => option.value === current)) input.value = current;
        else input.selectedIndex = -1;
      }
      for (const { b, key, value } of toggles) b.setAttribute('aria-pressed', String(styles[key] === value));
      for (const b of extensions.querySelectorAll('[data-extension]')) {
        const why = context.extensionReason(b.dataset.extension);
        b.disabled ||= !!why; if (why) b.title = why;
      }
    }
  }
  function activate() {
    if (host) for (const item of host.children) item.hidden = item !== ribbon;
    for (const item of block.parentElement?.querySelectorAll(':scope > [data-excel-active]') ?? []) delete item.dataset.excelActive;
    block.dataset.excelActive = 'true';
    update();
  }
  ribbon.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.altKey || event.target.matches('input,textarea,select') || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') { event.preventDefault(); event.stopPropagation(); context.execute(key === 'y' || event.shiftKey ? 'redo' : 'undo'); }
  });
  ribbon.addEventListener('focusout', event => { if (!ribbon.contains(event.relatedTarget)) context.leave?.(event.relatedTarget); });
  update();
  return { root: ribbon, update, activate, destroy: () => ribbon.remove() };
}
