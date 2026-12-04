import { isExcelTableId } from "./excel-table-block.js";
import { readExcelVisibility, writeExcelVisibility } from "./excel-table-visibility.js";
export { readExcelVisibility, copyExcelVisibility, removeExcelVisibility, writeExcelVisibility } from "./excel-table-visibility.js";

const fail = error => ({ error });
const rowsOf = table => table.rows.map(row => row.id);
const location = (table,r,c) => ({rowId:table.rows[r].id,columnId:table.columns[c]});
const sameIds = (a,b) => Array.isArray(a) && a.length === b.length && a.every((id,i) => id === b[i]);
const crosses = (a,b) => a.r0 <= b.r1 && b.r0 <= a.r1 && a.c0 <= b.c1 && b.c0 <= a.c1;

function touchesMerge(table, area) {
  return table.rows.some((row,r) => row.cells.some((cell,c) => {
    const h = cell?.rowSpan ?? 1, w = cell?.colSpan ?? 1;
    return (h > 1 || w > 1) && crosses(area,{r0:r,r1:r+h-1,c0:c,c1:c+w-1});
  }));
}

function visibilityChange(state, command, view, targets) {
  const {table, markdown} = state;
  const byRow = command.axis === "row";
  if (!byRow && command.axis !== "column") return fail("axis");
  const ids = byRow ? rowsOf(table) : table.columns;
  const selected = byRow ? targets.rowIds : targets.columnIds;
  const hidden = new Set(byRow ? view.hiddenRowIds : view.hiddenColumnIds);
  if (command.kind === "showAll") hidden.clear();
  else for (const id of selected) {
    if (command.kind === "hide") hidden.add(id);
    else hidden.delete(id);
  }
  if (hidden.size === ids.length) return fail("last");
  if (command.kind === "hide") {
    const visible = byRow ? state.visibleRowIds : state.visibleColumnIds;
    if (!Array.isArray(visible) || selected.some(id => !visible.includes(id))) return fail("projection");
  }
  // A partially hidden merge cannot retain a single visible anchor.
  for (const [r,row] of table.rows.entries()) for (const [c,cell] of row.cells.entries()) {
    const span = byRow ? cell?.rowSpan : cell?.colSpan;
    if (span > 1) {
      const start = byRow ? r : c, band = ids.slice(start,start+span);
      if (band.some(id=>hidden.has(id)) && !band.every(id=>hidden.has(id))) return fail("merge");
    }
  }
  const updated = ids.filter(id => hidden.has(id));
  const result = writeExcelVisibility(markdown,table,byRow ? updated : view.hiddenRowIds,
    byRow ? view.hiddenColumnIds : updated);
  return { ...result, targets: command.kind === "showAll" ? {
    rowIds: byRow ? view.hiddenRowIds : [], columnIds: byRow ? [] : view.hiddenColumnIds
  } : targets };
}

function shift(table, range, direction, ids) {
  const horizontal = direction === "left" || direction === "right";
  const insert = direction === "right" || direction === "down";
  const axis = horizontal ? "column" : "row";
  const start = horizontal ? range.c0 : range.r0;
  const count = (horizontal ? range.c1 : range.r1) - start + 1;
  const end = horizontal ? table.columns.length : table.rows.length;
  const next = structuredClone(table);
  if (insert) {
    const original = horizontal ? table.columns : rowsOf(table);
    if (!Array.isArray(ids) || ids.length !== count || !ids.every(isExcelTableId) ||
        new Set([...original,...ids]).size !== end + count) return fail("ids");
    const height = table.rows.length + (horizontal ? 0 : count);
    const width = table.columns.length + (horizontal ? count : 0);
    if (height > 1000 || width > 60 || width * height > 10000) return fail("limit");
    if (horizontal) {
      next.columns.push(...ids);
      for (const row of next.rows) row.cells.push(...Array(count).fill(null));
    } else for (const id of ids) next.rows.push({id,cells:Array(width).fill(null)});
  }
  const referenceMap = [];
  const laneStart = horizontal ? range.r0 : range.c0;
  const laneEnd = horizontal ? range.r1 : range.c1;
  for (let lane = laneStart; lane <= laneEnd; lane++) {
    for (let pos = start; pos < end + (insert ? count : 0); pos++) {
      const r = horizontal ? lane : pos, c = horizontal ? pos : lane;
      const source = pos + (insert ? -count : count);
      next.rows[r].cells[c] = source >= start && source < end
        ? structuredClone(table.rows[horizontal ? lane : source].cells[horizontal ? source : lane]) : null;
      if (pos < end) {
        const dest = pos + (insert ? count : -count);
        referenceMap.push({from:location(table,r,c),to:dest < start ? null :
          location(next,horizontal ? lane : dest,horizontal ? dest : lane)});
      }
    }
  }
  return {table:next,referenceMap,axisChanges:{axis,added:insert ? [...ids] : [],removed:[]}};
}

function fill(table, range, command) {
  const vertical = ["up","down"].includes(command.direction);
  const forward = ["down","right"].includes(command.direction);
  const edge = vertical ? (forward ? range.r0 : range.r1) : (forward ? range.c0 : range.c1);
  const next = structuredClone(table), copies = [], seriesCells = [];
  if (command.kind === "series" && !Number.isFinite(command.step)) return fail("series");
  for (let r=range.r0; r<=range.r1; r++) for (let c=range.c0; c<=range.c1; c++) {
    const y = vertical ? edge : r, x = vertical ? c : edge;
    if (r === y && c === x) continue;
    const cell = structuredClone(table.rows[y].cells[x]);
    if (command.kind === "series") {
      if (cell?.value?.type !== "number" || cell.formula) return fail("series");
      const n = Number(cell.value.raw) + command.step * Math.abs((vertical ? r : c) - edge);
      if (!Number.isFinite(n)) return fail("series");
      cell.value = {type:"number",raw:String(n)};
      cell.displayText = cell.value.raw;
      delete cell.richText;
      seriesCells.push(location(next,r,c));
    } else if (cell?.formula) copies.push({from:location(table,y,x),to:location(next,r,c)});
    next.rows[r].cells[c] = cell;
  }
  return {table:next,referenceMap:[],formulaCopies:copies,seriesCells};
}

export function previewExcelOperation(state, command) {
  const {table,range} = state;
  if (state.editing) return fail("editing");
  if (table && table.id === state.tableId && command.kind === "show" && command.ids) {
    const view = readExcelVisibility(state.markdown,table);
    if (view.error) return view;
    const byRow = command.axis === "row";
    const hidden = byRow ? view.hiddenRowIds : view.hiddenColumnIds;
    if (!Array.isArray(command.ids) || !command.ids.length || !command.ids.every(id=>hidden.includes(id))
        || new Set(command.ids).size !== command.ids.length) return fail("range");
    return visibilityChange(state,command,view,{
      rowIds:byRow ? command.ids : [], columnIds:byRow ? [] : command.ids
    });
  }
  if (table && table.id === state.tableId && command.kind === "showAll") {
    const view = readExcelVisibility(state.markdown,table);
    return view.error ? view : visibilityChange(state,command,view,{rowIds:[],columnIds:[]});
  }
  if (!table || table.id !== state.tableId || !range || (state.ranges && state.ranges.length !== 1) ||
      ![range.r0,range.r1,range.c0,range.c1].every(Number.isInteger) ||
      range.r0 < 0 || range.c0 < 0 || range.r1 < range.r0 || range.c1 < range.c0 ||
      range.r1 >= table.rows.length || range.c1 >= table.columns.length) return fail("range");
  const rows = rowsOf(table), columns = table.columns;
  const targets = {rowIds:rows.slice(range.r0,range.r1+1),columnIds:columns.slice(range.c0,range.c1+1)};
  if (!sameIds(state.targets?.rowIds,targets.rowIds) || !sameIds(state.targets?.columnIds,targets.columnIds))
    return fail("range");
  const cells = new Set(state.targets.cells?.map(({rowId,columnId}) => JSON.stringify([rowId,columnId])));
  if (cells.size !== targets.rowIds.length * targets.columnIds.length ||
      !targets.rowIds.every(rowId => targets.columnIds.every(columnId => cells.has(JSON.stringify([rowId,columnId])))))
    return fail("range");
  const view = readExcelVisibility(state.markdown,table);
  if (view.error) return view;
  if (["hide","show","showAll"].includes(command.kind)) return visibilityChange(state,command,view,targets);
  const area = {...range};
  const horizontal = ["left","right"].includes(command.direction);
  if (command.kind === "insert" || command.kind === "delete") {
    if (!(command.kind === "insert" ? ["down","right"] : ["up","left"]).includes(command.direction)) return fail("direction");
    if (horizontal) area.c1 = columns.length-1;
    else area.r1 = rows.length-1;
  } else if (command.kind === "autoHeight") {
    area.c0 = 0; area.c1 = columns.length-1;
  } else if (!["fill","series"].includes(command.kind) || !["up","down","left","right"].includes(command.direction))
    return fail("direction");
  const affected = {rowIds:rows.slice(area.r0,area.r1+1),columnIds:columns.slice(area.c0,area.c1+1)};
  const visible = (ids,shown,hidden) => Array.isArray(shown) && ids.every(id=>shown.includes(id) && !hidden.includes(id));
  if (!visible(affected.rowIds,state.visibleRowIds,view.hiddenRowIds) ||
      !visible(affected.columnIds,state.visibleColumnIds,view.hiddenColumnIds)) return fail("projection");
  if (touchesMerge(table,area)) return fail("merge");
  let result;
  if (command.kind === "autoHeight") {
    const next = structuredClone(table);
    for (let r=area.r0; r<=area.r1; r++) {
      delete next.rows[r].height;
      for (const cell of next.rows[r].cells) if (cell) delete cell.height;
    }
    result = {table:next,referenceMap:[]};
  } else if (["insert","delete"].includes(command.kind)) result = shift(table,range,command.direction,command.ids);
  else result = fill(table,range,command);
  if (result.error) return result;
  if (result.table.version === 2 && !result.table.rows.some(row=>row.cells.some(cell=>cell?.formula)))
    result.table.version = 1;
  return {...result,targets:affected};
}

function snapshot(state) {
  return JSON.stringify([state.markdown,state.tableId,state.rowId,state.columnId,state.range,state.targets,
    state.ranges,state.editing,state.visibleRowIds,state.visibleColumnIds]);
}

export async function applyExcelOperation(context, expectedState, command) {
  const expected = snapshot(expectedState);
  const state = context.getState();
  if (!state || snapshot(state) !== expected) return fail("stale");
  const result = previewExcelOperation(state,command);
  if (result.error) return result;
  const prepared = result.table ? await context.prepareOperation?.(state,result) : result;
  if (!prepared || prepared.error || typeof prepared.markdown !== "string") return prepared?.error ? prepared : fail("prepare");
  if (snapshot(context.getState() ?? {}) !== expected) return fail("stale");
  if (prepared.markdown === state.markdown) return {unchanged:true};
  const committed = await context.commit(prepared.markdown,{expected:state.markdown,label:"Excel 표 작업"});
  if (committed === false) return fail("stale");
  return committed?.error ? committed : {ok:true};
}
