// Sidebar page tree (D-24, changed by V-025): every top-level tree is listed in its saved order; keyboard navigation, drag to move/reorder.
// `일지` and `MI 공정업무` are system trees (fixed folder, only a display name); the others can be added, renamed, reordered, trashed.
// Titles are inserted with textContent (never innerHTML).
import { api } from "./api.js";
import { icon } from "./icons.js";
import { registerContext } from "./contextmenu.js";
import { ghostRoots, visibleRoots } from "./tree-visibility.js";

// A missing system tree is shown as a ghost row that creates it on click.
export const SYSTEM_ROOTS = ["일지", "MI 공정업무"];
const ROOT_STYLE = {
  "일지": { icon: "cal", color: "var(--cyan)" },
  "MI 공정업무": { icon: "cube", color: "var(--blue)" },
  "연구 개발": { icon: "sparkle", color: "var(--violet)" },
  "성과": { icon: "flag", color: "var(--green)" },
  "업무 매뉴얼": { icon: "doc", color: "var(--yellow)" },
  "스터디": { icon: "book", color: "var(--red)" },
};
const DEFAULT_STYLE = { icon: "doc", color: "var(--muted)" };
const isRoot = (path) => !path.includes("/");
const SYSTEM_REASON = "시스템 트리라 지울 수 없어요 (일지 자동 생성과 할일 자동 배치가 이 폴더를 써요)";
const TYPE_ICON = { note: "note", html: "code", journal: "cal", board: "board", table: "board" };

const SHAPES = { doc: "문서", book: "책", flag: "깃발", cube: "큐브", cal: "달력", sparkle: "별" };
const COLORS = { blue: "파랑", cyan: "청록", violet: "보라", green: "초록", yellow: "노랑", red: "빨강" };

function readTreeFoldState() {
  try {
    return new Set(JSON.parse(localStorage.getItem("collapsed") || "[]"));
  } catch {
    return new Set();
  }
}
const collapsed = readTreeFoldState();

function saveCollapsed() {
  try {
    localStorage.setItem("collapsed", JSON.stringify([...collapsed]));
  } catch {
    /* storage unavailable: collapse state just won't persist */
  }
}

const toHash = (p) => "#/page/" + p.split("/").map(encodeURIComponent).join("/");
const repaint = () => document.dispatchEvent(new CustomEvent("tree-changed"));

// opts: { activePath, revealActive, rootTitles: {systemTree: displayName}, onAdd(parentPath), onCreateRoot(title), onMove(path, parentPath, index),
//         onRename(path, title), onRenameDisplay(path, title), onTrash(node) }
export function renderTree(container, nodes, opts) {
  // Neighbours for move up/down and drops are the rows that are drawn: with the system trees hidden they are not neighbours.
  opts.family = familyOf(visibleRoots(nodes, SYSTEM_ROOTS, opts.hideSystem));
  opts.rootCount = nodes.length; // "keep at least one tree" counts every tree, hidden or not
  if (opts.revealActive && opts.activePath) {
    let ancestor = opts.activePath;
    let changed = false;
    while (ancestor.includes("/")) {
      ancestor = ancestor.slice(0, ancestor.lastIndexOf("/"));
      if (collapsed.delete(ancestor)) changed = true;
    }
    if (changed) saveCollapsed();
  }
  const ul = list();
  ul.setAttribute("role", "tree");
  for (const title of ghostRoots(nodes, SYSTEM_ROOTS, opts.hideSystem)) ul.append(ghostRow({ title, ...ROOT_STYLE[title] }, opts));
  for (const n of visibleRoots(nodes, SYSTEM_ROOTS, opts.hideSystem)) ul.append(buildNode(n, 1, opts, { ...(ROOT_STYLE[n.path] || DEFAULT_STYLE), system: SYSTEM_ROOTS.includes(n.path) }));
  const restoreFocus = container.contains(document.activeElement) && document.activeElement.matches(".tree-row");
  container.replaceChildren(ul);
  initRoving(ul, opts.activePath, opts.revealActive, restoreFocus);
  const active = opts.revealActive ? ul.querySelector(".tree-row.active") : null;
  if (active?.getClientRects().length) active.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const shownTitle = (n, spec, opts) => (spec?.system && opts.rootTitles?.[n.path]) || n.title;

function list() {
  const ul = document.createElement("ul");
  ul.className = "tree-list";
  return ul;
}

function ghostRow(spec, opts) {
  const li = document.createElement("li");
  li.className = "node";
  li.setAttribute("role", "none");
  const row = document.createElement("div");
  row.className = "tree-row root ghost";
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", "1");
  row.setAttribute("aria-label", `${spec.title} (아직 없음, Enter로 만들기)`);
  row.tabIndex = -1;
  row.style.paddingLeft = "4px";
  const ty = span("ty", icon(spec.icon));
  ty.style.color = "var(--dim)";
  row.append(span("tw"), ty, span("label", spec.title), plusButton("만들기", () => opts.onCreateRoot(spec.title)));
  row.addEventListener("click", () => opts.onCreateRoot(spec.title));
  row.dataset.action = "create";
  li.append(row);
  return li;
}

function span(cls, child) {
  const s = document.createElement("span");
  s.className = cls;
  if (typeof child === "string") s.textContent = child;
  else if (child) s.append(child);
  return s;
}

function plusButton(title, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "ib add";
  b.tabIndex = -1;
  b.title = title;
  b.setAttribute("aria-label", title);
  b.append(icon("plus", "i s"));
  b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  return b;
}

function buildNode(n, level, opts, spec) {
  const li = document.createElement("li");
  li.className = "node";
  li.setAttribute("role", "none");
  const hasKids = n.children.length > 0;
  const isOpen = hasKids && !collapsed.has(n.path);
  const row = document.createElement("div");
  row.className = "tree-row" + (spec ? " root" : "") + (n.path === opts.activePath ? " active" : "");
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", String(level));
  row.setAttribute("aria-selected", String(n.path === opts.activePath));
  if (hasKids) row.setAttribute("aria-expanded", String(isOpen));
  row.tabIndex = -1;
  row.dataset.path = n.path;
  row.style.paddingLeft = 4 + (level - 1) * 14 + "px";
  const title = shownTitle(n, spec, opts);
  row.title = title;

  const tw = span("tw" + (isOpen ? " open" : ""), hasKids ? icon("chev") : null);
  tw.addEventListener("click", (e) => { e.stopPropagation(); toggle(n.path, hasKids); });
  const shape = Object.hasOwn(SHAPES, n.icon_shape) ? n.icon_shape : spec?.icon ?? (n.task_id ? "todo" : TYPE_ICON[n.type] ?? "note");
  const ty = span("ty", icon(shape));
  ty.style.color = Object.hasOwn(COLORS, n.icon_color) ? `var(--${n.icon_color})` : spec?.color ?? "var(--dim)";
  const tags = [];
  if (n.task_id) tags.push(span("tag", "#" + n.task_id));
  if (n.type === "html") tags.push(span("tag html", "HTML"));
  if (n.auto) tags.push(span("tag auto", "자동"));
  tags.forEach((x) => {
    x.title = x.classList.contains("html") ? "격리 실행되는 HTML 페이지" : x.classList.contains("auto") ? "규칙이 자동으로 만든 폴더" : "이슈 페이지";
  });
  row.append(tw, ty, span("label", title), ...tags, plusButton("하위 페이지 추가", () => opts.onAdd(n.path)));
  row.addEventListener("click", () => { location.hash = toHash(n.path); });
  registerContext(row, () => pageMenu(n, level, spec, row, opts));
  attachDrag(row, n, spec, opts);
  li.append(row);
  if (isOpen) {
    const ul = list();
    ul.setAttribute("role", "group");
    for (const c of n.children) ul.append(buildNode(c, level + 1, opts, null));
    li.append(ul);
  }
  return li;
}

// ---- context menu (V-010): every entry calls the same code as the button / drag / keyboard path ----
function familyOf(nodes) {
  const map = new Map(); // path -> { parent: node|null, list: sibling nodes }
  const walk = (list, parent) => { for (const n of list) { map.set(n.path, { parent, list }); walk(n.children, n); } };
  walk(nodes, null);
  return map;
}

function iconOptions(node, field, choices) {
  const previous = node[field] ?? null;
  const select = async (value) => {
    try {
      let uid = node.page_uid;
      if (!uid) {
        const { meta } = await api.page(node.path);
        if (!node.created || meta.created !== node.created) throw new Error("페이지가 변경됐어요. 다시 선택해 주세요.");
        uid = meta.page_uid;
      }
      await api.setPageIcon(node.path, { page_uid: uid, field, previous, value });
    } finally {
      document.dispatchEvent(new CustomEvent("tree-reload"));
    }
  };
  return [[null, "기본값"], ...Object.entries(choices)].map(([value, label]) => ({
    label, radio: true, checked: previous === value, run: () => select(value),
    swatch: field === "icon_color" ? (value ? `var(--${value})` : "auto") : undefined,
  }));
}

function pageMenu(n, level, spec, row, opts) {
  const fam = opts.family.get(n.path) || { parent: null, list: [] };
  const at = fam.list.indexOf(n);
  const prev = fam.list[at - 1];
  const next = fam.list[at + 1];
  const parentPath = fam.parent ? fam.parent.path : "";
  const grand = fam.parent ? opts.family.get(fam.parent.path) : null;
  const root = Boolean(spec); // a top-level tree
  const system = Boolean(spec?.system);
  const kind = n.type === "journal" ? "일지 페이지" : "";
  const noDelete = system ? SYSTEM_REASON : n.type === "journal" ? "일지 페이지는 지울 수 없어요" : n.task_id ? "이슈 페이지는 구조 화면에서 지워요" : n.type === "board" ? "현황판은 평가 화면에서 지워요" : root && opts.rootCount <= 1 ? "최상위 트리는 최소 1개 남아야 해요" : root && opts.blocked?.[n.path] ? opts.blocked[n.path].message : false;
  const moveItems = root
    ? [
      { label: "위로", icon: "arrow-up", disabled: !prev && "맨 위예요", run: () => opts.onMove(n.path, "", { before: true, target: prev.path }) },
      { label: "아래로", icon: "arrow-down", disabled: !next && "맨 아래예요", run: () => opts.onMove(n.path, "", { before: false, target: next.path }) },
    ]
    : [
      { label: "위로", icon: "arrow-up", disabled: !prev && "맨 위예요", run: () => opts.onMove(n.path, parentPath, { before: true, target: prev.path }) },
      { label: "아래로", icon: "arrow-down", disabled: !next && "맨 아래예요", run: () => opts.onMove(n.path, parentPath, { before: false, target: next.path }) },
      { separator: true },
      { label: "한 단계 바깥으로", icon: "outdent", disabled: !(level >= 3 && grand?.parent) && "상위 트리 안에서만 옮겨요", run: () => opts.onMove(n.path, grand.parent.path, { before: false, target: fam.parent.path }) },
      { label: "앞 페이지 안으로", icon: "indent", disabled: !prev && "앞에 페이지가 없어요", run: () => opts.onMove(n.path, prev.path, Infinity) },
    ];
  return [
    [
      { label: "열기", icon: "open", keys: "Enter", run: () => { location.hash = toHash(n.path); } },
      opts.pagePreview?.(n, shownTitle(n, spec, opts)),
      { label: "새 하위 페이지", icon: "page-plus", run: () => opts.onAdd(n.path) },
      n.children.length ? { label: collapsed.has(n.path) ? "펼치기" : "접기", icon: "chev", keys: collapsed.has(n.path) ? "→" : "←", run: () => toggle(n.path, true) } : null,
    ],
    [
      { label: system ? "표시 이름 바꾸기" : "이름 변경", icon: "edit", disabled: kind ? `${kind}는 이름을 바꿀 수 없어요` : false, run: () => startRename(row, n, opts, spec) },
      { label: "이동", icon: "move-to", items: moveItems },
    ],
    [
      { label: "아이콘 모양", icon: "doc", items: iconOptions(n, "icon_shape", SHAPES) },
      { label: "아이콘 색", icon: "sparkle", items: iconOptions(n, "icon_color", COLORS) },
    ],
    [
      { label: "경로 복사", icon: "copy", run: () => navigator.clipboard?.writeText(n.path) },
    ],
    [
      { label: "휴지통으로 이동", icon: "trash", danger: true, disabled: noDelete, run: () => opts.onTrash(n) },
    ],
  ];
}

// Rename in place: the label becomes a field; Enter saves, Esc / blur-with-no-change cancels.
function startRename(row, n, opts, spec) {
  const label = row.querySelector(".label");
  if (!label || row.querySelector(".tree-edit")) return;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "tree-edit";
  input.value = shownTitle(n, spec, opts);
  input.setAttribute("aria-label", spec?.system ? "표시 이름" : "페이지 이름");
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    input.replaceWith(label);
    row.focus({ preventScroll: true });
    if (save && v && v !== shownTitle(n, spec, opts)) (spec?.system ? opts.onRenameDisplay : opts.onRename)(n.path, v);
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("blur", () => finish(true));
  label.replaceWith(input);
  input.focus();
  input.select();
}

function toggle(path, hasKids) {
  if (!hasKids) return;
  collapsed.has(path) ? collapsed.delete(path) : collapsed.add(path);
  saveCollapsed();
  repaint();
}

// ---- keyboard: roving tabindex + arrow keys -------------------------------
let focusPath = null;

function initRoving(ul, activePath, preferActive, restoreFocus) {
  const rows = () => [...ul.querySelectorAll(".tree-row")];
  const all = rows();
  const selected = all.find((r) => r.dataset.path === activePath);
  const start = (preferActive && selected) || all.find((r) => r.dataset.path === focusPath) || selected || all[0];
  if (start) start.tabIndex = 0;
  ul.addEventListener("focusin", (e) => {
    const row = e.target.closest?.(".tree-row");
    if (!row || e.target !== row) return;
    const previous = ul.querySelector('.tree-row[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    row.tabIndex = 0;
    focusPath = row.dataset.path ?? null;
  });
  if (restoreFocus) start?.focus();
  ul.addEventListener("keydown", (e) => {
    const row = e.target.closest?.(".tree-row");
    if (!row || e.target !== row || e.defaultPrevented || e.isComposing || drag
        || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const rs = rows();
    const i = rs.indexOf(row);
    const exp = row.getAttribute("aria-expanded");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = rs[i + (e.key === "ArrowDown" ? 1 : -1)];
      next?.focus();
      if (next?.dataset.path) next.click();
    } else if (e.key === "Home") rs[0]?.focus();
    else if (e.key === "End") rs.at(-1)?.focus();
    else if (e.key === "ArrowRight") {
      if (exp === "false") row.querySelector(".tw").click();
    } else if (e.key === "ArrowLeft") {
      if (exp === "true") row.querySelector(".tw").click();
    } else if (e.key === "Enter" || e.key === " ") row.click();
    else return;
    e.preventDefault();
  });
}

// ---- drag & drop: drop in the middle = child, top/bottom edge = sibling order ----
let drag = null;

function zoneOf(e, row, allowSibling) {
  const r = row.getBoundingClientRect();
  const y = (e.clientY - r.top) / r.height;
  if (!allowSibling) return "in";
  return y < 0.28 ? "before" : y > 0.72 ? "after" : "in";
}
const clearDrop = () => document.querySelectorAll(".drop-in,.drop-before,.drop-after").forEach((x) => x.classList.remove("drop-in", "drop-before", "drop-after"));
const parentOf = (p) => p.split("/").slice(0, -1).join("/");

function attachDrag(row, n, spec, opts) {
  row.draggable = true;
  row.addEventListener("dragstart", (e) => {
    drag = n.path;
    row.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", n.path);
  });
  row.addEventListener("dragend", () => { row.classList.remove("dragging"); clearDrop(); drag = null; });
  // A top-level tree only changes its order among the other top-level trees; a page dropped on a tree becomes its child.
  const zone = (e) => {
    if (isRoot(drag)) {
      if (!spec) return null;
      const r = row.getBoundingClientRect();
      return e.clientY - r.top < r.height / 2 ? "before" : "after";
    }
    return zoneOf(e, row, !spec);
  };
  row.addEventListener("dragover", (e) => {
    if (!drag || drag === n.path || n.path.startsWith(drag + "/")) return;
    const z = zone(e);
    if (!z) return;
    e.preventDefault();
    clearDrop();
    row.classList.add("drop-" + z);
  });
  row.addEventListener("dragleave", () => row.classList.remove("drop-in", "drop-before", "drop-after"));
  row.addEventListener("drop", (e) => {
    if (!drag) return;
    const z = zone(e);
    if (!z) return;
    e.preventDefault();
    clearDrop();
    const from = drag;
    drag = null;
    if (z === "in") opts.onMove(from, n.path, Infinity);
    else opts.onMove(from, parentOf(n.path), { before: z === "before", target: n.path });
  });
}
