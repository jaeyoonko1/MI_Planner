import { replaceCharacters, sliceExcelCharacters } from './excel-richtext-edit.js';
import { formatExcelResult, excelFormatNeedsDateSystem, excelTextBodyRange } from './excel-number-format.js';

export function excelEditableTextCell(cell) {
  const raw = cell.value?.type === 'text' ? cell.value.raw : cell.displayText;
  if (!cell.richText || raw === cell.displayText) return { ...cell, displayText: raw };
  const range = excelTextBodyRange(cell.displayText, raw, cell.numberFormat);
  return range ? sliceExcelCharacters(cell, ...range) : null;
}

export function replaceExcelDisplay(cell, text, numberFormat = cell.numberFormat) {
  if (!cell.richText || cell.displayText === text) return { ...cell, displayText: text };
  if (cell.value?.type === 'text') {
    const editable = excelEditableTextCell(cell);
    const range = excelTextBodyRange(text, cell.value.raw, numberFormat);
    if (editable && range) {
      const [start, end] = range;
      const suffix = replaceCharacters(editable, editable.displayText.length, editable.displayText.length, text.slice(end), { inherit: false });
      return replaceCharacters(suffix, 0, 0, text.slice(0, start), { inherit: false });
    }
    if (range) return null;
  }
  const runs = cell.richText.flat(), marks = new Set(runs.map(({ text, ...marks }) => JSON.stringify(marks)));
  if (marks.size <= 1) return replaceCharacters(cell, 0, cell.displayText.length, text);
  const start = text.indexOf(cell.displayText);
  if (!cell.displayText || start < 0 || start !== text.lastIndexOf(cell.displayText)) return null;
  let next = replaceCharacters(cell, 0, 0, text.slice(0, start));
  return replaceCharacters(next, next.displayText.length, next.displayText.length, text.slice(start + cell.displayText.length));
}

/** A view never overwrites an unverified cached display or stored formula. */
export function excelNumberDisplayCell(cell, result, separators, options) {
  if (!cell.formula && !(cell.value?.type === 'number' && cell.numberFormat)) return { cell, warning: null };
  const formatted = formatExcelResult(result, cell, separators, options);
  if (cell.formula) {
    const displayText = formatted.supported ? formatted.displayText
      : options?.showFormatError && excelFormatNeedsDateSystem(cell.numberFormat) ? '#DATE?' : String(result.value);
    return { cell: { ...cell, displayText, value: result.type === 'number' ? { type: 'number', raw: String(result.value) } : null },
      warning: formatted.supported ? null : formatted.error };
  }
  if (!formatted.supported) return { cell, warning: formatted.error };
  const next = replaceExcelDisplay(cell, formatted.displayText);
  return next ? { cell: next } : { cell, warning: '문자별 서식을 보존하기 위해 기존 표시를 유지했어요.' };
}
