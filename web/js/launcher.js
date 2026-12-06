import { icon } from "./icons.js";
import { toast } from "./toast.js";
import { EDITING, OVERLAY, hoverAllowed as pointerMayOpen } from "./launcher-hover.js";
import { formBody, formProblem } from "./launcher-edit-model.js";
import { forgetIcons, iconUrls, loadIcon } from "./launcher-icon-cache.js";
import { bindMagnify } from "./launcher-dock-fx.js";
import { el } from "./ui.js";

const PIN_KEY = "mi.launcher.pins";
const PIN_LIMIT = 6;
const BOTTOM_EDGE = 8;
const TYPES = { link: "사내 링크", app: "Windows 프로그램", file: "파일" };
const FILTERS = [["all", "전체"], ["link", "사내 링크"], ["app", "프로그램"], ["file", "파일"]];
const normalized = value => value.trim().normalize("NFC").toLowerCase();
const byId = id => document.getElementById("launcher-" + id);

function action(label, className, handler) {
  const button = el("button", className, label);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

async function request(path = "", { ticket, version, signal, body } = {}) {
  const headers = { "X-MI-Launcher": "1" };
  const options = { headers, mode: "same-origin", cache: "no-store", redirect: "error", signal };
  if (path) {
    headers["Content-Type"] = "application/json";
    if (ticket) headers["X-MI-Launch-Ticket"] = ticket;
    if (version) headers["X-MI-Launcher-Version"] = version;
    options.method = "POST";
    options.body = body ? JSON.stringify(body) : "{}";
  }
  const response = await fetch("/api/launcher" + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error || "바로가기 요청을 처리하지 못했어요.");
    error.code = data?.code;
    throw error;
  }
  return data;
}

async function write(method, path, body, version) {
  const headers = { "X-MI-Launcher": "1", "X-MI-Launcher-Version": version || "none" };
  const options = { method, headers, mode: "same-origin", cache: "no-store", redirect: "error" };
  if (body) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch("/api/launcher/entries" + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || "바로가기를 저장하지 못했어요.");
    error.code = data?.code;
    error.extension = data?.extension;
    throw error;
  }
  return data;
}

// Icons: see launcher-icon-cache.js.
// Hues that keep white lettering readable on the tile gradient (no yellows or light greens).
const HUES = [2, 12, 24, 158, 172, 186, 202, 216, 230, 246, 262, 280, 298, 318, 336];
const hueOf = text => {
  let hash = 2166136261;
  for (const ch of text) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619) >>> 0;
  return HUES[hash % HUES.length];
};
const extensionOf = path => (path.trim().replace(/^"(.*)"$/, "$1").match(/\.[A-Za-z0-9][A-Za-z0-9_+-]*$/)?.[0] || "").toLowerCase();
const initialOf = label => Array.from(label.trim())[0]?.toUpperCase() || "?";

// Links open in a tab of their own that cannot reach this page (noopener). Only when the person turned on
// "reuse_link_tabs" in config/local.json is a named tab used: pressing the shortcut again then brings that tab back,
// but a tab opened that way keeps window.opener, so the opened site could navigate this page. The name includes the
// address, so an edited shortcut never lands in the tab of its old address.
function openLinkTab(url, id, reuse) {
  if (!reuse) {
    const link = el("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.click();
    return;
  }
  let hash = 2166136261;
  for (const ch of url.href) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619) >>> 0;
  const tab = window.open("", `mi-link-${id}-${hash.toString(36)}`);
  if (!tab) return;
  try {
    if (tab.location.href === "about:blank") tab.location.replace(url.href);
  } catch {
    // The tab already shows the site: reading its address is blocked, so it is left as it is.
  }
  tab.focus();
}

function shortcutIcon(item, version) {
  const box = el("span", "launcher-icon");
  box.setAttribute("aria-hidden", "true");
  const show = url => {
    if (!url) return;
    const image = el("img");
    image.alt = "";
    image.decoding = "async";
    image.src = url;
    box.replaceChildren(image);
  };
  const initial = el("span", "launcher-initial", initialOf(item.label));
  // Links are always an initial with a colour fixed by the name: the server never fetches anything from the network.
  initial.style.setProperty("--h", String(hueOf(item.id + item.label)));
  if (item.kind === "link" && !item.manual_icon) {
    box.append(initial);
    return box;
  }
  const known = iconUrls.get(item.id);
  if (known) show(known);
  else {
    box.append(initial);
    if (known === undefined) loadIcon(item.id, version).then(show);
  }
  return box;
}

function readPins() {
  try {
    const data = JSON.parse(localStorage.getItem(PIN_KEY) || "[]");
    return Array.isArray(data) ? [...new Set(data.filter(id => typeof id === "string"))].slice(0, PIN_LIMIT) : [];
  } catch {
    return [];
  }
}

export function captureLauncherFocus(target = document.activeElement) {
  if (!target || target === document.body) return null;
  const record = { target };
  if (target.isContentEditable) {
    const selection = getSelection();
    if (selection?.rangeCount && target.contains(selection.anchorNode) && target.contains(selection.focusNode)) {
      record.range = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
    }
  } else if (typeof target.selectionStart === "number") {
    record.caret = [target.selectionStart, target.selectionEnd, target.selectionDirection];
  }
  return record;
}

function restore(record, fallback) {
  const target = record?.target;
  if (!target?.isConnected || !target.getClientRects().length) {
    fallback.focus({ preventScroll: true });
    return;
  }
  target.focus({ preventScroll: true });
  const range = record.range;
  if (range && target.contains(range[0]) && target.contains(range[2])) {
    try {
      getSelection().setBaseAndExtent(...range);
    } catch (error) {
      // Content may have been saved and shortened without replacing the focus target.
      if (!(error instanceof DOMException && error.name === "IndexSizeError")) throw error;
    }
  } else if (record.caret && typeof target.selectionStart === "number") {
    target.setSelectionRange(...record.caret);
  }
}

function linkURL(raw) {
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function score(item, query) {
  if (!query || item.terms.includes(query)) return 0;
  if (item.terms.some(term => term.startsWith(query))) return 1;
  return item.terms.some(term => term.includes(query)) ? 2 : -1;
}

export function mountLauncher({ loadRecent = async () => [] } = {}) {
  if (window.top !== window.self) return () => false;
  const top = byId("trigger"), dock = byId("dock"), handle = byId("handle"), dockItems = byId("pins");
  const dialog = byId("dialog"), input = byId("query"), list = byId("results"), filters = byId("filters");
  const detail = byId("detail"), message = byId("status"), scan = byId("scan");
  const pin = byId("pin"), earlier = byId("earlier"), later = byId("later");
  const launch = byId("open"), retry = byId("retry"), undo = byId("undo");
  const add = byId("add"), edit = byId("edit"), remove = byId("remove");
  const form = byId("form"), formStatus = byId("form-status"), formNote = byId("form-note");
  const fields = { label: byId("f-label"), aliases: byId("f-aliases"), url: byId("f-url"), exe: byId("f-exe") };
  const formSave = byId("f-save"), formEnable = byId("f-enable");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");

  let pins = readPins(), undoPins, items = [], results = [], rows = [], selected = -1;
  let filter = "all", catalogState = "idle", invalid = 0;
  let catalogRequest, activeRequest, statusOwner, viewRevision = 0;
  let composing = false, shortcutComposing = false, hoverTimer, dockTimer, scanTimer, scanning;
  let previous, pointerFocus, pointerInside = false, edgeInside = false, session = 0;
  let openedAtLastRow = false;
  let recent = [], recentLoading = false, recentLoaded = false, drawingDock = false, catalogText = "";
  let running = new Set(), runningTimer, resetMagnify;
  let closeArmed = false, closeTimer, browsingNow = false;
  let formState, removeTimer, removeArmed = false, listVersion = "";

  function announce(text, error = false, owner) {
    statusOwner = owner;
    message.textContent = text;
    message.classList.toggle("is-error", error);
  }

  function announceCatalog() {
    if (statusOwner && statusOwner === activeRequest) return;
    if (catalogState === "failed") announce("바로가기를 불러오지 못했어요.", true);
    else if (catalogState === "loading") announce("바로가기를 불러오는 중…");
    else if (invalid) announce("일부 등록을 읽을 수 없어요. 이 PC의 설정을 확인해 주세요.", true);
    else if (!items.length) announce("등록된 바로가기가 없어요. 위의 바로가기 추가로 등록하세요.");
    else if (!rows.length) announce("일치하는 바로가기가 없어요.");
    else announce("");
  }

  function finishRequest(pending) {
    // A canceled check may settle after another request takes over the controls.
    if (activeRequest !== pending) return;
    activeRequest = undefined;
    launch.removeAttribute("aria-disabled");
    if (dialog.open) {
      launch.disabled = !results[selected]?.ready;
      if (statusOwner === pending) announceCatalog();
    }
  }

  function cancelLinkCheck() {
    const pending = activeRequest;
    if (!pending?.controller) return;
    pending.controller.abort();
    finishRequest(pending);
  }

  function trace() {
    if (motion.matches || document.hidden || !dialog.open) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      if (motion.matches || document.hidden || !dialog.open || composing) return;
      scanning?.cancel();
      scanning = scan.animate(
        [{ transform: "translateX(-100%)", opacity: 0 },
          { opacity: 0.8, offset: 0.2 },
          { transform: "translateX(410%)", opacity: 0 }],
        { duration: 160, easing: "ease-out" },
      );
    }, 45);
  }

  function setDock(open) {
    clearInterval(runningTimer);
    runningTimer = open ? setInterval(pollRunning, 2500) : undefined;
    if (open) setTimeout(pollRunning, 0);
    else resetMagnify?.();
    dock.dataset.open = String(open);
    handle.setAttribute("aria-expanded", String(open));
    dockItems.inert = !open;
  }

  function invalidateView() {
    viewRevision++;
    catalogRequest?.abort();
    cancelLinkCheck();
  }

  function dismissDock() {
    clearTimeout(hoverTimer);
    clearTimeout(dockTimer);
    hoverTimer = dockTimer = undefined;
    openedAtLastRow = false;
    if (dock.dataset.open === "true") invalidateView();
    setDock(false);
  }

  function refreshRecent(revision) {
    return loadRecent().then(entries => {
      if (revision !== viewRevision) return;
      const changed = !recentLoaded || JSON.stringify(entries) !== JSON.stringify(recent);
      recent = entries;
      recentLoaded = true;
      if (changed && dock.dataset.open === "true") drawDock();
    }).catch(() => {}).finally(() => {
      if (revision !== viewRevision || !recentLoading) return;
      recentLoading = false;
      if (dock.dataset.open === "true") drawDock();
    });
  }

  // The lists are fetched at start and kept in memory; opening paints them in the same frame and refreshes behind.
  function warm() {
    loadCatalog({ silent: true });
    recentLoading = !recentLoaded;
    refreshRecent(viewRevision);
  }

  function showDock() {
    if (dock.dataset.open === "true" || document.querySelector(OVERLAY)) return;
    const revision = viewRevision;
    recentLoading = !recentLoaded;
    drawDock();
    setDock(true);
    loadCatalog({ silent: catalogState === "ready" });
    refreshRecent(revision);
  }

  function bounce(button) {
    if (motion.matches) return;
    button.classList.remove("is-bouncing");
    button.getBoundingClientRect(); // restart the animation
    button.classList.add("is-bouncing");
    button.addEventListener("animationend", () => button.classList.remove("is-bouncing"), { once: true });
    setTimeout(pollRunning, 1500);
  }

  // Which registered programs already have a window: the same lookup the launch uses, asked while the dock is open.
  async function pollRunning() {
    if (dock.dataset.open !== "true") return;
    try {
      const response = await fetch("/api/launcher/running", {
        headers: { "X-MI-Launcher": "1" }, mode: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      const data = response.ok ? await response.json() : null;
      if (!Array.isArray(data?.ids)) return;
      running = new Set(data.ids.filter(id => typeof id === "string"));
      for (const slot of dockItems.querySelectorAll(".launcher-slot")) {
        if (running.has(slot.dataset.launcherId)) slot.dataset.running = "true";
        else delete slot.dataset.running;
      }
    } catch {
      // A dot is decoration: keep the last known state.
    }
  }

  function drawDock() {
    const oldFocus = dockItems.contains(document.activeElement) ? document.activeElement.dataset.launcherId : null;
    const visiblePins = catalogState === "ready" ? pins : [];
    const tile = (button, label) => {  // a fixed-size slot holds the tile and its name bubble; only the tile moves
      const slot = el("span", "launcher-slot");
      slot.dataset.launcherId = button.dataset.launcherId;
      if (running.has(button.dataset.launcherId)) slot.dataset.running = "true";
      const tip = el("span", "launcher-tip", label);
      tip.setAttribute("aria-hidden", "true");
      slot.append(button, tip);
      return slot;
    };
    const buttons = visiblePins.map(id => items.find(item => item.id === id)).filter(Boolean).map(item => {
      const button = action("", "launcher-dock-item launcher-tile", event => { bounce(button); activate(item, event); });
      button.dataset.launcherId = item.id;
      button.append(shortcutIcon(item, listVersion), el("span", "launcher-sr", item.label));
      button.setAttribute("aria-disabled", String(!item.ready));
      if (!item.ready) button.setAttribute("aria-description", "실행할 수 없음");
      return tile(button, item.ready ? item.label : item.label + " · 실행할 수 없음");
    });
    const all = action("", "launcher-dock-all launcher-dock-item launcher-tile launcher-tile-all", () => open());
    all.dataset.launcherId = "all";
    const allLabel = buttons.length ? "모두 보기" : "바로가기 열기";
    all.append(el("span", "launcher-icon launcher-glyph", ""), el("span", "launcher-sr", allLabel));
    all.firstElementChild.append(icon("search"));
    const status = el("span", "launcher-dock-status");
    status.setAttribute("role", "status");
    if (catalogState === "loading") status.textContent = "확인 중…";
    if (catalogState === "failed") status.textContent = "불러오지 못했어요.";
    const recentButtons = recent.map(item => {
      const button = action("", "launcher-dock-item", () => {
        handle.focus({ preventScroll: true });
        dismissDock();
        location.hash = item.href;
      });
      button.append(icon(item.icon), el("span", "", item.label));
      button.dataset.launcherId = item.id;
      button.title = item.label;
      return button;
    });
    const recentStatus = el("span", "launcher-dock-status",
      recentLoading ? "확인 중…" : recentButtons.length ? "" : "최근 본 항목이 없어요.");
    recentStatus.setAttribute("role", "status");
    drawingDock = true;
    const shelfRow = dockRow("고정 바로가기", [status, ...buttons, tile(all, allLabel)]);
    shelfRow.classList.add("launcher-shelf");
    resetMagnify?.();
    dockItems.replaceChildren(dockRow("최근 본 항목", [recentStatus, ...recentButtons]), shelfRow);
    resetMagnify = bindMagnify(shelfRow.querySelector(".launcher-dock-controls"), { enabled: () => !motion.matches });
    const focusables = [...recentButtons, ...shelfRow.querySelectorAll("button")];
    if (oldFocus) (focusables.find(button => button.dataset.launcherId === oldFocus) || all).focus({ preventScroll: true });
    drawingDock = false;
  }

  function dockRow(label, controls) {
    const group = el("div", "launcher-dock-row");
    const list = el("div", "launcher-dock-controls");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    list.append(...controls);
    group.append(el("span", "launcher-dock-label", label), list);
    return group;
  }

  function syncPins(next) {
    try {
      localStorage.setItem(PIN_KEY, JSON.stringify(next));
    } catch {
      announce("이 브라우저에 고정 설정을 저장할 수 없어요.", true);
      return false;
    }
    pins = next;
    drawDock();
    return true;
  }

  function select(index, scroll = false) {
    rows[selected]?.setAttribute("aria-selected", "false");
    selected = index;
    const row = rows[index], item = results[index];
    if (activeRequest?.controller && activeRequest.fromDialog && activeRequest.itemId !== item?.id) cancelLinkCheck();
    if (row) {
      row.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", row.id);
      if (scroll) row.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
    disarmRemove();
    const detailFocused = detail.contains(document.activeElement);
    detail.hidden = !item;
    if (!item && detailFocused) input.focus({ preventScroll: true });
    if (!item) return;
    const at = pins.indexOf(item.id);
    byId("selection").textContent = item.label;
    byId("selection-meta").textContent = [TYPES[item.kind], item.url?.host, !item.ready && "실행할 수 없음"].filter(Boolean).join(" · ");
    pin.textContent = at < 0 ? "고정" : "고정 해제";
    pin.setAttribute("aria-pressed", String(at >= 0));
    earlier.disabled = at < 1;
    later.disabled = at < 0 || at >= pins.length - 1;
    launch.disabled = !item.ready;
    launch.textContent = item.kind === "link" ? "새 탭에서 열기" : item.kind === "file" ? "열기" : "실행";
  }

  function drawResults(keep = false) {
    const previousId = keep ? results[selected]?.id : undefined;
    const query = normalized(input.value);
    const ranks = new Map(pins.map((id, index) => [id, index]));
    const available = catalogState === "ready" ? items : [];
    results = available.filter(item => filter === "all" || item.kind === filter)
      .map(item => [item, score(item, query)])
      .filter(([, rank]) => rank >= 0)
      .sort(([a, rankA], [b, rankB]) => rankA - rankB
        || (ranks.get(a.id) ?? PIN_LIMIT) - (ranks.get(b.id) ?? PIN_LIMIT))
      .map(([item]) => item);
    for (const chip of filters.children) chip.setAttribute("aria-pressed", String(chip.dataset.filter === filter));
    rows = results.map((item, index) => {
      const row = action("", "launcher-result", event => {
        select(index);
        input.focus({ preventScroll: true });
        activate(item, event);
      });
      row.id = "launcher-result-" + index;
      row.tabIndex = -1;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");
      const copy = el("span", "launcher-result-copy");
      copy.append(el("strong", "", item.label), el("small", "", item.url?.host || TYPES[item.kind]));
      const marker = !item.ready ? "사용 불가" : pins.includes(item.id) ? "고정" : "";
      row.append(shortcutIcon(item, listVersion), copy, el("span", "launcher-result-marker", marker));
      return row;
    });
    list.replaceChildren(...rows);
    if (!keep) list.scrollTop = 0;
    select(rows.length ? Math.max(0, results.findIndex(item => item.id === previousId)) : -1, keep);
    const retryFocused = document.activeElement === retry;
    retry.hidden = catalogState !== "failed" && (catalogState !== "loading" || retry.hidden);
    retry.setAttribute("aria-disabled", String(catalogState === "loading"));
    if (retryFocused && retry.hidden) input.focus({ preventScroll: true });
    announceCatalog();
  }

  function setCatalog({ items: listed, invalid: count, version }) {
    if ((version || "") !== listVersion) forgetIcons();
    listVersion = version || "";
    const available = listed.map(item => ({
      ...item, url: item.kind === "link" ? linkURL(item.url) : null,
      terms: [item.label, ...item.aliases].map(normalized),
    }));
    items = available.filter(item => item.kind !== "link" || item.url);
    invalid = count + available.length - items.length;
    catalogState = "ready";
    if (items.length && !invalid) {
      const availableIds = new Set(items.map(item => item.id));
      const retained = pins.filter(id => availableIds.has(id));
      if (retained.length !== pins.length) syncPins(retained);
    }
  }

  function renderCatalog() {
    drawDock();
    if (dialog.open && !composing) {
      drawResults(true);
      if (rows.length) trace();
    }
  }

  async function loadCatalog({ silent = false } = {}) {
    catalogRequest?.abort();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    catalogRequest = controller;
    if (!silent || catalogState !== "ready") {
      catalogState = "loading";
      items = [];
      renderCatalog();
    }
    try {
      const data = await request("", { signal });
      if (controller.signal.aborted || catalogRequest !== controller) return;
      const text = JSON.stringify(data);
      const unchanged = silent && catalogState === "ready" && text === catalogText;
      if (unchanged) return; // Rendered click handlers still reference these catalog items.
      catalogText = text;
      setCatalog(data);
    } catch {
      if (controller.signal.aborted || catalogRequest !== controller) return;
      if (silent && catalogState === "ready") return; // keep showing the last good list
      catalogState = "failed";
    }
    renderCatalog();
  }

  function launchError(item, text) {
    if (dialog.open) announce(text, true);
    else toast(item.label + " · " + text, { error: true });
  }

  async function activate(item, event) {
    if (catalogState !== "ready" || !items.includes(item) || activeRequest || composing
        || !event.isTrusted || !navigator.userActivation.isActive) return;
    const fromDialog = dialog.open;
    const originalSession = session;
    const version = listVersion;
    const sameDialog = () => fromDialog && dialog.open && session === originalSession;
    const revision = viewRevision;
    const controller = item.kind === "link" ? new AbortController() : undefined;
    const pending = { controller, fromDialog, itemId: item.id };
    const sameLinkSelection = () => activeRequest === pending && revision === viewRevision && !composing
      && (fromDialog ? sameDialog() && results[selected]?.id === item.id
        : dock.dataset.open === "true" && !document.querySelector(OVERLAY));
    const originFocus = pointerFocus || null;
    if (!item.ready) {
      launchError(item, item.kind === "file" ? "이 PC에서 파일 열기 설정과 파일 위치를 확인해 주세요."
        : "이 PC에서 프로그램 실행 설정과 설치 상태를 확인해 주세요.");
      return;
    }
    activeRequest = pending;
    // Keep a focused action focusable while its request is pending.
    launch.setAttribute("aria-disabled", "true");
    try {
      if (item.kind === "link") {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]);
        if (fromDialog) announce("링크 등록을 확인하는 중…", false, pending);
        const current = await request("", { signal });
        if (controller.signal.aborted || !sameLinkSelection()) return;
        const approved = current.items.find(entry => entry.id === item.id && entry.kind === "link" && entry.ready);
        const url = approved && linkURL(approved.url);
        if (url?.href !== item.url.href) {
          finishRequest(pending);
          setCatalog(current);
          renderCatalog();
          launchError(item, "링크 등록이 바뀌었어요. 현재 목록에서 다시 선택해 주세요.");
          return;
        }
        if (!navigator.userActivation.isActive) {
          launchError(item, "새 탭을 열려면 링크를 다시 선택해 주세요.");
          return;
        }
        openLinkTab(url, item.id, current.reuse_link_tabs === true);  // the setting as of this very click
        if (fromDialog) dialog.close();
        else if (event.detail > 0 && !dock.contains(originFocus?.target)) restore(originFocus, top);
        return;
      }
      if (fromDialog) announce("Windows에 실행을 요청하는 중…");
      const path = (item.kind === "file" ? "/files/" : "/apps/") + encodeURIComponent(item.id);
      const { ticket } = await request(path + "/ticket", { version });
      const opened = await request(path + "/open", { ticket, version });
      if (sameDialog()) dialog.close();
      else if (!fromDialog && event.detail > 0 && dock.contains(document.activeElement)
          && !dock.contains(originFocus?.target)) restore(originFocus, top);
      toast(item.label + " · " + (opened.activated === "focused" ? "이미 열려 있어서 그 창을 앞으로 가져왔어요."
        : opened.activated === "flashed" ? "이미 열려 있어요. 작업 표시줄에서 확인해 주세요." : "Windows에 실행을 요청했어요."));
    } catch (error) {
      if (item.kind === "link" && (controller.signal.aborted || !sameLinkSelection())) return;
      if (item.kind !== "link" && error.code === "stale") await loadCatalog();
      const text = item.kind === "link" ? "현재 링크 등록을 확인하지 못했어요. 다시 시도해 주세요."
        : error instanceof TypeError ? "실행 요청에 연결하지 못했어요." : error.message;
      if (sameDialog()) announce(text, true);
      else toast(item.label + " · " + text, { error: true });
    } finally {
      finishRequest(pending);
    }
  }

  function open(original) {
    if (document.querySelector(OVERLAY)) return false;
    previous = original || pointerFocus || captureLauncherFocus();
    if (dock.contains(previous?.target)) previous = captureLauncherFocus(handle);
    pointerFocus = null;
    dismissDock();
    pointerInside = false;
    filter = "all";
    input.value = "";
    composing = false;
    undoPins = undefined;
    undo.hidden = true;
    retry.hidden = true;
    session++;
    hideForm(false);
    dialog.showModal();
    input.focus({ preventScroll: true });
    loadCatalog();
    return true;
  }

  function changePins(next) {
    const before = pins;
    if (!syncPins(next)) return;
    undoPins = before;
    undo.hidden = false;
    drawResults(true);
  }

  function disarmRemove() {
    clearTimeout(removeTimer);
    removeArmed = false;
    remove.textContent = "삭제";
  }

  function setFormKind(kind) {
    form.dataset.kind = kind;
    byId("f-exe-hint").textContent = kind === "file" ? "허용한 확장자의 파일 · 전체 경로" : "로컬 고정 드라이브의 .exe 전체 경로";
    for (const button of byId("kinds").children) button.setAttribute("aria-pressed", String(button.dataset.kind === kind));
    formState.kind = kind;
  }

  function showForm(mode, item) {
    formState = { mode, id: item?.id, kind: item?.kind || "link", approvals: {}, browseName: "" };
    form.dataset.mode = mode;
    byId("form-title").textContent = mode === "add" ? "바로가기 추가" : "바로가기 수정";
    byId("f-icon-mode").textContent = item?.manual_icon ? "직접 지정" : "자동 감지";
    fields.label.value = item?.label || "";
    fields.aliases.value = item?.aliases?.join(", ") || "";
    fields.url.value = item?.kind === "link" ? item.url.href : "";
    fields.exe.value = "";
    fields.exe.placeholder = mode === "edit" ? "바꿀 때만 입력 (현재 경로는 표시하지 않아요)" : "";
    formNote.textContent = mode === "add"
      ? "주소를 저장하면 그 주소의 도메인이 허용 목록에 자동으로 들어가요."
      : "";
    formStatus.textContent = "";
    formStatus.classList.remove("is-error");
    formEnable.hidden = true;
    delete formEnable.dataset.gate;
    formSave.disabled = false;
    setFormKind(formState.kind);
    formState.initial = formSnapshot();
    closeArmed = false;
    form.hidden = false;
    dialog.dataset.mode = "form";
    fields.label.focus({ preventScroll: true });
  }

  const formSnapshot = () => JSON.stringify([fields.label.value, fields.aliases.value, fields.url.value, fields.exe.value, formState?.manualIcon, formState?.picked?.shortcut_icon]);
  const formDirty = () => Boolean(formState && !form.hidden && formState.initial !== undefined && formSnapshot() !== formState.initial);

  // Closing the window by shortcut or an outside click never throws away typed input silently: with unsaved input the
  // first attempt only says so, and a second one within a few seconds closes. Not while a file picker or IME is open.
  function requestClose() {
    if (!dialog.open || composing || shortcutComposing || browsingNow) return false;
    if (formDirty() && !closeArmed) {
      closeArmed = true;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => { closeArmed = false; }, 5000);
      formStatus.classList.remove("is-error");
      formStatus.textContent = "저장하지 않은 입력이 있어요. 닫으려면 한 번 더 누르세요.";
      return false;
    }
    closeArmed = false;
    clearTimeout(closeTimer);
    dialog.close();
    return true;
  }

  function hideForm(focus) {
    formState = undefined;
    if (form.hidden) return;
    form.hidden = true;
    delete dialog.dataset.mode;
    if (focus && dialog.open) input.focus({ preventScroll: true });
  }

  function formError(text) {
    formStatus.textContent = text;
    formStatus.classList.add("is-error");
  }

  async function reloadAndSelect(id) {
    await loadCatalog();
    const at = results.findIndex(item => item.id === id);
    if (at >= 0) select(at, true);
  }

  async function saveForm(gate = "", approvedExtension = "") {
    if (!formState || formSave.disabled) return;
    if (gate) formState.approvals[gate] = gate === "allowExtension" ? approvedExtension : true;
    const { approvals } = formState;
    const values = { ...formState, enableApps: approvals.enableApps, allowExtension: approvals.allowExtension === extensionOf(fields.exe.value) ? approvals.allowExtension : "",
      enableFiles: approvals.enableFiles, label: fields.label.value, aliases: fields.aliases.value,
      url: fields.url.value, exe: fields.exe.value };
    const problem = formProblem(values);
    if (problem) {
      formError(problem);
      return;
    }
    const state = formState;
    formSave.disabled = true;
    formEnable.disabled = true;
    try {
      const body = formBody(values);
      if (state.picked?.shortcut_icon && state.picked.kind === state.kind &&
          state.picked.path === (body.path || body.exe)) body.shortcut_icon = state.picked.shortcut_icon;
      if (state.manualIcon !== undefined) body.manual_icon = state.manualIcon;
      const saved = state.mode === "add" ? await write("POST", "", body, listVersion)
        : await write("PATCH", "/" + encodeURIComponent(state.id), body, listVersion);
      hideForm(false);
      let autoResult;
      if (state.manualIcon === null) {
        try { autoResult = await request("/icons/refresh", { body: { id: saved.id } }); }
        catch { autoResult = { kept: 1 }; }
        forgetIcons();
      }
      await reloadAndSelect(saved.id);
      let text = state.mode === "add" ? "바로가기를 추가했어요." : "바로가기를 수정했어요.";
      let full = false;
      if (state.mode === "add" && items.some(item => item.id === saved.id)) {
        if (pins.length < PIN_LIMIT) {
          if (syncPins([...pins, saved.id])) { text += " 도크에 고정했어요."; drawResults(true); }
        } else {
          full = true;
          text += " 도크가 가득 찼어요, 하나를 빼세요.";
        }
      }
      if (autoResult?.kept) text += " 자동 감지에 실패해 기존 자동 아이콘을 유지했어요.";
      announce(text, full);
      input.focus({ preventScroll: true });
    } catch (error) {
      if (formState !== state) return;
      const asks = {
        apps_disabled: ["enableApps", "프로그램 실행이 꺼져 있어요. 이 PC에서 프로그램 실행을 켜고 저장할까요?", "프로그램 실행 켜고 저장"],
        files_disabled: ["enableFiles", "파일 열기가 꺼져 있어요. 이 PC에서 파일 열기를 켜고 저장할까요?", "파일 열기 켜고 저장"],
        extension_unlisted: ["allowExtension", `이 확장자를 허용할까요? ${error.extension || ""} 파일을 등록하고 열 수 있게 돼요.`, "허용하고 저장"],
      }[error.code];
      if (asks) {
        formEnable.dataset.gate = asks[0];
        formEnable.dataset.extension = error.extension || "";
        formEnable.textContent = asks[2];
        formEnable.hidden = false;
        formError(asks[1]);
        formEnable.focus({ preventScroll: true });
      } else if (error.code === "stale") {
        formError(error.message);
        loadCatalog();
      } else {
        formError(error instanceof TypeError ? "저장 요청에 연결하지 못했어요." : error.message);
      }
    } finally {
      formSave.disabled = false;
      formEnable.disabled = false;
    }
  }

  const stemOf = text => text.replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "");

  // A picked or dropped path (or the original of a shortcut) fills the form; the server already checked it.
  function applyPicked(result, hint = "") {
    if (!formState) return;
    if (formState.mode === "edit" && result.kind !== formState.kind) {
      formError(formState.kind === "file" ? "이 항목은 파일이에요. 프로그램은 새 바로가기로 추가해 주세요."
        : "이 항목은 프로그램이에요. 파일은 새 바로가기로 추가해 주세요.");
      return;
    }
    if (formState.mode === "add") setFormKind(result.kind);
    formState.picked = result;
    fields.exe.value = result.path;
    if (formState.mode === "add" && !fields.label.value.trim()) fields.label.value = hint || stemOf(result.path);
    formState.approvals = {};
    formEnable.hidden = true;
    formStatus.classList.remove("is-error");
    formStatus.textContent = result.had_arguments
      ? "바로가기에 붙어 있던 인자는 버리고 원본만 등록해요."
      : result.from_shortcut ? "바로가기가 가리키는 원본을 찾았어요." : "";
  }

  async function browseExe() {
    const browse = byId("f-browse");
    if (!formState || browse.disabled) return;
    const state = formState;
    browse.disabled = true;
    browsingNow = true;
    formStatus.classList.remove("is-error");
    formStatus.textContent = "파일 선택 창을 열었어요. 창이 안 보이면 작업 표시줄을 확인해 주세요.";
    try {
      const body = { kind: state.kind === "file" ? "file" : "app" };
      if (state.browseName) body.name = state.browseName;
      const result = await request("/browse", { body });
      if (formState !== state) return;
      formStatus.textContent = "";
      if (result.path) applyPicked(result, stemOf(state.browseName || ""));
    } catch (error) {
      if (formState === state) formError(error instanceof TypeError ? "파일 선택 요청에 연결하지 못했어요." : error.message);
    } finally {
      browse.disabled = false;
      browsingNow = false;
    }
  }

  const hasFiles = event => Array.from(event.dataTransfer?.types || []).includes("Files");

  async function dropFile(file) {
    if (!dialog.open && !open()) return;
    if (!formState || (formState.mode === "add" && form.hidden)) showForm("add");
    if (!formState) return;
    const state = formState;
    if (/\.lnk$/i.test(file.name)) {
      if (file.size > 65536) {
        formError("바로가기 파일이 너무 커요. (64KB 이하만 읽어요)");
        return;
      }
      formStatus.classList.remove("is-error");
      formStatus.textContent = "바로가기의 원본을 찾는 중…";
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
        const result = await request("/resolve-lnk", { body: { lnk: btoa(binary) } });
        if (formState === state) applyPicked(result, stemOf(file.name));
      } catch (error) {
        if (formState === state) formError(error instanceof TypeError ? "바로가기 읽기 요청에 연결하지 못했어요." : error.message);
      }
      return;
    }
    // A browser never reveals where a dropped file lives, so the path has to come from the picker or the clipboard.
    if (state.mode === "add") setFormKind(/\.exe$/i.test(file.name) ? "app" : "file");
    if (state.mode === "add" && !fields.label.value.trim()) fields.label.value = stemOf(file.name);
    state.browseName = file.name;
    if (/\.appref-ms$/i.test(file.name) && state.kind === "file") {
      await browseExe();
      return;
    }
    formStatus.classList.remove("is-error");
    formStatus.textContent = "브라우저가 끌어온 파일의 위치를 알려주지 않아요. ‘찾아보기…’에서 같은 파일을 고르거나, "
      + "탐색기에서 파일을 선택하고 Ctrl+Shift+C로 복사한 경로를 붙여넣어 주세요.";
  }

  function acceptDrops(target) {
    target.addEventListener("dragover", event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      target.classList.add("is-dropping");
    });
    target.addEventListener("dragleave", event => {
      if (!target.contains(event.relatedTarget)) target.classList.remove("is-dropping");
    });
    target.addEventListener("drop", event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      target.classList.remove("is-dropping");
      const file = event.dataTransfer.files[0];
      if (file) dropFile(file);
    });
  }
  for (const target of [dock, top, dialog]) acceptDrops(target);
  document.addEventListener("dragover", event => {
    // Carrying a file toward the bottom edge brings the dock up so it can be dropped on.
    if (hasFiles(event) && event.clientY >= window.innerHeight - 48 && dock.dataset.open !== "true"
        && !document.querySelector(OVERLAY)) showDock();
  });

  async function removeSelected() {
    const item = results[selected];
    if (!item) return;
    if (!removeArmed) {
      removeArmed = true;
      remove.textContent = "정말 삭제";
      announce("한 번 더 누르면 “" + item.label + "”을(를) 삭제해요.");
      removeTimer = setTimeout(() => { disarmRemove(); announceCatalog(); }, 4000);
      return;
    }
    disarmRemove();
    remove.disabled = true;
    try {
      await write("DELETE", "/" + encodeURIComponent(item.id), undefined, listVersion);
      if (pins.includes(item.id)) syncPins(pins.filter(id => id !== item.id));
      await loadCatalog();
      announce("바로가기를 삭제했어요.");
      input.focus({ preventScroll: true });
    } catch (error) {
      if (error.code === "stale") await loadCatalog();
      announce(error instanceof TypeError ? "삭제 요청에 연결하지 못했어요." : error.message, true);
    } finally {
      remove.disabled = false;
    }
  }

  const iconUpdates = new BroadcastChannel("mi.launcher.icons");
  iconUpdates.addEventListener("message", () => {
    forgetIcons();
    renderCatalog();
  });
  byId("refresh-icons").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    announce("아이콘을 확인하는 중…");
    try {
      const counts = await request("/icons/refresh", { body: {} });
      iconUpdates.postMessage("refresh");
      forgetIcons();
      await loadCatalog();
      announce(`아이콘 갱신 ${counts.updated}개 · 감지 실패 ${counts.kept}개 · 건너뜀 ${counts.skipped}개`);
    } catch (error) {
      announce(error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  byId("f-auto").addEventListener("click", () => {
    formState.manualIcon = null;
    byId("f-icon-mode").textContent = "저장 시 자동 감지";
  });
  byId("f-icon").addEventListener("click", async () => {
    if (browsingNow) return;
    const state = formState;
    browsingNow = true;
    try {
      const result = await request("/browse", { body: { kind: "icon" } });
      if (state === formState && result.manual_icon) {
        state.manualIcon = result.manual_icon;
        byId("f-icon-mode").textContent = "직접 지정 · " + stemOf(result.manual_icon.path);
      }
    } catch (error) {
      if (state === formState) formError(error.message);
    } finally {
      browsingNow = false;
    }
  });
  add.addEventListener("click", () => showForm("add"));
  edit.addEventListener("click", () => {
    const item = results[selected];
    if (item) showForm("edit", item);
  });
  remove.addEventListener("click", removeSelected);
  byId("kinds").addEventListener("click", event => {
    const button = event.target.closest("button[data-kind]");
    if (button && formState?.mode === "add") setFormKind(button.dataset.kind);
  });
  byId("f-cancel").addEventListener("click", () => hideForm(true));
  formEnable.addEventListener("click", () => saveForm(formEnable.dataset.gate, formEnable.dataset.extension));
  form.addEventListener("submit", event => {
    event.preventDefault();
    saveForm();
  });

  top.addEventListener("click", () => open());
  for (const surface of [dock, top]) {
    surface.addEventListener("pointerdown", () => { pointerFocus = captureLauncherFocus(); });
    surface.addEventListener("pointerup", () => { setTimeout(() => { pointerFocus = null; }, 0); });
    surface.addEventListener("pointercancel", () => { pointerFocus = null; });
  }
  function hoverAllowed() {
    return pointerMayOpen(document, shortcutComposing);
  }

  function updateDockHover(closeDelay = 260) {
    if (edgeInside || pointerInside) {
      clearTimeout(dockTimer);
      dockTimer = undefined;
      if (dock.dataset.open === "true" || hoverTimer) return;
      hoverTimer = setTimeout(() => {
        hoverTimer = undefined;
        if ((edgeInside || pointerInside) && hoverAllowed()) showDock();
      }, 120);
    } else {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
      if (dock.dataset.open !== "true" || dockTimer) return;
      dockTimer = setTimeout(() => {
        dockTimer = undefined;
        if (!dock.contains(document.activeElement)) dismissDock();
      }, closeDelay);
    }
  }

  document.addEventListener("pointermove", event => {
    const inEdge = event.pointerType === "mouse" && !event.buttons
      && event.clientY >= window.innerHeight - BOTTOM_EDGE && event.clientY < window.innerHeight
      && hoverAllowed();
    const atLastRow = inEdge && event.clientY >= window.innerHeight - 1;
    // A fullscreen pointer can reach the last visible row without ever leaving the document.
    if (!atLastRow) openedAtLastRow = false;
    else if (event.movementY > 0 && dock.dataset.open !== "true") {
      showDock();
      openedAtLastRow = true;
    }
    if (edgeInside === inEdge) return;
    edgeInside = inEdge;
    updateDockHover();
  }, { passive: true });
  document.documentElement.addEventListener("pointerleave", event => {
    edgeInside = pointerInside = false;
    const crossedBottom = event.pointerType === "mouse" && !event.buttons
      && event.clientY >= window.innerHeight
      && event.clientX >= 0 && event.clientX < window.innerWidth;
    const allowBottomReturn = crossedBottom && (openedAtLastRow || dock.dataset.open !== "true") && hoverAllowed();
    openedAtLastRow = false;
    if (allowBottomReturn) {
      // A fast exit can skip the edge strip or end before its hover delay.
      showDock();
      // A child pointerleave can already have scheduled the shorter close.
      clearTimeout(dockTimer);
      dockTimer = undefined;
      updateDockHover(500);
    } else {
      updateDockHover();
    }
  });
  dock.addEventListener("pointerenter", event => {
    if (event.pointerType === "touch" || event.buttons || !hoverAllowed()) return;
    pointerInside = true;
    updateDockHover();
  });
  dock.addEventListener("pointerleave", () => {
    pointerInside = false;
    updateDockHover();
  });
  document.addEventListener("pointerdown", event => {
    if (!dock.contains(event.target)) dismissDock();
  }, true);
  document.addEventListener("focusin", event => {
    if (event.target.closest?.(EDITING)) dismissDock();
  });
  dock.addEventListener("focusout", event => {
    if (!drawingDock && !dock.contains(event.relatedTarget) && !pointerInside && !edgeInside) dismissDock();
  });
  window.addEventListener("hashchange", dismissDock);
  window.addEventListener("blur", () => {
    edgeInside = pointerInside = false;
    dismissDock();
  });
  dock.addEventListener("keydown", event => {
    if (event.key !== "Escape" || dock.dataset.open !== "true") return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    dismissDock();
  });
  handle.addEventListener("click", () => {
    if (dock.dataset.open === "true") open();
    else showDock();
  });

  for (const [id, label] of FILTERS) {
    const chip = action(label, "launcher-filter", () => {
      filter = id;
      drawResults();
      if (rows.length) trace();
    });
    chip.dataset.filter = id;
    filters.append(chip);
  }
  byId("close").addEventListener("click", () => dialog.close());
  byId("f-browse").addEventListener("click", browseExe);
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Escape" || composing || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!form.hidden) hideForm(true);
    else dialog.close();
  });
  dialog.addEventListener("cancel", event => {
    if (composing || !form.hidden) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    hideForm(false);
    clearTimeout(scanTimer);
    scanning?.cancel();
    if (dock.dataset.open !== "true") invalidateView();
    if (!dock.contains(document.activeElement) && !document.querySelector("dialog[open]")) restore(previous, top);
    previous = null;
  });
  input.addEventListener("input", event => {
    if (!composing && !event.isComposing) {
      drawResults();
      if (rows.length) trace();
    }
  });
  input.addEventListener("compositionstart", () => {
    composing = true;
    clearTimeout(scanTimer);
    scanning?.cancel();
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    drawResults();
    if (rows.length) trace();
  });
  input.addEventListener("keydown", event => {
    if (composing || event.isComposing || event.keyCode === 229 || !rows.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      select(Math.max(0, Math.min(rows.length - 1, selected + (event.key === "ArrowDown" ? 1 : -1))), true);
      trace();
    } else if (event.key === "Enter" && !event.repeat) {
      event.preventDefault();
      activate(results[selected], event);
    }
  });
  launch.addEventListener("click", event => activate(results[selected], event));
  retry.addEventListener("click", () => {
    if (catalogState === "failed") loadCatalog();
  });
  pin.addEventListener("click", () => {
    const item = results[selected];
    if (!item) return;
    if (pins.includes(item.id)) changePins(pins.filter(id => id !== item.id));
    else if (pins.length < PIN_LIMIT) changePins([...pins, item.id]);
    else announce("최대 6개까지 고정할 수 있어요. 하나를 해제해 주세요.", true);
  });
  function movePin(step) {
    const at = pins.indexOf(results[selected]?.id);
    if (at < 0 || at + step < 0 || at + step >= pins.length) return;
    const next = [...pins];
    [next[at], next[at + step]] = [next[at + step], next[at]];
    changePins(next);
    if (document.activeElement === document.body || document.activeElement.disabled) pin.focus();
  }
  earlier.addEventListener("click", () => movePin(-1));
  later.addEventListener("click", () => movePin(1));
  undo.addEventListener("click", () => {
    if (!undoPins || !syncPins(undoPins)) return;
    undoPins = undefined;
    undo.hidden = true;
    drawResults(true);
    (detail.hidden ? input : pin).focus();
  });
  document.addEventListener("compositionstart", () => { shortcutComposing = true; }, true);
  document.addEventListener("compositionend", () => { shortcutComposing = false; }, true);
  window.addEventListener("blur", () => { shortcutComposing = false; });
  form.addEventListener("input", () => { closeArmed = false; });
  dialog.addEventListener("pointerdown", event => {
    if (event.target !== dialog || event.button !== 0) return;
    const box = dialog.getBoundingClientRect();
    const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) requestClose();   // the backdrop belongs to the dialog element; clicks beside the window land here
  });
  document.addEventListener("keydown", event => {
    if (dialog.open && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && !event.repeat
        && (event.code === "Space" || event.key === " ") && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();  // Ctrl+Space toggles: it closes the window it opened, even from the search box
      requestClose();
      return;
    }
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.repeat
        || (event.code !== "Space" && event.key !== " ") || event.defaultPrevented
        || shortcutComposing || event.isComposing || event.keyCode === 229
        || event.target.isContentEditable || event.target.closest?.(EDITING)
        || event.composedPath().some(node => node.matches?.("[role=menu]"))) return;
    if (open()) event.preventDefault();
  });

  setDock(false);
  drawDock();
  setTimeout(warm, 0);
  return open;
}
