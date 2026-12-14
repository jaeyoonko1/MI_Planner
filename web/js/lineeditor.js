// Shared line editor (P2B-02, D-21): used by the today screen and the monthly journal cells.
// The rendered rows are also the editing surface. Line operations work on the stored Markdown offsets.
// Double-click opens the linked issue or the day in a side sheet.
// Inline formatting (V-003) is the note editor's saved markup, written by lineeditor-format.js; the chips, shortcuts and
// presets are the note toolbar's (note-format-core.js, mdconv.js), so the two editors never drift apart.
import { KEY_HELP, foldInfo, foldText, keyAction, parseLine, toggleDoneRaw } from "./lineeditor-core.js";
import { dateTimeAction, dateTimeText } from "./editor-datetime.js";
import { formatKey, plainText, replaceRendered, run, splitLine, styleAt, styledChars, textToHtml, visibleIndex } from "./lineeditor-format.js";
import { pasteToLines } from "./lineeditor-paste.js";
import { BASE_PX, COLORS, HLS, SIZES } from "./mdconv.js";
import { KEYS, tip } from "./note-format-core.js";
import { readJournalSelection, placeJournalSelection } from "./lineeditor-selection.js";
import { isMenuOpen, registerContext, textGroup } from "./contextmenu.js";
import { toast } from "./toast.js";
import { bindJournalSuggest } from "./journal-suggest.js";
import { bindWikiLinkView, journalWikiCandidates } from "./wikilinks.js";

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG = {
  star: "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9 6.8 19.7l1-5.9-4.3-4.1 5.9-.8z",
  mark: "M5 12.5l4.2 4.2L19 7",
  bullet: "M8 7h11M8 12h11M8 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01",
  indent: "M4 6h16M12 12h8M12 18h8M4 9l4 3-4 3z",
  outdent: "M4 6h16M12 12h8M12 18h8M8 9l-4 3 4 3z",
  up: "M12 19V6M6.5 11.5L12 6l5.5 5.5",
  down: "M12 5v13M6.5 12.5L12 18l5.5-5.5",
  help: "M9.5 9a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 17h.01",
  hl: "M5 19h14M8 15l7-9 3 2.3-7 9H8z",
  grip: "M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01",
  clear: "M8.8 19.5H19M5.4 14.6l7.2-7.2a2 2 0 0 1 2.8 0l2.6 2.6a2 2 0 0 1 0 2.8l-6 6.2H8.8l-3.4-3.4a2 2 0 0 1 0-1zM9.2 10.8l5 5",
  more: "M7 10l5 5 5-5",
};
function icon(name, filled) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", SVG[name]);
  if (filled) p.setAttribute("fill", "currentColor");
  s.append(p);
  return s;
}

// ---- shared preferences (per browser; localStorage may be blocked) ---------------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

export const editorKeys = {
  on: store.get("mi.editorKeys", "on") !== "off",
  subs: new Set(),
  set(v) { this.on = v; store.set("mi.editorKeys", v ? "on" : "off"); this.subs.forEach((f) => f(v)); },
  subscribe(f) { this.subs.add(f); return () => this.subs.delete(f); },
};

let folded = new Set();
try { folded = new Set(JSON.parse(store.get("mi.folds", "[]"))); } catch { /* ignore */ }
const saveFolds = () => store.set("mi.folds", JSON.stringify([...folded].slice(-500)));

// ---- help dialog (shortcut list + live key check) ------------------------------------
let helpDlg = null;
function openHelp() {
  if (!helpDlg) {
    helpDlg = el("dialog", "le-help");
    const head = el("div", "le-help-head");
    head.append(el("strong", "", "줄 편집 단축키"));
    const close = el("button", "le-btn", "닫기");
    close.type = "button";
    close.addEventListener("click", () => helpDlg.close());
    head.append(close);
    const tbl = el("div", "le-keys");
    for (const [name, keys, always] of KEY_HELP) {
      tbl.append(el("div", "le-keyname", name));
      const k = el("div", "le-keycaps");
      keys.split(" · ").forEach((x) => k.append(el("kbd", "", x)));
      if (always) k.append(el("span", "le-always", "항상"));
      tbl.append(k);
    }
    const diag = el("div", "le-diag");
    diag.tabIndex = 0;
    const out = el("div", "le-diag-out", "여기를 누른 채 키 조합을 눌러 보세요.");
    diag.append(el("b", "", "키 확인"), out);
    diag.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return;
      if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
      const act = dateTimeAction(e, true) || formatKey(e, true) || keyAction(e, true);
      e.preventDefault();
      const combo = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta", e.key.length === 1 ? e.key.toUpperCase() : e.key].filter(Boolean).join("+");
      out.textContent = `${combo} → 앱이 받았습니다${act ? ` (기능: ${ACTION_LABEL[act.t || act]})` : ""}`;
    });
    const note = el("p", "le-help-note", "아무 반응이 없는 조합은 브라우저가 먼저 가져간 키입니다. 그때는 Ctrl+1 대신 Alt+1 또는 Ctrl+Alt+1을 쓰세요.");
    helpDlg.append(head, tbl, diag, note);
    helpDlg.addEventListener("click", (e) => { if (e.target === helpDlg) helpDlg.close(); });
    document.body.append(helpDlg);
  }
  helpDlg.showModal();
}
const ACTION_LABEL = { b: "굵게", i: "기울임", u: "밑줄", s: "취소선", clear: "서식 지우기", step: "글자 크기", indent: "들여쓰기", outdent: "내어쓰기", bullet: "불렛", cycle: "표시 순환", done: "완료 전환", star: "별표", highlight: "형광펜", up: "위로 이동", down: "아래로 이동", enter: "새 줄", backspace: "표시 해제", date: "현재 날짜 삽입", time: "현재 시각 삽입" };

// A line linked to a task ends with " → 할일 #12" (P2B-05). The chip shows the live task info.
const LINK_RE = /\s*→ 할일 #(\d+)\s*$/;
const mdShort = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

function taskChip(id, info) {
  const chip = el("button", "le-tid");
  chip.type = "button";
  chip.dataset.act = "task";
  chip.title = "이슈 상세 열기 (더블클릭)";
  chip.append(el("span", "le-tid-id", `#${id}`));
  if (info?.due_date && info.status !== "done") {
    const n = Math.round((new Date(info.due_date + "T00:00:00") - new Date(new Date().toDateString())) / 864e5);
    const late = n < 0, soon = n >= 0 && n <= 3;
    chip.append(el("span", "le-tid-due" + (late ? " late" : soon ? " soon" : ""),
      late ? `납기 ${-n}일 지남` : n === 0 ? "오늘 납기" : soon ? `D-${n}` : `${mdShort(info.due_date)} 납기`));
  }
  if (info?.requester) chip.append(el("span", "le-tid-req", info.requester));
  return chip;
}

const SIZE_NAMES = ["극소", "소", "보통", "중", "대", "특대"];
const COLOR_NAMES = ["기본색", "빨강", "주황", "초록", "파랑", "보라", "회색"];
const HL_NAMES = ["노랑", "연두", "하늘", "분홍", "살구"];

// ---- the editor -------------------------------------------------------------------------
// opts: { value, save(text)->Promise<string|void> (a returned string replaces the text when the server normalized it),
//         taskInfo(id)->task|undefined, onOpenTask(id), linkGrip,
//         value, save(text)->Promise, placeholder, toolbar, expand:{title}|null, foldKey, lineExtra(raw, idx)->Node|null,
//         onState(kind: "saving"|"saved"|"error", message), sheet }
export function mountLineEditor(host, opts) {
  let value = opts.value || "";
  let editing = false;
  let saved = value;
  let queued = null;
  let normalized = null;
  const undo = [], redo = [];
  let undoGroup = null;
  let timer = null;
  let chain = Promise.resolve();
  const ctl = {};
  let closeSheet = null;
  let expanded = null;
  const cleanups = [];
  const wikiCandidates = new WeakMap();
  let composition = null;
  let afterComposition = null;
  let suggest = null; // `[[` page / issue suggestions (V-023)
  let fmt = null; // inline formatting chips of the full bar or of the strip under a day cell
  const emit = (kind, msg) => { if (!closeSheet) opts.onState?.(kind, msg); };

  host.classList.add("le");
  const bar = opts.toolbar ? buildBar() : null;
  const body = el("div", "le-body");
  const view = el("div", "le-view");
  view.contentEditable = "true";
  view.spellcheck = false;
  view.setAttribute("role", "textbox");
  view.setAttribute("aria-multiline", "true");
  view.setAttribute("aria-label", "일지 본문");
  view.tabIndex = 0;
  body.append(view);
  host.replaceChildren(...(bar ? [bar, body] : [body]));

  // -- persistence (saves run one after another so an older PUT never overwrites a newer one)
  let pending = 0;
  const hasDraft = () => value !== saved && normalized === null;
  function persist(text) {
    if (value !== text) {
      value = text;
      normalized = null;
    }
    if (text === queued) return chain;
    if (!pending && !hasDraft()) return Promise.resolve();
    queued = text;
    pending++;
    emit("saving", "저장 중…");
    chain = chain
      .then(() => opts.save(text))
      .then((result) => {
        saved = typeof result === "string" ? result : text;
        if (pending === 1 && value === text) {
          if (saved !== text) {
            normalized = saved;
            if (!editing && !composition) applyNormalized();
          }
          emit("saved", "저장됨");
        }
      })
      .catch((e) => { emit("error", `저장 실패: ${e.message}`); return e; })
      .finally(() => { if (--pending === 0) queued = null; });
    return chain;
  }
  function applyNormalized() {
    if (normalized === null) return;
    value = normalized;
    normalized = null;
    paintView();
  }
  ctl.isBusy = () => pending > 0 || !!composition || !!closeSheet
    || (!opts.parked?.() && (hasDraft() || !!opts.blocked?.()));

  async function flush() {
    clearTimeout(timer);
    if (composition) return false;
    if (opts.blocked?.()) return !!opts.parked?.() && !pending;
    await persist(value);
    const clean = !composition && !pending && !hasDraft() && !opts.blocked?.();
    if (clean) opts.onClean?.(value);
    return clean;
  }
  ctl.flush = () => closeSheet ? closeSheet() : flush();
  ctl.getValue = () => value;
  ctl.setValue = (t) => {
    const st = stateOf();
    value = saved = t;
    normalized = null;
    undo.length = redo.length = 0;
    undoGroup = null;
    paintView(st && { ...st, v: t, s: Math.min(st.s, t.length), e: Math.min(st.e, t.length) });
  };
  ctl.isEditing = () => editing;
  ctl.replaceDraft = (text) => {
    const before = stateOf() ?? { v: value, s: 0, e: 0 };
    commit({ ...before, v: text, s: 0, e: 0 }, before);
  };
  ctl.appendDraftLine = async (line) => {
    if (composition) await new Promise(resolve => { afterComposition = resolve; });
    // Keep the attachment with the editor that owns the latest draft.
    if (expanded) return expanded.appendDraftLine(line);
    const before = stateOf() ?? { v: value, s: 0, e: 0 };
    const separator = value && !value.endsWith("\n") ? "\n" : "";
    commit({ ...before, v: value + separator + line }, before);
  };
  ctl.expand = () => { if (opts.expand) openSheet(stateOf()?.s ?? value.length); };
  ctl.openSource = (line, mark) => { if (opts.expand) openSheet(0, { line, mark }); };
  let revealedLine = opts.revealedLine ?? -1;

  // -- view mode
  function paintView(st, reuse = false) {
    const lines = value.split("\n");
    const kids = foldInfo(lines);
    const rows = [];
    view.classList.toggle("empty", !value.trim());
    if (!value.trim()) {
      view.dataset.placeholder = opts.placeholder ?? "눌러서 쓰기 — 불렛으로 쭉 쓰고 Ctrl+1로 ☐";
    } else delete view.dataset.placeholder;
    const fkey = (raw) => `${opts.foldKey || ""}|${foldText(raw)}`;
    const previous = reuse ? new Map(Array.from(view.children, (row) => [+row.dataset.idx, row])) : null;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const revealsChild = i < revealedLine && revealedLine <= i + kids[i];
      const isFolded = kids[i] > 0 && !revealsChild && folded.has(fkey(raw));
      const key = `${kids[i]}:${isFolded}:${raw}`;
      const existing = previous?.get(i);
      if (existing?.renderKey === key) {
        rows.push(existing);
        if (isFolded) i += kids[i];
        continue;
      }
      const p = parseLine(raw);
      const row = el("div", "le-line");
      row.renderKey = key;
      row.dataset.idx = String(i);
      const link = p.text.match(LINK_RE);
      if (link) { row.dataset.tid = link[1]; row.classList.add("linked"); }
      row.style.setProperty("--d", String(Math.floor(p.ind / 2)));
      if (p.ind >= 2) row.classList.add("nested");
      if (!raw.trim()) row.classList.add("blank");
      const gutter = el("span", "le-gut");
      if (kids[i] > 0) {
        const f = el("button", "le-fold");
        f.type = "button";
        f.dataset.act = "fold";
        f.setAttribute("aria-expanded", String(!isFolded));
        f.setAttribute("aria-label", isFolded ? "하위 줄 펼치기" : "하위 줄 접기");
        f.append(icon("down"));
        f.classList.toggle("closed", isFolded);
        gutter.append(f);
      }
      gutter.contentEditable = "false";
      row.append(gutter);
      // one fixed marker column for every kind (bullet, box, star, urgent) and every level: levels differ by indent, and the bullet glyph follows the page (disc, circle, square)
      const mk = el("span", "le-mk");
      if (p.mark) {
        const m = el("button", "le-mark m" + ({ " ": "todo", x: "done", "*": "star", "!": "urgent" })[p.mark]);
        m.type = "button";
        m.dataset.act = "mark";
        m.setAttribute("aria-label", { " ": "할일 — 눌러서 완료", x: "완료 — 눌러서 되돌리기", "*": "중요 — 눌러서 완료", "!": "긴급 — 눌러서 완료" }[p.mark]);
        if (p.mark === "x") m.append(icon("mark"));
        else if (p.mark === "*") m.append(icon("star", true));
        else if (p.mark === "!") m.textContent = "!";
        mk.append(m);
      } else if (p.bullet) {
        const dot = el("span", "le-dot");
        dot.dataset.lv = String(Math.min(Math.floor(p.ind / 2), 2)); // same disc / circle / square cycle the page's <ul> uses
        mk.append(dot);
      }
      if (/^\d/.test(p.list) && !p.mark) {
        mk.replaceChildren(el("span", "le-number", p.list.trim()));
        mk.classList.add("numbered");
      }
      mk.contentEditable = "false";
      if (p.mark || p.bullet) row.append(mk);
      const t = el("span", "le-text");
      const bodyText = link ? p.text.slice(0, link.index) : p.text;
      t.innerHTML = textToHtml(bodyText) || "<br>";
      if (bodyText.includes("[[")) {
        wikiCandidates.set(t, journalWikiCandidates(bodyText, styledChars(bodyText)));
      }
      if (p.mark === "x") t.classList.add("done");
      row.append(t);
      if (link) {
        row.append(taskChip(link[1], opts.taskInfo?.(link[1])));
        if (opts.linkGrip) {
          const grip = el("span", "le-grip");
          grip.draggable = true;
          grip.title = "끌어서 다른 날짜로 옮기기";
          grip.setAttribute("aria-label", "다른 날짜로 옮기기");
          grip.append(icon("grip"));
          grip.addEventListener("dragstart", (e) => {
            e.dataTransfer.setData("application/x-mi-task", link[1]);
            e.dataTransfer.setData("text/plain", `#${link[1]}`);
            e.dataTransfer.effectAllowed = "move";
            row.classList.add("dragging");
            requestAnimationFrame(() => document.body.classList.add("dragging-task"));
          });
          grip.addEventListener("dragend", () => { row.classList.remove("dragging"); document.body.classList.remove("dragging-task"); });
          row.append(grip);
        }
      }
      const extra = opts.lineExtra?.(raw, i);
      if (extra) row.append(extra);
      const attachment = opts.lineAttachment?.(p.text);
      if (attachment) {
        row.classList.add("le-attachment-row");
        row.append(attachment);
      }
      for (const child of row.children) if (child !== t) child.contentEditable = "false";
      rows.push(row);
      if (isFolded) i += kids[i];
    }
    rows.forEach((row, i) => {
      const current = view.children[i];
      if (current === row) return;
      if (current && current.dataset.idx === row.dataset.idx) current.replaceWith(row);
      else view.insertBefore(row, current || null);
    });
    while (view.children.length > rows.length) view.lastElementChild.remove();
    if (st) placeJournalSelection(view, st);
  }

  function rewriteLine(idx, fn) {
    const st = stateOf() || { v: value, s: lineOffsets(idx).a, e: lineOffsets(idx).a };
    const lines = value.split("\n");
    lines[idx] = fn(lines[idx]);
    commit({ ...st, v: lines.join("\n") }, st);
    flush();
  }

  function onViewClick(e) {
    if (e.target.closest(".jpromote,.le-grip")) return;
    const act = e.target.closest("[data-act]");
    const row = e.target.closest(".le-line");
    if (act && row) {
      e.stopPropagation();
      const idx = +row.dataset.idx;
      if (act.dataset.act === "mark") rewriteLine(idx, toggleDoneRaw);
      else if (act.dataset.act === "task") opts.onOpenTask?.(Number(row.dataset.tid));
      else {
        const k = `${opts.foldKey || ""}|${foldText(value.split("\n")[idx])}`;
        if (act.getAttribute("aria-expanded") === "true") folded.add(k);
        else folded.delete(k);
        revealedLine = -1;
        saveFolds();
        paintView(editing ? stateOf() : null);
      }
      return;
    }
    const text = row?.querySelector(".le-text");
    if (!text?.contains(getSelection()?.anchorNode) && getSelection()?.isCollapsed) {
      const caret = row ? lineOffsets(+row.dataset.idx).b : value.length;
      startEdit(caret);
    }
    fmtSync();
  }

  function onDblClick(e) {
    const linked = e.target.closest(".le-line[data-tid]");
    if (linked && opts.onOpenTask && !e.target.closest("[data-act],.jpromote,.le-grip")) {
      e.preventDefault();
      opts.onOpenTask(Number(linked.dataset.tid));
    } else if (opts.expand && !e.target.closest("[data-act],.jpromote,.le-grip")) {
      e.preventDefault();
      openSheet(stateOf()?.s ?? value.length);
    }
  }

  // The browser owns caret navigation and composition. Markdown mutations share a single undo history.
  const stateOf = () => editing ? readJournalSelection(view, value) : null;

  function canEditRange({ s, e }) {
    if (s === e) return true;
    const folds = view.querySelectorAll(".le-fold.closed");
    if (!folds.length) return true;
    const first = value.slice(0, s).split("\n").length - 1;
    const last = first + value.slice(s, e).split("\n").length - 1;
    for (const fold of folds) {
      const row = fold.closest(".le-line");
      const next = row.nextElementSibling;
      if (last > +row.dataset.idx && (!next || first < +next.dataset.idx)) {
        const message = "접힌 하위 줄을 펼친 뒤 다시 선택해 편집하세요.";
        if (opts.sheet) emit("error", message);
        else toast(message, { ms: 4500 });
        return false;
      }
    }
    return true;
  }

  function changed() {
    normalized = null;
    opts.onDraft?.(value);
    // Toolbar and clipboard edits update the draft without a native input event.
    view.dispatchEvent(new Event("journal-draft-changed"));
    clearTimeout(timer);
    timer = setTimeout(flush, 700);
  }

  function commit(next, before, group = null) {
    if (!next || !before) return;
    if (before.backward && next.s !== next.e) next = { ...next, backward: true };
    if (next.v !== value) {
      const now = Date.now();
      const contiguous = group && undoGroup?.type === group && undoGroup.after === before.s
        && before.s === before.e && now - undoGroup.time < 700;
      if (!contiguous) {
        undo.push(before);
        if (undo.length > 100) undo.shift();
      }
      undoGroup = group ? { type: group, after: next.s, time: now } : null;
      redo.length = 0;
      value = next.v;
      changed();
      paintView(editing ? next : null, true);
    } else if (editing) placeJournalSelection(view, next);
    fmtSync();
  }

  function history(back) {
    const from = back ? undo : redo;
    const to = back ? redo : undo;
    const current = stateOf();
    if (!from.length || !current) return;
    const next = from.pop();
    to.push(current);
    undoGroup = null;
    value = next.v;
    changed();
    paintView(next);
    fmtSync();
  }

  function startEdit(caret = value.length) {
    view.focus({ preventScroll: true });
    placeJournalSelection(view, { v: value, s: caret, e: caret });
    fmtSync();
  }
  ctl.edit = startEdit;

  function endEdit() {
    if (!editing || document.activeElement === view) return;
    if (isMenuOpen()) {
      setTimeout(endEdit, 120);
      return;
    }
    if (composition) finishComposition();
    editing = false;
    undoGroup = null;
    host.classList.remove("editing");
    if (!bar) fmt?.el.remove();
    fmtSync();
    applyNormalized();
    flush();
  }

  function replaceText(st, text, options, group) {
    if (!canEditRange(st)) return;
    commit(replaceRendered(st, text, options), stateOf() || st, group);
  }

  function beforeInput(e) {
    if (e.isComposing || composition) return;
    const st = stateOf();
    if (!st) { e.preventDefault(); return; }
    e.preventDefault();
    const type = e.inputType;
    if (type === "historyUndo" || type === "historyRedo") {
      history(type === "historyUndo");
      return;
    }
    if (type === "insertParagraph" || type === "insertLineBreak") {
      const next = type === "insertParagraph" && st.s === st.e ? run("enter", st) : null;
      if (next && next.v.split("\n").length === value.split("\n").length) {
        commit(next, st); // empty bullet outdent
      } else replaceText(st, "\n", { paragraph: type === "insertParagraph" });
      return;
    }
    const target = e.getTargetRanges?.()[0];
    const range = target && readJournalSelection(view, value, target);
    if (type === "insertText" || type === "insertReplacementText") {
      if (e.data !== null && (!range || canEditRange(st))) replaceText(range || st, e.data, undefined, type);
    } else if (type.startsWith("delete")) {
      if (st.s !== st.e) replaceText(st, "");
      else if (range && range.s !== range.e) replaceText(range, "", undefined, type);
      else if (type !== "deleteByCut" && type !== "deleteByDrag") {
        const next = /Backward$/.test(type) ? adjacentLine(st, -1) : adjacentLine(st, 1);
        if (next) replaceText(next, "");
      }
    }
  }

  function adjacentLine(st, dir) {
    const a = st.s === 0 ? 0 : value.lastIndexOf("\n", st.s - 1) + 1;
    const b = value.indexOf("\n", st.s);
    const end = b < 0 ? value.length : b;
    const row = splitLine(value.slice(a, end));
    if (dir < 0 && a > 0 && st.s === a + row.head.length) {
      const prev = value.lastIndexOf("\n", a - 2) + 1;
      const parts = splitLine(value.slice(prev, a - 1));
      return { ...st, s: a - 1 - parts.tail.length };
    }
    if (dir > 0 && b >= 0 && st.s >= end - row.tail.length - (row.body.length - (styledChars(row.body).at(-1)?.z || 0))) {
      const after = value.indexOf("\n", b + 1);
      const parts = splitLine(value.slice(b + 1, after < 0 ? value.length : after));
      return { ...st, e: b + 1 + parts.head.length };
    }
    return null;
  }

  function finishComposition() {
    if (!composition) return;
    const { st, row, acrossRows, blocked } = composition;
    composition = null;
    afterComposition?.();
    afterComposition = null;
    if (blocked) { paintView(st); return; }
    const bounds = lineOffsets(+row.dataset.idx);
    const raw = splitLine(value.slice(bounds.a, bounds.b));
    const before = plainText(raw.body);
    const after = row.querySelector(".le-text")?.textContent ?? before;
    let a = 0, b = before.length, c = after.length;
    while (a < b && a < c && before[a] === after[a]) a++;
    while (b > a && c > a && before[b - 1] === after[c - 1]) { b--; c--; }
    if (a === b && a === c) return;
    const chars = styledChars(raw.body);
    const start = bounds.a + raw.head.length;
    const s = a === visibleIndex(raw.body, st.s - start) ? st.s : start + (chars[a]?.a ?? raw.body.length);
    const e = acrossRows ? st.e : a === b ? s : start + chars[b - 1].z;
    // The native IME already changed this row, even if the model ends up unchanged.
    row.renderKey = null;
    const next = replaceRendered({ v: value, s, e }, after.slice(a, c));
    if (next?.v !== value && next) commit(next, st);
    else paintView(st, true);
  }

  view.addEventListener("focus", () => {
    if (editing) return;
    editing = true;
    host.classList.add("editing");
    if (!bar) { fmt ??= buildFormat(true); body.append(fmt.el); }
    fmtSync();
  });
  view.addEventListener("blur", () => queueMicrotask(endEdit));
  view.addEventListener("mousedown", (e) => {
    if (e.target.closest("[data-act],.jpromote")) e.preventDefault();
    undoGroup = null;
  });
  view.addEventListener("click", onViewClick);
  view.addEventListener("dblclick", onDblClick);
  view.addEventListener("beforeinput", beforeInput);
  view.addEventListener("keyup", fmtSync);
  view.addEventListener("mouseup", fmtSync);
  view.addEventListener("compositionstart", () => {
    const st = stateOf();
    if (!st) return;
    const acrossRows = value.slice(st.s, st.e).includes("\n");
    const blocked = !canEditRange(st);
    if (acrossRows) placeJournalSelection(view, { ...st, e: st.s });
    const node = getSelection()?.anchorNode;
    const parent = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const row = parent?.closest(".le-line");
    if (row) composition = { st, row, acrossRows, blocked };
  });
  view.addEventListener("compositionend", finishComposition);
  view.addEventListener("paste", (e) => {
    if (composition?.blocked) { e.preventDefault(); return; }
    if (composition || e.isComposing) return;
    const st = stateOf();
    if (!st || !e.clipboardData) return;
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    const rich = html.trim() ? pasteToLines({ html, text }) : null;
    e.preventDefault();
    if (rich || text) replaceText(st, rich || text, { markdown: rich !== null });
  });
  view.addEventListener("keydown", (e) => {
    if (e.target !== view || e.defaultPrevented || composition || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && !opts.sheet) { e.preventDefault(); view.blur(); return; }
    const stamp = dateTimeAction(e, editorKeys.on);
    if (stamp) {
      const st = stateOf();
      if (!st) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) replaceText(st, dateTimeText(stamp));
      return;
    }
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === "z" || key === "y")) {
      e.preventDefault();
      e.stopPropagation();
      history(key === "z" && !e.shiftKey);
      return;
    }
    const op = formatKey(e, editorKeys.on) || keyAction(e, editorKeys.on);
    if (!op || op === "enter") return; // Enter and Shift+Enter share the beforeinput path.
    if (op === "backspace" && !run(op, stateOf() || { v: value, s: value.length, e: value.length })) return;
    e.preventDefault();
    e.stopPropagation();
    doOp(op);
  });

  // -- toolbar
  function buildBar() {
    const b = el("div", "le-bar");
    b.setAttribute("role", "toolbar");
    b.setAttribute("aria-label", "줄 편집 도구");
    const act = (name, title, content, action) => {
      const btn = el("button", "le-btn");
      btn.type = "button";
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.append(content);
      btn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the caret in the text
      btn.addEventListener("click", () => doAction(action));
      btn.dataset.name = name;
      b.append(btn);
      return btn;
    };
    act("star", "별표 (Ctrl+Alt+S)", icon("star"), "star");
    const m = el("span", "le-cyc", "☐");
    act("cycle", "표시 순환 ☐ ☑ ★ ! (Ctrl+1 · Alt+1)", m, "cycle");
    act("bullet", "불렛 (Ctrl+.)", icon("bullet"), "bullet");
    b.append(el("span", "le-sep"));
    act("outdent", "내어쓰기 (Shift+Tab)", icon("outdent"), "outdent");
    act("indent", "들여쓰기 (Tab)", icon("indent"), "indent");
    act("up", "블록 위로 (Alt+↑)", icon("up"), "up");
    act("down", "블록 아래로 (Alt+↓)", icon("down"), "down");
    b.append(el("span", "le-sep"));
    fmt = buildFormat(true, true);
    b.append(fmt.el);
    b.append(el("span", "le-grow"));
    const sw = el("button", "le-switch");
    sw.type = "button";
    sw.setAttribute("role", "switch");
    sw.title = "Ctrl/Alt 단축키를 켜거나 끕니다. Tab·Enter는 항상 동작합니다.";
    sw.append(el("span", "le-knob"), el("span", "le-swl", "단축키"));
    const paintSw = (on) => {
      if (!b.isConnected && b.dataset.seen) { unsub(); return; }
      sw.setAttribute("aria-checked", String(on));
    };
    paintSw(editorKeys.on);
    sw.addEventListener("mousedown", (e) => e.preventDefault());
    sw.addEventListener("click", () => editorKeys.set(!editorKeys.on));
    const unsub = editorKeys.subscribe(paintSw);
    queueMicrotask(() => { b.dataset.seen = "1"; });
    b.append(sw);
    const help = el("button", "le-btn");
    help.type = "button";
    help.title = "단축키 목록과 키 확인";
    help.setAttribute("aria-label", "단축키 도움말");
    help.append(icon("help"));
    help.addEventListener("click", openHelp);
    b.append(help);
    return b;
  }

  function doAction(action) {
    if (!editing) startEdit(value.length);
    doOp(action);
  }

  // one text change from a toolbar chip, a shortcut or the context menu (a line operation name or a format op)
  function doOp(action) {
    const st = stateOf();
    if (!st || composition || !canEditRange(st)) return;
    commit(run(action, st), st);
  }

  // -- inline formatting chips (V-003): the note toolbar's presets and shortcuts, as toggle chips (D-12)
  function fmtSync() {
    suggest?.update();
    if (!fmt) return;
    const st = stateOf();
    fmt.sync(st ? styleAt(st) : null);
  }

  // The compact strip exposes the most common styles and groups the other controls under "more".
  function buildFormat(compact, inBar = false) {
    const root = el("div", "le-fmt" + (compact ? " compact" : "") + (inBar ? " inbar" : ""));
    root.setAttribute("role", "toolbar");
    root.setAttribute("aria-label", "글자 서식");
    const items = [];
    const chip = (parent, spec) => {
      const btn = el("button", "lf" + (spec.cls ? " " + spec.cls : ""));
      btn.type = "button";
      if (spec.on) btn.setAttribute("aria-pressed", "false");
      if (spec.glyph) btn.append(el("span", "lf-g", spec.glyph));
      if (spec.icon) btn.append(icon(spec.icon));
      if (spec.color) btn.style.setProperty("--c", spec.color);
      btn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection in the text
      btn.addEventListener("click", () => { if (editing) doOp(spec.op); });
      parent.append(btn);
      items.push({ btn, spec });
      return btn;
    };
    const group = (label, parent) => {
      const g = el("span", "lf-grp");
      g.setAttribute("role", "group");
      g.setAttribute("aria-label", label);
      parent.append(g);
      return g;
    };
    const sep = (parent) => parent.append(el("span", "lf-sep"));
    let g = group("글자 모양", root);
    chip(g, { cls: "b", glyph: "B", label: "굵게", keys: KEYS.bold, op: { t: "b" }, on: (s) => s.b });
    chip(g, { cls: "i", glyph: "I", label: "기울임", keys: KEYS.italic, op: { t: "i" }, on: (s) => s.i });
    chip(g, { cls: "u", glyph: "U", label: "밑줄", keys: KEYS.underline, op: { t: "u" }, on: (s) => s.u });
    chip(g, { cls: "s", glyph: "S", label: "취소선", keys: KEYS.strike, op: { t: "s" }, on: (s) => s.s });
    let rest = root;
    if (compact) {
      sep(root);
      chip(group("형광펜", root), { cls: "sw", color: HLS[0], label: "형광펜", keys: KEYS.highlight, op: { t: "hl", i: 0 }, on: (s) => s.hl === HLS[0] });
      const toggle = el("button", "lf lf-toggle");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.title = "크기 · 글자색 · 형광펜 색 · 서식 지우기";
      toggle.setAttribute("aria-label", "서식 더 보기");
      toggle.append(icon("more"));
      toggle.addEventListener("mousedown", (e) => e.preventDefault());
      toggle.addEventListener("click", () => {
        const open = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", String(open));
        root.classList.toggle("open", open);
      });
      root.append(toggle);
      rest = el("div", "lf-rest");
      root.append(rest);
    } else sep(rest);
    g = group("글자 크기", rest);
    chip(g, { cls: "sz sm", glyph: "A", label: "글자 작게", keys: KEYS.sizeDown, op: { t: "step", dir: -1 } });
    const szl = el("span", "lf-szl", String(BASE_PX));
    szl.title = "현재 글자 크기(px)";
    g.append(szl);
    chip(g, { cls: "sz lg", glyph: "A", label: "글자 크게", keys: KEYS.sizeUp, op: { t: "step", dir: 1 } });
    sep(rest);
    g = group("글자색", rest);
    COLORS.forEach((c, i) => chip(g, {
      cls: "sw" + (i === 0 ? " auto" : ""), color: i ? c : "", label: `글자색 ${COLOR_NAMES[i]}`, op: { t: "color", i },
      on: (s) => (i === 0 ? !s.color : s.color === c),
    }));
    sep(rest);
    g = group("형광펜 색", rest);
    chip(g, { cls: "sw none", label: "형광펜 없음", op: { t: "hl", i: -1 }, on: (s) => !s.hl });
    HLS.forEach((c, i) => chip(g, { cls: "sw", color: c, label: `형광펜 ${HL_NAMES[i]}`, keys: i === 0 ? KEYS.highlight : "", op: { t: "hl", i }, on: (s) => s.hl === c }));
    sep(rest);
    chip(rest, { cls: "clr", icon: "clear", label: "서식 지우기", keys: KEYS.clear, op: { t: "clear" } });
    if (compact && !inBar) { // the toolbar already has the shortcut switch
      const sw = el("button", "le-switch");
      sw.type = "button";
      sw.setAttribute("role", "switch");
      sw.title = "Ctrl/Alt 단축키를 켜거나 끕니다. Tab·Enter는 항상 동작합니다.";
      sw.append(el("span", "le-knob"), el("span", "le-swl", "단축키"));
      sw.addEventListener("mousedown", (e) => e.preventDefault());
      sw.addEventListener("click", () => editorKeys.set(!editorKeys.on));
      const paint = (on) => sw.setAttribute("aria-checked", String(on));
      const unsub = editorKeys.subscribe(paint);
      paint(editorKeys.on);
      cleanups.push(unsub);
      rest.append(sw);
    }
    const retip = (on) => {
      for (const { btn, spec } of items) {
        btn.title = tip(spec.label || "", spec.keys, on);
        btn.setAttribute("aria-label", spec.label || "");
      }
    };
    cleanups.push(editorKeys.subscribe(retip));
    retip(editorKeys.on);
    return {
      el: root,
      sync(style) {
        root.classList.toggle("idle", !style);
        for (const { btn, spec } of items) {
          if (spec.on) btn.setAttribute("aria-pressed", String(!!style && !!spec.on(style)));
          if (!style) btn.setAttribute("aria-disabled", "true"); else btn.removeAttribute("aria-disabled");
        }
        szl.textContent = String(style?.size || BASE_PX);
      },
    };
  }

  // Subscriptions are dropped once the editor has left the page (a repaint replaces the host's children).
  const alive = setInterval(() => {
    if (host.isConnected) return;
    clearInterval(alive);
    cleanups.splice(0).forEach((f) => f());
  }, 4000);

  // -- context menu (V-010): the same text formatting as the chips; the whole line when nothing is selected
  function lineOffsets(idx) {
    const lines = value.split("\n");
    const a = lines.slice(0, idx).reduce((n, l) => n + l.length + 1, 0);
    return { a, b: a + lines[idx].length };
  }
  function menuGroups(ctx) {
    const active = editing && view.contains(ctx.target);
    let st = null;
    let row = null;
    if (active) st = stateOf();
    else {
      row = ctx.target.closest?.(".le-line:not(.blank)");
      if (row) { const { a } = lineOffsets(+row.dataset.idx); st = { v: value, s: a, e: a }; }
    }
    if (!active && !row) { // empty space below the lines: just a way into the editor; the toolbar keeps the browser's own menu
      if (!ctx.target.closest?.(".le-body")) return null;
      return [[{ label: "편집", icon: "edit", run: () => startEdit(value.length) }]];
    }
    const style = st ? styleAt(st) : null;
    const off = !st;
    const keys = (k) => (editorKeys.on ? k : "");
    const go = (op) => () => {
      if (active) { view.focus(); placeJournalSelection(view, st); doOp(op); return; }
      const next = run(op, st);
      if (next && next.v !== value) { persist(next.v); paintView(); }
    };
    const radio = (label, checked, op, extra = {}) => ({ label, radio: true, checked: !!style && checked, disabled: off, run: go(op), ...extra });
    const toggle = (label, key, k, always) => ({ label, keys: always ? KEYS[k] : keys(KEYS[k]), checked: !!style && style[key], disabled: off, run: go({ t: key }) });
    const groups = [];
    if (active) groups.push(textGroup(view));
    else groups.push([{ label: "이 줄 편집", icon: "edit", run: () => startEdit(lineOffsets(+row.dataset.idx).b) }]);
    groups.push([
      toggle("굵게", "b", "bold", true), toggle("기울임", "i", "italic", true), toggle("밑줄", "u", "underline", true), toggle("취소선", "s", "strike"),
      { label: "형광펜", keys: keys(KEYS.highlight), checked: !!style && style.hl === HLS[0], disabled: off, run: go({ t: "hl", i: 0 }) },
    ]);
    groups.push([
      { label: "글자 크기", icon: "size", items: [
        ...SIZES.map((px, i) => radio(`${px}px · ${SIZE_NAMES[i]}`, (style?.size || BASE_PX) === px, { t: "size", px })),
        { separator: true },
        { label: "키우기", keys: keys(KEYS.sizeUp), disabled: off, run: go({ t: "step", dir: 1 }) },
        { label: "줄이기", keys: keys(KEYS.sizeDown), disabled: off, run: go({ t: "step", dir: -1 }) },
      ] },
      { label: "글자색", icon: "color", items: COLORS.map((color, i) => radio(COLOR_NAMES[i], i === 0 ? !style?.color : style?.color === color, { t: "color", i }, { swatch: i ? color : "auto" })) },
      { label: "형광펜 색", icon: "marker", items: [
        radio("없음", !style?.hl, { t: "hl", i: -1 }),
        ...HLS.map((color, i) => radio(HL_NAMES[i], style?.hl === color, { t: "hl", i }, { swatch: color })),
      ] },
    ]);
    groups.push([
      { label: "서식 지우기", icon: "fmt-clear", keys: keys(KEYS.clear), disabled: off, run: go({ t: "clear" }) },
      ...(st && st.s === st.e ? [{ note: "선택한 글이 없으면 줄 전체에 적용돼요" }] : []),
    ]);
    return groups;
  }
  cleanups.push(registerContext(host, menuGroups));

  // -- `[[` links (V-023): suggestions while editing, highlight and Ctrl+click in every mode; the stored text stays plain Markdown
  suggest = bindJournalSuggest(view, host, {
    value: () => value,
    state: stateOf,
    composing: () => !!composition,
    commit: (next, before) => commit(next, before),
    notify: (message) => (opts.sheet ? emit("error", message) : toast(message, { ms: 4500 })),
  });
  cleanups.push(() => suggest.destroy(), bindWikiLinkView(view, wikiCandidates));

  // -- expand side sheet (double click)
  function openSheet(caret, source) {
    const dlg = el("dialog", "le-sheet");
    const head = el("div", "le-sheet-head");
    head.append(el("strong", "", opts.expand.title || "확대 편집"));
    const status = el("span", "le-sheet-status");
    const close = el("button", "le-btn le-close", "닫기  Esc");
    close.type = "button";
    head.append(status, close);
    const inner = el("div", "le-sheet-body");
    dlg.append(head, inner);
    document.body.append(dlg);
    const startSaved = saved;
    const initialSavePending = pending > 0 || hasDraft();
    flush();
    const startValue = value;
    const setSheetStatus = (k, msg) => { status.textContent = msg; status.dataset.k = k; };
    const big = mountLineEditor(inner, {
      value: startValue,
      save: async (t) => {
        const error = await persist(t); // share the inline editor's ordered writes
        if (error) throw error;
        return saved;
      },
      placeholder: opts.placeholder,
      toolbar: true,
      expand: null,
      sheet: true,
      foldKey: opts.foldKey,
      revealedLine: source?.line,
      taskInfo: opts.taskInfo,
      onOpenTask: opts.onOpenTask,
      onState: setSheetStatus,
      onDraft: opts.onDraft,
      onClean: opts.onClean,
      blocked: opts.blocked,
      parked: opts.parked,
      recovery: opts.recovery,
      lineAttachment: opts.lineAttachment,
    });
    expanded = big;
    let closing;
    const done = () => closing ??= (async () => {
      await opts.settleDraft?.();
      if (!await big.flush()) return false;
      if (!await flush()) {
        setSheetStatus("error", "일지를 저장하지 못했어요. 다시 닫으면 저장을 재시도해요.");
        return false;
      }
      if (big.isBusy()) return false;
      closeSheet = null;
      expanded = null;
      if (initialSavePending || saved !== startSaved) emit("saved", "저장됨");
      dlg.close();
      return true;
    })().finally(() => { closing = null; });
    closeSheet = done;
    close.addEventListener("click", done);
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); done(); });
    dlg.addEventListener("click", (e) => { if (e.target === dlg) done(); });
    dlg.addEventListener("close", () => { dlg.remove(); paintView(); });
    dlg.showModal();
    if (source) {
      close.focus();
      const row = inner.querySelector(`[data-idx="${source.line}"]`);
      if (row) source.mark(row);
    } else big.edit(Math.min(caret, startValue.length));
  }

  paintView();
  if (opts.recovery) host.append(opts.recovery(ctl));
  return ctl;
}
