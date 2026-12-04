import { readExcelTable } from './excel-table-block.js';
import { readExcelNumberContext, isExcelNumberContextMetadata } from './excel-number-context.js';
import { excelFormatNeedsDateSystem } from './excel-number-format.js';
import { mdToHtml } from './mdconv.js';

/** Keep existing cell anchors/focus and canonical source while re-projecting display only. */
export function refreshExcelNumberViews(root, markdown) {
  for (const block of root.querySelectorAll('[data-raw][data-k="code"]')) {
    const supported = isExcelNumberContextMetadata(markdown, { kind: 'code', src: block.dataset.src });
    if (supported) {
      const payload = JSON.parse(block.dataset.src.split(/\r\n?|\n/).slice(1, -1).join('\n'));
      block.textContent = `날짜 체계 ${payload.dateSystem} · 표별 명시 설정`;
      block.hidden = false; block.dataset.numberMetadata = 'true';
    } else if (block.dataset.numberMetadata) {
      const pre = document.createElement('pre'), code = document.createElement('code');
      code.textContent = block.dataset.src; pre.append(code); block.replaceChildren(pre);
      block.hidden = false; delete block.dataset.numberMetadata;
    }
  }
  for (const block of root.querySelectorAll('[data-excel-id][data-raw]')) {
    if (block.querySelector('textarea.note-excel-field,.note-excel-rich-field')) continue;
    const table = readExcelTable(markdown, block.dataset.excelId);
    if (!table) continue;
    const context = readExcelNumberContext(markdown, table.id), signature = block.dataset.src + '\0' + JSON.stringify(context);
    if (block._numberViewSignature === signature) continue;
    const template = document.createElement('template'); template.innerHTML = mdToHtml(block.dataset.src, undefined, false, markdown);
    const formatWarning = template.content.querySelector('.note-excel-grid')?.dataset.excelNumberWarning;
    for (const cell of block.querySelectorAll(':scope > table td[data-excel-row]')) {
      const next = template.content.querySelector(`[data-excel-row="${CSS.escape(cell.dataset.excelRow)}"][data-excel-column="${CSS.escape(cell.dataset.excelColumn)}"]`);
      if (next && next.innerHTML !== cell.innerHTML) cell.replaceChildren(...next.childNodes);
    }
    let notice = block.querySelector(':scope > .excel-number-notice');
    const dates = table.rows.some(row => row.cells.some(cell => excelFormatNeedsDateSystem(cell?.numberFormat)));
    const message = context.status === 'unsupported' ? '날짜 체계 기록을 확인할 수 없어 날짜를 해석하지 않았어요. 일반 숫자 편집은 계속할 수 있어요.'
      : dates && context.dateSystem === null ? '날짜 체계 미상 · 기존 표시 문자열만 보존하며 수식 날짜는 #DATE?로 표시해요. 숫자 표시 형식에서 1900/1904를 직접 선택하세요.'
      : formatWarning ? `${formatWarning} 원래 값과 기존 표시 문자열을 보존했어요. 숫자 표시 형식을 확인하세요.` : '';
    if (message && !notice) {
      notice = document.createElement('div'); notice.className = 'excel-number-notice'; notice.setAttribute('role', 'status');
      notice.contentEditable = 'false'; block.append(notice);
    }
    if (notice) { notice.textContent = message; notice.hidden = !message; }
    block._numberViewSignature = signature;
  }
}
