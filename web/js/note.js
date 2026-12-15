// Rich note editor (P3-02, P3-04) — one component used by note pages AND by an issue's memo (P2B-10).
// contenteditable + markdown (mdconv.js). The caller supplies how to save, how to upload an image and how to
// turn a `files/x.png` reference into a URL, so the same editor works for a page and for an issue memo.
// Images: paste / drop -> upload -> <img data-file="files/…">; width auto | small | fixed px (memocore.js).
// Folding: headings fold their section; the state is kept in settings (foldstore.js), never in the file.
import { refreshTocs } from "./note-toc.js";
import { api } from "./api.js";
import { dateTimeAction, dateTimeText } from "./editor-datetime.js";
import { getFolds, setFolds } from "./foldstore.js";
import { keyAction } from "./lineeditor-core.js";
import { bindNoteTables } from "./note-table.js";
import { isInlineDoc, planPaste } from "./paste-doc.js";
import { createNotePaste, isPhotoPosition, listPasteHtml } from "./note-paste.js";
import { editorKeys } from "./lineeditor.js";
import { paragraphDepth, plainLine, runNoteLineAction } from "./note-lines.js";
import { mountNoteColumns } from "./note-columns.js";
import { bindWikiEditor } from "./wikilinks.js";
import { excerptFileUrl, journalSourceLink } from "./journal-excerpt-links.js";
import { hub } from "./hub.js";
import { toast } from "./toast.js";
import { mountPptPanel } from "./ppt.js";
import { LINK_HREF, tocHtml, htmlToMd, loadInto } from "./mdconv.js";
import { mountFormatBar } from "./note-format.js";
import { bindArrows } from "./note-arrows.js";
import { bindAutoLink } from "./note-autolink.js";
import { registerNoteMenu } from "./note-menu.js";
import { MIN_W, SMALL_PX, clampWidth, foldPlan, imgCssWidth, ownerHeading, pruneFolds } from "./memocore.js";

const SAVE_DELAY_MS = 700;
const WIDTH_CHOICES = [["auto", "자동"], ["small", "소형"], ["480", "480"], ["720", "720"], ["orig", "원본"]];

let current = null; // {flush} of the note page being edited
let photoDrag = null;

export async function flushNote() {
  return current ? current.flush() : true;
}

export function noteIsBusy() {
  return current?.isBusy() ?? false;
}

export async function flushNoteForPublish(path) {
  const note = current;
  if (note?.path !== path || !await note.flush() || current !== note) return null;
  return note.getRevision();
}

export function closeNote() {
  const c = current;
  current = null;
  c?.destroy();
}

async function req(method, url, body, raw) {
  const res = await fetch(url, {
    method,
    headers: raw ? undefined : { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
    keepalive: !raw,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status });
  return data;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function loadCss() {
  if (document.getElementById("note-css")) return;
  const l = document.createElement("link");
  l.id = "note-css";
  l.rel = "stylesheet";
  l.href = "/css/note.css";
  document.head.append(l);
  const charts = document.createElement('link'); charts.rel = 'stylesheet'; charts.href = '/css/note-excel-chart.css'; document.head.append(charts);
  const characters = document.createElement('link'); characters.rel = 'stylesheet'; characters.href = '/css/excel-richtext-edit.css'; document.head.append(characters);
  const numbers = document.createElement('link'); numbers.rel = 'stylesheet'; numbers.href = '/css/excel-number-panel.css'; document.head.append(numbers);
  const query = document.createElement('link'); query.rel = 'stylesheet'; query.href = '/css/excel-query.css'; document.head.append(query);
  const operations = document.createElement('link'); operations.rel = 'stylesheet'; operations.href = '/css/excel-table-operations.css'; document.head.append(operations);
}

/**
 * cfg: { content, fileUrl(rel), upload(file, name) -> rel, save(md) -> Promise, onError?(err, retry),
 *        foldScope?, paragraphFolds?, autoLink?, compact?, placeholder? }
 * returns { el, flush, getMd, setMd, isBusy, destroy, focus }
 */
export function mountEditor(cfg) {
  loadCss();
  const root = el("div", "rich" + (cfg.compact && !cfg.shared ? " compact" : ""));
  const bar = el("div", "note-bar");
  const status = el("span", cfg.compact ? "memo-stat" : "jstatus", "");
  status.setAttribute("role", "status");
  const ed = el("div", "note-editor");
  if (cfg.journalExcerpt) ed.classList.add("note-journal-excerpt");
  const excelRibbonHost = el('div', 'excel-ribbon-host');
  ed.contentEditable = "true";
  ed.spellcheck = false;
  ed.setAttribute("role", "textbox");
  ed.setAttribute("aria-multiline", "true");
  ed.setAttribute("aria-label", cfg.label || "본문");
  if (cfg.placeholder) ed.dataset.ph = cfg.placeholder;
  loadInto(ed, cfg.content || "", cfg.fileUrl, cfg.journalExcerpt);
  document.execCommand("defaultParagraphSeparator", false, "div");
  document.execCommand("styleWithCSS", false, true);
  const cleanups = [];

  // ---- autosave: one save at a time, retried on the next edit after a failure
  let last = htmlToMd(ed);
  let timer = null;
  let chain = Promise.resolve();
  let pending = 0;
  let saveFailed = false;
  const setStatus = (t, bad = false) => {
    status.textContent = t;
    status.classList.toggle("error", bad);
    if (cfg.shared && t.startsWith("이미지")) cfg.report?.(t, bad);
  };
  const markEmpty = () => ed.classList.toggle("is-empty", !ed.textContent.trim() && !ed.querySelector("img"));
  const save = () => {
    clearTimeout(timer);
    timer = null;
    const lost = hiddenLost();
    if (lost.length) { // never write a file that lost folded sub-lines nobody unfolded
      if (!composing) revertLost(lost);
      return chain;
    }
    const md = htmlToMd(ed);
    if (md === last && !pending) return chain;
    setStatus("저장 중…");
    pending++;
    chain = chain
      .then(() => md === last ? undefined : cfg.save(md))
      .then(() => {
        saveFailed = false;
        last = md;
        if (md === htmlToMd(ed)) goodMd = md;
        setStatus(md === htmlToMd(ed) ? "저장됨" : "편집 중…");
      })
      .catch((e) => {
        saveFailed = true;
        setStatus("저장 실패", true);
        cfg.onError?.(e, save);
        if (!cfg.onError) setStatus("저장 실패: " + e.message, true);
      })
      .finally(() => { pending--; });
    return chain;
  };
  const schedule = () => {
    setStatus("편집 중…");
    markEmpty();
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MS);
  };

  // ---- block helpers
  const closest = (sel) => {
    const n = getSelection().anchorNode;
    const e = n && (n.nodeType === 3 ? n.parentElement : n);
    const hit = e && e.closest(sel);
    return hit && ed.contains(hit) ? hit : null;
  };
  const run = (cmd, val) => document.execCommand(cmd, false, val);
  // Marker changes are DOM edits. Undo them on their original nodes so Chromium can still undo prior typing.
  const bulletUndo = [], bulletRedo = [];
  function restoreBullet(reverse) {
    const from = reverse ? bulletUndo : bulletRedo;
    const entry = from.at(-1);
    if (!entry || htmlToMd(ed) !== (reverse ? entry.after : entry.before)) return false;
    if (!entry.apply(!reverse)) return false;
    from.pop();
    (reverse ? bulletRedo : bulletUndo).push(entry);
    applyFolds();
    schedule();
    return true;
  }
  const lineAction = (action) => {
    if (revealFolded(foldedOwners(selectionRange(), ["bullet", "indent", "outdent"].includes(action)))) return;
    const before = action === "bullet" ? htmlToMd(ed) : null;
    if (!runNoteLineAction(ed, action, apply => {
      bulletRedo.length = 0;
      bulletUndo.push({ before, after: htmlToMd(ed), apply });
      if (bulletUndo.length > 32) bulletUndo.shift();
    })) return;
    applyFolds();
    schedule();
  };

  // ---- folding (state outside the text)
  let folded = new Set();
  let pendingFolds = cfg.foldScope ? new Map() : null;
  const setFold = (key, on) => {
    if (on) folded.add(key);
    else folded.delete(key);
    pendingFolds?.set(key, on);
  };
  const kids = () => [...ed.children];
  const info = (c) => ({ level: /^H[1-3]$/.test(c.tagName) ? +c.tagName[1] : 0, text: c.textContent });
  // Bullet / number / checklist lines that have sub-lines fold like headings: state outside the text, keys start with "l|".
  const rawOwnText = (li) => [...li.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && !node.matches("ul,ol")))
    .map((node) => node.textContent).join("").trim();
  const ownText = (li) => rawOwnText(li).slice(0, 60);
  function lineFiles(line) {
    const files = [];
    for (const child of line.children) {
      if (child.matches("ul,ol")) continue;
      if (child.matches("img[data-file]")) files.push(child.dataset.file);
      else for (const image of child.querySelectorAll("img[data-file]")) files.push(image.dataset.file);
    }
    return files;
  }
  // Exact structure of the sub-lines: every line's depth and text as JSON, so line borders count ("ab"+"c" is not "a"+"bc").
  const listsFingerprint = (lists) => JSON.stringify(lists.map((l) => [...l.querySelectorAll("li")].map((li) => {
    let depth = 0;
    for (let up = li.parentElement?.closest("li"); up && l.contains(up); up = up.parentElement?.closest("li")) depth++;
    return [depth, rawOwnText(li)];
  })));
  const hashText = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
  // Old text-only keys are unambiguous by position on first open. Give every member of an
  // image-bearing collision group a distinct key so the legacy alias cannot match again.
  function foldKeys(entries) {
    const withPictures = new Set(entries.filter(e => e.pictures.length).map(e => e.base));
    const seen = new Map();
    const nextKey = base => {
      const n = seen.get(base) || 0;
      seen.set(base, n + 1);
      return base + "|" + n;
    };
    for (const entry of entries) {
      entry.legacyKey = nextKey(entry.base);
      entry.key = withPictures.has(entry.base)
        ? nextKey(entry.base + "|img|" + hashText(JSON.stringify(entry.pictures))) : entry.legacyKey;
    }
    return entries;
  }
  function pictureLocations(lines) {
    return lines.flatMap((line, index) => {
      const files = lineFiles(line);
      return files.length ? [[index, files]] : [];
    });
  }
  // A fold is tied to the line's own text, its ancestors' texts and a fingerprint of its sub-lines, so reordering same-named
  // parents folds the line it was set on (identical twins cannot be told apart, and folding either one is harmless).
  function lineParents() {
    const hasImages = !!ed.querySelector("li img[data-file]");
    return foldKeys([...ed.querySelectorAll("li")].flatMap((li) => {
      const lists = [...li.children].filter((c) => c.matches("ul,ol") && c.querySelector("li"));
      if (!lists.length) return [];
      const path = [];
      for (let up = li.parentElement?.closest("li"); up; up = up.parentElement?.closest("li")) path.unshift(up);
      const fp = listsFingerprint(lists);
      const base = `l|${path.map(ownText).join("/")}/${ownText(li)}|${hashText(fp)}`;
      const pictures = hasImages ? pictureLocations([...path, li, ...li.querySelectorAll("li")]) : [];
      return [{ li, lists, base, pictures }];
    }));
  }
  const paragraphItem = (node, files = []) => JSON.stringify([paragraphDepth(node), rawOwnText(node), ...files]);
  const paragraphs = new Map();
  const hiddenParagraphs = new Map();
  function planParagraphs(blocks, restoreKey) {
    paragraphs.clear();
    hiddenParagraphs.clear();
    if (!cfg.paragraphFolds) return;
    const entries = [];
    for (const [index, parent] of blocks.entries()) {
      if (!plainLine(parent) || !(rawOwnText(parent) || parent.querySelector("img[data-file]"))) continue;
      let end = index + 1;
      while (plainLine(blocks[end]) && paragraphDepth(blocks[end]) > paragraphDepth(parent)) end++;
      if (end === index + 1) continue;
      const children = blocks.slice(index + 1, end);
      const lines = [parent, ...children];
      const base = "p|" + hashText(JSON.stringify(lines.map(line => paragraphItem(line))));
      entries.push({ parent, children, base, pictures: pictureLocations(lines) });
    }
    for (const entry of foldKeys(entries)) {
      const { parent, children, key } = entry;
      restoreKey?.(entry);
      paragraphs.set(parent, key);
      parent.dataset.fk = key;
      parent.dataset.fold = folded.has(key) ? "1" : "0";
      if (!folded.has(key)) continue;
      for (const child of children) {
        if (!hiddenParagraphs.has(child)) hiddenParagraphs.set(child, new Set());
        hiddenParagraphs.get(child).add(parent);
        child.classList.add("fold-hid");
      }
    }
  }
  const persistFolds = () => {
    if (!cfg.foldScope || pendingFolds) return;
    const live = new Set([
      ...lineParents().map((p) => p.key),
      ...paragraphs.values(),
    ]);
    const heads = pruneFolds(kids().map(info), folded);
    folded = new Set([...heads, ...[...folded].filter((key) => live.has(key))]);
    setFolds(cfg.foldScope, folded, { preserveParagraphs: !cfg.paragraphFolds });
  };
  let foldBtn = null;
  function applyFolds(restoreKey) {
    refreshTocs(cfg.tocRoot?.() || ed);
    const list = kids();
    const plan = foldPlan(list.map(info), folded);
    list.forEach((c, i) => {
      c.classList.toggle("fold-hid", plan[i].hidden);
      if (plan[i].key && plan[i].count) {
        c.dataset.fold = plan[i].folded ? "1" : "0";
        c.dataset.fk = plan[i].key;
      } else {
        delete c.dataset.fold;
        delete c.dataset.fk;
      }
    });
    planParagraphs(list, restoreKey);
    ed.querySelectorAll("[data-lk]").forEach((li) => { delete li.dataset.lk; delete li.dataset.lf; });
    ed.querySelectorAll(".li-fold-c").forEach((l) => l.classList.remove("li-fold-c"));
    for (const entry of lineParents()) {
      restoreKey?.(entry);
      const { li, lists, key } = entry;
      const on = folded.has(key);
      li.dataset.lk = key;
      li.dataset.lf = on ? "1" : "0";
      lists.forEach((l) => l.classList.toggle("li-fold-c", on));
    }
    if (foldBtn) {
      const keys = list.filter((node) => node.dataset.fk);
      foldBtn.hidden = keys.length === 0;
      const all = keys.length > 0 && keys.every((node) => node.dataset.fold === "1");
      foldBtn.setAttribute("aria-pressed", String(all));
      foldBtn.textContent = all ? "모두 펼치기" : "모두 접기";
    }
  }
  ed.addEventListener("note-toc-jump", event => {
    const heading = event.target;
    let level = Number(heading.tagName[1]) + 1;
    for (let node = heading; node; node = node.previousElementSibling) {
      if (!node.matches("h1,h2,h3") || Number(node.tagName[1]) >= level) continue;
      level = Number(node.tagName[1]);
      if (node.dataset.fold === "1") toggleFold(node, false);
    }
    ed.focus({ preventScroll: true });
    getSelection().collapse(heading, 0);
    heading.scrollIntoView({ block: "nearest" });
  });
  const toggleFold = (h, to) => {
    const k = h.dataset.fk;
    if (!k) return;
    const on = to ?? !folded.has(k);
    setFold(k, on);
    applyFolds();
    persistFolds();
    rememberParagraphFolds();
    if (on) { // the caret may have been inside the now hidden section
      const r = document.createRange();
      r.selectNodeContents(h);
      r.collapse(false);
      const s = getSelection();
      if (!ed.contains(s.anchorNode) || closest(".fold-hid")) { s.removeAllRanges(); s.addRange(r); }
    }
  };
  // Keep the hidden nodes from the last successful edit so an unexpected browser edit can be rolled back.
  // A list may gain items, but it must retain the items that were hidden before the edit.
  const listItems = (list) => [...list.querySelectorAll("li")].map((li) => {
    let depth = 0;
    for (let up = li.parentElement?.closest("li"); up && list.contains(up); up = up.parentElement?.closest("li")) depth++;
    return JSON.stringify([depth, rawOwnText(li), ...lineFiles(li)]);
  });
  let hiddenSnap = [];
  const takeSnap = () => {
    hiddenSnap = [
      ...[...ed.querySelectorAll(".li-fold-c")].map((node) => ({ node, items: listItems(node) })),
      ...[...hiddenParagraphs].map(([node, owners]) => ({
        node, items: [paragraphItem(node, lineFiles(node))], owners: [...owners].map((owner) => owner.dataset.fk),
      })),
    ];
  };
  const hiddenLost = () => hiddenSnap.filter(({ node, items, owners }) => {
    if (!ed.contains(node)) return true;
    if (owners) return paragraphItem(node, lineFiles(node)) !== items[0];
    const have = new Map();
    for (const k of listItems(node)) have.set(k, (have.get(k) || 0) + 1);
    return items.some((k) => { const n = have.get(k) || 0; have.set(k, n - 1); return n <= 0; });
  });
  let goodMd = last;
  let goodTimer = 0;
  function rememberParagraphFolds() {
    if (!cfg.paragraphFolds) return;
    clearTimeout(goodTimer);
    takeSnap();
    goodMd = htmlToMd(ed);
  }
  const noteGood = () => {
    clearTimeout(goodTimer);
    goodTimer = setTimeout(() => { if (!composing && !hiddenLost().length) goodMd = htmlToMd(ed); }, 250);
  };
  function revertLost(lost) {
    clearTimeout(goodTimer);
    clearTimeout(timer);
    timer = null;
    const gone = new Set(lost.filter(({ owners }) => !owners).map(({ items }) => JSON.stringify(items)));
    for (const { owners } of lost) owners?.forEach((key) => setFold(key, false));
    loadInto(ed, goodMd ?? last, cfg.fileUrl, cfg.journalExcerpt);
    noteTables.clearHistory();
    noteTables.refresh();
    markEmpty();
    applyFolds();
    for (const p of lineParents()) if (folded.has(p.key) && p.lists.some((l) => gone.has(JSON.stringify(listItems(l))))) toggleLine(p.li, false);
    takeSnap();
    if (lost.some(({ owners }) => owners)) persistFolds();
    toast("접힌 하위 줄이 사라지는 변경이라 되돌리고 펼쳤어요. 다시 선택해 편집하세요.", { ms: 5000 });
    schedule();
  }
  function checkHidden() {
    if (composing) return true; // an IME composition is settled first (compositionend)
    const lost = hiddenLost();
    if (!lost.length) {
      if (hiddenParagraphs.size) rememberParagraphFolds();
      else { takeSnap(); noteGood(); }
      return true;
    }
    revertLost(lost);
    return false;
  }
  const toggleLine = (li, to) => {
    const k = li.dataset.lk;
    if (!k) return;
    const on = to ?? !folded.has(k);
    setFold(k, on);
    applyFolds();
    persistFolds();
    takeSnap();
    goodMd = htmlToMd(ed);
    const s = getSelection();
    if (on && s?.rangeCount && li.querySelector(".li-fold-c") && !ed.contains(s.anchorNode)) return;
    if (on && s?.anchorNode && [...li.querySelectorAll(".li-fold-c")].some((l) => l.contains(s.anchorNode))) {
      const r = document.createRange(); // the caret was in a line that is hidden now: back to the parent line's end
      r.setStartBefore(li.querySelector(".li-fold-c"));
      r.collapse(true);
      s.removeAllRanges();
      s.addRange(r);
    }
  };
  const foldAll = () => {
    const heads = kids().filter((c) => c.dataset.fk);
    const allOn = heads.length && heads.every((h) => h.dataset.fold === "1");
    heads.forEach((h) => setFold(h.dataset.fk, !allOn));
    applyFolds();
    persistFolds();
    rememberParagraphFolds();
  };
  const foldAtCaret = (to) => {
    const n = getSelection().anchorNode;
    const e = n && (n.nodeType === 3 ? n.parentElement : n);
    const line = e && ed.contains(e) ? e.closest("li[data-lk]") : null;
    if (line && ed.contains(line)) { toggleLine(line, to); return; }
    let top = e && ed.contains(e) ? e : null;
    while (top && top.parentElement !== ed) top = top.parentElement;
    if (!top) return;
    if (paragraphs.has(top)) { toggleFold(top, to); return; }
    const i = ownerHeading(kids().map(info), kids().indexOf(top));
    if (i >= 0) toggleFold(kids()[i], to);
  };
  if (cfg.foldScope) getFolds(cfg.foldScope).then((s) => {
    // A fold or guarded paste can occur while the initial settings request is still in flight.
    const pending = pendingFolds;
    pendingFolds = null;
    folded = s;
    for (const [key, on] of pending) setFold(key, on);
    let upgraded = false;
    applyFolds(({ key, legacyKey }) => {
      if (key === legacyKey || !folded.delete(legacyKey)) return;
      if (!pending.has(key)) folded.add(key);
      upgraded = true;
    });
    if (upgraded || pending.size) setFolds(cfg.foldScope, folded, { preserveParagraphs: !cfg.paragraphFolds });
    takeSnap();
  });

  const noteTables = bindNoteTables(ed, () => { applyFolds(); schedule(); cfg.onExcelChanged?.(); }, {
    documentMarkdown: cfg.documentMarkdown || (() => htmlToMd(ed)),
    commitDocument: cfg.commitExcelDocument,
    documentHistory: cfg.excelDocumentHistory,
    ribbonHost: excelRibbonHost,
    viewKey: cfg.tableViewKey || cfg.draftKey,
  });
  noteTables.refresh();
  cleanups.push(noteTables.destroy);

  // ---- toolbar (note-format.js): block, list, character, size, color, highlight chips
  const fmt = mountFormatBar(ed, bar, {
    compact: cfg.compact,
    schedule,
    lineAction,
    insertTable: noteTables.insert,
    fold: foldAtCaret,
    protectClearFormat: () => {
      const range = selectionRange();
      const owners = foldedOwners(range);
      if (!owners.size) return false;
      getSelection().collapse(range.startContainer, range.startOffset);
      return revealFolded(owners);
    },
    cleanups,
  });
  cleanups.push(registerNoteMenu(ed, { fmt, noteTables, schedule })); // V-010 right-click menu
  const tocButton = el("button", "nb txt", "목차 삽입");
  tocButton.type = "button";
  tocButton.dataset.insertToc = "";
  tocButton.addEventListener("mousedown", e => e.preventDefault());
  tocButton.addEventListener("click", () => {
    if (composing) return;
    ed.focus();
    const range = selectionRange();
    if (!range) return;
    range.collapse(true);
    if (revealFolded(foldedOwners(range, true))) return;
    const block = kids().find(node => node.contains(range.startContainer));
    if (block && !block.matches("div:not([data-raw]),p")) range.setStartAfter(block);
    range.collapse(true);
    run("insertHTML", tocHtml());
  });
  bar.insertBefore(tocButton, fmt.shortcutSwitch);
  foldBtn = el("button", "nb txt fold-all", "모두 접기");
  foldBtn.type = "button";
  foldBtn.hidden = true;
  foldBtn.title = "제목 아래 내용을 모두 접거나 펼치기 · Ctrl+Shift+[ / ]";
  foldBtn.setAttribute("aria-pressed", "false");
  foldBtn.addEventListener("mousedown", (e) => e.preventDefault());
  foldBtn.addEventListener("click", foldAll);
  bar.insertBefore(foldBtn, fmt.shortcutSwitch);
  if (!cfg.compact && !cfg.shared) bar.append(status);

  const imagesOf = (dt) => [...(dt?.files || [])].filter((f) => f.type.startsWith("image/"));

  // V-007: OneNote / Word / Outlook / web HTML becomes paragraphs, lists, headings, to-dos, tables and stored pictures
  const notePaste = createNotePaste({ ed, fileUrl: cfg.fileUrl, upload: cfg.upload, noteTables, setStatus, schedule, applyFolds });
  cleanups.push(notePaste.destroy);
  let composing = false; // IME guard: a paste during composition stays plain text
  if (cfg.upload) {
    const insertPhoto = el("button", "nb txt", "이미지 삽입");
    insertPhoto.type = "button";
    const picker = el("input");
    picker.type = "file";
    picker.accept = "image/png,image/jpeg,image/gif,image/webp,image/bmp";
    picker.multiple = true;
    picker.hidden = true;
    bar.insertBefore(insertPhoto, foldBtn);
    bar.append(picker);
    let lastCaret = null;
    let pendingCaret = null;
    // The shared toolbar and the native picker can take focus from the active column.
    ed.addEventListener("focusout", () => { lastCaret = notePaste.bookmark(); });
    insertPhoto.addEventListener("mousedown", () => {
      if (document.activeElement === ed) lastCaret = notePaste.bookmark();
    });
    insertPhoto.addEventListener("click", () => {
      if (composing) return;
      pendingCaret = document.activeElement === ed ? notePaste.bookmark() : lastCaret;
      if (!pendingCaret) {
        toast("본문에서 이미지를 넣을 위치를 선택해 주세요.");
        return;
      }
      picker.value = "";
      picker.click();
    });
    picker.addEventListener("cancel", () => { pendingCaret = null; });
    picker.addEventListener("change", (e) => {
      const target = pendingCaret;
      pendingCaret = null;
      const files = imagesOf(picker);
      picker.value = "";
      if (files.length && target?.restore()) notePaste.pasteFiles(files, () => guardFolded(e, selectionRange(), true));
    });
  }
  ed.addEventListener("compositionstart", () => {
    composing = true;
    // A selection that reaches folded sub-lines would be replaced by the first composed character, and a composition
    // cannot be cancelled: fold the selection to its start and unfold, nothing is deleted.
    const range = selectionRange();
    const hit = range && !range.collapsed ? foldedOwners(range) : new Set();
    if (!hit.size) return;
    getSelection().collapse(range.startContainer, range.startOffset);
    revealFolded(hit);
  });
  ed.addEventListener("compositionend", () => { composing = false; queueMicrotask(() => { applyFolds(); checkHidden(); }); });

  ed.addEventListener("paste", async (e) => {
    e.preventDefault();
    const clip = e.clipboardData;
    const text = clip.getData("text/plain");
    const html = clip.getData("text/html");
    const bitmaps = text.trim() || composing ? [] : imagesOf(clip); // read now: the clipboard is gone after the first await
    // Priority: sheet table (V-001) > document (V-007) > plain text > picture. Office and Excel also put a picture of what
    // was copied on the clipboard; text always wins over it, the picture is only the fallback when nothing else is there.
    const plan = composing ? null : planPaste({ html, text, keepSingleExcelCell: true, notePictures: true,
      keepListGaps: closest("li")?.parentElement.tagName === "UL" });
    const range = selectionRange();
    const parent = paragraphAt(range?.startContainer);
    const blockPaste = plan?.kind === "table" || (plan?.kind === "doc" ? !isInlineDoc(plan.block) : /[\r\n]/.test(text));
    if (blockPaste && parent?.dataset.fold === "1" && guardFolded(e, range, true)) return;
    if (plan?.kind === "table") {
      noteTables.pasteBlock(plan.block, plan.via);
      return;
    }
    const doc = plan?.kind === "doc"
      ? await notePaste.pasteDoc(plan.block, () => guardFolded(e, selectionRange(), true), bitmaps.length > 0)
      : null;
    if (doc?.done) return;
    if (bitmaps.length) {
      await notePaste.pasteFiles(bitmaps, () => guardFolded(e, selectionRange(), true));
      return;
    }
    if (!composing && !plan && /[\r\n]/.test(text) && closest("li")?.parentElement.tagName === "UL"
        && !closest('ol,pre,code,[data-raw],[contenteditable="false"]')) {
      if (guardFolded(e, range, true)) return;
      const list = document.createElement("ul");
      for (const value of text.split(/\r\n?|\n/)) {
        const item = document.createElement("li");
        if (value) item.textContent = value;
        else item.append(document.createElement("br"));
        list.append(item);
      }
      if (run("insertHTML", listPasteHtml([list], closest("li")))) { schedule(); return; }
    }
    if (text) {
      run("insertText", text);
      schedule();
    } else if (doc?.notes.length) {
      toast(doc.notes[0], { error: true }); // nothing could be taken over: say why
    }
  });
  const dragScope = cfg.documentMarkdown || ed;
  const isPhotoMove = () => photoDrag?.scope === dragScope;
  ed.addEventListener("dragstart", (e) => {
    if (composing || !e.target.matches('img[data-file]') || e.target.closest('[contenteditable="false"]')) return;
    // Dragging a photo over an existing text selection must use only the photo as its source.
    selectPhoto(e.target);
    e.dataTransfer.clearData();
    e.dataTransfer.setData("text/html", e.target.outerHTML);
    e.dataTransfer.effectAllowed = "move";
    photoDrag = { image: e.target, editor: ed, scope: dragScope };
    hideBar(true);
  });
  const clearPhotoDrag = () => { if (photoDrag?.editor === ed) photoDrag = null; };
  const guardOutsideDrop = e => {
    if (photoDrag?.editor === ed && !e.target.closest(".note-editor")) e.preventDefault();
  };
  document.addEventListener("dragend", clearPhotoDrag, true);
  document.addEventListener("drop", guardOutsideDrop, true);
  cleanups.push(() => {
    document.removeEventListener("dragend", clearPhotoDrag, true);
    document.removeEventListener("drop", guardOutsideDrop, true);
    clearPhotoDrag();
  });
  const dropRange = e => {
    if (composing || !isPhotoPosition(e.target)) return null;
    const range = document.caretRangeFromPoint(e.clientX, e.clientY);
    return range && ed.contains(range.startContainer) && isPhotoPosition(range.startContainer) ? range : null;
  };
  ed.addEventListener("dragover", (e) => {
    if (photoDrag) {
      if (!isPhotoMove() || !dropRange(e)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "none";
      }
      return;
    }
    // In protected mode the browser exposes item types before it exposes any File objects.
    if ([...e.dataTransfer.items].some(item => item.kind === "file" && item.type.startsWith("image/"))) e.preventDefault();
  });
  ed.addEventListener("drop", async (e) => {
    if (photoDrag) {
      const range = dropRange(e);
      // Reject before the browser deletes the source, including beforeinput's folded-line guard.
      if (!isPhotoMove() || !range || !photoDrag.editor.contains(photoDrag.image)) e.preventDefault();
      else guardFolded(e, range);
      return;
    }
    const imgs = imagesOf(e.dataTransfer);
    if (!imgs.length) return;
    e.preventDefault();
    const range = dropRange(e);
    if (!range) return;
    ed.focus({ preventScroll: true });
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    await notePaste.pasteFiles(imgs, () => guardFolded(e, selectionRange(), true));
  });

  // image size bar: auto / small / fixed px, plus a drag handle (D-12: buttons, not a dropdown)
  const ib = el("div", "imgbar");
  ib.setAttribute("role", "toolbar");
  ib.setAttribute("aria-label", "이미지 크기");
  ib.hidden = true;
  const ibChips = new Map();
  for (const [v, label] of WIDTH_CHOICES) {
    const b = el("button", "chip", label);
    b.type = "button";
    b.title = v === "auto" ? "본문 폭에 맞춰 자동" : v === "small" ? `소형 ${SMALL_PX}px` : v === "orig" ? "원본 크기" : `${v}px 고정`;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => setWidth(v));
    ibChips.set(v, b);
    ib.append(b);
  }
  const num = el("input", "imgnum");
  num.type = "number";
  num.min = String(MIN_W);
  num.max = "2400";
  num.step = "10";
  num.setAttribute("aria-label", "이미지 너비 (px)");
  num.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); setWidth(String(clampWidth(num.value))); ed.focus(); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hideBar(true); ed.focus(); }
  });
  num.addEventListener("change", () => num.value && setWidth(String(clampWidth(num.value))));
  const dims = el("span", "imgdim", "");
  ib.append(num, el("span", "imgdim", "px"), dims);
  const handle = el("button", "imgrz");
  handle.type = "button";
  handle.hidden = true;
  handle.title = "끌어서 크기 조절";
  handle.setAttribute("aria-label", "이미지 크기 끌어서 조절");
  root.append(ib, handle);

  let img = null; // image the bar belongs to
  let pinned = false; // selected / clicked: stays until something else is done
  let hideT = null;
  const modeOf = (i) => i.dataset.w || "auto";
  function placeBar() {
    if (!img || !img.isConnected) return hideBar(true);
    const r = root.getBoundingClientRect();
    const b = img.getBoundingClientRect();
    ib.style.left = Math.max(4, Math.min(b.left - r.left, r.width - ib.offsetWidth - 4)) + "px";
    const above = b.top - r.top - ib.offsetHeight - 8;
    ib.style.top = (above >= 4 ? above : b.bottom - r.top + 8) + "px";
    handle.style.left = b.right - r.left - 9 + "px";
    handle.style.top = b.bottom - r.top - 9 + "px";
  }
  function paintBar() {
    const m = modeOf(img);
    for (const [v, b] of ibChips) b.setAttribute("aria-pressed", String(v === m));
    num.value = String(/^\d+$/.test(m) ? m : Math.round(img.getBoundingClientRect().width));
    dims.textContent = img.naturalWidth ? `원본 ${img.naturalWidth}×${img.naturalHeight}` : "";
  }
  function showBar(target, pin = false) {
    clearTimeout(hideT);
    if (pin) pinned = true;
    img = target;
    ib.hidden = false;
    handle.hidden = false;
    paintBar();
    placeBar();
    if (!target.complete) target.addEventListener("load", () => { if (img === target) { paintBar(); placeBar(); } }, { once: true });
  }
  function hideBar(force = false) {
    if (pinned && !force) return;
    clearTimeout(hideT);
    pinned = false;
    ib.hidden = true;
    handle.hidden = true;
    img = null;
  }
  const hideSoon = () => {
    clearTimeout(hideT);
    hideT = setTimeout(() => { if (!ib.matches(":hover") && !handle.matches(":hover") && !ib.contains(document.activeElement)) hideBar(); }, 260);
  };
  function setWidth(v, quiet = false) {
    if (!img) return;
    if (v === "auto") { delete img.dataset.w; img.style.width = ""; }
    else if (v === "orig") { img.dataset.w = "orig"; img.style.width = ""; }
    else if (v === "small") { img.dataset.w = "small"; img.style.width = imgCssWidth("small"); }
    else { const w = String(clampWidth(v)); img.dataset.w = w; img.style.width = w + "px"; }
    if (!img.getAttribute("style")) img.removeAttribute("style");
    paintBar();
    placeBar();
    if (!quiet) schedule();
  }
  ed.addEventListener("mouseover", (e) => {
    if (pinned || isPhotoMove()) return; // the size toolbar must not cover the drop caret
    if (e.target.tagName === "IMG") showBar(e.target);
    else hideSoon();
  });
  ed.addEventListener("mouseleave", hideSoon);
  ib.addEventListener("mouseleave", hideSoon);
  function selectPhoto(image) {
    ed.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNode(image);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  ed.addEventListener("click", (e) => {
    if (e.target.matches('img[data-file]') && !e.target.closest('[contenteditable="false"]') && !e.shiftKey) {
      selectPhoto(e.target);
      showBar(e.target, true);
    }
    else if (pinned) hideBar(true);
  });
  handle.addEventListener("pointerdown", (e) => {
    if (!img) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const target = img;
    const x0 = e.clientX;
    const w0 = target.getBoundingClientRect().width;
    const cs = getComputedStyle(ed);
    const maxW = Math.max(MIN_W, ed.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const move = (ev) => {
      const w = Math.max(MIN_W, Math.min(maxW, Math.round((w0 + ev.clientX - x0) / 10) * 10));
      target.dataset.w = String(w);
      target.style.width = w + "px";
      paintBar();
      placeBar();
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      pinned = true;
      schedule();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
  const onSel = () => { // an image selected with the keyboard (Shift+arrow) shows the bar too
    if (isPhotoMove()) return;
    const s = getSelection();
    if (!s.rangeCount || !ed.contains(s.anchorNode)) return;
    const r = s.getRangeAt(0);
    const n = r.startContainer === r.endContainer && r.endOffset - r.startOffset === 1 ? r.startContainer.childNodes[r.startOffset] : null;
    if (n && n.tagName === "IMG") showBar(n, true);
    else if (pinned && !ib.contains(document.activeElement)) hideBar(true);
  };
  document.addEventListener("selectionchange", onSel);
  cleanups.push(() => document.removeEventListener("selectionchange", onSel));
  const onScroll = () => img && placeBar();
  window.addEventListener("resize", onScroll);
  cleanups.push(() => window.removeEventListener("resize", onScroll));

  // ---- checklist click, heading folding, Enter, shortcuts
  const foldableHeading = "h1[data-fk],h2[data-fk],h3[data-fk]";
  const onHeadingChevron = (e) => e.target.matches(foldableHeading) && e.offsetX < 16;
  const paragraphAt = (node) => {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const parent = el?.closest("div[data-fk],p[data-fk]");
    return paragraphs.has(parent) ? parent : null;
  };
  const onParagraphChevron = (e) => {
    if (!paragraphs.has(e.target)) return false;
    const left = parseFloat(getComputedStyle(e.target, "::before").left);
    return e.offsetX >= left && e.offsetX < left + 14;
  };
  ed.addEventListener("click", (e) => {
    const t = e.target;
    const link = t.closest?.("a[data-md]");
    if (link && journalSourceLink.test(link.getAttribute("href") || "")) {
      e.preventDefault();
      location.hash = link.getAttribute("href");
      return;
    }
    if (link && (e.ctrlKey || e.metaKey) && LINK_HREF.test(link.getAttribute("href") || "")) { // links are text: Ctrl+click opens
      e.preventDefault();
      window.open(link.href, "_blank", "noopener,noreferrer");
      return;
    }
    if (t.matches("li[data-m]") && e.offsetX >= -24 && e.offsetX < 0) {
      t.dataset.m = t.dataset.m === "x" ? " " : "x";
      schedule();
    } else if (e.detail <= 1 && t.matches("li[data-lk]") && e.offsetX >= -48 && e.offsetX < -24) {
      toggleLine(t);
    } else if (e.detail <= 1 && (onHeadingChevron(e) || onParagraphChevron(e))) {
      toggleFold(t);
    }
  });
  // An edit that reaches a folded line's hidden sub-lines is not applied: they are unfolded and the user selects again,
  // so hidden lines are never deleted or replaced unseen (same rule as the journal, V-016).
  const selectionRange = () => { const sel = getSelection(); return sel?.rangeCount && ed.contains(sel.anchorNode) ? sel.getRangeAt(0) : null; };
  function foldedOwners(range, paragraph = false) {
    const owners = new Set();
    if (!range) return owners;
    const hit = [...ed.querySelectorAll(".li-fold-c")].filter((l) => range.intersectsNode(l));
    for (const [child, parents] of hiddenParagraphs) {
      if (range.intersectsNode(child)) parents.forEach((parent) => owners.add(parent));
    }
    if (paragraph) { // A block insertion can split a folded parent even when replacing only its visible text.
      const node = range.startContainer;
      const parent = paragraphAt(node);
      if (parent?.dataset.fold === "1") owners.add(parent);
      const li = (node.nodeType === 1 ? node : node.parentElement)?.closest("li[data-lf='1']");
      if (li && ed.contains(li)) {
        const after = document.createRange();
        after.setStart(range.startContainer, range.startOffset);
        after.setEndAfter(li.lastChild);
        for (const l of li.querySelectorAll(":scope > .li-fold-c")) if (after.intersectsNode(l) && !hit.includes(l)) hit.push(l);
      }
    }
    hit.forEach((list) => owners.add(list.parentElement));
    return owners;
  }
  function revealFolded(owners) {
    if (!owners.size) return false;
    for (const node of owners) {
      if (node.matches("li")) toggleLine(node, false);
      else toggleFold(node, false);
    }
    toast("접힌 하위 줄이 있어 펼쳤어요. 다시 선택해 편집하세요.", { ms: 4500 });
    return true;
  }
  function guardFolded(e, range, paragraph = false) {
    const owners = foldedOwners(range, paragraph);
    if (!owners.size) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    return revealFolded(owners);
  }
  ed.addEventListener("beforeinput", (e) => {
    const t = e.inputType;
    if (e.target === ed && !composing && !e.isComposing && (t === "historyUndo" || t === "historyRedo") && restoreBullet(t === "historyUndo")) {
      e.preventDefault();
      return;
    }
    if (e.isComposing || t === "insertCompositionText" || !/^(delete|insertFromPaste|insertFromDrop|insertReplacementText|insertText|insertLineBreak|insertParagraph|insertFromYank)/.test(t)) return;
    const target = e.getTargetRanges?.()[0];
    let range = selectionRange();
    if (target) {
      range = document.createRange();
      range.setStart(target.startContainer, target.startOffset);
      range.setEnd(target.endContainer, target.endOffset);
    }
    if (isPhotoMove() && t === "deleteByDrag") {
      const source = photoDrag.image;
      const moved = range?.cloneContents();
      if (photoDrag.editor !== ed || !range?.intersectsNode(source) || moved.textContent
          || moved.querySelectorAll("img").length !== 1 || moved.querySelector("ul, ol, br")) {
        e.preventDefault();
        return;
      }
    }
    if (isPhotoMove() && t === "insertFromDrop" && photoDrag.image.isConnected) {
      e.preventDefault();
      return;
    }
    guardFolded(e, range, t === "insertParagraph" || t === "insertLineBreak");
  }, true);
  for (const type of ["paste", "cut"]) ed.addEventListener(type, (e) => { guardFolded(e, selectionRange()); }, true);
  // the second press of a double click on a line with sub-lines folds it; it must not also select the word (and open the format bar)
  ed.addEventListener("mousedown", (e) => {
    const line = e.detail >= 2 && e.target.closest?.("li");
    if (e.detail >= 2 && ((line && ed.contains(line) && line.dataset.lk) || paragraphAt(e.target))
        && !e.target.closest("a[data-md],[data-raw]")) e.preventDefault();
  });
  ed.addEventListener("dblclick", (e) => {
    const line = e.target.closest?.("li");
    if (line && ed.contains(line) && line.dataset.lk && !e.target.closest("a[data-md],[data-raw]")) { // a line with sub-lines: fold; others keep word selection
      e.preventDefault();
      toggleLine(line);
      return;
    }
    const block = paragraphAt(e.target) || e.target.closest(foldableHeading);
    if (block?.parentElement !== ed || e.target.closest("a[data-md],[data-raw]")
        || onHeadingChevron(e) || onParagraphChevron(e)) return;
    e.preventDefault();
    toggleFold(block);
  });
  let enterFromItem = null;
  ed.addEventListener("keydown", (e) => {
    enterFromItem = null;
    if (e.isComposing || e.keyCode === 229) return;
    if (!composing && (e.ctrlKey || e.metaKey) && !e.altKey && e.target === ed) {
      const key = e.key.toLowerCase();
      if ((key === "z" || key === "y") && restoreBullet(key === "z" && !e.shiftKey)) {
        e.preventDefault();
        return;
      }
    }
    const sourceHref = e.target.closest?.("a[data-md]")?.getAttribute("href") || "";
    if (e.key === "Enter" && journalSourceLink.test(sourceHref)) {
      e.preventDefault();
      location.hash = sourceHref;
      return;
    }
    if (e.key === "Escape" && !ib.hidden) { hideBar(true); return; }
    const stamp = cfg.dateTimeShortcuts && e.target === ed && !composing && dateTimeAction(e, editorKeys.on);
    if (stamp) {
      const selection = getSelection();
      if (!selection?.rangeCount || !ed.contains(selection.anchorNode) || !ed.contains(selection.focusNode)) return;
      const range = selection.getRangeAt(0);
      if ([...ed.querySelectorAll('[contenteditable="false"]')].some((block) => range.intersectsNode(block))) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        // Reset the native typing group while keeping the caret, selection direction and inline style.
        const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
        selection.removeAllRanges();
        selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
        if (run("insertText", dateTimeText(stamp)) && selection.isCollapsed && ed.contains(selection.anchorNode)) {
          // End the stamp's native typing group before the next ordinary character.
          const { anchorNode: endNode, anchorOffset: endOffset } = selection;
          selection.removeAllRanges();
          selection.collapse(endNode, endOffset);
        }
      }
      return;
    }
    // Ctrl+Alt+1 is already used for heading 1 in rich text. Alt+1 remains the fallback for Ctrl+1.
    const headingOne = (e.ctrlKey || e.metaKey) && e.altKey && (e.code === "Digit1" || e.key === "1");
    const action = headingOne ? null : keyAction(e, editorKeys.on);
    if (["indent", "outdent", "bullet", "cycle", "done", "star", "up", "down"].includes(action)) {
      e.preventDefault();
      lineAction(action);
      return;
    }
    if (action === "enter") enterFromItem = closest("li");
    if (action === "highlight") {
      e.preventDefault();
      fmt.toggleHighlight();
      schedule();
      fmt.sync();
      return;
    }
    fmt.handleKey(e);
  });
  ed.addEventListener("input", (e) => {
    if (e.inputType !== "historyUndo" && e.inputType !== "historyRedo") bulletRedo.length = 0;
    if (e.inputType === "insertParagraph" && enterFromItem) {
      const item = closest("li");
      if (item && item !== enterFromItem) delete item.dataset.m;
    }
    enterFromItem = null;
    schedule();
    cfg.onExcelChanged?.();
    applyFolds();
    checkHidden();
    if (img) placeBar();
  });
  if (cfg.autoLink) cleanups.push(bindAutoLink(ed));
  cleanups.push(bindArrows(ed)); // V-021: -> and <- become arrows
  ed.addEventListener("blur", save);
  const onHide = () => { save(); };
  window.addEventListener("pagehide", onHide);
  cleanups.push(() => window.removeEventListener("pagehide", onHide));
  ed.addEventListener("scroll", onScroll);

  root.append(bar, excelRibbonHost, ed);
  if (cfg.compact && !cfg.shared) root.append(status);
  cleanups.push(bindWikiEditor(ed, root));
  markEmpty();
  applyFolds();

  return {
    el: root,
    toolbar: bar,
    excelToolbar: excelRibbonHost,
    refreshExcelViews: noteTables.refreshViews,
    flush: save,
    getMd: () => htmlToMd(ed),
    // Replace the text from outside (another view saved). The caller decides when it is safe (not typing).
    setMd(md) {
      notePaste.invalidate();
      noteTables.clearHistory();
      bulletUndo.length = bulletRedo.length = 0;
      loadInto(ed, md || "", cfg.fileUrl, cfg.journalExcerpt);
      noteTables.refresh();
      last = htmlToMd(ed);
      hideBar(true);
      markEmpty();
      applyFolds();
      takeSnap();
      goodMd = last;
      setStatus("");
    },
    // Take the text another view saved, unless the user is typing here.
    syncFrom(md) {
      if (this.isBusy()) return;
      if ((md || "") !== htmlToMd(ed)) this.setMd(md);
    },
    // A shared note's document queue owns failures across columns and merges.
    isBusy: () => ed.contains(document.activeElement) || ib.contains(document.activeElement) || composing
      || timer !== null || pending > 0 || (!cfg.shared && saveFailed),
    contains: (n) => root.contains(n),
    focus: () => ed.focus(),
    destroy() {
      clearTimeout(timer);
      clearTimeout(goodTimer);
      clearTimeout(hideT);
      cleanups.forEach((f) => f());
    },
  };
}

// ---- note page (P3-02): the same editor bound to a page file --------------------------------------
export function renderNote(host, page) {
  const path = page.path;
  const taskId = page.meta?.task_id ?? null;
  const qs = encodeURIComponent(path);
  const fileUrl = (rel) => excerptFileUrl(rel)
    || `/api/pages/file?path=${qs}&name=${encodeURIComponent(rel.replace(/^files\//, ""))}`;
  const ctl = mountNoteColumns(mountEditor, {
    content: page.content || "",
    dateTimeShortcuts: true,
    paragraphFolds: true,
    autoLink: true,
    revision: page.content_revision,
    draftKey: `page:${path}`,
    tableViewKey: page.meta?.task_id != null && page.meta?.task_uid ? `issue:${page.meta.task_uid}`
      : page.meta?.page_uid ? `page:${page.meta.page_uid}` : `page-path:${path}`,
    loadLatest: async () => {
      const fresh = await api.page(path);
      return { content: fresh.content, revision: fresh.content_revision, layout: fresh.meta?.note_layout };
    },
    pagePath: path,
    layout: page.meta?.note_layout,
    saveLayout: (layout) => req("PUT", `/api/pages/layout?path=${qs}`, layout),
    fileUrl,
    journalExcerpt: Boolean(page.meta.journal_excerpt_id),
    // an issue page and the issue memo are one text: fold alike in both places
    foldScope: taskId != null ? `t:${taskId}` : `p:${path}`,
    upload: async (file, name) => (await req("POST", `/api/pages/files?path=${qs}&name=${encodeURIComponent(name)}`, file, true)).file,
    save: async (md, revision) => {
      const saved = await req("PUT", `/api/pages?path=${qs}`, { content: md, content_revision: revision });
      if (taskId != null) hub.emit({ kind: "task", id: taskId, from: "page" });
      if (saved.publish_queue_error) toast(saved.publish_queue_error, { error: true });
      return saved.content_revision;
    },
  });
  current = { path, flush: ctl.flush, isBusy: ctl.isBusy, getRevision: ctl.getRevision, destroy: ctl.destroy };
  host.replaceChildren(ctl.el);
  const attachments = mountPptPanel(path);
  if (ctl.toolsBody) {
    ctl.toolsBody.append(attachments);
    const meta = host.previousElementSibling;
    if (meta?.classList.contains('meta')) ctl.toolsBody.append(meta);
    const title = host.parentElement.querySelector(':scope > .page-title');
    if (title) { title.title = page.meta.title; title.tabIndex = 0; }
  } else host.before(attachments);
  if (taskId != null) { // the issue's detail panel may edit the same text
    hub.on(async (i) => {
      if (i.kind !== "task" || Number(i.id) !== Number(taskId) || i.from === "page" || ctl.isBusy()) return;
      try {
        const fresh = await api.page(path);
        ctl.syncFrom(fresh.content, fresh.content_revision, fresh.meta?.note_layout);
      } catch { /* page moved or gone: keep what is shown */ }
    });
  }
}
