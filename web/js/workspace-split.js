import { api } from "./api.js";
import { documentScrollKey, trackDocumentScroll } from "./document-scroll.js";
import { excerptFileUrl } from "./journal-excerpt-links.js";
import { mdToHtml } from "./mdconv.js";
import { sameSource } from "./page-references.js";
import { toast } from "./toast.js";
import { el, errorState, svg } from "./ui.js";
import { pageHash } from "./wikilinks.js";

const KEY = "mi.workspaceSplit";
const LIMIT = 8;

function isCurrentNote(tab, noteAt) {
  const note = noteAt(tab.path);
  return note && sameSource(tab, note);
}

function savedTabs(noteAt) {
  try {
    const state = JSON.parse(localStorage.getItem(KEY));
    const tabs = [];
    const seen = new Set();
    for (const tab of Array.isArray(state?.tabs) ? state.tabs.slice(0, LIMIT) : []) {
      if (typeof tab?.path !== "string" || typeof tab.title !== "string" || seen.has(tab.path)
          || !(typeof tab.page_uid === "string" && tab.page_uid || typeof tab.created === "string" && tab.created)
          || !isCurrentNote(tab, noteAt)) continue;
      const { path, title, page_uid, created } = tab;
      seen.add(path);
      tabs.push({ path, title, page_uid, created });
    }
    return { tabs, active: tabs.some(tab => tab.path === state.active) ? state.active : tabs[0]?.path };
  } catch {
    return { tabs: [], active: undefined };
  }
}

export function mountWorkspaceSplit(host, searchTrigger) {
  const aside = el("aside", "workspace-split");
  aside.setAttribute("aria-label", "옆 문서");
  aside.hidden = true;
  const header = el("div", "workspace-split-header");
  const tabsBar = el("div", "workspace-split-tabs");
  tabsBar.setAttribute("role", "tablist");
  tabsBar.setAttribute("aria-label", "옆 문서 탭");
  const close = el("button", "ib workspace-tab-close");
  close.type = "button";
  close.title = "활성 탭 닫기 (Delete)";
  close.setAttribute("aria-label", "활성 탭 닫기");
  close.append(svg("x", "i s"));
  const body = el("div", "workspace-split-body");
  body.id = "workspace-split-document";
  body.setAttribute("role", "tabpanel");
  body.tabIndex = 0;
  header.append(tabsBar, close);
  aside.append(header, body);
  host.append(aside);

  let tabs = [], active, viewRequest = 0, openRequest = 0, opener, documentScroll;

  function persist() {
    try {
      if (tabs.length) localStorage.setItem(KEY, JSON.stringify({ tabs, active }));
      else localStorage.removeItem(KEY);
    } catch { /* This window still keeps the open tabs. */ }
  }

  function closeActive(focus) {
    const index = tabs.findIndex(tab => tab.path === active);
    if (index < 0) return;
    tabs.splice(index, 1);
    active = (tabs[index] ?? tabs.at(-1))?.path;
    show(focus);
  }

  function tabKey(event, index) {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Delete") {
      event.preventDefault();
      if (!event.repeat) closeActive(true);
      return;
    }
    const next = {
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (typeof next !== "number") return;
    event.preventDefault();
    active = tabs[next].path;
    show(true);
  }

  function paintTabs() {
    tabsBar.replaceChildren(...tabs.map((tab, index) => {
      const button = el("button", "workspace-split-tab", tab.title);
      const selected = tab.path === active;
      button.type = "button";
      button.id = `workspace-split-tab-${index}`;
      button.title = tab.path;
      button.tabIndex = selected ? 0 : -1;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", body.id);
      button.setAttribute("aria-selected", String(selected));
      button.addEventListener("click", () => {
        active = tab.path;
        show(true);
      });
      button.addEventListener("keydown", event => tabKey(event, index));
      return button;
    }));
    return tabsBar.querySelector('[aria-selected="true"]');
  }

  async function show(focus = false, loaded) {
    const stamp = ++viewRequest;
    documentScroll?.stop();
    documentScroll = null;
    const tab = tabs.find(entry => entry.path === active);
    host.classList.toggle("has-workspace-split", Boolean(tab));
    aside.hidden = !tab;
    persist();
    const selected = paintTabs();
    if (!tab) {
      body.replaceChildren();
      if (focus) (opener?.isConnected && opener.getClientRects().length ? opener : searchTrigger).focus();
      return;
    }
    body.setAttribute("aria-labelledby", selected.id);
    if (focus) {
      selected.focus({ preventScroll: true });
      selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const loading = el("p", "workspace-split-status", "문서를 불러오는 중…");
    loading.setAttribute("role", "status");
    body.replaceChildren(loading);
    body.scrollTop = 0;
    try {
      const page = loaded ?? await api.page(tab.path);
      if (stamp !== viewRequest) return;
      if (page.meta?.type !== "note" || !sameSource(tab, page.meta)) {
        throw Object.assign(new Error("원래 문서가 이동했거나 바뀌었어요."), { status: 404 });
      }
      selected.textContent = page.meta.title;
      const actions = el("div", "workspace-document-heading");
      const openHere = el("a", "btn sm", "본 화면에서 열기");
      openHere.href = pageHash(page.path);
      actions.append(el("span", "workspace-split-status", "읽기 전용"), openHere);
      const article = el("article", "workspace-document");
      if (page.content?.trim()) {
        article.innerHTML = mdToHtml(page.content, rel => excerptFileUrl(rel)
          || `/api/pages/file?path=${encodeURIComponent(page.path)}&name=${encodeURIComponent(rel.slice(6))}`);
        for (const link of article.querySelectorAll('a[href]:not([href^="#"])')) {
          link.target = "_blank";
          link.rel = "noopener noreferrer";
        }
      } else {
        article.append(el("p", "workspace-split-status", "본문이 비어 있어요."));
      }
      body.replaceChildren(actions, article);
      documentScroll = trackDocumentScroll(body, documentScrollKey("split", tab));
    } catch (error) {
      if (stamp !== viewRequest) return;
      if (error.status === 404) {
        const restoreFocus = aside.contains(document.activeElement);
        closeActive(restoreFocus);
        toast("문서를 찾을 수 없어 옆 문서 탭을 닫았어요.", { error: true });
      } else {
        body.replaceChildren(errorState(error.message, () => show(true)));
      }
    }
  }

  close.addEventListener("click", () => closeActive(true));

  return {
    restore(noteAt) {
      ({ tabs, active } = savedTabs(noteAt));
      show();
    },
    prune(noteAt) {
      const kept = tabs.filter(tab => isCurrentNote(tab, noteAt));
      if (kept.length === tabs.length) return;
      tabs = kept;
      if (!tabs.some(tab => tab.path === active)) active = tabs[0]?.path;
      show(aside.contains(document.activeElement));
    },
    async open(result, focusTarget) {
      const stamp = ++openRequest;
      const view = viewRequest;
      try {
        const page = await api.page(result.path);
        if (stamp !== openRequest || view !== viewRequest) return;
        if (page.meta?.type !== "note" || !sameSource(result, page.meta)) {
          throw new Error("검색한 노트가 이동했거나 바뀌었어요. 다시 검색해 주세요.");
        }
        const { title, page_uid, created } = page.meta;
        const entry = { path: page.path, title, page_uid, created };
        const index = tabs.findIndex(tab => tab.path === entry.path);
        if (index >= 0) tabs[index] = entry;
        else if (tabs.length < LIMIT) tabs.push(entry);
        else throw new Error("옆 문서 탭을 하나 닫은 다음 새 노트를 열어 주세요.");
        if (!aside.contains(focusTarget ?? null)) opener = focusTarget;
        active = entry.path;
        show(true, page);
      } catch (error) {
        if (stamp === openRequest && view === viewRequest) {
          toast(`노트를 옆에 열지 못했어요 · ${error.message}`, { error: true });
        }
      }
    },
  };
}
