// Structure screen (P2B-07 / P2B-08): hierarchy bar + compact worksheet (one row = hierarchy name, status / done count,
// product, requester, due) and the classification manager tab. Two modes share one row tree (structmodel.js):
//  - classification view: handle drag changes the whole perspective; dropping an issue on a group rewrites its values
//  - free layout: groups move with their children (cycles rejected); positions are stored apart from the page tree
//  - issue hierarchy (V-011, Jira style, the default): every row is an issue; 에픽 and other upper levels are issues
//    too, nesting comes from the parent link, so the inspector and this tree always agree
import { api } from "./api.js";
import { renderClasses } from "./classes.js";
import { renderRules } from "./rules.js";
import { hub } from "./hub.js";
import { closeInspector, flushInspectorMemo, inspectorOpenId, openInspector, openStructureCard, taskPreview } from "./inspector.js";
import { openLevelEditor } from "./leveldialog.js";
import { editorKeys } from "./lineeditor.js";
import { issueIcon, levelIcon } from "./levels.js";
import { buildFieldTree, buildFreeTree, buildIssueTree, flatten, hasKids, isInside, issueAncestorPath, issueBranch, issuePathLabel, missingIssueParentLabel, visibleRows } from "./structmodel.js";
import { VALUE_MODES, openDeleteSheet } from "./structdelete.js";
import { levelGlyph, openAddIssueSheet, openLevelSheet, openParentSheet } from "./structissue.js";
import { openAddGroupSheet, openMoveSheet } from "./structmove.js";
import { checkpoint, readCheckpoint, reviewChanges, reviewKey, reviewProjection } from "./structreview.js";
import { click as selClick, deleteItems, isTypingTarget, moveTo, neighbourAfterRemoval, prune, selectAll, selectionAfterBranchClear, single, toggleActive } from "./structselect.js";
import { createUndoStack } from "./structundo.js";
import { fieldText, searchProjection, worksheetControls } from "./structure-filter.js";
import { mountSavedViews } from "./structure-saved.js";
import { toast } from "./toast.js";
import { registerContext } from "./contextmenu.js";
import { dueInfo, el, emptyState, errorState, fmtMD, skeleton, svg } from "./ui.js";

const STATUS = { todo: "할일", doing: "진행", hold: "보류", done: "완료" };
let folded = new Set(); // folded group ids (tab session)
let selected = ""; // selected row id
let activeRefresh = null; // the mounted worksheet's task reload (hub subscriber)
let activeAdd = null; // the mounted worksheet's "이슈 추가" (hero button)
const history = createUndoStack(); // deletions and issue hierarchy edits for this browser session
let detachKeys = null; // removes the mounted worksheet's document key handler

const labelOf = (field, v) => (v === undefined || v === null || v === "" ? "" : field?.options?.find((o) => o.value === v)?.label ?? String(v));

function gripCell() {
  const g = el("span", "grip");
  g.append(svg("grip", "i s"));
  return g;
}

function iconBtn(id, label, text) {
  const b = el("button", "btn sm tbtn");
  b.type = "button";
  b.append(svg(id, "i"), el("span", "", text ?? label));
  b.title = label;
  return b;
}

async function renderTree(container, initialView, reloadScreen) {
  let view = initialView;
  let tasks = [], fields = {}, free = null, tree = [], index = new Map(), rowEls = new Map();
  let tasksById = new Map(), levelsById = new Map();
  let branchId = null, branch = null;
  const branchFolds = new Set();
  const reviewFolds = new Set();
  let reviewOrigin = null, review = null, baseline = null, source = "";
  let reviewBusy = false, reviewLoading = null, reviewError = "";
  let listRequest = 0;
  const folds = () => reviewOrigin ? reviewFolds : branch ? branchFolds : folded;
  let dragging = null;
  let hideFieldsHint = localStorage.getItem("mi.structure.fieldsHint") === "off";
  let picked = new Set(); // every selected row id; `selected` is the active one (keyboard focus, single-row tools)
  let anchor = ""; // where a Shift range grows from
  let inspectTimer = 0;
  let detail = false;
  let card = "";
  let patchPending = false;
  detachKeys?.();
  closeInspector();

  const free_ = () => view.mode === "free";
  const issues_ = () => view.mode === "issues";
  const ilevels = () => view.issue_levels ?? [];
  const levelByKey = () => Object.fromEntries([...view.levels, ...view.available].map((l) => [l.key, l]));
  const productKey = () => Object.values(fields).find((f) => f.key === "product" || f.label === "제품")?.key ?? null;

  function loadBaseline() {
    try {
      baseline = source ? readCheckpoint(localStorage.getItem(reviewKey(source))) : null;
    } catch {
      baseline = null;
    }
  }
  async function fetchTaskList() {
    const request = ++listRequest;
    const list = await api.todos({ review_source: issues_() });
    if (request !== listRequest) return false;
    const nextSource = list.review_source ?? "";
    if (source && nextSource && source !== nextSource) {
      branchId = null;
      branchFolds.clear();
      folded.clear();
      adopt(single(""));
      dismissDetail();
      if (reviewOrigin) reviewOrigin = { selection: cur(), branchId: null, scroll: 0, pageScroll: 0, detail: false };
    }
    if (source !== nextSource) {
      source = nextSource;
      loadBaseline();
    }
    tasks = list.items;
    return true;
  }
  async function fetchAll() {
    const [, f] = await Promise.all([fetchTaskList(), api.todoFields()]);
    fields = Object.fromEntries(f.map((x) => [x.key, x]));
    free = free_() ? await api.structureFree() : null;
  }
  function rebuild() {
    tree = issues_() ? buildIssueTree(tasks, ilevels())
      : free_() ? buildFreeTree(free, tasks, levelByKey()) : buildFieldTree(tasks, view.mode === "fields" ? view.levels : [], fields);
    index = new Map(flatten(tree).map((n) => [n.id, n]));
    tasksById = new Map(tasks.map((t) => [t.id, t]));
    levelsById = new Map(ilevels().map((l) => [l.id, l]));
    const branchNode = issues_() && !reviewOrigin && branchId != null ? index.get(`i${branchId}`) : null;
    branch = branchNode ? issueBranch(branchNode) : null;
    if (!branch && !reviewOrigin) branchId = null;
    if (reviewOrigin) {
      const changes = reviewChanges(tasks, baseline);
      review = { ...reviewProjection(index, changes), changes };
    } else review = null;
    adopt(prune(cur(), new Set(index.keys())));
  }
  const issueLabel = (t) => issuePathLabel(t, levelsById.get(t.level_id));
  const canFold = (n) => !controls.active && hasKids(n) && !review && !branch?.context.has(n.id);
  const cur = () => ({ ids: picked, anchor, active: selected });
  const adopt = (sel) => { picked = sel.ids; anchor = sel.anchor; selected = sel.active; };

  // ---- hierarchy bar -------------------------------------------------------------------
  const bar = el("div", "hbar");
  const toolbar = el("div", "stools");
  const live = el("span", "slive");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  const panel = el("section", "panel sview");
  const pageScroller = container.closest("#view");
  const head = el("div", "shead");
  const rows = el("div", "srows");
  rows.setAttribute("role", "treegrid");
  rows.setAttribute("aria-label", "업무 구조");
  rows.setAttribute("aria-multiselectable", "true");
  const foot = el("div", "panel-foot");
  panel.append(head, rows, foot);
  const notice = el("div");
  const fieldHint = el("div", "structure-field-hint");
  const drawFieldHint = () => { fieldHint.hidden = hideFieldsHint || view.mode !== "fields"; };
  const dismissHint = iconBtn("x", "분류 기준 안내 닫기", "닫기");
  dismissHint.addEventListener("click", () => {
    hideFieldsHint = true;
    localStorage.setItem("mi.structure.fieldsHint", "off");
    drawFieldHint();
    bar.querySelector('[aria-pressed="true"]')?.focus();
  });
  fieldHint.append(el("span", "", "이 보기의 묶음은 분류 값이에요. 상하위 연결은 이슈 계층 보기에서 바꿀 수 있어요."), dismissHint);

  const saveStyles = () => Object.fromEntries(view.levels.map((l) => [l.key, { icon: l.icon, color: l.color }]));
  const persistView = async (levels, mode = "fields") => {
    view = await api.saveStructureView({ mode, levels, styles: saveStyles() });
    dismissDetail();
    folded = new Set();
    reviewOrigin = null;
    reviewError = "";
    branchId = null;
    branchFolds.clear();
    adopt(single(""));
    await fetchAll();
    draw();
  };

  async function reorderLevels(from, to, after) {
    const keys = view.levels.map((l) => l.key);
    const i = keys.indexOf(from);
    if (i < 0 || from === to) return;
    keys.splice(i, 1);
    let j = keys.indexOf(to);
    if (j < 0) return;
    if (after) j++;
    keys.splice(j, 0, from);
    const before = view.levels.map((l) => l.key);
    if (keys.join() === before.join()) return;
    try {
      await persistView(keys);
      toast("계층 순서를 바꿨어요", { action: { label: "되돌리기", run: () => persistView(before) } });
      bar.querySelector(`[data-level="${from}"]`)?.focus();
    } catch (e) {
      toast(`순서를 바꾸지 못했어요 · ${e.message}`, { error: true });
    }
  }

  function drawBar() {
    bar.replaceChildren(el("span", "k", "계층"));
    if (free_()) {
      bar.append(el("span", "freebadge", "자유 배치"));
    } else if (issues_()) {
      ilevels().forEach((l, i) => {
        const t = el("span", "lvchip");
        t.append(levelIcon(l), l.label);
        if (i) bar.append(el("span", "sep", "›"));
        bar.append(t);
      });
    } else {
      view.levels.forEach((l, i) => {
        const t = el("button", "lvchip lvdrag");
        t.type = "button";
        t.draggable = true;
        t.dataset.level = l.key;
        t.title = "끌어서 순서를 바꿔요 · Alt+←/→";
        t.setAttribute("aria-label", `${l.label} 단계, ${i + 1}번째. Alt+왼쪽·오른쪽 화살표로 순서 변경`);
        t.append(svg("grip", "i s grip"), levelIcon(l), l.label);
        t.addEventListener("dragstart", (e) => { dragging = { level: l.key }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", l.key); t.classList.add("dragging"); });
        t.addEventListener("dragend", () => { dragging = null; bar.querySelectorAll(".drop-before,.drop-after,.dragging").forEach((x) => x.classList.remove("drop-before", "drop-after", "dragging")); });
        t.addEventListener("dragover", (e) => {
          if (!dragging?.level || dragging.level === l.key) return;
          e.preventDefault();
          const r = t.getBoundingClientRect();
          const after = e.clientX > r.left + r.width / 2;
          t.classList.toggle("drop-after", after);
          t.classList.toggle("drop-before", !after);
        });
        t.addEventListener("dragleave", () => t.classList.remove("drop-before", "drop-after"));
        t.addEventListener("drop", (e) => {
          if (!dragging?.level) return;
          e.preventDefault();
          const after = t.classList.contains("drop-after");
          const from = dragging.level;
          t.classList.remove("drop-before", "drop-after");
          reorderLevels(from, l.key, after);
        });
        t.addEventListener("keydown", (e) => {
          if (!e.altKey || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
          e.preventDefault();
          const keys = view.levels.map((x) => x.key);
          const n = keys[keys.indexOf(l.key) + (e.key === "ArrowLeft" ? -1 : 1)];
          if (n) reorderLevels(l.key, n, e.key === "ArrowRight");
        });
        bar.append(t, el("span", "sep", "›"));
      });
      const t = el("span", "lvchip issue");
      t.append(issueIcon(), "이슈");
      bar.append(t);
    }
    // layout mode toggle (chips, D-12)
    const modes = el("div", "chips modesw");
    modes.setAttribute("role", "group");
    modes.setAttribute("aria-label", "배치 방식");
    for (const [k, label] of [["issues", "이슈 계층"], ["fields", "분류 기준"], ["free", "자유 배치"]]) {
      const b = el("button", "chip", label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(k === view.mode));
      b.addEventListener("click", () => switchMode(k));
      modes.append(b);
    }
    const edit = el("button", "btn sm hedit", "계층 편집");
    edit.type = "button";
    edit.prepend(svg("hier", "i"));
    edit.addEventListener("click", () => (issues_()
      ? openLevelSheet({ onChanged: () => hub.emit({ kind: "fields" }) })
      : openLevelEditor(view, { onApplied: reloadScreen, openClasses: () => { location.hash = "#/structure/classes"; } })));
    bar.append(el("span", "grow"), modes, edit);
  }

  async function switchMode(k) {
    if (k === view.mode) return;
    try {
      if (k === "free") {
        await persistView(view.levels.map((l) => l.key), "free");
        toast("자유 배치로 바꿨어요. 그룹을 끌어 옮겨 보세요", { ms: 3200 });
      } else if (k === "issues") {
        await persistView(view.levels.map((l) => l.key), "issues");
        toast("이슈 계층으로 바꿨어요. 에픽도 이슈라서 바로 추가·수정·삭제할 수 있어요", { ms: 3200 });
      } else if (view.free_reason || !view.levels.length) {
        openLevelEditor({ ...view, mode: "fields" }, { onApplied: reloadScreen, openClasses: () => { location.hash = "#/structure/classes"; } });
      } else {
        await persistView(view.levels.map((l) => l.key), "fields");
      }
    } catch (e) {
      toast(`전환하지 못했어요 · ${e.message}`, { error: true });
    }
  }

  // ---- toolbar -------------------------------------------------------------------------
  const bExpand = iconBtn("expand-all", "모두 펼치기");
  const bCollapse = iconBtn("collapse-all", "모두 접기");
  const bCopy = iconBtn("copy", "복사");
  const bMove = iconBtn("move-to", "이동", "이동…");
  const bOpen = iconBtn("note", "이슈 열기");
  const bAdd = iconBtn("folder", "그룹 추가");
  const bAddIssue = iconBtn("plus", "이슈 추가");
  const bDelete = iconBtn("trash", "삭제", "삭제");
  const bUndo = iconBtn("undo", "되돌리기", "되돌리기");
  const bBranch = iconBtn("search", "선택한 이슈 아래만 보기", "하위 이슈만");
  const bReview = iconBtn("clock", "마지막 확인 이후 바뀐 이슈만 보기", "변경만 보기");
  const bCheckpoint = iconBtn("check", "전체 이슈의 확인 기준 저장", "여기까지 확인");
  bCheckpoint.classList.add("review-confirm");
  const reviewSummary = el("span", "review-summary");
  reviewSummary.setAttribute("role", "status");
  const reviewBar = el("div", "review-filter");
  reviewBar.append(reviewSummary, bCheckpoint);
  const clearBranch = iconBtn("x", "하위 이슈 필터 해제", "필터 해제");
  const branchLabel = el("span", "branch-path");
  const branchBar = el("div", "branch-filter");
  branchBar.append(branchLabel, clearBranch);
  bDelete.classList.add("danger");
  const info = el("small", "sinfo");
  const selectionRule = el("span", "vr");  // only drawn while the selection-based buttons are
  toolbar.append(bExpand, bCollapse, bBranch, bReview, el("span", "vr"), bAddIssue, bAdd, bCopy, bMove, bOpen, selectionRule, bDelete, bUndo, el("span", "grow"), live);
  bReview.addEventListener("click", toggleReview);
  bCheckpoint.addEventListener("click", confirmReview);
  bAddIssue.addEventListener("click", () => addIssue());
  bExpand.addEventListener("click", () => { folds().clear(); draw(); });
  bCollapse.addEventListener("click", () => {
    const current = folds();
    current.clear();
    for (const n of index.values()) if (canFold(n) && (!branch || branch.ids.has(n.id))) current.add(n.id);
    draw();
  });
  bBranch.addEventListener("click", () => {
    const node = index.get(selected);
    if (picked.size === 1 && node?.task) showBranch(branchId === node.task.id ? null : node);
  });
  clearBranch.addEventListener("click", () => showBranch(null));
  async function toggleReview() {
    if (reviewOrigin) { leaveReview(); return; }
    const origin = { selection: cur(), branchId, scroll: rows.scrollTop, pageScroll: pageScroller?.scrollTop ?? 0, detail };
    reviewOrigin = reviewLoading = origin;
    reviewFolds.clear();
    reviewError = "";
    dismissDetail();
    draw();
    rows.scrollTop = 0;
    try {
      await refreshTasks();
    } catch {
      if (reviewOrigin === origin) reviewError = "전체 이슈를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    } finally {
      if (reviewLoading === origin) reviewLoading = null;
      if (rows.isConnected) syncTools();
    }
  }
  function leaveReview({ focus = true } = {}) {
    const saved = reviewOrigin;
    if (!saved) return;
    reviewOrigin = null;
    reviewError = "";
    branchId = saved.branchId;
    adopt(saved.selection);
    dismissDetail();
    draw();
    if (saved.detail && picked.size) inspectSelection();
    if (focus) (rowEls.get(selected) ?? bReview).focus({ preventScroll: true });
    rows.scrollTop = saved.scroll;
    pageScroller?.scrollTo({ top: saved.pageScroll, behavior: "instant" });
  }
  async function confirmReview() {
    if (reviewBusy || reviewLoading === reviewOrigin || !reviewOrigin) return;
    const origin = reviewOrigin;
    const shownSource = source;
    const shown = JSON.stringify(checkpoint(tasks));
    reviewBusy = true;
    reviewError = "";
    syncTools();
    try {
      const current = await fetchTaskList();
      if (!rows.isConnected || reviewOrigin !== origin) {
        if (rows.isConnected && reviewOrigin) draw();
        return;
      }
      if (!current || source !== shownSource || shown !== JSON.stringify(checkpoint(tasks))) {
        reviewError = "목록이 바뀌었어요. 바뀐 내용을 확인한 뒤 다시 눌러 주세요.";
        draw();
        return;
      }
      if (!source || !readCheckpoint(shown)) throw new Error("이슈 식별 정보를 읽을 수 없어요.");
      localStorage.setItem(reviewKey(source), shown);
      baseline = readCheckpoint(shown);
      draw();
      bReview.focus({ preventScroll: true });
      say("여기까지 확인한 내용을 이 브라우저에 저장했어요.");
    } catch (e) {
      if (reviewOrigin === origin) reviewError = `확인 기준을 저장하지 못했어요. ${e.message}`;
    } finally {
      reviewBusy = false;
      if (rows.isConnected) syncTools();
    }
  }
  function onReviewStorage(e) {
    if (!rows.isConnected) { detachKeys?.(); return; }
    if (!source || (e.key !== null && e.key !== reviewKey(source))) return;
    loadBaseline();
    if (reviewOrigin) draw();
  }
  function showBranch(node) {
    const fallbackIds = [];
    if (!node) {
      for (let p = branch?.node; p; p = p.parent) fallbackIds.push(p.id);
    }
    branchId = node?.task.id ?? null;
    branchFolds.clear();
    if (node) {
      draw();
      say(`하위 이슈 ${branch.node.items.length}개를 표시해요.`);
      clearBranch.focus();
    } else {
      draw(fallbackIds);
      say("하위 이슈 필터를 해제했어요.");
      focusRow(selected);
    }
  }
  bOpen.addEventListener("click", () => inspectSelection(true));
  bCopy.addEventListener("click", () => copySelected());
  bDelete.addEventListener("click", () => requestDelete());
  bUndo.addEventListener("click", () => undoLast());
  bMove.addEventListener("click", () => {
    const n = index.get(selected);
    if (!n) return;
    if (issues_()) {
      openParentSheet({ task: n.task, tasks, levels: ilevels(), onPick: (pid) => placeNode(n, pid == null ? null : index.get(`i${pid}`) ?? { task: { id: pid } }, null) });
      return;
    }
    openMoveSheet({ node: n, tree, free: free_(), onPick: (dest) => placeNode(n, dest, null) });
  });
  bAdd.addEventListener("click", () => {
    const n = index.get(selected);
    const parent = !n ? null : n.kind === "group" ? n : n.parent;
    openAddGroupSheet({
      parentLabel: parent?.label,
      onCreate: async (label) => {
        free = await api.structureAddGroup({ label, parent_id: parent?.nodeId ?? null });
        if (parent) folded.delete(parent.id);
        rebuild();
        draw();
        toast(`‘${label}’ 그룹을 만들었어요`);
      },
    });
  });

  // ---- 이슈 추가 · one sheet, with view-specific destinations ------------------------------------
  function addIssue(ctx = picked.size > 1 ? null : index.get(selected), { placement = "default", parentId } = {}) {
    const t = ctx?.task;
    const relative = placement === "above" || placement === "below";
    const group = issues_() ? null : !relative && ctx?.kind === "group" ? ctx : ctx?.parent;
    const rowOpened = rows.contains(document.activeElement);
    const asChild = placement === "child";
    let initialParent = parentId ?? null;
    if (initialParent == null && issues_() && t) {
      const inside = asChild || (placement === "default" && (ctx.level?.rank > 0 || ctx.children?.length));
      initialParent = inside ? t.id : t.parent_task_id;
    }
    const props = group?.assign ?? {};
    let location = Object.entries(props).map(([key, value]) => ({ key, label: pathText({ [key]: value }) }));
    let freePlacement;
    if (free_()) {
      location = [];
      for (let g = group; g; g = g.parent) location.unshift(g.label);
      const siblings = relative ? siblingsOf(ctx) : [];
      const before = placement === "above" ? ctx : placement === "below" ? siblings[siblings.indexOf(ctx) + 1] : null;
      freePlacement = {
        parent_id: group?.nodeId ?? null,
        before: before ? { kind: before.kind, id: before.nodeId ?? before.task.id } : null,
      };
    }
    openAddIssueSheet({
      mode: view.mode, levels: ilevels(), tasks, initialParent, asChild, location, props: free_() ? {} : props,
      onClose: () => { if (rowOpened) rowEls.get(selected || ctx?.id)?.focus({ preventScroll: true }); },
      onLevelsChanged: async (levels) => {
        view = { ...view, issue_levels: levels };
        await fetchAll();
        draw();
      },
      submit: async (data) => {
        const made = await hub.createTask({ ...data, free_placement: freePlacement });
        try {
          await fetchAll();
          rebuild();
          reveal(`i${made.id}`);
          say(`#${made.id} ‘${made.title}’를 만들었어요.`);
        } catch (e) {
          toast(`#${made.id} 저장됨 · 목록을 새로고침하지 못했어요 · ${e.message}`, { error: true });
        }
        return made;
      },
    });
  }
  activeAdd = () => addIssue();

  const inspectorContext = {
    tasks: () => tasks,
    canFocus: () => rows.isConnected && !document.querySelector("dialog[open]"),
    focusRow: () => focusRow(selected || [...rowEls.keys()][0]),
    onClose: () => { detail = false; card = ""; clearTimeout(inspectTimer); },
    openRelated(id) {
      if (review && !review.ids.has(`i${id}`)) leaveReview({ focus: false });
      if (branch && !branch.ids.has(`i${id}`)) {
        branchId = null;
        branchFolds.clear();
        rebuild();
      }
      reveal(`i${id}`);
      if (!rows.contains(document.activeElement)) focusRow(selected);
      inspectSelection(true);
    },
    addChild(id) { addIssue(index.get(`i${id}`), { placement: "child", parentId: id }); },
    levelsChanged: async (levels) => {
      if (!rows.isConnected) return;
      view = { ...view, issue_levels: levels };
      await fetchAll();
      draw();
    },
    patch: patchHierarchy,
  };

  function dismissDetail() {
    inspectorContext.onClose();
    closeInspector();
  }

  function inspectSelection(focus = false, delayed = false, selectionOnly = false) {
    clearTimeout(inspectTimer);
    if (!picked.size && !focus) { if (detail) dismissDetail(); return; }
    if (selectionOnly && picked.size < 2) { if (detail) dismissDetail(); return; }
    const show = () => {
      if (!rows.isConnected) return;
      const n = index.get(selected);
      if (!n) return;
      detail = true;
      if (picked.size > 1) {
        card = "selection";
        openStructureCard(inspectorContext, { kind: "구조 선택", title: `${picked.size}개 선택됨`, description: "한 행을 고르면 상세를 편집할 수 있어요." }, focus);
      } else if (n.task) {
        card = "";
        openInspector(n.task.id, { focus, context: inspectorContext });
      } else {
        card = n.id;
        const canRename = renamable(n);
        const canDelete = free_() || !n.none;
        openStructureCard(inspectorContext, {
          kind: free_() ? "자유 배치 그룹" : "분류 값",
          title: n.label,
          description: `${free_() && !n.key ? "" : `${n.level.label} · `}이슈 ${n.items.length}개`,
          actions: [
            ...(canRename ? [["이름 변경", () => renameGroup(n, rowEls.get(n.id))]] : []),
            [free_() ? "그룹에 이슈 추가" : "이 값으로 이슈 추가", () => addIssue(n, { placement: "child" })],
            ...(canDelete ? [["삭제…", requestDelete]] : []),
          ],
        }, focus);
      }
    };
    if (delayed) inspectTimer = setTimeout(show, 120);
    else show();
  }

  function syncTools() {
    const many = picked.size > 1;
    const n = many ? null : index.get(selected);
    const group = n?.kind === "group";
    const copyLabel = !n ? "복사" : n.kind === "issue" ? (n.level ? `${n.level.label} 복사` : "이슈 복사") : n.key === "epic" ? "에픽 복사" : "그룹 복사";
    bCopy.querySelector("span").textContent = copyLabel;
    let why = "";
    if (many) why = "행을 하나만 골라야 복사할 수 있어요";
    else if (!n) why = "복사할 행을 먼저 고르세요";
    else if (group && !free_() && (n.none || fields[n.key]?.type !== "choice")) why = n.none ? "미분류 그룹은 복사할 수 없어요" : "이 분류의 그룹은 복사할 수 없어요";
    bCopy.disabled = Boolean(why) || !n;
    bCopy.title = why || (n?.kind === "group" && !free_() && n.key === "epic" ? "같은 에픽의 모든 유형 가지의 이슈를 새 번호로 복사해요" : "새 번호의 독립된 복사본을 만들어요");
    bMove.disabled = !n || (group && !free_());
    bMove.title = issues_() ? "상위 이슈 바꾸기" : group && !free_() ? "그룹은 계층 순서를 바꿔 옮겨요" : "다른 그룹으로 이동";
    bOpen.disabled = !n;
    bAdd.hidden = !free_();
    const doomed = deleteItems([...picked], index, { free: free_() });
    bDelete.disabled = !doomed.items.length;
    bDelete.querySelector("span").textContent = doomed.items.length > 1 ? `삭제 ${doomed.items.length}` : "삭제";
    bDelete.title = !picked.size ? "삭제할 행을 먼저 고르세요" : !doomed.items.length ? "미분류 묶음은 분류 값이 아니라 지울 수 없어요" : "휴지통으로 보내요 · Delete";
    if (controls.active) {
      for (const button of [bMove, bCopy, bDelete]) {
        button.disabled = true;
        button.title = "구조 검색과 열 필터를 해제한 뒤 실행하세요.";
      }
    }
    const last = history.peekUndo();
    bUndo.disabled = controls.active || !last || history.busy || patchPending;
    bUndo.title = last ? `${last.label} 되돌리기 · Ctrl+Z` : "되돌릴 변경이 없어요";
    // V-065: with nothing selected only the always-possible actions show; the row actions appear with a selection.
    // Hidden buttons keep their handlers (menu, keys) and their place in the tab order when shown again.
    const selection = picked.size > 0 || Boolean(n);
    for (const button of [bCopy, bMove, bOpen, bDelete]) button.hidden = !selection;
    selectionRule.hidden = !selection;
    bBranch.hidden = !issues_() || !selection || Boolean(review);
    bUndo.hidden = !last;
    bBranch.disabled = !n;
    bBranch.setAttribute("aria-pressed", String(Boolean(branch && n === branch.node)));
    branchBar.hidden = !branch;
    if (branch) {
      const { ancestors, missingParentId } = issueAncestorPath(branch.node.task, tasksById);
      const path = [...ancestors, branch.node.task].map(issueLabel);
      if (missingParentId != null) path.unshift(missingIssueParentLabel(missingParentId));
      branchLabel.textContent = `하위 이슈 필터 · ${path.join(" › ")}`;
      branchLabel.title = branchLabel.textContent;
    }
    bReview.hidden = !issues_();
    bReview.setAttribute("aria-pressed", String(Boolean(review)));
    panel.classList.toggle("reviewing", Boolean(review));
    reviewBar.hidden = !review;
    if (review) {
      const count = review.changes.size;
      const summary = !baseline ? "아직 확인 기준이 없어요. 여기까지 확인하면 지금의 전체 이슈가 기준이 돼요."
        : count ? `마지막 확인 이후 ${count}개 변경 · 새 이슈, 상태, 납기`
          : "마지막 확인 이후 바뀐 이슈가 없어요.";
      const pending = reviewBusy || reviewLoading === reviewOrigin;
      const message = reviewError || (pending ? "전체 이슈를 확인하는 중이에요…" : summary);
      if (reviewSummary.textContent !== message) reviewSummary.textContent = message;
      bCheckpoint.disabled = pending || (!!baseline && !count && !reviewError);
    }
    const relevant = branch ? [...branch.ids].map((id) => index.get(id)) : [...index.values()];
    const groups = relevant.filter(hasKids).length;
    info.textContent = review ? `변경 이슈 ${review.changes.size}개` : branch ? `하위 이슈 ${branch.node.items.length}개`
      : issues_() ? `${tasks.length}개 이슈 · 하위가 있는 이슈 ${groups}개` : `${tasks.length}개 이슈 · ${groups}개 그룹`;
    if (!foot.contains(info)) foot.prepend(info);
    if (controls.active) info.textContent = `검색 결과 · 상위 경로 포함 ${rowEls.size}행`;
    const foldable = relevant.filter(canFold);
    bExpand.disabled = !foldable.some((n) => folds().has(n.id));
    bCollapse.disabled = foldable.every((n) => folds().has(n.id));
  }

  // ---- rows ---------------------------------------------------------------------------
  const pk = () => productKey();
  const controls = worksheetControls(kind => {
    if (kind === "search") scheduleSearch();
    else draw(null, true);
  });
  const bodyStatus = el("span", "slive");
  bodyStatus.setAttribute("role", "status");
  controls.bar.append(bodyStatus);
  let searchTimer, searchRequest;
  let appliedQuery = "", remoteMatches = new Set();
  const valueCache = new WeakMap();
  let columns = [], defaults = [], projection = null, headSignature = "";

  function drawHead() {
    const product = issues_() ? (pk() ? "상위 경로 / 제품 분류" : "상위 경로") : pk() ? "제품" : "";
    const labels = new Map([["title", "계층 / 이슈"], ["status", "상태 · 완료"]]);
    if (product) labels.set("path", product);
    labels.set("requester", "요청자");
    labels.set("due_date", "납기");
    defaults = [...labels.keys()];
    labels.set("id", "번호");
    labels.set("note", "저장 메모");
    for (const f of Object.values(fields)) {
      if (!["requester", "due_date"].includes(f.key)) labels.set("field:" + f.key, f.label);
    }
    columns = controls.columns(labels, defaults);
    const signature = JSON.stringify(columns.map(key => [key, labels.get(key)]));
    if (signature !== headSignature) {
      headSignature = signature;
      head.replaceChildren(...columns.map(key => {
        const button = controls.header(key, labels, columns);
        if (key === "path") button.classList.add("h-prod");
        if (key === "requester") button.classList.add("h-requester");
        return button;
      }));
    }
    panel.classList.toggle("custom-columns", controls.customized);
    panel.style.setProperty("--sheet-columns", columns.map(k => k === "title" ? "minmax(220px, 1fr)" : "104px").join(" "));
    panel.style.setProperty("--sheet-min", (230 + 114 * (columns.length - 1)) + "px");
    panel.classList.toggle("noprod", !product);
    panel.classList.toggle("issue-hierarchy", issues_());
  }

  function valuesOf(n) {
    if (!n.task) return { title: n.label };
    if (valueCache.has(n)) return valueCache.get(n);
    const t = n.task;
    const result = { title: t.title, id: `#${t.id}`, status: STATUS[t.status], requester: t.requester,
      due_date: t.due_date, note: t.note || "",
      level: levelsById.get(t.level_id)?.label, path: labelOf(fields[pk()], t.props?.[pk()]) };
    const parents = [];
    for (let p = n.parent; p; p = p.parent) parents.unshift(p.label ?? p.task.title);
    if (issues_() && !parents.length) parents.push("최상위");
    result.path = [...parents, result.path].filter(Boolean).join(" › ");
    for (const f of Object.values(fields)) result["field:" + f.key] = fieldText(f, t.props?.[f.key] ?? t[f.key]);
    valueCache.set(n, result);
    return result;
  }

  function cancelSearch() {
    clearTimeout(searchTimer);
    searchRequest?.abort();
  }

  function scheduleSearch() {
    cancelSearch();
    const query = controls.search.value.trim();
    if (!query || container.hidden) {
      appliedQuery = "";
      remoteMatches = new Set();
      rows.inert = false;
      bodyStatus.textContent = "";
      if (!container.hidden) draw(null, true, false);
      return;
    }
    // Keep the current selection until the complete result (including page bodies) is known.
    rows.inert = appliedQuery !== query;
    syncTools();
    bodyStatus.textContent = "검색 중…";
    const request = new AbortController();
    searchRequest = request;
    searchTimer = setTimeout(async () => {
      if (!rows.isConnected || request.signal.aborted) return;
      let matches = new Set(), message = "";
      try {
        const result = await api.todos({q: query}, request.signal);
        matches = new Set(result.items.map(t => t.id));
      } catch (error) {
        if (!request.signal.aborted) message = `본문 검색 실패 · ${error.message}`;
      }
      if (request.signal.aborted || !rows.isConnected || container.hidden) return;
      appliedQuery = query;
      remoteMatches = matches;
      rows.inert = false;
      bodyStatus.textContent = message;
      draw(null, true, false);
    }, 150);
  }

  function refreshSearch() {
    if (controls.search.value.trim()) scheduleSearch();
  }

  function arrangeCells(row, n) {
    if (!controls.customized) return;
    const cells = new Map([...row.children].map((cell, i) => [defaults[i], cell]));
    const values = valuesOf(n);
    row.replaceChildren(...columns.map(key => cells.get(key) ?? el("span", "c-tx", values[key] || "—")));
  }

  function foldBtn(n, label) {
    const open = projection?.context.has(n.id) || !folds().has(n.id);
    const fold = el("button", "fold");
    fold.type = "button";
    fold.tabIndex = -1;
    fold.setAttribute("aria-label", `${label} ${open ? "접기" : "펼치기"}`);
    fold.setAttribute("aria-expanded", String(open));
    fold.append(svg("chev", "i s"));
    fold.dataset.act = "fold";
    return fold;
  }

  function rollCell(n) {
    const roll = el("span", "rollc");
    const bar_ = el("span", "roll");
    const fill = el("i");
    fill.style.width = (n.items.length ? Math.round((n.done / n.items.length) * 100) : 0) + "%";
    bar_.append(fill);
    roll.append(bar_, el("span", "cnt", `${n.done}/${n.items.length}`));
    roll.setAttribute("aria-label", `완료 ${n.done} / 전체 ${n.items.length}`);
    return roll;
  }

  function groupRow(n, depth) {
    const open = projection?.context.has(n.id) || !folds().has(n.id);
    const r = el("div", "srow grp");
    const first = el("div", "c1");
    const name = el("b", "gname" + (n.none ? " none" : ""), n.label);
    name.dataset.act = "gname";
    first.append(controls.active ? el("span", "fold sp") : foldBtn(n, n.label), levelIcon(n.level), name, el("small", "lvname", n.level.label));
    if (free_()) first.append(gripCell());
    r.append(first, rollCell(n));
    r.setAttribute("aria-expanded", String(open));
    return r;
  }

  function issueRow(n) {
    const t = n.task;
    const delta = review?.changes.get(n.id);
    const kids = issues_() && n.children?.length > 0;
    const head = issues_() && (kids || n.level?.rank > 0);
    const r = el("div", "srow issue" + (t.status === "done" ? " done" : "") + (head ? " head" : ""));
    const first = el("div", "c1");
    const level = n.level ?? ilevels().find((l) => l.id === t.level_id);
    first.append(kids && canFold(n) ? foldBtn(n, t.title) : el("span", "fold sp"), levelGlyph(level), el("span", "tid", `#${t.id}`));
    const title = el("span", "stitle", t.title);
    title.dataset.act = "title";
    if (issues_()) title.title = t.title;
    first.append(title);
    if (delta?.added) first.append(el("span", "review-tag", "새 이슈"));
    else if (review && !delta) first.append(el("span", "review-tag context", "상위 경로"));
    else if (level) first.append(el("small", "lvname", level.label));
    if (n.outOfOrder) first.append(el("small", "lvname", "⤴ 역순"));
    if (free_()) first.append(gripCell());
    const st = el("span", "c-st");
    if (delta?.status) st.append(deltaCell(delta.status, (v) => STATUS[v] ?? v));
    else st.append(el("span", `pill st-${t.status}`, STATUS[t.status] ?? t.status));
    if (kids) {
      if (!delta?.status) st.append(el("span", "cnt sub", `${n.done}/${n.items.length}`));
      st.title = `하위 이슈 완료 ${n.done} / 전체 ${n.items.length}`;
      r.setAttribute("aria-expanded", String(!canFold(n) || !folds().has(n.id)));
    }
    const cells = [first, st];
    const product = labelOf(fields[pk()], t.props?.[pk()]);
    if (issues_()) {
      const { ancestors, missingParentId } = issueAncestorPath(t, tasksById);
      const labels = ancestors.map(issueLabel);
      const titles = ancestors.map((p) => p.title);
      if (missingParentId != null) {
        const missing = missingIssueParentLabel(missingParentId);
        labels.unshift(missing);
        titles.unshift(missing);
      }
      const cell = el("span", "c-tx c-prod issue-path-cell");
      const text = el("span", "issue-path-value");
      const nearest = titles.pop() ?? "최상위";
      if (titles.length) text.append(el("span", "path-prefix", `${titles.join(" › ")} ›`));
      text.append(el("span", "path-parent", nearest));
      cell.append(text);
      if (product) cell.append(el("span", "issue-product-value", `분류 · ${product}`));
      cell.title = `상위 경로 · ${labels.join(" › ") || "최상위"}${product ? `\n저장 분류 · ${product}` : ""}`;
      cells.push(cell);
    } else if (pk()) cells.push(el("span", "c-tx c-prod", product || "—"));
    cells.push(el("span", "c-tx c-requester", t.requester ? `@${t.requester}` : "—"));
    const due = el("span", "c-due");
    const di = dueInfo(t.due_date, t.status === "done");
    if (delta?.due) due.append(deltaCell(delta.due, (v) => v ?? "없음"));
    else due.append(di ? el("span", `pill ${di.level}`, t.due_date && di.level === "none" ? fmtMD(t.due_date) : di.text) : el("span", "c-tx", "—"));
    cells.push(due);
    r.append(...cells);
    return r;
  }

  function deltaCell([before, after], label) {
    const change = el("span", "review-delta");
    change.append(el("span", "previous", label(before)), el("strong", "current", `→ ${label(after)}`));
    return change;
  }

  function draw(branchFallbackIds = null, reuseTree = false, redrawControls = true) {
    const previousSelection = selected;
    const prevFocus = rows.contains(document.activeElement) ? document.activeElement.closest(".srow")?.dataset.id : null;
    const scroll = rows.scrollTop;
    if (redrawControls) {
      drawBar();
      drawFieldHint();
      drawHead();
    }
    if (!reuseTree) rebuild();
    rows.replaceChildren();
    rowEls = new Map();
    projection = searchProjection(index.values(), review ?? branch, appliedQuery, controls.filters, valuesOf, remoteMatches);
    const vis = visibleRows(tree, folds(), projection);
    if (controls.active && !vis.length) rows.append(el("p", "chip-note", "일치하는 항목이 없어요."));
    const visibleIds = vis.map(({ node }) => node.id);
    adopt(branchFallbackIds ? selectionAfterBranchClear(cur(), visibleIds, branchFallbackIds)
      : prune(cur(), new Set(visibleIds))); // a hidden row is never "selected"
    if (!review && !tasks.length) {
      rows.append(emptyState({
        title: "아직 이슈가 없어요", icon: "hier",
        desc: issues_() ? "에픽 같은 상위 이슈부터 만들어 보세요. 예: 프로젝트, 스터디, 업무" : "이슈를 추가하면 여기에 분류별로 모여요.",
        action: { label: "이슈 추가", run: () => addIssue(null) },
      }));
    } else {
      vis.forEach(({ node: n, depth }, i) => {
        const r = n.kind === "group" ? groupRow(n, depth) : issueRow(n);
        arrangeCells(r, n);
        r.dataset.id = n.id;
        r.setAttribute("role", "row");
        r.setAttribute("aria-level", String(depth + 1));
        r.setAttribute("aria-selected", String(picked.has(n.id)));
        r.style.setProperty("--d", depth);
        r.tabIndex = n.id === selected || (!selected && i === 0) ? 0 : -1;
        r.draggable = free_() || n.kind === "issue";
        rows.append(r);
        rowEls.set(n.id, r);
      });
    }
    foot.hidden = Boolean(review) && !vis.length;
    foot.replaceChildren(
      info,
      el("span", "", issues_() ? "이슈 가운데에 놓으면 그 하위로 · 가장자리는 같은 상위로 · Alt+→ 앞 이슈 안으로 · Alt+← 바깥으로"
        : free_() ? "그룹 가운데에 놓으면 하위로 · 가장자리는 앞뒤 순서 · Alt+방향키로 이동" : "이슈를 그룹에 놓으면 그 그룹의 분류 값으로 바뀌어요 · 계층 칩을 끌어 관점 변경"),
      el("span", "", "Enter 상세 편집 · Esc 구조로 복귀/닫기 · F2 이름 수정 · Shift·Ctrl 다중 선택 · Ctrl+Z 되돌리기"),
      ...(editorKeys.on ? [el("span", "", `Ctrl+Enter 같은 위치 · Shift+Enter ${issues_() ? "하위 이슈" : "그룹 안에"} 추가`)] : []),
    );
    notice.replaceChildren();
    if (view.free_reason) {
      const w = el("div", "notice warn");
      w.setAttribute("role", "status");
      w.append(svg("alert", "i s"), el("span", "", view.free_reason));
      const fix = el("button", "btn sm", "계층 다시 설정");
      fix.type = "button";
      fix.addEventListener("click", () => openLevelEditor({ ...view, mode: "fields" }, { onApplied: reloadScreen, openClasses: () => { location.hash = "#/structure/classes"; } }));
      w.append(fix);
      notice.append(w);
    }
    syncTools();
    head.hidden = !controls.active && Boolean(review) && !vis.length;
    head.style.paddingRight = `calc(var(--px) + ${rows.offsetWidth - rows.clientWidth}px)`;
    if (review) rows.scrollTop = scroll;
    if (prevFocus && rowEls.has(prevFocus)) rowEls.get(prevFocus).focus({ preventScroll: true });
    else if (prevFocus) inspectorContext.focusRow();
    if (detail && (!selected || (branchFallbackIds && !picked.size))) dismissDetail();
    else if (detail && (previousSelection !== selected || branchFallbackIds || (card && !document.activeElement.closest?.(".insp")))) inspectSelection();
  }

  function select(id, opts) { choose(single(id), opts); }
  function choose(sel, { focus = false } = {}) {
    adopt(sel);
    rows.querySelectorAll('.srow[aria-selected="true"]').forEach((x) => x.setAttribute("aria-selected", "false"));
    rows.querySelectorAll(".srow[tabindex='0']").forEach((x) => { x.tabIndex = -1; });
    for (const id of picked) rowEls.get(id)?.setAttribute("aria-selected", "true");
    const r = rowEls.get(selected);
    if (r) {
      r.tabIndex = 0;
      if (focus) r.focus();
    }
    syncTools();
  }

  function reveal(id) {
    if (review && !review.ids.has(id) && !reviewChanges(tasks, baseline).has(id)) {
      leaveReview({ focus: false });
    }
    let n = index.get(id);
    if (!n) return;
    for (let p = n.parent; p; p = p.parent) folds().delete(p.id);
    adopt(single(id));
    draw();
    if (detail) inspectSelection();
    rowEls.get(id)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ---- actions ------------------------------------------------------------------------
  const pathText = (assign) => Object.entries(assign).map(([k, v]) => `${fields[k]?.label ?? k} ${labelOf(fields[k], v) || "미분류"}`).join(" · ");

  async function placeNode(node, dest, before) {
    if (controls.active) return say("이 작업은 구조 검색과 열 필터를 해제한 뒤 실행하세요.");
    // dest: group node or null (top level); before: sibling node or null (end)
    if (issues_()) {
      const t = node.task;
      const to = dest?.task?.id ?? null;
      const prev = t.parent_task_id ?? null;
      if (dest?.kind && isInside(dest, node)) { say("이슈를 자기 하위로 옮길 수 없어요. 순환이 생겨요."); return; }
      if (prev === to) { say("이미 이 위치에 있어요."); return; }
      try {
        await patchHierarchy(t, { parent_task_id: to });
        if (dest?.id) folds().delete(dest.id);
        await refreshTasks(true);
        rebuild();
        reveal(node.id);
      } catch (e) {
        toast(`옮기지 못했어요 · ${e.message}`, { error: true });
      }
      return;
    }
    if (free_()) {
      if (node.kind === "group" && dest && isInside(dest, node)) { say("그룹을 자기 하위로 옮길 수 없어요. 순환이 생겨요."); return; }
      try {
        const res = await api.structureFreeMove({
          kind: node.kind, id: node.kind === "group" ? node.nodeId : node.task.id, parent_id: dest?.nodeId ?? null,
          before: before ? { kind: before.kind, id: before.kind === "group" ? before.nodeId : before.task.id } : null,
        });
        free = res.free;
        if (res.changed.length) await refreshTasks(true);
        if (dest) folded.delete(dest.id);
        rebuild();
        reveal(node.id);
        toast(res.changed.length ? `${res.changed.length}개 이슈의 분류 값이 바뀌었어요 · ${dest ? pathText(dest.assign) : ""}`.replace(/ · $/, "") : "위치를 옮겼어요");
      } catch (e) {
        toast(e.message, { error: true });
      }
      return;
    }
    // classification view: the destination group's values become the issue's values
    const t = node.task;
    const diff = {};
    const prev = {};
    for (const [k, v] of Object.entries(dest.assign)) {
      const cur = t.props?.[k] ?? null;
      if (cur !== v) { diff[k] = v; prev[k] = cur; }
    }
    if (!Object.keys(diff).length) { say("이미 이 그룹에 있어요."); return; }
    try {
      await hub.patchTask(t.id, { props: diff });
      toast(`#${t.id} → ${pathText(dest.assign)}`, { action: { label: "되돌리기", run: () => hub.patchTask(t.id, { props: prev }) } });
      adopt(single(node.id));
    } catch (e) {
      toast(`옮기지 못했어요 · ${e.message}`, { error: true, action: { label: "다시 시도", run: () => placeNode(node, dest, before) } });
    }
  }

  async function copySelected() {
    if (controls.active) return say("이 작업은 구조 검색과 열 필터를 해제한 뒤 실행하세요.");
    const n = index.get(selected);
    if (!n || bCopy.disabled) return;
    try {
      let res, focusId;
      if (n.kind === "issue") {
        res = await api.structureCopy({ kind: "issue", task_id: n.task.id });
        focusId = `i${res.created[0]}`;
      } else if (free_()) {
        res = await api.structureCopy({ kind: "node", node_id: n.nodeId });
        free = res.free;
        focusId = `g${res.node_id}`;
      } else {
        res = await api.structureCopy({ kind: "group", field_key: n.key, value: n.value, task_ids: n.items.map((t) => t.id) });
        focusId = res.created.length ? `i${res.created[0]}` : "";
      }
      await refreshTasks(true);
      if (res.option) fields = Object.fromEntries((await api.todoFields()).map((x) => [x.key, x]));
      rebuild();
      reveal(index.has(focusId) ? focusId : n.id);
      if (n.kind === "issue") {
        const id = res.created[0];
        toast(`새 이슈 #${id}로 복사했어요`, { action: { label: "열기", run: () => openInspector(id) } });
      } else {
        toast(`하위 이슈 ${res.created.length}개를 새 번호의 독립된 복사본으로 만들었어요${res.option ? ` · ‘${res.option.label}’` : ""}`);
      }
    } catch (e) {
      toast(`복사하지 못했어요 · ${e.message}`, { error: true, action: { label: "다시 시도", run: copySelected } });
    }
  }

  async function refreshTasks(silent = false) {
    if (await fetchTaskList() && !silent && rows.isConnected) draw();
  }
  activeRefresh = async (all = false) => {
    try {
      if (all) {
        const [next, levels] = await Promise.all([api.todoFields(), issues_() ? api.structureLevels() : null]);
        fields = Object.fromEntries(next.map((x) => [x.key, x]));
        if (levels) view = { ...view, issue_levels: levels };
      }
      await refreshTasks();
      refreshSearch();
    } catch { /* keep the last picture */ }
  };

  let sayTimer = 0;
  function say(msg) {
    live.textContent = msg;
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { live.textContent = ""; }, 3500);
  }

  function renameIssue(n, rowEl) {
    const titleEl = rowEl.querySelector(".stitle");
    if (!titleEl || rowEl.querySelector(".ttitle-edit")) return;
    const t = n.task;
    const input = el("input", "ttitle-edit sedit");
    input.type = "text";
    input.value = t.title;
    input.setAttribute("aria-label", "이슈 제목");
    rowEl.draggable = false;
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      rowEl.draggable = true;
      if (save && v && v !== t.title) {
        titleEl.textContent = v;
        input.replaceWith(titleEl);
        try { await hub.patchTask(t.id, { title: v }); } catch (e) {
          titleEl.textContent = t.title;
          toast(`저장하지 못했어요 · ${e.message}`, { error: true });
        }
      } else {
        input.replaceWith(titleEl);
        if (save && !v) toast("제목은 비울 수 없어요", { error: true });
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(true); rowEl.focus(); }
      if (e.key === "Escape") { e.preventDefault(); finish(false); rowEl.focus(); }
    });
    input.addEventListener("blur", () => finish(true));
    titleEl.replaceWith(input);
    input.focus();
    input.select();
  }

  // V-011: a group of the classification view is a classification value -> rename the option in place
  const renamable = (n) => n?.kind === "group" && (free_() || (!n.none && fields[n.key]?.type === "choice"));
  function renameGroup(n, rowEl) {
    if (controls.active) return say("이 작업은 구조 검색과 열 필터를 해제한 뒤 실행하세요.");
    const nameEl = rowEl?.querySelector(".gname");
    if (!nameEl || !renamable(n) || rowEl.querySelector(".sedit")) return;
    const field = fields[n.key];
    const input = el("input", "ttitle-edit sedit");
    input.type = "text";
    input.value = n.label;
    input.maxLength = 50;
    input.setAttribute("aria-label", free_() ? "그룹 이름" : `${field.label} 값 이름`);
    let done = false;
    const setLabel = (label) => api.patchField(n.key, { options: field.options.map((o) => (o.value === n.value ? { ...o, label } : o)) });
    const finish = async (save) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      input.replaceWith(nameEl);
      if (!save || !v || v === n.label) return;
      const before = n.label;
      try {
        if (free_()) {
          free = await api.structureRenameGroup(n.nodeId, v);
          draw();
          toast(`그룹 ‘${before}’ → ‘${v}’`);
          return;
        }
        await setLabel(v);
        hub.emit({ kind: "fields" });
        toast(`${field.label} ‘${before}’ → ‘${v}’`, { action: { label: "되돌리기", run: async () => { await api.patchField(n.key, { options: (await api.todoFields()).find((f) => f.key === n.key).options.map((o) => (o.value === n.value ? { ...o, label: before } : o)) }); hub.emit({ kind: "fields" }); } } });
      } catch (e) { toast(`이름을 바꾸지 못했어요 · ${e.message}`, { error: true }); }
    };
    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(true); rowEl.focus(); }
      if (e.key === "Escape") { e.preventDefault(); finish(false); rowEl.focus(); }
    });
    input.addEventListener("blur", () => finish(true));
    nameEl.replaceWith(input);
    input.focus();
    input.select();
  }

  // ---- delete / undo / redo (V-004) ----------------------------------------------------
  // Deleting is a soft delete on the server (one trash record per operation). The stack below only remembers the
  // record ids, so Ctrl+Z can restore several deletions in reverse order and Ctrl+Shift+Z / Ctrl+Y repeats them.
  const labelFor = (items, res) => {
    if (items.length === 1 && items[0].kind === "issue") {
      const t = tasks.find((x) => x.id === items[0].id);
      return t ? `#${t.id} ‘${t.title.length > 24 ? `${t.title.slice(0, 24)}…` : t.title}’` : res.summary;
    }
    return res.summary;
  };

  // Rows changed on the server: reload what the picture is made of, then repaint.
  async function settle(res, then) {
    if (free_() && res.free) free = res.free;
    hub.applyDays(res.journal_days);
    await refreshTasks(true);
    fields = Object.fromEntries((await api.todoFields()).map((x) => [x.key, x])); // a value delete / restore edits options
    rebuild();
    then?.();
    draw();
  }

  function focusRow(id) {
    const r = rowEls.get(id);
    if (!r) return;
    r.focus({ preventScroll: true });
    r.scrollIntoView({ block: "nearest" });
  }

  async function patchHierarchy(t, after) {
    if (controls.active) throw new Error("상위 이슈나 수준을 바꾸려면 구조 검색과 열 필터를 해제하세요.");
    if (patchPending || history.busy) throw new Error("이전 변경을 저장하는 중이에요.");
    patchPending = true;
    syncTools();
    try {
      const prev = await api.getTodo(t.id);
      const before = Object.fromEntries(Object.keys(after).map((key) => [key, prev[key]]));
      if (Object.keys(after).every((key) => before[key] === after[key])) return;
      const level = (id) => ilevels().find((l) => l.id === id)?.label ?? "";
      const change = "level_id" in after ? `${level(before.level_id)} → ${level(after.level_id)}` : "상위 변경";
      const entry = { type: "patch", id: t.id, before, after, label: `#${t.id} ${change}` };
      if (after.parent_task_id != null) folds().delete(`i${after.parent_task_id}`);
      await hub.patchTask(t.id, after);
      history.push(entry);
      toast(`${entry.label} 적용했어요`, { action: { label: "되돌리기", run: () => {
        if (history.peekUndo() === entry) return undoLast();
      } } });
    } finally {
      patchPending = false;
      syncTools();
    }
  }

  async function applyHierarchyHistory(entry, redo) {
    const expected = redo ? entry.before : entry.after;
    const target = redo ? entry.after : entry.before;
    const current = await api.getTodo(entry.id);
    if (Object.keys(expected).some((key) => current[key] !== expected[key])) {
      throw Object.assign(new Error("이슈가 이미 변경되었어요."), { status: 409 });
    }
    if (target.parent_task_id != null) folds().delete(`i${target.parent_task_id}`);
    await hub.patchTask(entry.id, target);
  }

  async function requestDelete() {
    if (controls.active) return say("이 작업은 구조 검색과 열 필터를 해제한 뒤 실행하세요.");
    const ids = [...picked].filter((id) => rowEls.has(id));
    if (!ids.length) { say("삭제할 행을 먼저 고르세요."); return; }
    const { items, blockedGroups } = deleteItems(ids, index, { free: free_() });
    if (!items.length) { say("미분류 묶음은 분류 값이 아니라 지울 수 없어요."); return; }
    const onlyValues = items.every((i) => i.kind === "value");
    const hasGroups = items.some((i) => i.kind !== "issue") || ids.some((id) => index.get(id)?.kind === "issue" && index.get(id).children?.length > 0);
    try {
      let children = "move_up";
      const impact = await api.structureDeletePreview({ items, children });
      if (impact.needs_confirm) {
        children = await openDeleteSheet({ hasGroups, modes: onlyValues ? VALUE_MODES : undefined, fetchImpact: (c) => api.structureDeletePreview({ items, children: c }) });
        if (!children) { focusRow(selected); return; }
      }
      await runDelete(items, children, blockedGroups);
    } catch (e) {
      toast(`삭제하지 못했어요 · ${e.message}`, { error: true });
    }
  }

  async function runDelete(items, children, blockedGroups = 0) {
    const vis = [...rowEls.keys()];
    const res = await api.structureDelete({ items, children });
    const label = labelFor(items, res);
    history.push({ label, items, children, trashId: res.trash_id });
    await settle(res, () => {
      const gone = new Set(vis.filter((id) => !index.has(id)));
      adopt(single(neighbourAfterRemoval(vis, gone)));
    });
    focusRow(selected);
    const skip = blockedGroups ? ` · 미분류 묶음 ${blockedGroups}개는 건너뛰었어요` : "";
    say(`${label} 삭제됨. Ctrl+Z로 되돌릴 수 있어요.`);
    toast(`${label} 삭제했어요${skip}`, { action: { label: "되돌리기", run: undoLast }, ms: 8000 });
  }

  const rowIds = (res) => [...res.groups.map((g) => `g${g}`), ...res.issues.map((t) => `i${t}`)];
  function showRestored(res) {
    const ids = rowIds(res).filter((id) => index.has(id));
    for (const id of ids) for (let p = index.get(id).parent; p; p = p.parent) folds().delete(p.id);
    const first = ids[0] ?? "";
    adopt({ ids: new Set(ids), anchor: first, active: first });
  }

  async function undoLast() {
    if (controls.active) return say("이 작업은 구조 검색과 열 필터를 해제한 뒤 실행하세요.");
    if (patchPending) return;
    const e = history.takeUndo();
    if (!e) { say("되돌릴 변경이 없어요."); return; }
    if (e.type === "patch") return finishHierarchyHistory(e, false);
    try {
      const res = await api.structureRestore(e.trashId);
      history.doneUndo(e);
      await settle(res, () => showRestored(res));
      focusRow(selected);
      say(`${e.label} 되돌렸어요.`);
      const note = res.journal_skipped ? ` · 일지 줄 ${res.journal_skipped}개는 바뀌어 있어 연결을 다시 걸지 못했어요` : "";
      toast(`${e.label} 되돌렸어요${note}`, history.peekRedo() ? { action: { label: "다시 삭제", run: redoLast } } : {});
    } catch (err) {
      history.failUndo(e, !(err.status === 404 || err.status === 409)); // gone / already restored: drop the entry
      toast(`되돌리지 못했어요 · ${err.message}`, { error: true });
      syncTools();
    }
  }

  async function redoLast() {
    if (controls.active) return say("이 작업은 구조 검색과 열 필터를 해제한 뒤 실행하세요.");
    if (patchPending) return;
    const e = history.takeRedo();
    if (!e) { say("다시 적용할 변경이 없어요."); return; }
    if (e.type === "patch") return finishHierarchyHistory(e, true);
    try {
      const vis = [...rowEls.keys()];
      const res = await api.structureDelete({ items: e.items, children: e.children });
      e.trashId = res.trash_id;
      history.doneRedo(e);
      await settle(res, () => {
        const gone = new Set(vis.filter((id) => !index.has(id)));
        adopt(single(neighbourAfterRemoval(vis, gone)));
      });
      focusRow(selected);
      say(`${e.label} 다시 삭제했어요.`);
      toast(`${e.label} 다시 삭제했어요`, { action: { label: "되돌리기", run: undoLast } });
    } catch (err) {
      history.failRedo(e, !(err.status === 404 || err.status === 409));
      toast(`다시 삭제하지 못했어요 · ${err.message}`, { error: true });
      syncTools();
    }
  }

  async function finishHierarchyHistory(entry, redo) {
    try {
      await applyHierarchyHistory(entry, redo);
      (redo ? history.doneRedo : history.doneUndo)(entry);
      toast(`${entry.label} ${redo ? "다시 적용했어요" : "되돌렸어요"}`);
    } catch (e) {
      (redo ? history.failRedo : history.failUndo)(entry, e.status !== 404 && e.status !== 409);
      toast(`변경을 적용하지 못했어요 · ${e.message}`, { error: true });
    } finally {
      syncTools();
    }
  }

  // Document-level keys so Delete / Ctrl+Z also work right after a click on empty space. Typing targets, open dialogs
  // and the inspector keep their own keys.
  function onDocKey(e) {
    if (!rows.isConnected) { detachKeys?.(); return; }
    if (container.hidden) return;
    if (e.defaultPrevented || e.isComposing || e.altKey) return;
    if (document.querySelector("dialog[open]") || isTypingTarget(e.target) || e.target.closest?.(".memo-wrap")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.code === "KeyZ" ? "z" : e.code === "KeyY" ? "y" : e.key;
    if (mod && k === "z") { e.preventDefault(); (e.shiftKey ? redoLast : undoLast)(); return; }
    if (mod && !e.shiftKey && k === "y") { e.preventDefault(); redoLast(); return; }
    const inList = e.target === document.body || panel.contains(e.target);
    if (!mod && e.key === "Delete" && inList) { e.preventDefault(); requestDelete(); }
    else if (e.metaKey && e.key === "Backspace" && inList) { e.preventDefault(); requestDelete(); }
  }
  document.addEventListener("keydown", onDocKey);
  window.addEventListener("storage", onReviewStorage);
  window.addEventListener("focus", refreshSearch);
  detachKeys = () => {
    cancelSearch();
    window.removeEventListener("focus", refreshSearch);
    document.removeEventListener("keydown", onDocKey);
    window.removeEventListener("storage", onReviewStorage);
    detachKeys = null;
  };

  // ---- events (delegated) --------------------------------------------------------------
  const rowOf = (e) => e.target.closest?.(".srow");
  const toggleFold = (id) => { if (controls.active) return; folds().has(id) ? folds().delete(id) : folds().add(id); draw(); };

  rows.addEventListener("mousedown", (e) => { if (e.shiftKey && rowOf(e)) e.preventDefault(); }); // no text selection while ranging
  rows.addEventListener("click", (e) => {
    const r = rowOf(e);
    if (!r || e.target.closest(".sedit")) return;
    const n = index.get(r.dataset.id);
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    if (e.target.closest('[data-act="fold"]')) { toggleFold(n.id); return; }
    const again = detail && picked.size === 1 && selected === n.id && inspectorOpenId() === n.task?.id;
    choose(selClick(cur(), n.id, mods, [...rowEls.keys()]), { focus: true });
    inspectSelection(false, false, mods.shift || mods.ctrl);
    if (!mods.shift && !mods.ctrl && again && e.detail === 1 && e.target.closest('[data-act="title"]')) renameIssue(n, r);
  });

  const siblingsOf = (n) => (n.parent ? n.parent.children : tree);
  rows.addEventListener("keydown", (e) => {
    const r = rowOf(e);
    if (!r || e.target !== r) return;
    const n = index.get(r.dataset.id);
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      if (!editorKeys.on || e.altKey || e.isComposing || e.repeat || (e.shiftKey && (e.ctrlKey || e.metaKey))) return;
      e.preventDefault();
      if (picked.size <= 1) addIssue(n, { placement: e.shiftKey ? "child" : "same" });
      return;
    }
    const ids = [...rowEls.keys()];
    const i = ids.indexOf(n.id);
    const go = (id) => {
      if (!id) return;
      e.preventDefault();
      choose(moveTo(cur(), id, { shift: e.shiftKey }, ids), { focus: true });
      inspectSelection(false, !e.shiftKey, e.shiftKey);
    };
    if ((e.ctrlKey || e.metaKey) && (e.code === "KeyA" || e.key.toLowerCase() === "a")) {
      e.preventDefault();
      choose(selectAll(cur(), ids), { focus: true });
      inspectSelection(false, false, true);
      return;
    }
    if (e.altKey && issues_()) {
      const sib = siblingsOf(n), k = sib.indexOf(n);
      if (e.key === "ArrowRight" && k > 0) placeNode(n, sib[k - 1], null);
      else if (e.key === "ArrowRight") say("앞에 같은 상위의 이슈가 없어요.");
      else if (e.key === "ArrowLeft" && n.parent) placeNode(n, n.parent.parent ?? null, null);
      else if (e.key === "ArrowLeft") say("이미 최상위예요.");
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") say("이슈 계층의 순서는 수준·번호 순이에요. Alt+→ 하위로, Alt+← 바깥으로 옮겨요.");
      if (e.key.startsWith("Arrow")) e.preventDefault();
      return;
    }
    if (e.altKey && free_()) {
      const sib = siblingsOf(n), k = sib.indexOf(n);
      let handled = true;
      if (e.key === "ArrowUp" && k > 0) placeNode(n, n.parent, sib[k - 1]);
      else if (e.key === "ArrowDown" && k < sib.length - 1) placeNode(n, n.parent, sib[k + 2] ?? null);
      else if (e.key === "ArrowRight" && k > 0 && sib[k - 1].kind === "group") placeNode(n, sib[k - 1], null);
      else if (e.key === "ArrowLeft" && n.parent) { const gp = n.parent.parent; const ps = siblingsOf(n.parent); placeNode(n, gp ?? null, ps[ps.indexOf(n.parent) + 1] ?? null); }
      else handled = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key);
      if (handled) e.preventDefault();
      return;
    }
    if (e.key === "ArrowDown") go(ids[i + 1]);
    else if (e.key === "ArrowUp") go(ids[i - 1]);
    else if (e.key === "Home") go(ids[0]);
    else if (e.key === "End") go(ids[ids.length - 1]);
    else if (e.key === "ArrowRight" && hasKids(n)) { if (canFold(n) && folds().has(n.id)) { e.preventDefault(); toggleFold(n.id); } else go(ids[i + 1]); }
    else if (e.key === "ArrowLeft" && canFold(n) && !folds().has(n.id)) { e.preventDefault(); toggleFold(n.id); }
    else if (e.key === "ArrowLeft" && n.parent) go(n.parent.id);
    else if (e.key === "Enter") {
      e.preventDefault();
      if (!picked.size) select(n.id);
      inspectSelection(true);
    }
    else if (e.key === " ") {
      e.preventDefault();
      const mod = e.ctrlKey || e.metaKey;
      if (mod) choose(toggleActive(cur()));
      else select(n.id);
      inspectSelection(false, false, mod);
    }
    else if (e.key === "Escape") {
      e.preventDefault();
      if (picked.size > 1) select(n.id);
      dismissDetail();
      focusRow(n.id);
    }
    else if (e.key === "F2" && n.kind === "issue") { e.preventDefault(); renameIssue(n, r); }
    else if (e.key === "F2" && renamable(n)) { e.preventDefault(); renameGroup(n, r); }
  });

  // ---- context menu (V-010): the toolbar buttons' own handlers, so delete keeps its confirm sheet and undo stack ----
  registerContext(rows, (ctx) => {
    const r = ctx.target.closest?.(".srow");
    const n = r && index.get(r.dataset.id);
    if (!n) return null;
    if (!picked.has(n.id)) select(n.id, { focus: true });
    const many = picked.size > 1;
    const group = n.kind === "group";
    const sib = siblingsOf(n);
    const k = sib.indexOf(n);
    const doomed = deleteItems([...picked], index, { free: free_() });
    const last = history.peekUndo();
    const place = issues_() && !many ? [
      { label: "앞 이슈 안으로", icon: "indent", keys: "Alt+→", disabled: !(k > 0) && "앞에 같은 상위의 이슈가 없어요", run: () => placeNode(n, sib[k - 1], null) },
      { label: "한 단계 바깥으로", icon: "outdent", keys: "Alt+←", disabled: !n.parent && "이미 최상위예요", run: () => placeNode(n, n.parent.parent ?? null, null) },
      { separator: true },
    ] : free_() && !many ? [
      { label: "위로", icon: "arrow-up", keys: "Alt+↑", disabled: k <= 0 && "맨 위예요", run: () => placeNode(n, n.parent, sib[k - 1]) },
      { label: "아래로", icon: "arrow-down", keys: "Alt+↓", disabled: k >= sib.length - 1 && "맨 아래예요", run: () => placeNode(n, n.parent, sib[k + 2] ?? null) },
      { label: "앞 그룹 안으로", icon: "indent", keys: "Alt+→", disabled: !(k > 0 && sib[k - 1].kind === "group") && "앞에 그룹이 없어요", run: () => placeNode(n, sib[k - 1], null) },
      { label: "한 단계 바깥으로", icon: "outdent", keys: "Alt+←", disabled: !n.parent && "이미 최상위예요", run: () => { const ps = siblingsOf(n.parent); placeNode(n, n.parent.parent ?? null, ps[ps.indexOf(n.parent) + 1] ?? null); } },
      { separator: true },
    ] : [];
    return [
      [
        !many ? { label: "상세 열기", icon: "open", keys: "Enter", run: () => inspectSelection(true) } : null,
        n.kind === "issue" ? taskPreview(n.task) : null,
        !many && canFold(n) ? { label: folds().has(n.id) ? "펼치기" : "접기", icon: "chev", keys: folds().has(n.id) ? "→" : "←", run: () => toggleFold(n.id) } : null,
        !many && issues_() && !review ? { label: branchId === n.task.id ? "하위 이슈 필터 해제" : "하위 이슈만 보기", icon: "search", run: () => showBranch(branchId === n.task.id ? null : n) } : null,
        !many && !group ? { label: "이름 변경", icon: "edit", keys: "F2", run: () => renameIssue(n, rowEls.get(n.id)) } : null,
        !many && renamable(n) ? { label: free_() ? "그룹 이름 변경" : "값 이름 변경", icon: "edit", keys: "F2", run: () => renameGroup(n, rowEls.get(n.id)) } : null,
      ],
      [
        !many ? { label: "같은 위치에 추가", icon: "plus", keys: editorKeys.on ? "Ctrl+Enter" : "", run: () => addIssue(n, { placement: "same" }) } : null,
        !many ? { label: issues_() ? "하위 이슈 추가" : "그룹 안에 추가", icon: "plus", keys: editorKeys.on ? "Shift+Enter" : "", run: () => addIssue(n, { placement: "child" }) } : null,
        !many && free_() ? { label: "위에 추가", icon: "arrow-up", run: () => addIssue(n, { placement: "above" }) } : null,
        !many && free_() ? { label: "아래에 추가", icon: "arrow-down", run: () => addIssue(n, { placement: "below" }) } : null,
      ],
      [
        { label: bCopy.textContent.trim() || "복사", icon: "copy", disabled: bCopy.disabled && (bCopy.title || "복사할 수 없어요"), run: copySelected },
        { label: "이동", icon: "move-to", disabled: bMove.disabled && (many ? "행을 하나만 골라야 해요" : bMove.title), items: many ? null : [...place, { label: issues_() ? "상위 이슈 바꾸기…" : "다른 그룹으로…", icon: "move-to", run: () => bMove.click() }] },
      ],
      [
        last ? { label: `${last.label} 되돌리기`, icon: "undo", keys: "Ctrl+Z", disabled: (history.busy || patchPending) && "처리 중이에요", run: undoLast } : null,
        { label: doomed.items.length > 1 ? `삭제 ${doomed.items.length}개` : "삭제", icon: "trash", danger: true, keys: "Delete", disabled: !doomed.items.length && "미분류 묶음은 지울 수 없어요", run: requestDelete },
      ],
    ];
  });

  // drag and drop: where would it land?
  const clearDrop = () => rows.querySelectorAll(".drop-in,.drop-before,.drop-after,.drop-bad").forEach((x) => x.classList.remove("drop-in", "drop-before", "drop-after", "drop-bad"));
  function dropPlan(target, e) {
    const src = dragging?.node;
    if (!src || target === src) return null;
    if (issues_()) {
      const r = rowEls.get(target.id).getBoundingClientRect();
      const f = (e.clientY - r.top) / r.height;
      if (f < 0.25) return { dest: target.parent, before: target, mode: "before" };
      if (f > 0.75) return { dest: target.parent, before: null, mode: "after" };
      return { dest: target, before: null, mode: "in" };
    }
    if (!free_()) return target.kind === "group" ? { dest: target, before: null, mode: "in" } : target.parent ? { dest: target.parent, before: null, mode: "in", row: target.parent } : null;
    const r = rowEls.get(target.id).getBoundingClientRect();
    const f = (e.clientY - r.top) / r.height;
    if (target.kind === "group") {
      if (f < 0.28) return { dest: target.parent, before: target, mode: "before" };
      return { dest: target, before: null, mode: "in" };
    }
    if (f < 0.5) return { dest: target.parent, before: target, mode: "before" };
    const sib = siblingsOf(target);
    return { dest: target.parent, before: sib[sib.indexOf(target) + 1] ?? null, mode: "after" };
  }
  rows.addEventListener("dragstart", (e) => {
    const r = rowOf(e);
    if (!r || r.querySelector(".sedit")) { e.preventDefault(); return; }
    const n = index.get(r.dataset.id);
    dragging = { node: n };
    select(n.id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", n.id);
    r.classList.add("dragging");
  });
  rows.addEventListener("dragend", () => { dragging = null; clearDrop(); rows.querySelectorAll(".dragging").forEach((x) => x.classList.remove("dragging")); });
  rows.addEventListener("dragover", (e) => {
    const r = rowOf(e);
    if (!r || !dragging?.node) return;
    const target = index.get(r.dataset.id);
    clearDrop();
    const plan = dropPlan(target, e);
    if (!plan) return;
    if ((dragging.node.kind === "group" || issues_()) && plan.dest && isInside(plan.dest, dragging.node)) {
      r.classList.add("drop-bad");
      e.dataTransfer.dropEffect = "none";
      say(issues_() ? "이슈를 자기 하위로 옮길 수 없어요." : "그룹을 자기 하위로 옮길 수 없어요.");
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (plan.mode === "in") (plan.row ? rowEls.get(plan.row.id) : r).classList.add("drop-in");
    else r.classList.add(plan.mode === "before" ? "drop-before" : "drop-after");
  });
  rows.addEventListener("dragleave", (e) => { if (!rows.contains(e.relatedTarget)) clearDrop(); });
  rows.addEventListener("drop", (e) => {
    const r = rowOf(e);
    if (!r || !dragging?.node) return;
    e.preventDefault();
    const target = index.get(r.dataset.id);
    const plan = dropPlan(target, e);
    const src = dragging.node;
    clearDrop();
    dragging = null;
    if (plan) placeNode(src, plan.dest, plan.before);
  });

  await fetchAll();
  const sheet = el("div", "worksheet-scroll");
  sheet.append(head, rows);
  panel.replaceChildren(toolbar, controls.bar, branchBar, reviewBar, sheet, foot);
  container.replaceChildren(bar, fieldHint, notice, panel);
  draw();
  return refreshSearch;
}

export async function renderStructure(container, tab = "tree", onViewed) {
  const page = el("div", "page structure");
  const hero = el("div", "hero");
  const grow = el("div", "grow");
  const lead = el("p", "lead");
  lead.append(el("b", "", "에픽도 이슈"), "예요. 어느 수준이든 여기서 바로 추가·수정·삭제하고, 분류 기준으로도 묶어 볼 수 있어요.");
  grow.append(el("div", "eyebrow", "구조"), el("h1", "h1", "업무 구조"), lead);
  hero.append(grow);
  const tabs = el("div", "chips tabsw");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "구조 화면");
  const host = el("div", "shost");
  const savedHost = el("div", "shost");
  savedHost.hidden = true;
  let refreshSaved = null, refreshWorksheetSearch = null;
  let shown = tab;
  let switching = false;
  const tabButtons = new Map();
  for (const [k, label, href] of [
    ["tree", "이슈 구조", "#/structure"],
    ["saved", "저장 보기"],
    ["classes", "분류 관리", "#/structure/classes"],
    ["rules", "페이지 위치 규칙", "#/structure/rules"],
  ]) {
    const b = el("button", "chip", label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(tab === k));
    b.addEventListener("click", () => {
      if (k === shown) return;
      if (k === "saved" || k === tab) switchView(k);
      else location.hash = href;
    });
    tabButtons.set(k, b);
    tabs.append(b);
  }
  hero.append(tabs);
  let add = null;
  if (tab === "tree") {
    add = el("button", "btn pri hero-add");
    add.type = "button";
    add.disabled = true;
    add.append(svg("plus", "i s"), el("span", "", "이슈 추가"));
    add.title = "선택한 위치에 이슈를 추가해요 · 에픽 같은 상위 이슈도 여기서";
    add.addEventListener("click", () => activeAdd?.());
    hero.insertBefore(add, tabs);
  }
  page.append(hero, host, savedHost);
  container.replaceChildren(page);
  host.replaceChildren(skeleton(5));
  activeRefresh = null;
  activeAdd = null;
  hub.on((info) => {
    if (info.kind !== "task" && info.kind !== "fields") return;
    activeRefresh?.(info.kind === "fields");
    if (shown === "saved") refreshSaved?.(info.kind === "fields");
  });

  async function switchView(next) {
    if (switching) return;
    switching = true;
    try {
      if (!await flushInspectorMemo()) {
        toast("메모를 저장하지 못했어요. 편집 내용은 이 화면에 남아 있어요.", { error: true });
        return;
      }
      if (!page.isConnected) return;
      closeInspector();
      shown = next;
      host.hidden = shown === "saved";
      savedHost.hidden = !host.hidden;
      refreshWorksheetSearch?.();
      if (add) add.hidden = host.hidden;
      for (const [key, control] of tabButtons) control.setAttribute("aria-pressed", String(key === shown));
      if (shown === "saved") {
        if (refreshSaved) refreshSaved(true);
        else refreshSaved = mountSavedViews(savedHost);
      }
    } finally {
      switching = false;
    }
  }
  const load = async () => {
    try {
      if (tab === "classes") await renderClasses(host, { reload: load });
      else if (tab === "rules") await renderRules(host, { reload: load });
      else {
        const view = await api.structureView();
        refreshWorksheetSearch = await renderTree(host, view, load);
        add.disabled = false;
      }
      if (container.isConnected) onViewed?.();
    } catch (e) {
      host.replaceChildren(errorState(e.message, load));
    }
  };
  await load();
}
