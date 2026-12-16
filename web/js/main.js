import { api } from "./api.js";
import { mountConfluenceImport } from "./confluence-import.js";
import { mountPublishDefaults, mountPublishPolicy } from "./confluence-publish.js";
import { chipGroup } from "./chips.js";
import { renderTree, SYSTEM_ROOTS } from "./tree.js";
import { loadJournal, renderJournal } from "./journal.js";
import { renderExcerptSource } from "./journal-excerpts.js";
import { journalSourceLink } from "./journal-excerpt-links.js";
import { renderHtmlPage } from "./htmlpage.js";
import { closeNote, flushNote, noteIsBusy, renderNote } from "./note.js";
import { mountReviewFollowups } from "./review-followups.js";
import { renderTodos } from "./todos.js";
import { renderToday } from "./today.js";
import { renderWeek } from "./week.js";
import { openEvaluationWizard, renderEvaluationPage, renderEvaluations } from "./evaluations.js";
import { renderDoi } from "./doi.js";
import { renderPlans } from "./plans.js";
import { renderRcp } from "./rcp.js";
import { renderStructure } from "./structure.js";
import { hub } from "./hub.js";
import { hasUnsaved, setLeaveGuard } from "./leaveguard.js";
import { confirmSheet } from "./sheet.js";
import { newTaskPage } from "./pagedialog.js";
import { closeInspector, flushInspectorMemo, inspectorMemoIsBusy, openInspector } from "./inspector.js";
import { errorState, todayISO } from "./ui.js";
import { flash, initShell, setCrumb } from "./shell.js";
import { mountSearchPalette } from "./search-palette.js";
import { mountWorkspaceSplit } from "./workspace-split.js";
import { documentScrollKey, trackDocumentScroll } from "./document-scroll.js";
import { captureLauncherFocus, mountLauncher } from "./launcher.js";
import { allowHoverUntilEditing } from "./launcher-hover.js";
import { mayTakeFocus, saveLastView, startTarget, treeHas } from "./last-view.js";
import { createRecentViews } from "./launcher-recent.js";
import { createPulseBridge, pulseDestination, pulseTicket } from "./pulse-bridge.js";
import { mountAiRequest } from "./ai-request.js";
import { mountConnectorHub } from "./connector-hub.js";
import { installContextMenu } from "./contextmenu.js";
import { floatingItem } from "./floating.js";
import { toast } from "./toast.js";
import { pageHash as toHash, setWikiPages } from "./wikilinks.js";
import { mountReferences, revealPageQuote, sameSource, verifyReference } from "./page-references.js";

const treeEl = document.getElementById("tree");
mountConfluenceImport(document.getElementById("btn-confluence-import"), {
  beforeSave: flushNote,
  openPage: (path) => {
    document.dispatchEvent(new Event("tree-reload"));
    const hash = toHash(path);
    if (hash === location.hash) return route();
    location.hash = hash;
  },
});

// Build identifier (V-034): server reads git once at start; failure keeps the static label.
fetch("/api/health").then((r) => r.json()).then((h) => {
  const el = document.getElementById("build-id");
  if (el && h.build) el.textContent = h.build;
}).catch(() => {});
let viewEl = document.getElementById("view");
const TYPES = [
  { value: "note", label: "노트" },
  { value: "html", label: "HTML" },
  { value: "journal", label: "일지" },
  { value: "board", label: "현황판" },
  { value: "table", label: "표" },
];

// ---- routing: #/ (home) or #/page/<encoded path> ---------------------------
function currentPath(hash = location.hash) {
  const m = hash.match(/^#\/page\/([^?]+)(?:\?.*)?$/); // "?cell=ID" selects a board cell (P4-08)
  return m ? m[1].split("/").map(decodeURIComponent).join("/") : null;
}

const recentViews = createRecentViews();
const pulse = createPulseBridge();
let treeData = [];
let blocked = {}; // top-level trees that hold issue / evaluation pages: they cannot be deleted
let rootTitles = {}; // display names of the system trees (settings.root_titles); folders keep their real names
let quickInput = null;

const HIDE_SYSTEM_KEY = "mi.tree.hideSystem";
let hideSystem = false;
try { hideSystem = localStorage.getItem(HIDE_SYSTEM_KEY) === "1"; } catch { /* storage unavailable: show everything */ }

function paintTree({ revealActive = false } = {}) {
  const shown = treeData;
  renderTree(treeEl, shown, { hideSystem, activePath: currentPath(settledHash), revealActive, rootTitles, blocked, pagePreview, onAdd: showAddForm, onCreateRoot: createRoot, onMove: movePage, onRename: (path, title) => renamePage(path, title, findNode(shown, path)), onRenameDisplay: renameDisplay, onTrash: trashPage });
}

function pagePreview(node, title) {
  const read = async () => {
    const page = await api.page(node.path);
    if (!sameSource(node, page.meta)) throw new Error("페이지가 바뀌었어요. 트리에서 다시 선택하세요.");
    return page;
  };
  return floatingItem(title, async () => (await read()).content, async active => {
    let page;
    await transition(toHash(node.path), () => renderRoute(undefined, page), async current => {
      if (!await flushInspectorMemo()) throw new Error("이슈 메모를 저장하지 못했어요.");
      page = await read();
      if (noteIsBusy() || hub.hasBusyDays() || inspectorMemoIsBusy()) throw new Error("편집을 마친 뒤 다시 열어 주세요.");
      return active() && current();
    });
  });
}

async function createRoot(title) {
  try {
    const page = await api.create("", title, "note");
    await refreshTree();
    location.hash = toHash(page.path);
  } catch (e) {
    flash(false, e.message);
  }
}

const findNode = (nodes, path) => {
  for (const n of nodes) {
    if (n.path === path) return n;
    const hit = findNode(n.children, path);
    if (hit) return hit;
  }
  return null;
};

// Move `from` under `parent` at a position: Infinity = last, {before, target} = next to a sibling.
async function movePage(from, parent, where) {
  try {
    const siblings = (parent ? findNode(treeData, parent)?.children : treeData) ?? [];
    const rest = siblings.filter((n) => n.path !== from);
    let at = rest.length;
    if (where !== Infinity) {
      const i = rest.findIndex((n) => n.path === where.target);
      at = i < 0 ? rest.length : where.before ? i : i + 1;
    }
    const moved = await api.movePage(from, { parent, order: at });
    recentViews.move(from, moved.path);
    pulse.move(from, moved.path);
    await Promise.all(rest.map((n, i) => {
      const pos = i < at ? i : i + 1;
      return n.order === pos ? null : api.movePage(n.path, { order: pos });
    }));
    const active = currentPath();
    await refreshTree();
    if (active && (active === from || active.startsWith(from + "/"))) location.hash = toHash(moved.path + active.slice(from.length));
    flash(true, "옮겼어요");
  } catch (e) {
    flash(false, e.message);
    await refreshTree();
  }
}

// Sidebar context menu (V-010): rename keeps the page's place; trash moves the folder to vault/.trash and offers undo.
let renamePending = false;
let movingPage = false;

async function renamePage(path, title, expected) {
  if (renamePending || !expected) return;
  renamePending = true;
  let attempt = transitionAttempt;
  const view = viewEl;
  let locked = false;
  const hash = location.hash;
  const active = currentPath(settledHash);
  const affected = active === path || active?.startsWith(path + "/");
  const current = () => view === viewEl && attempt === transitionAttempt && hash === location.hash && hash === settledHash;
  try {
    if (!expected.page_uid) {
      // An old tree row has no stable identity. Bind the current occupant, then require a fresh selection.
      await api.page(path);
      await refreshTree();
      throw new Error("페이지를 확인했어요. 목록에서 다시 선택해 이름을 바꿔 주세요.");
    }
    if (!path.includes("/")) { // a top-level tree: show what the new folder name leaves dangling, then ask (V-025)
      const impact = await api.renameImpact(path, title);
      if (!current()) return;
      if (impact.links || impact.retargeted || impact.rules) {
        const lines = [el("p", "", `‘${impact.title}’ → ‘${impact.new_title}’`)];
        if (impact.links) lines.push(el("p", "", `[[링크]] ${impact.links}개가 끊겨요.`));
        if (impact.retargeted) lines.push(el("p", "", `[[링크]] ${impact.retargeted}개는 다른 페이지를 가리키게 돼요.`));
        if (impact.links || impact.retargeted) {
          lines.push(el("p", "", `본문은 자동으로 고치지 않아요. (페이지 ${impact.pages_count}개)`));
          const list = el("ul", "");
          for (const p of impact.pages) list.append(el("li", "", `${p.title} · 끊김 ${p.count}개${p.retargeted ? ` · 대상 바뀜 ${p.retargeted}개` : ""}`));
          lines.push(list);
        }
        if (impact.rules) lines.push(el("p", "", `페이지 위치 규칙 ${impact.rules}개가 옛 이름을 가리켜요. 규칙은 자동으로 바뀌지 않아요.`));
        const go = await confirmSheet({ title: "이름을 바꾸면 끊기는 것이 있어요", content: lines, confirmLabel: "이름 바꾸기", danger: true });
        if (!go) return;
      }
    }
    if (!current() || document.querySelector("dialog[open]")) return;
    attempt = ++transitionAttempt;
    locked = true;
    movingPage = true;
    document.body.inert = true;
    if (affected && (hasUnsaved() || !await flushInspectorMemo() || !await flushNote() || noteIsBusy() || !await hub.flushDays())) {
      throw new Error("편집 내용을 먼저 저장한 뒤 이름을 바꿔 주세요.");
    }
    if (!current()) return;
    const page = await api.movePage(path, { title, expected_page_uid: expected.page_uid, expected_title: expected.title });
    recentViews.move(path, page.path);
    pulse.move(path, page.path);
    if (affected) {
      const query = hash.indexOf("?");
      settledHash = toHash(page.path + active.slice(path.length)) + (query < 0 ? "" : hash.slice(query));
      replaceHash(settledHash);
    }
    try {
      await refreshTree();
      flash(true, "이름을 바꿨어요");
    } finally {
      if (affected) {
        await mountRoute(settledHash, renderRoute);
      }
    }
  } catch (e) {
    flash(false, e.message);
    paintTree();
  } finally {
    if (locked) document.body.inert = false;
    movingPage = false;
    renamePending = false;
  }
}

// A system tree keeps its folder; only the sidebar name changes (settings.root_titles).
async function renameDisplay(path, title) {
  if (renamePending) return;
  renamePending = true;
  try {
    const settings = await api.putSetting("root_titles", JSON.stringify({ ...rootTitles, [path]: title }));
    rootTitles = JSON.parse(settings.root_titles || "{}");
    paintTree();
    const active = currentPath(settledHash);
    if (active === path) {
      const button = viewEl.querySelector(".page-title button");
      if (button) button.textContent = title;
    }
    if (active === path || active?.startsWith(path + "/")) setCrumb(pageCrumbs(active));
    flash(true, "표시 이름을 바꿨어요");
  } catch (e) {
    flash(false, e.message);
    paintTree();
  } finally {
    renamePending = false;
  }
}

const countBelow = (node) => node.children.reduce((n, c) => n + 1 + countBelow(c), 0);

async function trashPage(node) {
  try {
    if (!node.path.includes("/")) { // a whole tree: refuse while issue / evaluation pages live in it (the server checks too)
      const stuck = (await api.treeBlockers().catch(() => ({})))[node.path];
      if (stuck) {
        const list = el("ul", "");
        for (const item of stuck.items) list.append(el("li", "", `${item.kind} #${item.id} · ${item.title}`));
        await confirmSheet({
          title: "이 트리는 지울 수 없어요",
          content: [el("p", "", `이슈·평가 페이지 ${stuck.count}개가 있어 지울 수 없어요. 먼저 옮기세요.`), list],
          confirmLabel: "알겠어요",
        });
        return;
      }
    }
    if (!node.path.includes("/") && node.children.length) { // a whole tree: say how many pages go with it
      const go = await confirmSheet({
        title: `‘${node.title}’ 트리를 휴지통으로 보낼까요?`,
        content: [el("p", "", `하위 페이지 ${countBelow(node)}개가 함께 휴지통으로 가요. 방금 알림의 되돌리기로 다시 꺼낼 수 있어요.`)],
        confirmLabel: "휴지통으로 이동",
        danger: true,
      });
      if (!go) return;
    }
    const { trashed } = await api.deletePage(node.path);
    recentViews.remove(node.path);
    const active = currentPath();
    await refreshTree();
    if (active && (active === node.path || active.startsWith(node.path + "/"))) location.hash = "#/";
    const kids = node.children.length ? ` · 하위 ${countBelow(node)}개 포함` : "";
    toast(`‘${node.title}’ 페이지를 휴지통으로 보냈어요${kids}`, {
      ms: 9000,
      action: { label: "되돌리기", run: async () => {
        const back = await api.restorePage(trashed, node.path);
        await refreshTree();
        location.hash = toHash(back.path);
      } },
    });
  } catch (e) {
    flash(false, e.message);
  }
}

async function refreshTree() {
  const [tree, settings, stuck] = await Promise.all([
    api.tree({ includePageIdentity: true }), api.settings().catch(() => ({})), api.treeBlockers().catch(() => ({})),
  ]);
  treeData = tree;
  blocked = stuck || {};
  try { rootTitles = JSON.parse(settings.root_titles || "{}"); } catch { rootTitles = {}; }
  setWikiPages(treeData);
  paintTree();
  workspaceSplit.prune(splitNoteAt);
}

function showEvaluationWizard(parent, name) {
  return openEvaluationWizard({
    parent, name, onCreated: (path) => {
      location.hash = path ? toHash(path) : "#/evaluations";
      refreshTree().catch((error) => flash(false, error.message));
    },
  });
}

function showScreen(name) {
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.screen === name));
}

const MONTH_PAGE = /^일지\/\d{4}\/(\d{4}-\d{2})$/;
const monthPath = (month) => `일지/${month.slice(0, 4)}/${month}`;

// Open (and create when missing) a month page of the journal.
async function openMonth(month, isCurrent = () => true) {
  const from = location.hash;
  try {
    await api.journal(month); // creates the page tree on first use
    await refreshTree();
    if (isCurrent() && location.hash === from) location.hash = toHash(monthPath(month));
  } catch (e) {
    flash(false, e.message);
  }
}

let settledHash = pulseTicket.test(location.hash) ? "#/" : location.hash;
let transitionAttempt = 0;
let editorInputVersion = 0;
function recordEditorInput(event) {
  if (viewEl.contains(event.target) || event.target.closest?.("#insp")) editorInputVersion++;
}
document.addEventListener("input", recordEditorInput, true);
document.addEventListener("compositionstart", recordEditorInput, true);
let leaveConfirmation = null;
let dismissTransitionToast = null;
let primaryScroll = null;

function showDocumentScroll(view, identity, day) {
  if (!view.isConnected) return;
  primaryScroll?.stop();
  primaryScroll = trackDocumentScroll(view, documentScrollKey("primary", identity, day));
}

function replaceHash(hash) {
  if (hash !== location.hash) history.replaceState(history.state, "", hash || location.pathname + location.search);
}

async function transition(targetHash, render, prepare, canNavigate = () => true) {
  if (movingPage) { replaceHash(settledHash); return; }
  const attempt = ++transitionAttempt;
  const observedHash = location.hash;
  const isCurrent = () => attempt === transitionAttempt && observedHash === location.hash && canNavigate();
  dismissTransitionToast?.();
  dismissTransitionToast = null;

  if (hasUnsaved()) {
    leaveConfirmation ??= confirmSheet({
      title: "저장하지 않은 변경이 있어요",
      content: [el("p", "", "이 화면에서 고친 내용은 저장하지 않으면 사라져요.")],
      confirmLabel: "저장하지 않고 이동",
      danger: true,
    }).finally(() => { leaveConfirmation = null; });
    const leave = await leaveConfirmation;
    if (!isCurrent()) return;
    if (!leave) { replaceHash(settledHash); return; }
  }

  const inputVersion = editorInputVersion;
  const stayForSave = (message) => {
    replaceHash(settledHash);
    dismissTransitionToast = toast(message, {
      error: true,
      action: { label: "저장하고 이동", run: () => {
        if (attempt === transitionAttempt && location.hash === settledHash && canNavigate()) {
          return transition(targetHash, render, prepare, canNavigate);
        }
      } },
    });
  };
  const saved = await hub.flushDays();
  if (!isCurrent()) return;
  if (!saved) return stayForSave("일지를 저장하지 못했어요. 편집 내용은 이 화면에 남아 있어요.");
  const noteSaved = await flushNote().catch(() => false);
  if (!isCurrent()) return;
  if (!noteSaved) return stayForSave("노트를 저장하지 못했어요. 편집 내용은 이 화면에 남아 있어요.");
  const memoSaved = await flushInspectorMemo().catch(() => false);
  if (!isCurrent()) return;
  if (!memoSaved) return stayForSave("이슈 메모를 저장하지 못했어요. 편집 내용은 이 화면에 남아 있어요.");
  if (prepare) {
    if (!await prepare(isCurrent) || !isCurrent()) return;
  }
  if (editorInputVersion !== inputVersion) return stayForSave("이동 중 편집 내용이 바뀌었어요. 계속 편집하거나 저장하고 이동할 수 있어요.");
  if (inspectorMemoIsBusy()) return stayForSave("이슈 메모를 편집 중이에요. 편집을 마친 뒤 이동해 주세요.");
  if (prepare && targetHash !== location.hash) history.pushState(history.state, "", targetHash);
  return mountRoute(targetHash, render);
}

function mountRoute(targetHash, render) {
  primaryScroll?.stop();
  primaryScroll = null;
  closeNote();
  replaceHash(targetHash);
  settledHash = targetHash;
  setLeaveGuard(null); // a screen with a draft registers itself again when it renders
  closeInspector();
  hub.reset(); // the previous view's editors and listeners are about to disappear
  // A late render can still finish, but its DOM belongs to the previous view.
  const nextView = viewEl.cloneNode(false);
  viewEl.replaceWith(nextView);
  viewEl = nextView;
  return render();
}

async function route() {
  const ticket = pulseTicket.exec(location.hash);
  if (ticket) return openPulseTarget(ticket[1]);
  const requestedHash = location.hash;
  const navigation = transition(requestedHash, renderRoute);
  const attempt = transitionAttempt;
  const shown = await navigation;
  if (attempt === transitionAttempt && location.hash === settledHash && requestedHash !== settledHash
      && treeEl.contains(document.activeElement) && document.activeElement.matches(".tree-row")) {
    treeEl.querySelector(".tree-row.active")?.focus();
  }
  return shown;
}

function pulseCanNavigate() {
  const active = document.activeElement;
  return !hasUnsaved() && !noteIsBusy() && !hub.hasBusyDays() && !inspectorMemoIsBusy()
    && !document.querySelector("dialog[open]")
    && !active?.matches("input,textarea,select,[contenteditable=true]");
}

async function openPulseTarget(ticket, existing = false) {
  if (!existing) replaceHash(settledHash);
  const from = location.hash;
  const attempt = transitionAttempt;
  try {
    const target = await pulse.redeem(ticket);
    if (attempt !== transitionAttempt || from !== location.hash) return "unconfirmed";
    pulse.sync();
    if (!existing) pulse.keepTab();
    let page;
    const verify = async (current) => {
      if (!target.path) return true;
      try {
        page = await api.page(target.path);
        const type = { note: "note", month: "journal", evaluation: "board" }[target.kind];
        if (page.path === target.path && page.meta.type === type && sameSource(target, page.meta)
          && (type !== "board" || page.meta.eval_id === target.evaluation_id)) return current();
      } catch { /* The document may have moved while the browser was opening. */ }
      if (current()) toast("Pulse 문서가 바뀌었어요. Pulse에서 다시 선택해 주세요.", { error: true });
      return false;
    };
    const hash = pulseDestination(target);
    const reportFocus = () => {
      window.focus();
      return document.visibilityState === "visible" && document.hasFocus() ? "foreground" : "background";
    };
    if (existing && hash === settledHash) {
      const current = () => attempt === transitionAttempt && from === location.hash;
      return await verify(current) && current() ? reportFocus() : "unconfirmed";
    }
    if (existing && !pulseCanNavigate()) {
      toast("편집 중이에요. 편집을 마친 뒤 Pulse에서 다시 열어 주세요.");
      return "busy";
    }
    let rendered = false;
    await transition(hash, async () => {
      await renderRoute(undefined, page);
      rendered = !viewEl.querySelector(".error-state");
    }, verify, existing ? pulseCanNavigate : undefined);
    if (!existing || !rendered || location.hash !== hash || transitionAttempt !== attempt + 1) {
      return existing && !pulseCanNavigate() ? "busy" : "unconfirmed";
    }
    return reportFocus();
  } catch (error) {
    if (attempt === transitionAttempt && from === location.hash) {
      if (!attempt) showHome();
      toast(error.message, { error: true });
    }
    return "unconfirmed";
  }
}

pulse.listen({
  match(target, reusable) {
    if (pulseDestination(target) === settledHash && settledHash === location.hash) return "same";
    if (!reusable) return null;
    return pulseCanNavigate() && settledHash === location.hash ? "open" : "busy";
  },
  open: (ticket) => openPulseTarget(ticket, true),
});

async function openReference(page, kind, entry, active) {
  const prepare = async (current) => {
    if (!active() || !current()) return null;
    let edited = false;
    const onEdit = () => { edited = true; };
    document.addEventListener("input", onEdit, true);
    document.addEventListener("compositionstart", onEdit, true);
    try {
      const saved = await flushInspectorMemo();
      if (!active() || !current()) return null;
      if (!saved) {
        toast("이슈 메모를 저장하지 못했어요. 편집 내용은 이 화면에 남아 있어요.", { error: true });
        return null;
      }
      const fresh = await verifyReference(page, kind, entry);
      if (!active() || !current()) return null;
      if (fresh?.date) {
        fresh.journal = await loadJournal(fresh.date.slice(0, 7), fresh);
        if (!(fresh.date in fresh.journal[0].days)) {
          throw new Error("원문 날짜가 이동했거나 바뀌었어요.");
        }
      }
      if (!active() || !current()) return null;
      if (edited) {
        toast("원문을 확인하는 동안 편집 내용이 바뀌었어요. 다시 선택하면 이동할 수 있어요.", { error: true });
        return null;
      }
      if (!fresh) toast("참조가 바뀌었어요. 목록을 접었다가 다시 열어 확인하세요.", { error: true });
      return fresh;
    } catch (error) {
      if (active() && current()) toast(`원문을 확인하지 못했어요 · ${error.message}`, { error: true });
      return null;
    } finally {
      document.removeEventListener("input", onEdit, true);
      document.removeEventListener("compositionstart", onEdit, true);
    }
  };
  if (kind === "issues") {
    const hash = location.hash;
    const fresh = await prepare(() => location.hash === hash);
    if (fresh && active() && location.hash === hash) return openInspector(fresh.id, { expectedUid: fresh.issue_uid });
    return;
  }
  let verified;
  const query = entry.date ? new URLSearchParams(entry.page_uid
    ? { day: entry.date, page_uid: entry.page_uid }
    : { day: entry.date, created: entry.created || "" }) : null;
  const hash = toHash(entry.path) + (query ? "?" + query : "");
  return transition(hash, () => renderRoute(verified), async current => {
    verified = await prepare(current);
    return Boolean(verified);
  });
}

function pageCrumbs(path) {
  const parts = [{ label: "홈", href: "#/" }];
  let branch = treeData;
  let actual = "";
  for (const part of path.split("/")) {
    const root = !actual;
    actual = root ? part : actual + "/" + part;
    const node = branch.find(candidate => candidate.path === actual);
    const alias = root && SYSTEM_ROOTS.includes(actual) ? rootTitles?.[actual] : null;
    const label = typeof alias === "string" && alias ? alias : node?.title || part;
    parts.push({ label, href: toHash(actual) });
    branch = node?.children || [];
  }
  return parts;
}

async function renderRoute(source, suppliedPage) {
  const view = viewEl;
  const hash = location.hash;
  saveLastView(localStorage, hash);
  let recorded = false;
  const visit = entry => {
    if (recorded || !view.isConnected || location.hash !== hash) return;
    recentViews.visit(entry);
    pulse.visit(entry);
    recorded = true;
  };
  const path = currentPath();
  paintTree({ revealActive: true });
  const screen = location.hash.replace(/^#\//, "");
  const week = screen.match(/^week(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  if (screen === "month") {
    return openMonth(todayISO().slice(0, 7), () => view.isConnected && location.hash === "#/month");
  }
  const month = path?.match(MONTH_PAGE)?.[1];
  const struct = screen.match(/^structure(?:\/(classes|rules))?$/);
  const plans = screen.match(/^plans(?:\/(\d+))?$/);
  const doi = screen.match(/^doi(?:\/(\d+))?$/);
  const rcp = screen.match(/^rcp(?:\/(\d+))?$/);
  const name = rcp ? "rcp" : doi ? "doi" : plans ? "plans" : ["todos", "today", "evaluations"].includes(screen) ? screen : week ? "week" : struct ? "structure" : month ? "month" : "";
  showScreen(name);
  setCrumb(screen === "today" ? ["오늘"] : screen === "todos" ? ["할일"] : screen === "evaluations" ? ["평가 현황판"] : plans ? ["MI 정보", "Plan · Step"] : rcp ? ["MI 정보", "RCP 관리"] : doi ? ["MI 정보", "DOI 라이브러리"] : struct ? ["구조", ...(struct[1] ? [struct[1] === "rules" ? "페이지 위치 규칙" : "분류 관리"] : [])] : week ? ["주간 일지"] : path ? pageCrumbs(path) : ["홈"]);
  const fail = (e) => view.replaceChildren(errorState(e.message, route));
  const excerptSource = journalSourceLink.exec(hash);
  if (excerptSource) {
    showScreen("month");
    setCrumb(["일지", excerptSource[1]]);
    return renderExcerptSource(view, excerptSource[1], excerptSource[2], excerptSource[3]).catch(fail);
  }
  if (screen === "today") {
    return renderToday(view, () => visit({ kind: "today" }),
      (identity, day) => showDocumentScroll(view, identity, day)).catch(fail);
  }
  if (screen === "evaluations") {
    return renderEvaluations(viewEl, { onAdd: () => showEvaluationWizard(), pageHref: toHash }).catch(fail);
  }
  if (doi) {
    return renderDoi(viewEl, doi[1] ? Number(doi[1]) : null).catch(fail);
  }
  if (rcp) {
    return renderRcp(viewEl, rcp[1] ? Number(rcp[1]) : null, { go: (id) => { location.hash = `#/rcp/${id}`; } }).catch(fail);
  }
  if (plans) {
    return renderPlans(viewEl, plans[1] ? Number(plans[1]) : null, { go: (id) => { location.hash = `#/plans/${id}`; } }).catch(fail);
  }
  if (struct) {
    const tab = struct[1] || "tree";
    return renderStructure(view, tab, () => visit({ kind: "structure", tab })).catch(fail);
  }
  if (week) {
    return renderWeek(view, week[1], (d) => { location.hash = `#/week/${d}`; },
      (start) => visit({ kind: "week", start })).catch(fail);
  }
  if (screen === "todos") {
    quickInput = null;
    return renderTodos(viewEl)
      .then((q) => { if (view.isConnected) quickInput = q; })
      .catch(fail);
  }
  if (!path) return showHome();
  try {
    const query = new URLSearchParams(hash.split("?")[1]);
    const calendarDay = query.get("calendar_day");
    const day = calendarDay ?? query.get("day");
    let page;
    if (month && day !== null) {
      const page_uid = query.get("page_uid");
      const created = query.get("created");
      if (path !== monthPath(month) || !/^\d{4}-\d{2}-\d{2}$/.test(day)
        || day.slice(0, 7) !== month || (!page_uid && !created)) {
        throw new Error("참조 목록에서 일지 원문을 다시 열어 주세요.");
      }
      source ??= { date: day, page_uid, created };
      const data = source.journal ?? await loadJournal(month, source);
      page = data[0];
      // A calendar cell exists before its first write; a text reference needs a stored day.
      const dates = calendarDay === null ? page.days : page.revisions;
      if (!Object.hasOwn(dates, day)) throw new Error("원문 날짜가 이동했거나 바뀌었어요.");
      source = { ...source, journal: data };
    } else {
      page = suppliedPage ?? await api.page(path);
    }
    if (!view.isConnected) return;
    if (source && !sameSource(source, page.meta)) {
      view.replaceChildren(el("p", "error", "원문 페이지가 바뀌었어요."));
      return;
    }
    if (source && page.content_revision !== source.content_revision) source = { ...source, quote: null };
    showPage(page, visit, source);
    mountReferences(view, page, (kind, entry, active) => openReference(page, kind, entry, active));
    mountPublishPolicy(view, page);
    if (page.meta.type === "note" && !source) showDocumentScroll(view, { ...page.meta, path: page.path });
  } catch (err) {
    view.replaceChildren(el("p", "error", err.message));
  }
}

// ---- views ----------------------------------------------------------------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function showHome() {
  const box = el("div", "card home");
  box.append(el("h3", "", "MI_Planner"));
  box.append(el("p", "", treeData.length ? "왼쪽 트리에서 페이지를 고르세요." : "아직 페이지가 없습니다."));
  const btn = el("button", "btn", "페이지 만들기");
  btn.addEventListener("click", () => showAddForm(""));
  box.append(btn);
  viewEl.replaceChildren(box);
}

function pageTitle(page) {
  const { path, meta } = page;
  const system = SYSTEM_ROOTS.includes(path);
  const heading = el("h2", "page-title");
  if (meta.type === "journal") {
    heading.textContent = meta.title;
    return heading;
  }
  const button = el("button", "", (system && rootTitles[path]) || meta.title);
  button.type = "button";
  button.title = system ? "표시 이름 바꾸기" : "제목 바꾸기";
  heading.append(button);
  button.onclick = () => {
    if (renamePending) return;
    const original = button.textContent;
    const input = el("input");
    input.setAttribute("aria-label", button.title);
    input.value = original;
    heading.replaceChildren(input);
    input.select();
    let done = false;
    let composing = false;
    const finish = async (save, focus) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      heading.replaceChildren(button);
      if (focus) button.focus();
      if (!save || !value || original === value || !heading.isConnected || currentPath() !== path) return;
      button.disabled = true;
      try {
        if (system) await renameDisplay(path, value);
        else await renamePage(path, value, meta);
      } finally {
        button.disabled = false;
      }
    };
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; });
    input.onkeydown = event => {
      if (composing || event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape" && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.key === "Enter", true);
    };
    input.onblur = () => finish(!composing && document.hasFocus(), false);
  };
  return heading;
}

function showPage(page, visit, source) {
  const typeLabel = TYPES.find((t) => t.value === page.meta.type)?.label ?? page.meta.type;
  const body = el("div", "content", page.content || "(내용 없음)");
  const meta = el("div", "meta", `${typeLabel} · ${page.path}`);
  const heading = pageTitle(page);
  viewEl.replaceChildren(heading, meta, body);
  if (page.meta.type === "note") {
    body.className = "note-host";
    renderNote(body, page);
    heading.removeAttribute("tabindex");
    mountReviewFollowups(meta, page, { flush: flushNote, openTask: (task) => openInspector(task.id, { expectedUid: task.issue_uid }) });
    revealPageQuote(body, page, source);
    visit({ kind: "note", path: page.path, page_uid: page.meta.page_uid, created: page.meta.created || "" });
    return;
  }
  if (page.meta.type === "html") {
    body.className = "html-host";
    const paint = () => renderHtmlPage(body, page).catch((e) => body.replaceChildren(errorState(e.message, paint)));
    paint();
    return;
  }
  if (page.meta.type === "board" && page.meta.eval_id) {
    showScreen("evaluations");
    renderEvaluationPage(body, page, route);
    return;
  }
  const month = page.path.split("/").pop();
  if (page.meta.type === "journal" && /^\d{4}-\d{2}$/.test(month)) {
    const jump = source?.date ? source : null;
    body.className = "journal";
    viewEl.replaceChildren(body); // the month screen has its own hero
    renderJournal(body, month, (next) => openMonth(next, () => body.isConnected),
      () => visit({ kind: "month", month, path: page.path, page_uid: page.meta.page_uid, created: page.meta.created }),
      jump, jump?.journal)
      .catch((e) => body.replaceChildren(errorState(e.message, route)));
    return;
  }
  revealPageQuote(body, page, source);
}

function showAddForm(parent, focusOnCancel) {
  replaceHash(settledHash);
  return transition(settledHash, () => renderAddForm(parent, focusOnCancel));
}

function renderAddForm(parent, focusOnCancel) {
  const box = el("div", "card");
  box.append(el("h3", "", parent ? `하위 페이지 추가 — ${parent}` : "트리 추가"));
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "제목";
  let savedTitle;
  setLeaveGuard(() => input.value !== savedTitle && input.value.trim() !== "");
  const titleField = el("label", "field", "제목");
  titleField.append(input);
  const types = chipGroup(TYPES, "note");
  const typeField = el("div", "field", "종류");
  typeField.append(types);
  const err = el("div", "error");
  const ok = el("button", "btn", "만들기");
  const cancel = el("button", "btn ghost", "취소");
  cancel.addEventListener("click", async () => {
    await route();
    if (document.activeElement === document.body) focusOnCancel?.focus({ preventScroll: true });
  });
  async function submit() {
    if (ok.disabled) return;
    if (types.getValue() === "board") return showEvaluationWizard(parent, input.value);
    const submittedAt = transitionAttempt;
    const submittedHash = location.hash;
    const title = input.value;
    ok.disabled = true;
    try {
      const page = await api.create(parent, title, types.getValue());
      savedTitle = title;
      await refreshTree();
      if (box.isConnected && submittedAt === transitionAttempt && submittedHash === location.hash) {
        location.hash = toHash(page.path);
      }
    } catch (e) {
      err.textContent = e.message;
    } finally {
      ok.disabled = false;
    }
  }
  ok.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) submit();
  });
  const actions = el("div", "actions");
  actions.append(ok, cancel);
  box.append(titleField, ...(parent ? [typeField] : []), err, actions);
  viewEl.replaceChildren(box);
  input.focus();
}

// N = new todo (jump to the todo screen's quick-add box)
document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "n" || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
  if (document.querySelector("dialog[open]")) return;
  e.preventDefault();
  if (location.hash === "#/todos" && quickInput) quickInput.focus();
  else {
    location.hash = "#/todos";
    setTimeout(() => quickInput?.focus(), 150);
  }
});

initShell();
mountPublishDefaults(document.getElementById("btn-confluence-defaults"));
installContextMenu();
mountAiRequest();
mountConnectorHub();
const workspaceSplit = mountWorkspaceSplit(viewEl.parentElement, document.getElementById("search-trigger"));
function splitNoteAt(path) {
  const node = findNode(treeData, path);
  return node?.type === "note" ? node : null;
}
const openLauncher = mountLauncher({
  loadRecent: async () => recentViews.list(recentViews.needsTree ? await api.tree().catch(() => undefined) : undefined),
});
const go = (path) => () => { location.hash = path; };
function openTodayJournal() {
  if (location.hash === "#/today") return route();
  location.hash = "#/today";
}
const cycle = (target) => () => {
  const buttons = [...document.querySelectorAll(target + " button")];
  const at = buttons.findIndex((button) => button.getAttribute("aria-pressed") === "true");
  buttons[(at + 1) % buttons.length]?.click();
};
mountSearchPalette({
  openIssue: openInspector,
  openJournal: (hash) => {
    if (location.hash === hash) return route();
    location.hash = hash;
  },
  openBeside: workspaceSplit.open,
  captureOpener: captureLauncherFocus,
  commands: [
    { title: "새 할일 페이지", detail: "Ctrl+N · Alt+N", run: newTaskPage },
    { title: "오늘 일지 열기", detail: "오늘 날짜", run: openTodayJournal },
    { title: "새 페이지 만들기", detail: "최상위 노트", run: () => showAddForm("", document.getElementById("search-trigger")) },
    { title: "구조 보기", detail: "", run: go("#/structure") },
    { title: "항목 관리", detail: "", run: go("#/structure/classes") },
    { title: "페이지 위치 규칙", detail: "", run: go("#/structure/rules") },
    { title: "테마 바꾸기", detail: "", run: cycle("#seg-theme") },
    { title: "밀도 바꾸기", detail: "", run: cycle("#seg-density") },
    { title: "바로가기 열기", detail: "사내 링크 · Windows 프로그램", run: openLauncher },
  ],
});
document.getElementById("btn-new-root").addEventListener("click", () => showAddForm(""));
{ // V-067: the system trees (일지, MI 공정업무) can be hidden from the sidebar; paths and data do not change
  const toggle = document.getElementById("btn-tree-system");
  const sync = () => {
    toggle.setAttribute("aria-pressed", String(hideSystem));
    toggle.title = hideSystem ? "시스템 페이지 다시 보이기" : "시스템 페이지 숨기기 (일지·MI 공정업무)";
    toggle.setAttribute("aria-label", toggle.title);
  };
  toggle.addEventListener("click", () => {
    hideSystem = !hideSystem;
    try { localStorage.setItem(HIDE_SYSTEM_KEY, hideSystem ? "1" : "0"); } catch { /* the choice just will not persist */ }
    sync();
    paintTree();
  });
  sync();
}
document.addEventListener("tree-changed", paintTree);
document.addEventListener("tree-reload", () => refreshTree().catch((e) => flash(false, e.message)));
// Alt+N (Ctrl+N where the browser lets it through) = 할일 페이지 추가: issue + page, with the path previewed.
document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "n" || !(e.altKey || e.ctrlKey) || e.shiftKey || e.metaKey) return;
  if (document.querySelector("dialog[open]")) return;
  e.preventDefault();
  newTaskPage();
});
window.addEventListener("hashchange", (event) => {
  if (new URL(event.newURL).hash === location.hash) route();
});

// First screen: the one last used (today when there is none). Only today's journal editor takes the focus: its own caret
// placement keeps the first Korean composition intact. Other screens are restored without moving the focus.
// It happens once, after the screen finished rendering, and never while another control holds the focus.
function focusEditorOnStart(shown) {
  if (location.hash !== "#/today" || primaryScroll?.hasPosition || typeof shown?.edit !== "function"
      || !mayTakeFocus(document)) return;
  shown.edit();
  if (document.activeElement?.isContentEditable) allowHoverUntilEditing(document.activeElement);
}

refreshTree().then(() => {
  if (transitionAttempt !== 0) return;
  workspaceSplit.restore(splitNoteAt);
  const target = startTarget(localStorage, location.hash, (path) => treeHas(treeData, path));
  if (target) replaceHash(target);
  return route().then(focusEditorOnStart);
}).catch((e) => {
  if (transitionAttempt === 0) viewEl.replaceChildren(el("p", "error", e.message));
  else flash(false, e.message);
});
