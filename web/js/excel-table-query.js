// View and edit operations always resolve the current document's unambiguous table.
import { editExcelCell, inspectExcelTableBlock, readExcelTable, reorderExcelRows, replaceExcelTable } from "./excel-table-block.js";
import { calculateExcelTable, excelCalculatedDisplay, excelFormulaSource, MAX_EXCEL_FORMULA_LENGTH } from "./excel-formula.js";
import { segment, joinBlocks } from "./mdblocks.js";
import { excelNumberDisplayCell } from "./excel-number-presentation.js";
import { excelNumberDisplayOptions } from "./excel-number-context.js";
import { replaceCharacterMatches } from "./excel-richtext-edit.js";
import { isExcelNumber } from "./paste-excel.js";

const collator = new Intl.Collator("ko-KR", { numeric: false, sensitivity: "variant" });
const rank = { number: 0, text: 1, error: 2, blank: 3 };
const budget = 4 * 1024 * 1024;
const fail = message => { throw new Error(message); };
const key = (rowId, columnId) => rowId + "/" + columnId;

function literalPattern(text, sensitive) {
  if (typeof text !== "string" || !text.length || text.length > 4096) fail("검색어는 1~4096자로 입력하세요.");
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(literal, sensitive ? "gu" : "giu");
}
function matcher(text, whole, sensitive) {
  const pattern = literalPattern(text, sensitive);
  return function matches(value) {
    pattern.lastIndex = 0;
    const hit=pattern.exec(value);
    return hit !== null && (!whole || (pattern.lastIndex === value.length && hit.index === 0));
  };
}

function snapshot(state, view = {}) {
  const table = readExcelTable(state.markdown, state.tableId);
  if (!table) fail("현재 표를 확인할 수 없습니다.");
  const calc = calculateExcelTable(table);
  const displayOptions = state.displayOptions ?? excelNumberDisplayOptions(state.markdown, table.id);
  const groups = [], covered = new Set();
  for (let r = 0, end = -1; r < table.rows.length; r++) {
    if (r > end) groups.push([]);
    groups.at(-1).push(r);
    table.rows[r].cells.forEach((cell,c) => {
      if (!cell) return;
      const bottom = r + (cell.rowSpan ?? 1);
      end = Math.max(end, bottom - 1);
      for (let y = r; y < bottom; y++)
        for (let x = c; x < c + (cell.colSpan ?? 1); x++)
          if (y !== r || x !== c) covered.add(y * table.columns.length + x);
    });
  }
  function display(r,c) {
    const cell = table.rows[r].cells[c];
    if (!cell?.formula && !(cell?.value?.type === "number" && cell.numberFormat)) return cell?.displayText ?? "";
    return excelNumberDisplayCell(cell, calc.getCell(r,c), table.numberSeparators, displayOptions).cell.displayText;
  }
  const filters = (view.filters ?? []).map(f => {
    const c = table.columns.indexOf(f.columnId);
    // A deleted filter column must never widen the editable scope.
    if (c < 0) return () => false;
    if (f.condition === "blank" || f.condition === "error") return r => calc.getCell(r,c).type === f.condition;
    const match = matcher(f.text, f.whole, f.caseSensitive);
    return r => match(display(r,c));
  });
  const hiddenRows = new Set(state.hiddenRowIds ?? []);
  const hiddenColumns = new Set(state.hiddenColumnIds ?? []);
  const filteredRowIds = [], visible = new Set();
  for (const group of groups) {
    const included = (view.header !== false && group[0] === 0) || group.some(r => filters.every(test => test(r)));
    for (const r of group) {
      const id = table.rows[r].id;
      if (!included) filteredRowIds.push(id);
      if (included && !hiddenRows.has(id)) visible.add(r);
    }
  }
  return { table, calc, groups, covered, visible, display, filteredRowIds, hiddenRows, hiddenColumns };
}

export function queryView(state, view) {
  const { table, visible, filteredRowIds, hiddenRows, hiddenColumns } = snapshot(state,view);
  const sourceRows = [...visible];
  const sourceColumns = table.columns.flatMap((id,c)=>hiddenColumns.has(id) ? [] : [c]);
  return { sourceRows, sourceColumns, projected: sourceRows.length !== table.rows.length || sourceColumns.length !== table.columns.length,
    visibleRowIds:sourceRows.map(r=>table.rows[r].id),
    visibleColumnIds:sourceColumns.map(c=>table.columns[c]), filteredRowIds,
    hiddenRowIds:table.rows.map(row=>row.id).filter(id=>hiddenRows.has(id)),
    hiddenColumnIds:table.columns.filter(id=>hiddenColumns.has(id)) };
}

export function sortQueryRows(state, keys, { header = true } = {}) {
  const { table, calc, groups } = snapshot(state);
  if (!Array.isArray(keys) || !keys.length || new Set(keys.map(k=>k.columnId)).size !== keys.length) fail("정렬 열을 중복 없이 선택하세요.");
  const columns = keys.map(({columnId,direction}) => {
    const c = table.columns.indexOf(columnId);
    if (c < 0 || ![1,-1].includes(direction)) fail("정렬 기준을 확인하세요.");
    return c;
  });
  const pinned = header ? groups.shift() : [];
  const sorted = groups.map(group=>({group, values:columns.map(c=>calc.getCell(group[0],c))})).sort((a,b)=>{
    for (let i=0;i<keys.length;i++) {
      const x=a.values[i], y=b.values[i];
      if (x.type !== y.type) return rank[x.type]-rank[y.type];
      const order = x.type === "number" ? x.value-y.value : collator.compare(x.value ?? x.code ?? "",y.value ?? y.code ?? "");
      if (order) return order*keys[i].direction;
    }
    return 0;
  });
  const ids = [...pinned,...sorted.flatMap(entry=>entry.group)].map(r=>table.rows[r].id);
  if (ids.every((id,r)=>id===table.rows[r].id)) return state.markdown;
  const result = reorderExcelRows(table,ids);
  if (!result) fail("병합 또는 수식 참조 범위를 유지할 수 없는 순서입니다.");
  return replaceExcelTable(state.markdown,table.id,result);
}

function coordinates(state, snap, scope) {
  const { table, visible, covered } = snap;
  let range = { r0:0,r1:table.rows.length-1,c0:0,c1:table.columns.length-1 };
  let ids = null;
  if (scope === "selection") {
    if ((state.rowId != null && !Array.from(visible).some(r=>table.rows[r].id===state.rowId)) ||
      (state.columnId != null && (!table.columns.includes(state.columnId) || snap.hiddenColumns.has(state.columnId)))) return [];
    if (Array.isArray(state.targets)) ids = new Set(state.targets.map(t=>key(t.rowId,t.columnId)));
    else {
      range=state.range;
      if (!range || !["r0","r1","c0","c1"].every(k=>Number.isInteger(range[k])) ||
        range.r0<0 || range.c0<0 || range.r1>=table.rows.length || range.c1>=table.columns.length ||
        range.r0>range.r1 || range.c0>range.c1) fail("선택 범위를 다시 확인하세요.");
    }
  } else if (scope !== "table") fail("조회 범위를 확인하세요.");
  const cells=[];
  for (const r of visible) {
    if (r<range.r0 || r>range.r1) continue;
    for (let c=range.c0;c<=range.c1;c++) {
      const rowId=table.rows[r].id, columnId=table.columns[c];
      const cell = table.rows[r].cells[c];
      if (snap.hiddenColumns.has(columnId) || covered.has(r*table.columns.length+c) || (ids && !ids.has(key(rowId,columnId)))) continue;
      if (cell?.rowSpan > 1 && table.rows.slice(r,r+cell.rowSpan).some(row=>snap.hiddenRows.has(row.id))) continue;
      if (cell?.colSpan > 1 && table.columns.slice(c,c+cell.colSpan).some(id=>snap.hiddenColumns.has(id))) continue;
      let n=c+1, col="";
      while (n) { n--; col=String.fromCharCode(65+n%26)+col; n=Math.floor(n/26); }
      cells.push({r,c,rowId,columnId,address:col+(r+1)});
    }
  }
  return cells;
}

export function queryTargets(state, view, {address, condition, scope="table"}) {
  const snap=snapshot(state,view);
  const cells=coordinates(state,snap,scope);
  if (address !== undefined) {
    const match=/^([a-z]{1,2})([1-9]\d{0,3})(?::([a-z]{1,2})([1-9]\d{0,3}))?$/i.exec(address.trim());
    if (!match) fail("A1 또는 A1:B5 형식으로 입력하세요.");
    const col=name=>Array.from(name.toUpperCase()).reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1;
    const r0=Number(match[2])-1, r1=Number(match[4]??match[2])-1;
    const c0=col(match[1]), c1=col(match[3]??match[1]);
    if (Math.max(r0,r1)>=snap.table.rows.length || Math.max(c0,c1)>=snap.table.columns.length) return [];
    return cells.filter(({r,c})=>r>=Math.min(r0,r1) && r<=Math.max(r0,r1) && c>=Math.min(c0,c1) && c<=Math.max(c0,c1));
  }
  if (!["blank","number","text","formula","error"].includes(condition)) fail("이동 주소 또는 조건을 선택하세요.");
  return cells.filter(({r,c}) =>
    condition==="formula" ? Boolean(snap.table.rows[r].cells[c]?.formula) : snap.calc.getCell(r,c).type===condition);
}

function replacementFor(cell,source,before,after,table,pattern,replacement) {
  if (source==="formula") return after.startsWith("=") && after.length<=MAX_EXCEL_FORMULA_LENGTH
    ? {displayText:"",value:null,formulaSource:after} : null;
  if (cell?.formula) return null;
  let patch;
  if (cell?.value?.type==="number") {
    if (source!=="raw" || !isExcelNumber(after)) return null;
    const format = cell.numberFormat;
    if (format && !/^(?:General|0|#,##0)(?:\.0{1,10})?%?$/i.test(format)) return null;
    patch = {displayText:excelCalculatedDisplay({type:"number",value:Number(after)},cell,table.numberSeparators),value:{type:"number",raw:after}};
  } else {
    if (cell?.value && cell.value.raw!==cell.displayText) return null;
    patch = { displayText:after, value:cell?.value ? {type:"text",raw:after} : null };
  }
  if (!cell?.richText) return patch;
  if (cell.displayText !== before || patch.displayText !== after) return null;
  const runText = cell.richText.map(line=>line.map(run=>run.text).join("")).join("\n");
  if (runText !== before) return null;
  return { ...patch, richText: replaceCharacterMatches(cell,before.matchAll(pattern),replacement) };
}

export function previewQuery(state, view={}, options) {
  const {source,find,replacement="",scope="table",whole=false,caseSensitive=false}=options;
  if (!["display","raw","formula","body"].includes(source) || typeof replacement!=="string" || replacement.length>4096)
    fail("검색 대상과 바꿀 값을 확인하세요.");
  const match=matcher(find,whole,caseSensitive);
  const pattern=literalPattern(find,caseSensitive);
  const hits=[];
  let size=0;
  function record(target,before,edit) {
    if (!match(before)) return;
    const after=before.replace(pattern,()=>{
      size+=replacement.length;
      if (size>budget) fail("바꿀 목록이 너무 큽니다. 선택 범위를 줄이세요.");
      return replacement;
    });
    const patch=before===after ? null : edit(after);
    hits.push({...target,before,after,editable:Boolean(patch) && before!==after,patch});
  }
  if (source==="body") {
    if (scope!=="table") fail("본문 검색은 문서의 문단·제목·목록 전체에 적용합니다.");
    const doc=segment(state.markdown);
    let offset=doc.pre.length;
    doc.blocks.forEach((entry,block)=>{
      const {kind,src,gap}=entry;
      const writable=["p","h","list"].includes(kind);
      if (!inspectExcelTableBlock(entry)?.table && !state.isQueryMetadata?.(entry) && match(src)) {
        for (const m of src.matchAll(pattern)) {
          size+=replacement.length;
          if (size>budget || hits.length>=10000) fail("결과가 너무 많습니다. 검색어를 좁혀 주세요.");
          hits.push({block,offset:offset+m.index,start:m.index,before:m[0],after:replacement,
            editable:writable && m[0]!==replacement,address:"본문 "+(block+1)+" · "+(m.index+1)+"자"});
        }
      }
      offset+=src.length+gap.length;
    });
  } else {
    const snap=snapshot(state,view);
    for (const target of coordinates(state,snap,scope)) {
      const {r,c}=target, cell=snap.table.rows[r].cells[c];
      if (source==="formula" && !cell?.formula) continue;
      if (source==="raw" && !cell?.value) continue;
      const before=source==="formula" ? excelFormulaSource(snap.table,cell.formula) :
        source==="raw" ? cell.value.raw : snap.display(r,c);
      record(target,before,after=>replacementFor(cell,source,before,after,snap.table,pattern,replacement));
    }
  }
  return {expected:state.markdown,tableId:state.tableId,view:structuredClone(view),options:structuredClone(options),hits};
}

// Recompute against live visibility and selection before building one document revision.
function* applySteps(state,view,plan,only) {
  if (state.editing || state.markdown!==plan.expected || state.tableId!==plan.tableId ||
    JSON.stringify(view??{})!==JSON.stringify(plan.view)) return null;
  const fresh=previewQuery(state,view,plan.options);
  if (JSON.stringify(fresh.hits)!==JSON.stringify(plan.hits)) return null;
  const hits=fresh.hits.filter((h,i)=>h.editable && (only===undefined || i===only));
  if (!hits.length) return null;
  if (plan.options.source==="body") {
    const doc=segment(state.markdown);
    const fragments=new Map();
    for (const h of hits) {
      const src=doc.blocks[h.block].src;
      if (!fragments.has(h.block)) fragments.set(h.block,{parts:[],end:0});
      const item=fragments.get(h.block);
      item.parts.push(src.slice(item.end,h.start),h.after);
      item.end=h.start+h.before.length;
    }
    for (const [index,{parts,end}] of fragments) {
      doc.blocks[index].src=parts.join("")+doc.blocks[index].src.slice(end);
    }
    const result=joinBlocks(doc);
    const protectedBlocks = blocks => blocks.filter(b=>!["p","h","list"].includes(b.kind)).map(b=>[b.kind,b.src]);
    if (JSON.stringify(protectedBlocks(doc.blocks))!==JSON.stringify(protectedBlocks(segment(result).blocks))) return null;
    return result;
  }
  let table=readExcelTable(state.markdown,state.tableId);
  for (const h of hits) {
    table=editExcelCell(table,h.rowId,h.columnId,h.patch);
    if (!table) return null;
    yield;
  }
  return replaceExcelTable(plan.expected,plan.tableId,table);
}

export function applyQuery(state,view,plan,only) {
  const steps=applySteps(state,view,plan,only);
  let part=steps.next();
  while (!part.done) part=steps.next();
  return part.value;
}

// A large batch can yield between immutable edits. No intermediate revision is published.
export async function applyQueryAsync(state,view,plan,only,active=()=>true) {
  const steps=applySteps(state,view,plan,only);
  let start=performance.now();
  for (let part=steps.next();;part=steps.next()) {
    if (!active()) return null;
    if (part.done) return part.value;
    if (performance.now()-start>=16) {
      await new Promise(resolve=>setTimeout(resolve,0));
      start=performance.now();
    }
  }
}
