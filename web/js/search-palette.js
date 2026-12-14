import { api } from "./api.js";
import { icon } from "./icons.js";
import { pageHash } from "./wikilinks.js";

const text = (tag, cls, value) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value) node.textContent = value;
  return node;
};
const key = value => value.trim().normalize("NFC").toLowerCase();

function journalHash(entry) {
  const params = new URLSearchParams({ day: entry.date });
  if (entry.page_uid) params.set("page_uid", entry.page_uid);
  else params.set("created", entry.created);
  return `${pageHash(entry.path)}?${params}`;
}

// A journal save can repaint a line while the search field has focus.
function selectionPoint(editor, node, offset) {
  let line, column;
  if (editor.matches(".le-view")) {
    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const body = element.closest(".le-text");
    if (body) {
      line = body.closest(".le-line").dataset.idx;
      const prefix = document.createRange();
      prefix.selectNodeContents(body);
      prefix.setEnd(node, offset);
      column = prefix.toString().length;
    }
  }
  return () => {
    if (editor.contains(node)) {
      const limit = node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length;
      return [node, Math.min(limit, offset)];
    }
    if (line === undefined) return null;
    const body = editor.querySelector(`.le-line[data-idx="${line}"] .le-text`);
    if (!body) return null;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let remaining = column;
    for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
      if (remaining <= leaf.length) return [leaf, remaining];
      remaining -= leaf.length;
    }
    return [body, body.childNodes.length];
  };
}

export function mountSearchPalette({ commands, openIssue, openJournal, openBeside, captureOpener }) {
  const trigger = document.getElementById("search-trigger");
  const modal = text("dialog", "search-palette");
  modal.id = "search-palette";
  modal.setAttribute("aria-label", "검색");
  trigger.setAttribute("aria-controls", modal.id);
  const field = text("div", "search-field");
  const input = text("input");
  input.type = "search";
  input.maxLength = 250;
  input.autocomplete = "off";
  input.placeholder = "페이지 · 할일 · 이슈 · 일지 · 첨부 · 명령 검색";
  input.setAttribute("aria-label", input.placeholder);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "search-results");
  const close = text("button", "search-close");
  close.type = "button";
  close.setAttribute("aria-label", "검색 닫기");
  close.append(text("kbd", "", "Esc"));
  field.append(icon("search"), input, close);
  const status = text("p", "search-status");
  status.setAttribute("role", "status");
  const list = text("div", "search-results");
  list.id = "search-results";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "검색 결과");
  const actions = text("div", "search-actions");
  actions.hidden = true;
  const beside = text("button", "btn sm", "옆에 열기");
  beside.type = "button";
  beside.append(text("kbd", "", "Shift+Enter"));
  actions.append(beside);
  modal.append(field, status, list, actions);
  document.body.append(modal);

  let rows = [], flat = [], selected = 0, timer, generation = 0, previousFocus, handoffFocus;

  function select(index, scroll = false) {
    selected = index;
    actions.hidden = !flat[index]?.besidePage;
    rows.forEach((button, i) => button.setAttribute("aria-selected", String(i === index)));
    const row = rows[index];
    if (row) {
      input.setAttribute("aria-activedescendant", row.id);
      if (scroll) row.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  }

  function run(index, beside = false) {
    const result = flat[index];
    if (!result || beside && !result.besidePage) return;
    modal.close();
    if (beside) openBeside(result.besidePage, handoffFocus?.target ?? previousFocus);
    else result.run(handoffFocus);
  }
  beside.addEventListener("click", () => run(selected, true));

  function render(groups, message = "") {
    flat = [];
    rows = [];
    list.replaceChildren();
    for (const [label, items] of groups) {
      if (!items.length) continue;
      const group = text("div", "search-group");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", label);
      const heading = text("div", "search-group-label", label);
      heading.setAttribute("aria-hidden", "true");
      group.append(heading);
      for (const item of items) {
        const i = flat.push(item) - 1;
        const row = text("button", "search-result");
        row.type = "button";
        row.id = "search-result-" + i;
        row.tabIndex = -1;
        row.setAttribute("role", "option");
        const main = text("span", "search-result-main");
        main.append(text("b", "", item.title));
        if (item.snippet) main.append(text("small", "", item.snippet));
        if (item.kind) {
          const badge = text("span", "search-kind");
          badge.dataset.kind = item.kind;
          badge.append(icon(item.kind), item.kindLabel);
          row.append(badge);
        }
        row.append(main, text("small", "search-detail", item.detail));
        row.addEventListener("pointermove", () => { if (selected !== i) select(i); });
        row.addEventListener("click", () => run(i));
        rows.push(row);
        group.append(row);
      }
      list.append(group);
    }
    list.scrollTop = 0;
    status.textContent = message || (flat.length ? "" : "검색 결과가 없어요.");
    select(0);
  }

  function update() {
    clearTimeout(timer);
    const stamp = ++generation;
    const query = key(input.value);
    const cmds = commands.filter(command => key(command.title + " " + command.detail).includes(query));
    const commandGroup = ["명령", cmds];
    if (!query) return render([commandGroup]);
    render([commandGroup], "검색 중…");
    timer = setTimeout(async () => {
      try {
        const { pages, tasks, journal = [], attachments = [] } = await api.search(query, {
          include_journal: true, include_attachments: true, include_page_identity: Boolean(openBeside),
          include_task_identity: true,
        });
        if (generation !== stamp || !modal.open) return;
        render([
          ["일지", journal.map(entry => ({
            title: entry.date, snippet: entry.snippet, detail: "월간 일지", run: () => openJournal(journalHash(entry)),
          }))],
          ["페이지", pages.map(page => {
            const taskPage = page.task_id != null;
            return {
              ...page, detail: page.path, kind: taskPage ? "todo" : "doc",
              kindLabel: taskPage ? "할일 페이지" : "페이지",
              besidePage: openBeside && page.type === "note" && (page.page_uid || page.created) ? page : null,
              run: () => { location.hash = pageHash(page.path); },
            };
          })],
          ["할일 · 이슈", tasks.map(task => ({
            ...task, kind: "lv-issue", kindLabel: "이슈 상세", detail: "#" + task.id, run: () => openIssue(task.id),
          }))],
          ["첨부", attachments.map(entry => ({
            title: entry.name, detail: entry.path,
            snippet: entry.status === "missing" ? "저장본 없음" : entry.status === "linked" ? "등록된 링크" : "",
            run: () => { location.hash = pageHash(entry.path); },
          }))],
          commandGroup,
        ]);
      } catch {
        if (generation === stamp && modal.open) render([commandGroup], "검색 결과를 불러오지 못했어요.");
      }
    }, 140);
  }

  let restoreSelection;
  function open(fromEditor = false) {
    const activeDialog = document.activeElement?.closest("dialog[open]");
    if (document.querySelector("dialog[open]") && !(fromEditor && activeDialog?.matches(".le-sheet"))) return false;
    previousFocus = document.activeElement;
    handoffFocus = captureOpener?.(previousFocus);
    const range = handoffFocus?.range;
    restoreSelection = null;
    if (range) {
      const anchor = selectionPoint(previousFocus, range[0], range[1]);
      const focus = selectionPoint(previousFocus, range[2], range[3]);
      restoreSelection = () => {
        const a = anchor(), b = focus();
        if (a && b) getSelection().setBaseAndExtent(...a, ...b);
      };
    }
    modal.showModal();
    input.value = "";
    update();
    input.focus();
    return true;
  }

  trigger.addEventListener("click", () => open());
  function dismiss() {
    modal.close();
    if (document.activeElement === previousFocus) restoreSelection?.();
  }
  modal.addEventListener("cancel", event => { event.preventDefault(); dismiss(); });
  close.addEventListener("click", dismiss);
  modal.addEventListener("click", event => { if (event.target === modal) dismiss(); });
  modal.addEventListener("close", () => {
    clearTimeout(timer);
    generation++;
    // Native dialog restores focus. This also covers a shell re-render that retained the opener.
    if (document.activeElement === document.body && previousFocus?.isConnected) previousFocus.focus();
  });
  input.addEventListener("input", event => { if (!event.isComposing) update(); });
  input.addEventListener("compositionend", update);
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229 || !rows.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      select(Math.max(0, Math.min(rows.length - 1, selected + (event.key === "ArrowDown" ? 1 : -1))), true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(selected, event.shiftKey);
    }
  });
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    const typing = target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || "");
    const command = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
      && event.key.toLowerCase() === "k";
    const slash = !typing && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === "/";
    const editorSlash = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
      && event.key === "/" && target.isContentEditable && !!target.closest(".note-editor,.le-view");
    if ((command || slash || editorSlash) && open(editorSlash)) event.preventDefault();
  });
}
