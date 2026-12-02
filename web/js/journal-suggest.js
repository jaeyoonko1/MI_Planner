// `[[` suggestions for the journal line editor (V-023). Pages and issues in one list; the page catalog and the
// [[title]] / [[folder/page]] reference rule are the note editor's (wikilinks.js). An issue is linked with the
// existing " → 할일 #id" line tail, never with new syntax; the saved text stays plain Markdown.
import { api } from "./api.js";
import { parseLine } from "./lineeditor-core.js";
import { escapePlain, replaceRendered } from "./lineeditor-format.js";
import { wikiKey, wikiPages, wikiReference } from "./wikilinks.js";

const INCOMPLETE = /(^|[^\\\[])\[\[([^\[\]\r\n]*)$/;
const TAIL = /→ 할일 #(\d+)\s*$/;
const RECENT_DAYS = 14;
const FRESH_MS = 30000;
const PER_KIND = 6;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

let counter = 0;
const cache = { pagesAt: 0, tasksAt: 0, recent: {}, tasks: [] };

function ensureData(onData) {
  const now = Date.now();
  if (now - cache.pagesAt > FRESH_MS) {
    cache.pagesAt = now;
    api.recentLinkPages().then((map) => { cache.recent = map || {}; onData(); }).catch(() => { cache.pagesAt = 0; });
  }
  if (now - cache.tasksAt > FRESH_MS) {
    cache.tasksAt = now;
    api.todos({}).then((res) => { cache.tasks = res.items || []; onData(); }).catch(() => { cache.tasksAt = 0; });
  }
}

/** The open `[[query` before the caret of a collapsed selection in the stored text, or null. */
export function openTrigger(value, caret) {
  const lineStart = caret === 0 ? 0 : value.lastIndexOf("\n", caret - 1) + 1;
  const match = INCOMPLETE.exec(value.slice(lineStart, caret));
  if (!match) return null;
  const at = value.indexOf("\n", caret);
  const lineEnd = at < 0 ? value.length : at;
  const closing = /^[^\[\]\r\n]*\]\]/.exec(value.slice(caret, lineEnd))?.[0].length || 0;
  return { query: match[2], start: caret - match[2].length - 2, end: caret + closing, lineStart, lineEnd };
}

/** Pages and issues for a query, recently linked or changed ones first (V-023). */
export function candidates(query, { pages = wikiPages(), tasks = cache.tasks, recent = cache.recent, now = Date.now() } = {}) {
  const q = wikiKey(query).replace(/^#/, "");
  const cutoff = day(now - RECENT_DAYS * 864e5), today = day(now);
  const rank = (a, b) => (b.recent || "").localeCompare(a.recent || "")
    || Number(b.starts) - Number(a.starts) || a.title.localeCompare(b.title, "ko") || a.detail.localeCompare(b.detail, "ko");
  const pageItems = pages
    .filter((p) => wikiKey(p.title).includes(q) || wikiKey(p.path).includes(q))
    .map((p) => ({ kind: "page", page: p, title: p.title, detail: `페이지 · ${p.path}`,
      recent: recent[p.path] || "", starts: wikiKey(p.title).startsWith(q) }));
  const taskItems = tasks
    .filter((t) => wikiKey(t.title).includes(q) || String(t.id) === q)
    .map((t) => {
      const planned = t.planned_date && t.planned_date >= cutoff && t.planned_date <= today ? t.planned_date : "";
      const edited = t.updated_at && t.updated_at.slice(0, 10) >= cutoff ? t.updated_at.slice(0, 10) : "";
      return { kind: "task", task: t, title: t.title, detail: `이슈 #${t.id}${t.status === "done" ? " · 완료" : ""}`,
        recent: [planned, edited].sort().at(-1) || "", starts: wikiKey(t.title).startsWith(q) || String(t.id) === q };
    })
    .filter((item) => item.task.status !== "done" || item.recent);
  return [...pageItems.sort(rank).slice(0, PER_KIND), ...taskItems.sort(rank).slice(0, PER_KIND)].sort(rank);
}

/** The line a picked issue becomes: `<indent>- [<mark>] <title> → 할일 #<id>` (the server keeps the issue's own title). */
export function linkedLine(indent, task) {
  const sym = task.status === "done" ? "x" : task.mark === "star" ? "*" : task.mark === "urgent" ? "!" : " ";
  const head = `${indent}- [${sym}] `;
  const body = escapePlain(task.title);
  return { text: `${head}${body} → 할일 #${task.id}`, caret: head.length + body.length };
}

/**
 * `trigger` (made for `then`) as it sits in `now`. Lines are told apart by their text: when the line is not there exactly once any
 * more (typed on, deleted, merged), null comes back and the caller writes nothing.
 */
export function relocateTrigger(now, then, trigger) {
  if (now === then) return trigger;
  const line = then.slice(trigger.lineStart, trigger.lineEnd);
  const lines = now.split("\n");
  const hits = lines.flatMap((l, i) => (l === line ? [i] : []));
  if (hits.length !== 1) return null;
  const lineStart = lines.slice(0, hits[0]).reduce((n, l) => n + l.length + 1, 0);
  const delta = lineStart - trigger.lineStart;
  return { ...trigger, start: trigger.start + delta, end: trigger.end + delta, lineStart, lineEnd: lineStart + line.length };
}

/** The state without the half-typed `[[...` (a refused or cancelled pick leaves the line as it was before it was typed). */
export function withoutFragment(value, trigger) {
  if (value.slice(trigger.start, trigger.end).endsWith("]]")) return null;
  return replaceRendered({ v: value, s: trigger.start, e: trigger.end }, "");
}

/** Why an issue cannot be linked on this line, or "" when it can. Nothing is overwritten in either case. */
export function issueLinkRefusal(value, trigger, id) {
  if (TAIL.test(value.slice(trigger.lineStart, trigger.lineEnd))) {
    return "이미 이슈에 연결된 줄이에요. 연결을 바꾸려면 줄 끝의 → 할일 부분을 먼저 지워 주세요.";
  }
  if (value.split("\n").some((line) => Number(TAIL.exec(line)?.[1]) === id)) return `이슈 #${id}는 이 일지에 이미 연결돼 있어요.`;
  return "";
}

/** The new state for picking `task` (its current server data) at `trigger`. */
export function issueLinkEdit(value, trigger, task) {
  const line = value.slice(trigger.lineStart, trigger.lineEnd);
  const rest = line.slice(0, trigger.start - trigger.lineStart) + line.slice(trigger.end - trigger.lineStart);
  const p = parseLine(rest);
  const made = linkedLine(" ".repeat(p.ind), task);
  if (!p.text.trim()) { // an empty line becomes the issue line; its sub-lines stay under it
    const caret = trigger.lineStart + made.caret;
    return { v: value.slice(0, trigger.lineStart) + made.text + value.slice(trigger.lineEnd), s: caret, e: caret };
  }
  // A line with other text keeps it. The issue goes in as a sibling after that line's sub-lines, so no sub-line changes parent.
  const lines = value.split("\n");
  const at = value.slice(0, trigger.lineStart).split("\n").length - 1;
  let end = at + 1;
  while (end < lines.length && lines[end].trim() && /^ */.exec(lines[end])[0].length > p.ind) end++;
  const head = [...lines.slice(0, at), rest.replace(/\s+$/, ""), ...lines.slice(at + 1, end)].join("\n") + "\n";
  const caret = head.length + made.caret;
  return { v: [head + made.text, ...lines.slice(end)].join("\n"), s: caret, e: caret };
}

/**
 * host: element the popup lives in. io: { value(), state(), composing(), commit(next, before), notify(message) }.
 * state() is the stored-text selection ({v, s, e}) or null; commit applies a new state through the editor's own history.
 */
export function bindJournalSuggest(view, host, io) {
  const popup = document.createElement("div");
  popup.className = "wiki-suggest";
  popup.id = "journal-suggest-" + (++counter);
  popup.setAttribute("role", "listbox");
  popup.setAttribute("aria-label", "페이지·이슈 링크 제안");
  popup.hidden = true;
  host.append(popup);
  let items = [], active = 0, signature = "", live = null;

  function hide() {
    popup.hidden = true;
    signature = "";
    view.removeAttribute("aria-activedescendant");
    view.removeAttribute("aria-controls");
  }

  function markActive(scroll = false) {
    [...popup.children].forEach((row, i) => row.setAttribute("aria-selected", String(i === active)));
    const row = popup.children[active];
    if (!row) return;
    view.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  }

  function place() {
    const selection = getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    let r = range?.getBoundingClientRect();
    if (!r || (!r.width && !r.height)) {
      const node = selection?.anchorNode;
      r = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest(".le-line")?.getBoundingClientRect() ?? r;
    }
    if (!r) return;
    popup.style.left = Math.max(12, Math.min(r.left, innerWidth - popup.offsetWidth - 12)) + "px";
    popup.style.top = (r.bottom + popup.offsetHeight + 16 > innerHeight
      ? Math.max(10, r.top - popup.offsetHeight - 6) : r.bottom + 4) + "px";
  }

  function render() {
    popup.replaceChildren(...items.map((item, i) => {
      const row = document.createElement("button");
      row.type = "button";
      row.tabIndex = -1;
      row.id = popup.id + "-" + i;
      row.setAttribute("role", "option");
      const title = document.createElement("span");
      title.textContent = item.title;
      const detail = document.createElement("small");
      detail.textContent = item.detail;
      row.append(title, detail);
      row.addEventListener("mousedown", (event) => event.preventDefault());
      row.addEventListener("click", () => choose(i));
      return row;
    }));
    popup.hidden = false;
    view.setAttribute("aria-controls", popup.id);
    place();
    markActive();
  }

  // The query while an IME composes comes from the rendered text (the stored text is updated when the composition ends).
  function composingQuery() {
    const selection = getSelection();
    const node = selection?.anchorNode;
    const text = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest(".le-text");
    if (!selection?.isCollapsed || !text || !view.contains(text)) return null;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    const match = INCOMPLETE.exec(range.toString());
    return match ? { query: match[2], key: range.toString() } : null;
  }

  function update() {
    if (document.activeElement !== view) return hide();
    const composing = io.composing();
    let query, key;
    if (composing) {
      const found = composingQuery();
      if (!found) return hide();
      query = found.query;
      key = "ime|" + found.key;
    } else {
      const st = io.state();
      const trigger = st && st.s === st.e ? openTrigger(io.value(), st.s) : null;
      if (!trigger) return hide();
      query = trigger.query;
      key = `${trigger.start}|${io.value().slice(trigger.lineStart, st.s)}`;
    }
    live = { composing };
    const next = `${composing}|${key}`;
    if (next === signature && !popup.hidden) return place();
    signature = next;
    ensureData(() => { if (!popup.hidden || signature) { signature = ""; update(); } });
    items = candidates(query);
    active = 0;
    if (!items.length) { popup.hidden = true; view.removeAttribute("aria-activedescendant"); return; }
    render();
  }

  function dropFragment(trigger, then) {
    const at = relocateTrigger(io.value(), then, trigger);
    const st = io.state();
    const next = at && st && withoutFragment(io.value(), at);
    if (next) io.commit(next, st);
  }

  async function linkIssue(task, trigger) {
    const value = io.value();
    const refusal = issueLinkRefusal(value, trigger, task.id);
    if (refusal) {
      dropFragment(trigger, value);
      io.notify(refusal);
      return;
    }
    // The list may be older than the issue: its title comes from the server again right before it is written down.
    let current;
    try {
      current = await api.getTodo(task.id);
    } catch {
      if (document.activeElement !== view || io.composing()) return;
      dropFragment(trigger, value); // only the typed piece, and only if its line is still exactly as it was
      io.notify("이슈를 불러오지 못해 연결하지 않았어요.");
      return;
    }
    // The editor went on while waiting: write only where the line can be found again, never at the old offsets.
    if (document.activeElement !== view || io.composing()) return;
    const now = io.value();
    const at = relocateTrigger(now, value, trigger);
    const st = io.state();
    if (!at || !st || (now !== value && st.s !== st.e)) return;
    if (now !== value && issueLinkRefusal(now, at, task.id)) return dropFragment(at, now);
    io.commit(issueLinkEdit(now, at, current), st);
  }

  function choose(index) {
    const item = items[index];
    const st = io.state();
    if (!item || !st || st.s !== st.e || io.composing()) return hide();
    const trigger = openTrigger(io.value(), st.s);
    if (!trigger) return hide();
    hide();
    if (item.kind === "task") return linkIssue(item.task, trigger);
    const next = replaceRendered({ v: io.value(), s: trigger.start, e: trigger.end }, `[[${wikiReference(item.page)}]]`);
    if (next) io.commit(next, st);
  }

  view.addEventListener("keydown", (event) => {
    if (popup.hidden || live?.composing || event.isComposing || event.keyCode === 229) return;
    if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Escape") {
      const st = io.state();
      const trigger = st && st.s === st.e && openTrigger(io.value(), st.s);
      hide();
      if (trigger) dropFragment(trigger, io.value());
    } else if (event.key === "Enter" || event.key === "Tab") choose(active);
    else {
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      markActive(true);
    }
  }, true);
  const onSelection = () => { if (document.activeElement === view) update(); };
  const onScroll = (event) => { if (event.target !== popup) hide(); };
  view.addEventListener("compositionupdate", update);
  view.addEventListener("blur", hide);
  document.addEventListener("selectionchange", onSelection);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", hide);
  return {
    update,
    hide,
    destroy() {
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      popup.remove();
    },
  };
}
