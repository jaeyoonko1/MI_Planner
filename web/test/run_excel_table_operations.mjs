import assert from "node:assert/strict";
import test from "node:test";
import { serializeExcelTable, readExcelTable, replaceExcelTable } from "../js/excel-table-block.js";
import { previewExcelOperation, applyExcelOperation, readExcelVisibility, copyExcelVisibility,
  removeExcelVisibility } from "../js/excel-table-operations.js";

const number = n => ({ value: { type: "number", raw: String(n) }, displayText: String(n) });
function fixture() {
  const table = { id: "test", version: 1, columns: ["a","b","c"], rows: ["x","y","z"].map((id,i) =>
    ({id, height:"30px", cells: [number(i),number(3+i),number(6+i)]})) };
  table.rows[1].cells[1] = {displayText:"한글\n둘", value:{type:"text",raw:"한글\n둘"},
    numberFormat:"@", styles:{color:"#ff0000"}, richText:[[{text:"한글",styles:{}}],[{text:"둘",styles:{}}]]};
  const markdown = "앞\r\n\r\n"+serializeExcelTable(table)+"\r\n\r\n뒤";
  return {table,tableId:"test",markdown,rowId:"x",columnId:"a",range:{r0:0,r1:0,c0:0,c1:0},
    targets:{rowIds:["x"],columnIds:["a"],cells:[{rowId:"x",columnId:"a"}]},visibleRowIds:["x","y","z"],visibleColumnIds:["a","b","c"]};
}
function preview(s, cmd) {
  const {r0,r1,c0,c1} = s.range;
  const rowIds=s.table.rows.slice(r0,r1+1).map(row=>row.id), columnIds=s.table.columns.slice(c0,c1+1);
  const cells=rowIds.flatMap(rowId=>columnIds.map(columnId=>({rowId,columnId})));
  return previewExcelOperation({...s,targets:{rowIds,columnIds,cells}}, cmd);
}
test("cell insertion and deletion preserve other bands, metadata and reference identities",()=>{
  for (const [insert,del,axis] of [["right","left","column"],["down","up","row"]]) {
    const s=fixture(), original=structuredClone(s);
    const a=preview(s,{kind:"insert",direction:insert,ids:["fresh"]});
    assert.equal(a.axisChanges.axis,axis);
    assert.deepEqual(a.axisChanges.added,["fresh"]);
    assert.deepEqual(a.referenceMap[0].from,{rowId:"x",columnId:"a"});
    assert.deepEqual(a.table.rows[0].cells[0],null);
    assert.deepEqual(a.table.rows[1].cells[1],s.table.rows[1].cells[1]);
    const b=preview(s,{kind:"delete",direction:del});
    assert.deepEqual(b.referenceMap[0].to,null);
    assert.deepEqual(b.table.rows[0].cells[0],insert==="right"?number(3):number(1));
    assert.deepEqual(s,original);
  }
});
test("diagonal condition targets cannot fill other cells inside their bounds",()=>{
  const s=fixture();
  s.range={r0:0,r1:1,c0:0,c1:1};
  s.targets={rowIds:["x","y"],columnIds:["a","b"],cells:[{rowId:"x",columnId:"a"},{rowId:"y",columnId:"b"}]};
  const command={kind:"fill",direction:"down"};
  assert.equal(previewExcelOperation(s,command).error,"range");
  assert.equal(readExcelTable(s.markdown,"test").rows[1].cells[0].displayText,"1");
});
test("directional fills preserve complete source cells including blank and zero",()=>{
  for(const [direction,r,c] of [["up",2,1],["down",0,1],["left",1,2],["right",1,0]]){
    const s=fixture();
    s.range={r0:0,r1:2,c0:0,c1:2};
    const a=preview(s,{kind:"fill",direction});
    assert.deepEqual(a.table.rows[1].cells[1],s.table.rows[r].cells[c]);
  }
  const s=fixture(); s.range.c1=2; s.table.rows[0].cells[0]=null;
  assert.deepEqual(preview(s,{kind:"fill",direction:"right"}).table.rows[0].cells,[null,null,null]);
});
test("series uses explicit step and numeric raw seed only",()=>{
  const s=fixture(); s.range.c1=2;
  assert.deepEqual(preview(s,{kind:"series",direction:"right",step:-2}).table.rows[0].cells.map(c=>c.value.raw),["0","-2","-4"]);
  s.table.rows[0].cells[0]={displayText:"0",value:{type:"text",raw:"0"}};
  assert.equal(preview(s,{kind:"series",direction:"right",step:1}).error,"series");
});
test("visibility sidecar roundtrip, copy and removal preserve the strict table and foreign bytes",()=>{
  const s=fixture();
  const {markdown}=preview(s,{kind:"hide",axis:"row"});
  assert.deepEqual(readExcelVisibility(markdown,s.table).hiddenRowIds,["x"]);
  assert.deepEqual(readExcelTable(markdown,"test"),s.table);
  assert.equal(removeExcelVisibility(markdown,s.table).markdown,s.markdown);
  const copy={...s.table,id:"copy",rows:s.table.rows.map(row=>({...row,id:row.id+"2"}))};
  const both=markdown+"\n\n"+serializeExcelTable(copy);
  const copied=copyExcelVisibility(both,s.table,copy);
  assert.deepEqual(readExcelVisibility(copied.markdown,copy).hiddenRowIds,["x2"]);
  const again=preview({...s,markdown},{kind:"showAll",axis:"row"});
  assert.equal(again.markdown,s.markdown);
});
test("editing, projected data, split selections, crossed merges and stale writes fail atomically",async()=>{
  const s=fixture(),cmd={kind:"delete",direction:"left"};
  assert.equal(preview({...s,editing:true},cmd).error,"editing");
  assert.equal(preview({...s,visibleRowIds:undefined},cmd).error,"projection");
  assert.equal(preview({...s,visibleColumnIds:["a","c"]},cmd).error,"projection");
  assert.equal(preview({...s,ranges:[s.range,s.range]},cmd).error,"range");
  s.table.rows[0].cells[1].colSpan=2;s.table.rows[0].cells[2]=null;
  assert.equal(preview(s,cmd).error,"merge");
  const ctx={getState:()=>({...s,markdown:"다른 원문"}),commit:()=>assert.fail()};
  assert.equal((await applyExcelOperation(ctx,s,cmd)).error,"stale");
});
test("one prepared commit, 409 retains draft, history and reopen preserve neighbors",async()=>{
  const s=fixture(),before=s.markdown,history=[]; let draft=before;
  const ctx={getState:()=>({...s,markdown:draft}),prepareOperation:(state,result)=>({
    markdown:replaceExcelTable(state.markdown,state.tableId,result.table)}),
    commit:(md,{expected})=>{assert.equal(expected,draft);history.push(draft); draft=md;return {error:"409"};}};
  const result=await applyExcelOperation(ctx,s,{kind:"delete",direction:"left"});
  assert.equal(result.error,"409"); assert.equal(history.length,1);
  const redo=draft; draft=history.pop();assert.equal(draft,before);draft=redo;
  assert.deepEqual(readExcelTable(draft,"test").rows[0].cells[0],number(3));
  assert.ok(draft.endsWith("\r\n\r\n뒤"));
});
test("exact explicit target IDs, table size limits, edge deletion, restore with no active cell",()=>{
  const s=fixture(); const command={kind:"delete",direction:"left"};
  assert.equal(previewExcelOperation({...s,targets:{rowIds:["y"],columnIds:["a"]}},command).error,"range");
  s.range={r0:2,r1:2,c0:2,c1:2};
  assert.equal(preview(s,command).table.rows[2].cells[2],null);
  s.range={r0:0,r1:2,c0:0,c1:2};
  for (const axis of ["row","column"]) assert.equal(preview(s,{kind:"hide",axis}).error,"last");
  s.range={r0:1,r1:1,c0:1,c1:1};
  const hidden=preview(s,{kind:"hide",axis:"column"});
  assert.deepEqual(readExcelVisibility(hidden.markdown,s.table).hiddenColumnIds,["b"]);
  const idle={...s,markdown:hidden.markdown,targets:null,range:null,visibleColumnIds:["a","c"],visibleRowIds:["y"]};
  assert.equal(previewExcelOperation(idle,{kind:"show",axis:"column",ids:["b"]}).markdown,s.markdown);
  assert.equal(previewExcelOperation(idle,{kind:"showAll",axis:"column"}).markdown,s.markdown);
  s.table.columns=Array.from({length:60},(_,i)=>"c"+i);
  s.visibleColumnIds=s.table.columns;
  s.table.rows.forEach(row=>row.cells=Array(60).fill(null));
  assert.equal(preview(s,{kind:"insert",direction:"right",ids:["extra"]}).error,"limit");
});
test("row autofit clears just fixed heights while preserving rich text and other rows",()=>{
  const s=fixture();s.range={r0:1,r1:1,c0:1,c1:1};
  s.table.rows[1].cells[1].height="90pt";
  const {table}=preview(s,{kind:"autoHeight"});
  assert.equal(table.rows[1].height,undefined);
  assert.equal(table.rows[1].cells[1].height,undefined);
  assert.equal(table.rows[0].height,"30px");
  assert.deepEqual(table.rows[1].cells[1].richText,s.table.rows[1].cells[1].richText);
});
test("malformed or ambiguous visibility is immutable; fenced examples do not reserve an ID",()=>{
  const s=fixture(),cmd={kind:"hide",axis:"row"};
  const {markdown}=preview(s,cmd);
  const line=markdown.split(/\r?\n/).find(line=>line.startsWith("<!-- mi-excel-visibility"));
  for(const before of [markdown.replace("[1,","[3,"),markdown.replace('["x"]','["missing"]'),
    markdown.replace('["x"]','["x","x"]'),markdown+"\n"+line,markdown+"\n"+serializeExcelTable(s.table),
    markdown.replace(line,line.replace(" -->"," ".repeat(81920)+" -->"))]){
    assert.equal(preview({...s,markdown:before},cmd).error,"visibility");
    assert.equal(removeExcelVisibility(before,s.table).error,"visibility");
  }
  const fenced="~~~md\n"+line+"\n~~~\n";
  assert.equal(removeExcelVisibility(fenced+markdown,s.table).markdown,fenced+s.markdown);
});
test("formula copies keep bindings for the engine and shifts map even empty addresses",()=>{
  const s=fixture();s.table.version=2;
  const formula={source:"=B1",references:[{rowId:"x",columnId:"b"}]};
  s.table.rows[0].cells[0]={formula,displayText:"",value:null};
  s.table.rows[0].cells[1]=null;s.range.c1=2;
  const filled=preview(s,{kind:"fill",direction:"right"});
  assert.deepEqual(filled.formulaCopies.map(copy=>copy.to.columnId),["b","c"]);
  assert.deepEqual(filled.table.rows[0].cells[1],s.table.rows[0].cells[0]);
  s.range.c1=0;
  const shifted=preview(s,{kind:"insert",direction:"right",ids:["new_c"]});
  assert.deepEqual(shifted.referenceMap.map(item=>[item.from.columnId,item.to.columnId]),[["a","b"],["b","c"],["c","new_c"]]);
  assert.deepEqual(shifted.table.rows[0].cells[1].formula,formula);
});
test("selection change during async preparation cancels without calling commit",async()=>{
  const s=fixture();let active=s;
  const result=await applyExcelOperation({getState:()=>active,prepareOperation:async()=>{
    active={...s,visibleRowIds:["y","z"]};return {markdown:"draft"};},commit:()=>assert.fail()},s,{kind:"delete",direction:"left"});
  assert.equal(result.error,"stale");
});
test("multi-cell shift relocates rich text intact and rightmost cell survives",()=>{
  const s=fixture();s.range={r0:0,r1:1,c0:0,c1:1};
  const a=preview(s,{kind:"insert",direction:"right",ids:["d","e"]});
  assert.deepEqual(a.table.rows[1].cells,[null,null,number(1),s.table.rows[1].cells[1],number(7)]);
  assert.deepEqual(a.table.rows[2].cells,[number(2),number(5),number(8),null,null]);
  assert.deepEqual(a.table.rows.map(row=>row.id),["x","y","z"]);
  assert.equal(a.referenceMap.length,6);
});
test("false commit is stale and missing prepare cannot write unbound data",async()=>{
  const s=fixture(),ctx={getState:()=>s,commit:()=>assert.fail()};
  const cmd={kind:"delete",direction:"left"};
  assert.equal((await applyExcelOperation(ctx,s,cmd)).error,"prepare");
  ctx.prepareOperation=()=>({markdown:"후보"});ctx.commit=()=>false;
  assert.equal((await applyExcelOperation(ctx,s,cmd)).error,"stale");
});
