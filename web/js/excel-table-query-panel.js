import { applyQueryAsync, previewQuery, queryTargets, queryView, sortQueryRows } from "./excel-table-query.js";
import { readExcelTable } from "./excel-table-block.js";

function node(tag, text) {
  const el=document.createElement(tag);
  if (text!==undefined) el.textContent=text;
  return el;
}
function select(entries) {
  const el=node("select");
  for (const [value,label] of entries) el.add(new Option(label,value));
  return el;
}
function field(label,input) {
  const el=node("label");
  input.setAttribute('aria-label',label);
  el.append(node("span",label),input);
  return el;
}
function input(value="", type="text") {
  const el=node("input");
  el.type=type;
  el.value=value;
  if (type==="text") el.maxLength=4096;
  return el;
}

export function openExcelQueryPanel(context, initial="search") {
  const tableId=context.getState().tableId;
  const dialog=node("dialog");
  dialog.className="excel-query";
  dialog.setAttribute("aria-label","표 조회와 편집");
  const title=node("h2","표 조회와 편집"), nav=node("nav"), form=node("section");
  const result=node("section"), controls=node("footer"), status=node("output");
  status.setAttribute("aria-live","polite");
  const header=node("header");
  dialog.append(header,nav,form,status,result,controls);
  function button(label,fn,primary=false) {
    const b=node("button",label);
    b.type="button";
    if (primary) b.className="primary";
    b.onclick=async()=>{ try {await fn();} catch(e) {status.textContent=e.message; clearResults();} };
    return b;
  }
  function current() {
    const s=context.getState();
    if (!s || s.editing || s.tableId!==tableId) throw Error("현재 셀 편집을 마치고 같은 표에서 다시 여세요.");
    return s;
  }
  const view=()=>context.getView(tableId) ?? {};
  function dispose() {
    if (dialog.isConnected) {context.clearReveal?.();dialog.remove();context.focus();}
  }
  function close() {dialog.close();dispose();}
  dialog.addEventListener("close",dispose,{once:true});
  header.append(title,button("닫기",close));
  let composing=false, generation=0;
  dialog.addEventListener("compositionstart",()=>{composing=true;});
  dialog.addEventListener("compositionend",()=>{composing=false;});
  dialog.addEventListener("cancel",e=>{if(composing)e.preventDefault();});
  dialog.addEventListener("keydown",e=>{
    if(e.isComposing || composing || e.keyCode===229) e.stopPropagation();
    else if (e.key==="Enter" && e.target.matches('input[type="text"]')) {
      e.preventDefault();
      // Flush the input's native change before creating a preview, so a later blur cannot discard it.
      e.target.blur();
      const preview=form.querySelector("button.primary"); preview?.focus(); preview?.click();
    }
  });
  function clearResults() {
    context.clearReveal?.();result.replaceChildren();controls.replaceChildren();generation++;
  }
  function changed() {clearResults();status.textContent="조건을 변경했습니다. 다시 미리보세요.";}
  form.addEventListener("input",changed);
  form.addEventListener("change",changed);
  function commit(expected,markdown,label,targets=[]) {
    if (!markdown || markdown===expected) throw Error("적용할 변경이 없습니다. 대상을 다시 확인하세요.");
    if (!context.commit(markdown,{expected,label,targets})) throw Error("원문이 변경되었습니다. 다시 미리보세요.");
    close();
  }
  // Keep arbitrarily long matches available while mounting only a page of rows.
  function listing(items,reveal,format) {
    let index=0;
    const actions=node("div"), list=node("ol"), position=node("span");
    actions.className="query-pager";result.append(actions,list);
    function draw() {
      list.replaceChildren();
      const start=Math.floor(index/12)*12;
      list.start=start+1;
      items.slice(start,start+12).forEach((h,j)=>{
        const item=node("li");
        const b=button(format(h),()=>move(start+j));
        b.setAttribute("aria-current",String(start+j===index));
        item.append(b);list.append(item);
      });
      position.textContent=(index+1)+" / "+items.length;
    }
    function move(i) {
      index=(i+items.length)%items.length;
      reveal(items[index]);draw();
    }
    if (items.length) {
      actions.append(button("이전",()=>move(index-1)),position,button("다음",()=>move(index+1)));
      draw();
    }
    return ()=>index;
  }
  function search() {
    const source=select([["display","셀 표시값"],["raw","셀 원래 값"],["formula","수식 원문"],["body","본문 원문"]]);
    const scope=scopeInput(), find=input(), replace=input(), sensitive=input("","checkbox"), whole=input("","checkbox");
    form.append(field("검색 대상",source),field("범위",scope),field("찾을 내용",find),field("바꿀 내용",replace),
      field("대소문자 구분",sensitive),field("전체 일치",whole));
    source.addEventListener("change",()=>{
      scope.disabled=source.value==="body";
      scope.options[0].text=scope.disabled?"문서 본문 전체":"표의 보이는 셀 전체";
      if(scope.disabled)scope.value="table";
    });
    form.append(button("미리보기",()=>{
      clearResults();
      const q={source:source.value,scope:scope.value,find:find.value,replacement:replace.value,caseSensitive:sensitive.checked,whole:whole.checked};
      const s=current(), v=view(), plan=previewQuery(s,v,q);
      const hits=plan.hits, editable=hits.filter(h=>h.editable).length;
      status.textContent=(q.source==="body"?"본문 전체":scope.selectedOptions[0].text)+" · 결과 "+hits.length+"개 · 변경 "+editable+"개";
      const selected=listing(hits,h=>{
        const live=current(), check=previewQuery(live,view(),q);
        if(live.markdown!==plan.expected || !check.hits.some(m=>m.address===h.address && m.before===h.before)) throw Error("조회 대상이 변경되었습니다.");
        context.revealTarget(h,{keepSelection:true});
      },h=>h.address+" · "+h.before+(h.editable?" → "+(h.after||"(빈 값)"):" · 유지"));
      const apply=async index=>{
        const live=current();
        const version=++generation;
        const active=()=>dialog.open && generation===version;
        status.textContent="변경할 셀을 처리하고 있습니다.";
        const markdown=await applyQueryAsync(live,view(),plan,index,active);
        if (!active()) return;
        const now=current();
        if(now.markdown!==plan.expected || JSON.stringify(view())!==JSON.stringify(plan.view) ||
          JSON.stringify(previewQuery(now,view(),q).hits)!==JSON.stringify(hits)) throw Error("원문이나 선택이 변경되었습니다.");
        const targets=hits.filter((h,i)=>h.editable && (index===undefined || index===i))
          .map(h=>q.source==="body"?{offset:h.offset,length:h.before.length}:{rowId:h.rowId,columnId:h.columnId});
        commit(plan.expected,markdown,"찾기 및 바꾸기",targets);
      };
      if(editable) controls.append(button("현재 결과 바꾸기",()=>apply(selected())),button(editable+"개 모두 바꾸기",()=>apply(),true));
    },true));
  }
  function scopeInput() {return select([["table","표의 보이는 셀 전체"],["selection","현재 선택의 보이는 셀"]]);}
  function go() {
    const mode=select([["address","셀 주소"],["blank","빈 셀"],["number","숫자"],["text","텍스트"],["formula","수식"],["error","계산 오류"]]);
    const addr=input(),scope=scopeInput();
    form.append(field("이동 또는 조건",mode),field("원본 셀 주소",addr),field("범위",scope));
    mode.onchange=()=>{addr.disabled=mode.value!=="address";};
    form.append(button("대상 확인",()=>{
      clearResults();const s=current(),v=view();
      const q=mode.value==="address"?{address:addr.value,scope:scope.value}:{condition:mode.value,scope:scope.value};
      const hits=queryTargets(s,v,q);
      const expected=s.markdown;
      status.textContent="보이는 대상 "+hits.length+"개";
      const ensure=()=>{
        const live=current();
        if(live.markdown!==expected || JSON.stringify(queryTargets(live,view(),q))!==JSON.stringify(hits)) throw Error("대상이 변경되었습니다. 다시 확인하세요.");
      };
      listing(hits,h=>{ensure();context.revealTarget(h);},h=>h.address);
      if(hits.length) controls.append(button(hits.length+"개 선택",()=>{ensure();context.selectTargets(hits);close();},true));
    },true));
  }
  function orderOrFilter(sort) {
    const s=current(),table=readExcelTable(s.markdown,tableId);
    if(!table) throw Error("표를 확인할 수 없습니다.");
    const rules=node("div"), headerBox=input("","checkbox");
    rules.className="query-criteria";headerBox.checked=view().header!==false;
    const cols=table.columns.map((id,c)=>[id,(table.rows[0].cells[c]?.displayText||id)+" ("+id+")"]);
    const getRules=new Map();
    function add(seed={}) {
      const line=node("div"),column=select(cols);
      if(seed.columnId) {
        if(!cols.some(([id])=>id===seed.columnId)) column.add(new Option("삭제된 열 ("+seed.columnId+")",seed.columnId));
        column.value=seed.columnId;
      }
      const op=sort ? select([["1","오름차순"],["-1","내림차순"]]) :
        select([["contains","포함"],["whole","전체 일치"],["blank","빈 값"],["error","계산 오류"]]);
      const text=input(seed.text??"");
      op.value=sort?String(seed.direction??1):(seed.condition??(seed.whole?"whole":"contains"));
      const toggle=()=>{text.disabled=["blank","error"].includes(op.value);};
      op.onchange=toggle;toggle();
      line.append(field("열",column),field(sort?"순서":"조건",op));
      if(!sort) line.append(field("비교할 값",text));
      line.append(button("제거",()=>{getRules.delete(line);line.remove();changed();}));
      getRules.set(line,()=>sort?{columnId:column.value,direction:Number(op.value)}:
        {columnId:column.value,condition:op.value,text:text.value,whole:op.value==="whole",caseSensitive:seed.caseSensitive??false});
      rules.append(line);
    }
    if(sort) add();else for(const f of view().filters??[]) add(f);
    form.append(field("첫 행을 머리글로 유지",headerBox),rules,button("기준 추가",()=>{add();changed();}));
    form.append(button("미리보기",()=>{
      clearResults();
      const live=current(),before=structuredClone(view()),keys=Array.from(getRules.values(),read=>read());
      const expected=live.markdown;
      const originalProjection=JSON.stringify(queryView(live,before));
      const next={...before,header:headerBox.checked};
      let markdown=live.markdown;
      if(sort) markdown=sortQueryRows(live,keys,next);else next.filters=keys;
      if(!markdown) throw Error("변경할 수 없는 표입니다.");
      const visible=queryView({...live,markdown},next);
      const rows=sort?readExcelTable(markdown,tableId).rows.map(r=>r.id):visible.visibleRowIds;
      status.textContent=sort?"표 전체 "+rows.length+"행 정렬 (숨긴 행 포함)":"표시 "+rows.length+"행 · 필터 제외 "+visible.filteredRowIds.length+"행 · 수동 숨김 "+visible.hiddenRowIds.length+"행";
      const canonical=readExcelTable(live.markdown,tableId);
      const positions=new Map(canonical.rows.map((r,i)=>[r.id,i+1]));
      const summary=rows.map((id,i)=>sort?(i+1)+"행 ← "+positions.get(id)+"행 ("+id+")":positions.get(id)+"행 ("+id+")");
      result.append(node("p",summary.join(" · ")||"보이는 행 없음"));
      controls.append(button(sort?"정렬 적용":"보기 적용",()=>{
        const now=current();
        if(now.markdown!==expected || JSON.stringify(before)!==JSON.stringify(view()) ||
          JSON.stringify(queryView(now,before))!==originalProjection) throw Error("표나 보기가 변경되었습니다.");
        if(sort) commit(expected,markdown,"다중 기준 정렬");
        else {context.setView(tableId,next);close();}
      },true));
    },true));
  }
  const sections={search:["찾기·바꾸기",search],filter:["필터",()=>orderOrFilter(false)],sort:["정렬",()=>orderOrFilter(true)],go:["이동·조건 선택",go]};
  function show(id) {
    clearResults();form.replaceChildren();status.textContent="";
    for(const b of nav.children)b.setAttribute("aria-pressed",String(b.dataset.section===id));
    sections[id][1]();
  }
  for(const [id,[label]] of Object.entries(sections)) {
    const b=button(label,()=>show(id));b.dataset.section=id;nav.append(b);
  }
  show(Object.hasOwn(sections,initial)?initial:"search");
  document.body.append(dialog);dialog.showModal();
  form.querySelector("input:not([type=checkbox]), select")?.focus();
  return dialog;
}
