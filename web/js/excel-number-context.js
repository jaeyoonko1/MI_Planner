import { inspectExcelTableBlock, readExcelTable } from './excel-table-block.js';
import { segment, joinBlocks } from './mdblocks.js';

const opener = /^(`{3,}|~{3,})mi-excel-number-context[ \t]*$/;
const maximum = 64 * 1024;
function payload(block) {
  if (block.kind !== 'code' || block.src.length > maximum) return null;
  const lines = block.src.split(/\r\n?|\n/), marker = opener.exec(lines[0]);
  if (!marker || lines.length < 3 || !new RegExp('^ {0,3}' + marker[1][0] + '{' + marker[1].length + ',}[ \\t]*$').test(lines.at(-1))) return null;
  try {
    const source = lines.slice(1, -1).join('\n'), value = JSON.parse(source);
    if (value && typeof value === 'object' && (source.match(/"(?:\\.|[^"\\])*"\s*:/g) ?? []).length !== Object.keys(value).length)
      return { ...value, ambiguous: true };
    return value;
  } catch { return null; }
}
function valid(value) {
  return value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === 3
    && value.version === 1 && typeof value.tableId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.tableId)
    && [1900, 1904].includes(value.dateSystem);
}
function find(document, tableId) {
  if (document.blocks.some(block => block.kind === 'code' && opener.test(block.src.split(/\r\n?|\n/, 1)[0])
    && typeof payload(block)?.tableId !== 'string')) return { status: 'unsupported', dateSystem: null };
  const matches = document.blocks.flatMap(block => {
    const value = payload(block); return value?.tableId === tableId ? [{ block, value }] : [];
  });
  if (!matches.length) return { status: 'empty', dateSystem: null };
  if (matches.length !== 1 || matches[0].block.src.length > maximum || !valid(matches[0].value))
    return { status: 'unsupported', dateSystem: null };
  return { status: 'ready', dateSystem: matches[0].value.dateSystem, block: matches[0].block };
}
export function readExcelNumberContext(markdown, tableId) {
  if (!readExcelTable(markdown, tableId)) return { status: 'unsupported', dateSystem: null };
  const { status, dateSystem } = find(segment(markdown), tableId);
  return { status, dateSystem };
}
export function excelNumberDisplayOptions(markdown, tableId) {
  const context = readExcelNumberContext(markdown, tableId);
  return { dateSystem: context.dateSystem ?? undefined, showFormatError: true, numberContextStatus: context.status };
}
export function replaceExcelNumberContext(markdown, tableId, dateSystem) {
  if (!readExcelTable(markdown, tableId) || ![null, 1900, 1904].includes(dateSystem)) return null;
  const document = segment(markdown), entry = find(document, tableId);
  if (entry.status === 'unsupported') return null;
  const table = document.blocks.find(block => inspectExcelTableBlock(block)?.id === tableId);
  const eol = (entry.block ?? table).src.match(/\r\n?|\n/)[0];
  if (dateSystem === null) {
    if (entry.block) entry.block.src = '';
  } else {
    const src = ['```mi-excel-number-context', JSON.stringify({ version: 1, tableId, dateSystem }), '```'].join(eol);
    if (entry.block) entry.block.src = src;
    else { document.blocks.splice(document.blocks.indexOf(table) + 1, 0, { kind: 'code', src, gap: table.gap }); table.gap = eol.repeat(2); }
  }
  const updated = joinBlocks(document), next = readExcelNumberContext(updated, tableId);
  return next.status === (dateSystem === null ? 'empty' : 'ready') ? updated : null;
}
export function copyExcelNumberContext(markdown, source, destination) {
  const old = readExcelNumberContext(markdown, source.id), next = readExcelNumberContext(markdown, destination.id);
  if (source.id === destination.id || old.status === 'unsupported' || next.status !== 'empty') return null;
  return old.status === 'empty' ? markdown : replaceExcelNumberContext(markdown, destination.id, old.dateSystem);
}
export function isExcelNumberContextMetadata(markdown, block) {
  const value = payload(block);
  return !!valid(value) && block.src.length <= maximum && readExcelNumberContext(markdown, value.tableId).status === 'ready';
}

/** Delete an explicit whole-table selection, keeping unrelated and unsupported source bytes. */
export function removeExcelNumberTable(markdown, tableId) {
  if (!readExcelTable(markdown, tableId)) return null;
  const context = readExcelNumberContext(markdown, tableId);
  const next = context.status === 'ready' ? replaceExcelNumberContext(markdown, tableId, null) : markdown;
  if (next === null) return null;
  const document = segment(next), index = document.blocks.findIndex(block => inspectExcelTableBlock(block)?.table?.id === tableId);
  if (index < 0) return null;
  const block = document.blocks[index];
  if (index > 0) document.blocks[index - 1].gap += block.gap;
  else document.pre += block.gap;
  document.blocks.splice(index, 1);
  return joinBlocks(document);
}
