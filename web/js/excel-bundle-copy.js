import { copyExcelTable, readExcelTable, serializeExcelTable, inspectExcelTableBlock } from './excel-table-block.js';
import { copyExcelChart, insertExcelChart, inspectExcelChartBlock } from './excel-chart-block.js';
import { copyExcelConditional, readExcelConditional, replaceExcelConditional } from './excel-conditional-block.js';
import { segment, joinBlocks } from './mdblocks.js';
import { copyExcelNumberContext } from './excel-number-context.js';
import { copyExcelVisibility } from './excel-table-visibility.js';

export function copyExcelBundle(markdown, tableId, newId = () => crypto.randomUUID()) {
  const source = readExcelTable(markdown, tableId);
  if (!source) return null;
  const conditional = readExcelConditional(markdown, tableId);
  if (conditional.status === 'unsupported') return null;
  const copy = copyExcelTable(source, markdown, { id: newId(), rowIds: source.rows.map(newId), columnIds: source.columns.map(newId) });
  if (!copy) return null;
  const document = segment(markdown);
  const index = document.blocks.findIndex(block => inspectExcelTableBlock(block)?.id === tableId);
  const anchor = document.blocks[index], eol = anchor.src.match(/\r\n?|\n/)[0];
  const serialized = serializeExcelTable(copy, eol);
  if (!serialized) return null;
  document.blocks.splice(index + 1, 0, { kind: 'code', src: serialized, gap: anchor.gap }); anchor.gap = eol.repeat(2);
  let next = joinBlocks(document);
  next = copyExcelNumberContext(next, source, copy);
  if (!next) return null;
  const visibility = copyExcelVisibility(next, source, copy);
  if (visibility.error) return null;
  next = visibility.markdown;
  if (conditional.definition) {
    const rules = copyExcelConditional(conditional.definition, source, copy, newId);
    next = rules && replaceExcelConditional(next, copy.id, rules.rules);
    if (!next) return null;
  }
  const rows = new Map(source.rows.map((row, i) => [row.id, copy.rows[i].id]));
  const columns = new Map(source.columns.map((id, i) => [id, copy.columns[i]]));
  for (const block of segment(markdown).blocks) {
    const chart = inspectExcelChartBlock(block)?.definition;
    if (chart?.source.tableId !== tableId) continue;
    const duplicate = copyExcelChart(chart, { id: newId(), tableId: copy.id, rows, columns }, next);
    next = duplicate && insertExcelChart(next, duplicate);
    if (!next) return null;
  }
  return { markdown: next, table: copy };
}
