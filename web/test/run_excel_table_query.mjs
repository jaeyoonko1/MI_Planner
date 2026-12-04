import test from "node:test";
import assert from "node:assert/strict";
import { readExcelTable, serializeExcelTable, editExcelCell, resizeExcelAxis } from "../js/excel-table-block.js";
import { replaceExcelNumberContext } from "../js/excel-number-context.js";
import { readExcelChartData } from "../js/excel-chart-data.js";
import { queryView, sortQueryRows, queryTargets, previewQuery, applyQuery } from "../js/excel-table-query.js";

const cell = (displayText, raw) => ({ displayText, value: raw === undefined ? null : { type: typeof raw === "number" ? "number" : "text", raw: String(raw) } });
const table = { version: 1, id: "tab", columns: ["a","b"], rows: [
  ["head",cell("이름"),cell("값")], ["r1",cell("가"),cell("12월",12)], ["r2",cell("나"),cell("0",0)],
  ["r3",cell("가"),cell("01","01")], ["r4",cell("가"),null], ["r5",cell("가"),cell("2월",2)],
  ["r6",cell("가"),cell("같음",2)]
].map(([id,...cells]) => ({ id,cells })) };
const state = t => ({ markdown: "이전\r\n\r\n"+serializeExcelTable(t,"\r\n")+"\r\n\r\n이후", tableId: "tab", range:{r0:1,r1:3,c0:0,c1:1} });
const filter = {columnId:"a", text:"가", whole:true};
const options = {source:"display", find:"가", replacement:"=1", scope:"table"};
test("current rich replacement crosses runs without altering surrounding runs or raw typing", () => {
  const rich = structuredClone(table), href = "https://example.invalid/";
  const suffix = { text: "prefix", styles: { "font-weight": "bold" }, script: "sup", href };
  const start = { text: "pre ne", styles: { "font-style": "italic" } };
  const middle = { text: "edle ", styles: {} };
  const value = { type: "text", raw: "pre needle prefix" };
  rich.rows[1].cells[1] = { displayText: value.raw, value, richText: [[start, middle, suffix]] };
  rich.rows[3].cells[1] = structuredClone(rich.rows[1].cells[1]);
  const s = state(rich);
  const plan = previewQuery(s, {}, { ...options, find: "needle", replacement: "changed" });
  assert.equal(plan.hits.length, 2);
  assert.ok(plan.hits.every(hit => hit.editable));
  const expected = { displayText: "pre changed prefix", value: { type: "text", raw: "pre changed prefix" },
    richText: [[{ ...start, text: "pre " }, { ...start, text: "changed" }, { ...middle, text: " " }, suffix]] };
  const current = readExcelTable(applyQuery(s, {}, plan, 1), "tab");
  assert.deepEqual(current.rows[1].cells[1], rich.rows[1].cells[1]);
  assert.deepEqual(current.rows[3].cells[1], expected);
  const all = readExcelTable(applyQuery(s, {}, plan), "tab");
  assert.deepEqual(all.rows[1].cells[1], expected);
  assert.deepEqual(all.rows[3].cells[1], expected);
});
test("whole rich replacement and deletion use starting marks and preserve multiline boundaries", () => {
  const rich = structuredClone(table), first = { text: "cat", styles: { "font-weight": "bold" }, href: "https://example.invalid/" };
  rich.rows[1].cells[1] = { displayText: "cat\ndog", value: null, richText: [[first], [{ text: "dog", styles: {} }]] };
  const s = state(rich), q = { ...options, find: "cat\ndog", whole: true };
  for (const replacement of ["bird\nfish", ""]) {
    const plan = previewQuery(s, {}, { ...q, replacement });
    assert.ok(plan.hits[0].editable);
    const cell = readExcelTable(applyQuery(s, {}, plan), "tab").rows[1].cells[1];
    assert.equal(cell.displayText, replacement);
    assert.deepEqual(cell.richText, replacement ? [[{ ...first, text: "bird" }], [{ ...first, text: "fish" }]] : [[]]);
  }
});
test("display search uses the document date system and leaves formula source read-only", () => {
  let dated = editExcelCell(table, "r1", "b", { displayText: "", value: null, formulaSource: "=1" });
  dated.rows[1].cells[1].numberFormat = "yyyy-mm-dd";
  const initial = state(dated), q = { ...options, find: "1904-01-02", whole: true };
  assert.equal(previewQuery(initial, {}, q).hits.length, 0);
  const markdown = replaceExcelNumberContext(initial.markdown, "tab", 1904);
  const plan = previewQuery({ ...initial, markdown }, {}, q);
  assert.deepEqual(plan.hits.map(({ rowId, editable }) => [rowId, editable]), [["r1", false]]);
});
test("visible rows, typed keys, Korean ties, date serial and blank", () => {
  const s=state(table);
  assert.deepEqual(queryView(s,{filters:[filter]}).visibleRowIds,["head","r1","r3","r4","r5","r6"]);
  const sorted=sortQueryRows(s,[{columnId:"a",direction:1},{columnId:"b",direction:1}]);
  assert.deepEqual(readExcelTable(sorted,"tab").rows.map(r=>r.id),["head","r5","r6","r1","r3","r4","r2"]);
});
test("preview pins visible selection, leaves formulas literal, guards changed scope", () => {
  const s=state(table), view={filters:[filter]}, q={...options,scope:"selection"};
  const plan=previewQuery(s,view,q);
  assert.deepEqual(plan.hits.map(h=>h.rowId),["r1","r3"]);
  assert.equal(applyQuery({...s,range:{r0:0,r1:0,c0:0,c1:0}},view,plan),null);
  assert.equal(applyQuery(s,{},plan),null);
  const after=applyQuery(s,view,plan);
  const t=readExcelTable(after,"tab");
  assert.equal(t.rows[1].cells[0].displayText,"=1");
  assert.equal(t.version,1);
  assert.equal(t.rows[2].cells[0].displayText,"나");
  assert.deepEqual(queryView({...s,markdown:after},view).visibleRowIds,["head","r4","r5","r6"]);
  assert.equal(applyQuery({...s,markdown:after},view,plan),null);
});
test("duplicate table, hidden goto and covered cell never target neighbors", () => {
  const s=state(table);
  assert.throws(()=>queryView({...s,markdown:s.markdown+s.markdown},{}));
  assert.deepEqual(queryTargets(s,{filters:[filter]},{address:"A3"}),[]);
  assert.deepEqual(queryTargets(s,{}, {condition:"blank"}).map(h=>h.rowId),["r4"]);
});
test("formula source and display have distinct edit contracts",()=>{
  const t=editExcelCell(table,"r4","b",{displayText:"",value:null,formulaSource:"=1/0"});
  const s=state(t);
  assert.equal(queryTargets(s,{}, {condition:"error"})[0].rowId,"r4");
  assert.equal(previewQuery(s,{}, {...options,find:"#DIV/0!"}).hits[0].editable,false);
  const plan=previewQuery(s,{}, {...options,source:"formula",find:"/0",replacement:"/2"});
  assert.equal(readExcelTable(applyQuery(s,{},plan),"tab").rows[4].cells[1].formula.source,"=1/2");
});
test("source paragraph replacement skips structured fences byte for byte",()=>{
  const s=state(table), p=previewQuery(s,{}, {...options,source:"body",find:"이",replacement:"$&"});
  assert.equal(p.hits.length,2);
  assert.equal(applyQuery(s,{},p),s.markdown.replace("이전",()=>"$&전").replace("이후",()=>"$&후"));
});

test("manual visibility, filter exclusions and merge-safe canonical targets",()=>{
  const model=structuredClone(table);
  model.rows[1].cells[0].rowSpan=2;
  model.rows[2].cells[0]=null;
  const s={...state(model),hiddenRowIds:["r2"],hiddenColumnIds:["b"]};
  const v={filters:[filter]}, projection=queryView(s,v);
  assert.deepEqual(projection.sourceRows,[0,1,3,4,5,6]);
  assert.deepEqual(projection.sourceColumns,[0]);
  assert.deepEqual(projection.filteredRowIds,[]);
  assert.deepEqual(queryTargets(s,v,{address:"A2"}),[]);
  assert.deepEqual(queryTargets(s,v,{address:"B4"}),[]);
  const p=previewQuery(s,v,options);
  assert.deepEqual(p.hits.map(h=>h.rowId),["r3","r4","r5","r6"]);
  const allHidden={...s,hiddenRowIds:model.rows.map(row=>row.id)};
  assert.deepEqual(queryView(allHidden,v).visibleRowIds,[]);
  assert.deepEqual(previewQuery(allHidden,v,options).hits,[]);
  assert.deepEqual(queryView(s,{header:false,filters:[{...filter,text:"없음"}]}).visibleRowIds,[]);
  const sel={...s,rowId:"r2",columnId:"a",targets:[{rowId:"r3",columnId:"a"}]};
  assert.deepEqual(previewQuery(sel,v,{...options,scope:"selection"}).hits,[]);
});
test("stable refs survive merged group sort, reopen and undo; split formula ranges fail closed",()=>{
  const model=structuredClone(table);
  model.rows[1].cells[0].rowSpan=2;
  model.rows[2].cells[0]=null;
  const s=state(editExcelCell(model,"r4","b",{displayText:"",value:null,formulaSource:"=B2*2"}));
  const chart={tableId:"tab",rowIds:["r2","r3"],xColumnId:"a",yColumnIds:["b"],xAxis:"category"};
  const q=[{columnId:"b",direction:1}];
  const sorted=sortQueryRows(s,q);
  const sortedTable=readExcelTable(sorted,"tab"), ids=sortedTable.rows.map(row=>row.id);
  assert.equal(ids.indexOf("r1")+1,ids.indexOf("r2"));
  assert.equal(readExcelChartData(sorted,chart).status,"ready");
  assert.equal(sortedTable.rows.find(row=>row.id==="r4").cells[1].formula.references[0].rowId,"r1");
  const v={filters:[{columnId:"b",text:"24",whole:true}]};
  for(const md of [s.markdown,sorted,s.markdown,sorted]) assert.deepEqual(queryView({...s,markdown:md},v).visibleRowIds,["head","r4"]);
  const split=state(editExcelCell(table,"r4","b",{displayText:"",value:null,formulaSource:"=SUM(B2:B3)"}));
  assert.throws(()=>sortQueryRows(split,q),/참조/);
});
test("axis changes invalidate stale previews and deleted filters retain no body rows",()=>{
  const s=state(table),v={filters:[filter]},p=previewQuery(s,v,options);
  for(const axis of ["row","column"]) {
    const changed=resizeExcelAxis(table,{axis,index:axis==="column"?0:1,count:1}).table;
    const live=state(changed);
    assert.equal(applyQuery(live,v,p),null);
    if(axis==="column") assert.deepEqual(queryView(live,v).visibleRowIds,["head"]);
  }
  const dup=structuredClone(table);dup.rows[1].id="head";
  assert.equal(serializeExcelTable(dup),null);
});
test("long table, literal metacharacters, explicit cells and literal replacement",()=>{
  const many={...table,rows:Array.from({length:1000},(_,i)=>({id:"r"+i,cells:[cell("A.*$"+"가".repeat(32)),cell("",i)]}))};
  const s=state(many);
  const q={...options,find:"a.*$",replacement:"$1"};
  assert.equal(previewQuery(s,{},q).hits.length,1000);
  assert.equal(previewQuery(s,{}, {...q,caseSensitive:true}).hits.length,0);
  const selected={...s,targets:[{rowId:"r999",columnId:"a"},{rowId:"r2",columnId:"a"}],hiddenRowIds:["r2"]};
  const plan=previewQuery(selected,{}, {...q,scope:"selection"});
  assert.equal(plan.hits.length,1);
  assert.equal(readExcelTable(applyQuery(selected,{},plan),"tab").rows[999].cells[0].displayText,"$1"+"가".repeat(32));
});
test("body results use occurrence offsets, preserve damaged comments, and protect structured blocks",()=>{
  const s={...state(table),markdown:"본문 본문\r\n<!-- 본문 -->\r\n<!-- 본문2 -->",isQueryMetadata:b=>b.src==="<!-- 본문2 -->"};
  const p=previewQuery(s,{}, {...options,source:"body",find:"본문",replacement:"변경"});
  assert.deepEqual(p.hits.map(h=>[h.offset,h.editable]),[[0,true],[3,true],[12,false]]);
  assert.equal(applyQuery(s,{},p,1),"본문 변경\r\n<!-- 본문 -->\r\n<!-- 본문2 -->");
});

test("formatted numbers and dates, localized text and numeric-looking literals keep distinct types",()=>{
  const model=structuredClone(table);
  model.rows[1].cells[1]={...cell("1900-01-12",12),numberFormat:"yyyy-mm-dd"};
  model.rows[2].cells[1]={...cell("0,00",0),numberFormat:"0.00"};
  model.rows[3].cells[1]=cell("1,20","1,20");
  model.numberSeparators={decimal:",",thousands:"."};
  const s=state(editExcelCell(model,"r5","b",{displayText:"",value:null,formulaSource:"=1/0"}));
  const sorted=readExcelTable(sortQueryRows(s,[{columnId:"b",direction:-1}]),"tab");
  assert.deepEqual(sorted.rows.map(r=>r.id),["head","r1","r6","r2","r3","r5","r4"]);
  assert.equal(previewQuery(s,{}, {...options,find:"1900",source:"raw"}).hits.length,0);
  assert.equal(previewQuery(s,{}, {...options,find:"가",source:"raw"}).hits.length,0);
  assert.equal(previewQuery(s,{}, {...options,find:"12",source:"raw",replacement:"13"}).hits[0].editable,false);
  const p=previewQuery(s,{}, {...options,find:"0",whole:true,source:"raw",replacement:"1.25"});
  const c=readExcelTable(applyQuery(s,{},p),"tab").rows[2].cells[1];
  assert.deepEqual(c.value,{type:"number",raw:"1.25"});
  assert.equal(c.displayText,"1,25");
  assert.deepEqual(queryTargets({...s,hiddenRowIds:["r2"],hiddenColumnIds:["b"]},{},{address:"b4:A2"}).map(h=>h.address),["A2","A4"]);
});
