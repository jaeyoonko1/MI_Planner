import { inspectExcelTableBlock, isExcelTableId, readExcelTable } from "./excel-table-block.js";

const prefix = "<!-- mi-excel-visibility ";
const limit = 80 * 1024;
const error = () => ({ error: "visibility" });

function scan(markdown, id) {
  const parts = markdown.split(/(\r\n?|\n)/);
  const comments = [], tables = [];
  let offset = 0, start = 0, close, inComment = false, tableFence = false;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i], eol = parts[i+1] ?? "", end = offset + line.length;
    if (close) {
      if (close.test(line)) {
        if (tableFence) {
          const info = inspectExcelTableBlock({kind:"code",src:markdown.slice(start,end)});
          if (info?.id === id) tables.push({start,supported:Boolean(info.table)});
        }
        close = null;
      }
    } else if (inComment) {
      inComment = !line.includes("-->");
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open) {
        const marker = open[1];
        start = offset;
        tableFence = line.slice(marker.length).trimEnd() === "mi-excel-table" && line.startsWith(marker);
        close = new RegExp("^ {0,3}" + marker[0] + "{" + marker.length + ",}[ \\t]*$");
      } else if (line.trimStart().startsWith("<!--")) {
        const trimmed = line.trimStart();
        inComment = !line.includes("-->");
        if (trimmed.startsWith(prefix + id) && /\s|^$/.test(trimmed.charAt(prefix.length + id.length)))
          comments.push({src:line,start:offset,end,eol});
      }
    }
    offset = end + eol.length;
  }
  return {tables,comments,eol:parts[1] || "\n"};
}

function inspect(markdown, table) {
  const {tables,comments,eol} = scan(markdown, table.id);
  if (tables.length !== 1 || !tables[0].supported) return error();
  if (comments.length > 1) return error();
  const comment = comments[0];
  const result = { eol, start: tables[0].start, comment, hiddenRowIds: [], hiddenColumnIds: [] };
  if (!comment) return result;
  const header = prefix + table.id + " ";
  const { src } = comment;
  if (src.length > limit || !src.startsWith(header) || !src.endsWith(" -->") || /[\r\n]/.test(src)) return error();
  let data;
  try { data = JSON.parse(src.slice(header.length, -4)); } catch { return error(); }
  if (!Array.isArray(data) || data.length !== 3 || data[0] !== 1) return error();
  const valid = (ids, allowed) => Array.isArray(ids) && ids.length < allowed.size &&
    new Set(ids).size === ids.length && ids.every(id => isExcelTableId(id) && allowed.has(id));
  if (!valid(data[1], new Set(table.rows.map(row => row.id))) || !valid(data[2], new Set(table.columns))) return error();
  const rowIds = table.rows.map(row => row.id);
  for (const [r, row] of table.rows.entries()) for (const [c, cell] of row.cells.entries()) {
    if (!(cell?.rowSpan > 1 || cell?.colSpan > 1)) continue;
    for (const [span, start, axis, hidden] of [[cell?.rowSpan ?? 1, r, rowIds, data[1]],
      [cell?.colSpan ?? 1, c, table.columns, data[2]]]) {
      const band = axis.slice(start, start + span);
      if (band.some(id => hidden.includes(id)) && !band.every(id => hidden.includes(id))) return error();
    }
  }
  return { ...result, hiddenRowIds: data[1], hiddenColumnIds: data[2] };
}

export function readExcelVisibility(markdown, table) {
  const { error, hiddenRowIds, hiddenColumnIds } = inspect(markdown, table);
  return error ? { error } : { hiddenRowIds, hiddenColumnIds };
}

export function isExcelVisibilityMetadata(markdown, block) {
  const match = /^<!-- mi-excel-visibility ([A-Za-z0-9][A-Za-z0-9_-]{0,63}) .+ -->$/.exec(block.src);
  if (!match) return false;
  const table = readExcelTable(markdown, match[1]);
  return !!table && !readExcelVisibility(markdown, table).error;
}

export function writeExcelVisibility(markdown, table, rows, columns) {
  const info = inspect(markdown, table);
  if (info.error) return info;
  const { eol, comment, start } = info;
  let updated = markdown;
  if (!rows.length && !columns.length) {
    if (comment) updated = markdown.slice(0,comment.start) + markdown.slice(comment.end + comment.eol.length);
  } else {
    const src = prefix + table.id + " " + JSON.stringify([1,rows,columns]) + " -->";
    updated = comment ? markdown.slice(0,comment.start) + src + markdown.slice(comment.end)
      : markdown.slice(0,start) + src + eol + markdown.slice(start);
  }
  return readExcelVisibility(updated, table).error ? error() : { markdown: updated };
}

export function removeExcelVisibility(markdown, table) {
  return writeExcelVisibility(markdown, table, [], []);
}

export function copyExcelVisibility(markdown, source, destination) {
  if (source.id === destination.id || source.rows.length !== destination.rows.length ||
    source.columns.length !== destination.columns.length) return error();
  const old = readExcelVisibility(markdown, source);
  const next = inspect(markdown, destination);
  if (old.error || next.error || next.comment) return error();
  const rowIds = new Set(old.hiddenRowIds), columnIds = new Set(old.hiddenColumnIds);
  return writeExcelVisibility(markdown, destination,
    destination.rows.filter((_, i) => rowIds.has(source.rows[i].id)).map(row => row.id),
    destination.columns.filter((_, i) => columnIds.has(source.columns[i])));
}
