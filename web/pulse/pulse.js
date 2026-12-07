const $ = (id) => document.getElementById(id);
const send = (type, data = {}) => window.chrome.webview.postMessage({ type, ...data });
const glyphs = {
  back: "M15 18l-6-6 6-6M9 12h12",
  home: "M3 10l9-7 9 7v10h-6v-6H9v6H3z",
  today: "M5 3h14v18H5zM8 7h8M8 11h8M8 15h5",
  structure: "M12 3v5M5 8h14M5 8v5M19 8v5M2 13h6v7H2zM16 13h6v7h-6z",
  recent: "M4 4h16v16H4zM8 8h8M8 12h8M8 16h5",
  search: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M15 15l6 6",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2",
  memo: "M12 4v16M4 12h16",
  alerts: "M4 4h16v16H4zM4 10h16M10 4v16M4 15h16",
};
function icon(key) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", glyphs[key] || glyphs.recent);
  svg.append(path);
  return svg;
}
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function button(text, fn, cls, key = text) {
  const node = el("button", cls, text);
  node.dataset.focusKey = key;
  node.onclick = fn;
  return node;
}
function group(target, signature, render) {
  const serialized = JSON.stringify(signature);
  if (target.dataset.signature === serialized) return;
  const focused = target.contains(document.activeElement) && document.activeElement.dataset.focusKey;
  target.dataset.signature = serialized;
  target.replaceChildren(...render());
  if (focused) [...target.querySelectorAll("[data-focus-key]")]
    .find((node) => node.dataset.focusKey === focused)?.focus({ preventScroll: true });
}

const routes = ["activity", "search", "recent", "memo", "settings", "optionsPanel"];
const stack = [];
let route = "activity";
let focusMode = false;
let filter = "all";
let selected = 0;
let current = {};
let composition = false;
let compositionCommit;
let saveAfterComposition = false;
let toastTimer;
let pointerSnapshot;
const surface = $("surface");
const widget = $("widget");
const draft = $("draft");
const query = $("query");

function snapshot() {
  const node = document.activeElement;
  return { route, node, scroll: surface.scrollTop,
    selection: typeof node.selectionStart === "number" ? [node.selectionStart, node.selectionEnd, node.selectionDirection] : null };
}
function restore(entry) {
  surface.scrollTop = entry.scroll;
  if (entry.node.isConnected) {
    entry.node.focus({ preventScroll: true });
    if (entry.selection) entry.node.setSelectionRange(...entry.selection);
  }
}
document.addEventListener("pointerdown", () => { pointerSnapshot = snapshot(); }, true);
document.addEventListener("pointerup", () => { setTimeout(() => { pointerSnapshot = null; }, 0); }, true);
function activePanel(next) {
  route = next;
  for (const view of routes) $(view).hidden = view !== next;
  $("back").hidden = !stack.length;
}
function expand(expanded) {
  widget.classList.toggle("mini", !expanded);
  $("toggle").setAttribute("aria-expanded", String(expanded));
  $("arrow").setAttribute("d", expanded ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6");
}
function navigate(next) {
  expand(true);
  if (route !== next) {
    const saved = stack.findIndex((entry) => entry.route === next);
    if (saved >= 0) {
      const [entry] = stack.splice(saved);
      activePanel(next);
      restore(entry);
      return;
    }
    stack.push(pointerSnapshot || snapshot());
    activePanel(next);
    surface.scrollTop = 0;
  }
  if (next === "memo") draft.focus({ preventScroll: true });
  else if (next === "search") query.focus({ preventScroll: true });
  else $(next).querySelector("button, input, summary")?.focus({ preventScroll: true });
}
function back() {
  const entry = stack.pop();
  if (entry) {
    activePanel(entry.route);
    restore(entry);
  } else expand(false);
}
function shortcut(key) {
  const next = { memo: "memo", search: "search", recent: "recent", alerts: "activity" }[key];
  if (next) {
    navigate(next);
    send(next === "search" ? "search" : next, next === "search" ? { query: query.value } : {});
  } else send("shortcut", { key });
}
function commandRow(item, fn, active = false) {
  const row = button(null, fn, active ? "cmdrow active" : "cmdrow", item.id || item.path || item.key);
  const svg = el("span", "cmdicon");
  svg.append(icon(item.key));
  const labels = el("span");
  labels.append(el("strong", null, item.label), el("small", null, item.hint));
  row.append(svg, labels, el("span", "spacer"));
  if (active) row.append(el("span", "key", "↵"));
  return row;
}
function searchItems() {
  const value = query.value.trim().toLowerCase();
  const commands = (current.commands || []).filter((item) =>
    (item.key + " " + item.label + " " + item.hint).toLowerCase().includes(value));
  return [...commands, ...(current.searchQuery === value ? current.search || [] : [])];
}
function runItem(item) {
  if (item.target) send("target", { target: item.target });
  else shortcut(item.key);
}
function renderSearch() {
  const items = searchItems();
  selected = Math.max(0, Math.min(selected, items.length - 1));
  group($("results"), [items, selected], () => items.length
    ? items.map((item, index) => commandRow(item, () => runItem(item), selected === index))
    : [el("div", "empty", "검색 결과 없음")]);
}
function renderAlerts() {
  const alerts = current.alerts || [];
  const counts = alertCounts(alerts);
  group($("counts"), counts, () => counts.map(([className, label, count]) => {
    const span = el("span", className);
    span.title = label;
    span.append(el("i", "dot " + className), document.createTextNode(count));
    return span;
  }));
  const open = new Set([...$("alerts").querySelectorAll("details[open]")].map((node) => node.dataset.cell));
  group($("alerts"), [alerts, filter, focusMode, current.paired, current.connected], () => {
    if (filter === "lot") return [el("div", "empty", "Lot Watch 미연결")];
    const nodes = [];
    for (const [label, levels] of [["ACTION REQUIRED", ["risk", "action"]], ["IN PROGRESS", ["wait"]]]) {
      const rows = alerts.filter((alert) => levels.includes(alert.level) && (!focusMode || alert.level === "risk"));
      if (!rows.length) continue;
      const header = el("div", "section", label + " " + rows.length);
      header.append(el("span", "rule"));
      nodes.push(header);
      for (const alert of rows) {
        const details = el("details");
        details.dataset.cell = alert.target.evaluation_id + ":" + alert.target.cell_id;
        details.open = open.has(details.dataset.cell);
        const row = el("summary", "row");
        row.dataset.focusKey = details.dataset.cell;
        const labels = el("div", "main");
        const title = el("div", "rtitle");
        title.append(el("strong", null, alert.identity), el("span", alert.level, alert.title));
        labels.append(title, el("div", "meta", alert.meta));
        row.append(el("i", "dot " + alert.level), labels, el("span", "age", alert.age), el("span", "chev", "›"));
        const detail = el("div", "detail", alert.meta);
        detail.append(el("br"), button("평가 셀 열기", () => send("target", { target: alert.target })));
        details.append(row, detail);
        nodes.push(details);
      }
    }
    if (!nodes.length) nodes.push(el("div", "empty", "확인할 평가 알림이 없어요."));
    if (!current.paired) nodes.push(button("브라우저 연결", () => shortcut("home"), "cmdrow"));
    return nodes;
  });
}
function alertCounts(alerts) {
  return [["risk", "조치 필요", alerts.filter((item) => item.level === "risk").length],
    ["action", "대기 확인", alerts.filter((item) => item.level === "action").length],
    ["wait", "대기", alerts.filter((item) => item.level === "wait").length]];
}
function renderRecent() {
  group($("visits"), [current.visits, current.paired], () => {
    const visits = current.visits || [];
    if (!visits.length) return [el("div", "empty", current.paired ? "최근 작업이 없어요." : "Planner 브라우저를 연결해 주세요."),
      ...(!current.paired ? [button("브라우저 연결", () => shortcut("home"), "cmdrow")] : [])];
    return visits.map((item) => {
      const row = commandRow(item, () => runItem(item));
      if (item.unavailable) row.disabled = true;
      return row;
    });
  });
}
function renderSettings() {
  const prefs = current.preferences;
  if (!prefs) return;
  const change = (key, value) => send("preference", { key, value });
  function checkbox(text, key, value, execute, disabled = false) {
    const label = el("label");
    const input = el("input");
    input.type = "checkbox";
    input.checked = value;
    input.disabled = disabled;
    input.dataset.focusKey = key;
    input.onchange = () => execute(input.checked);
    label.append(input, document.createTextNode(text));
    return label;
  }
  function choices(label, key, options) {
    const details = el("details", "pref-choice");
    const summary = el("summary", "prefrow control", label);
    summary.dataset.focusKey = key;
    summary.append(el("span", "key", String(options.find(([value]) => value === prefs[key])?.[1] ?? prefs[key])));
    details.append(summary);
    const list = el("div", "tabs");
    for (const [value, text] of options) {
      const item = button(String(text), () => change(key, value), value === prefs[key] ? "tab sel" : "tab");
      item.setAttribute("aria-pressed", String(value === prefs[key]));
      list.append(item);
    }
    details.append(list);
    return details;
  }
  function opacity() {
    const row = el("label", "prefrow control", "불투명도");
    const input = el("input");
    input.type = "range";
    input.min = "75";
    input.max = "100";
    input.value = prefs.opacity;
    input.dataset.focusKey = "opacity";
    input.onchange = () => change("opacity", input.value);
    const reading = el("span", "key", prefs.opacity + "%");
    input.oninput = () => { reading.textContent = input.value + "%"; };
    row.append(input, reading);
    return row;
  }
  group($("pinOptions"), [prefs.defaults, current.pinOptions], () => {
    return current.pinOptions.map((item) => {
      const index = prefs.defaults.indexOf(item.key);
      const row = el("div", "prefrow");
      row.append(checkbox(item.label, item.key, index >= 0, (checked) => send("pin", { key: item.key, checked })),
        el("span", "spacer"));
      if (index >= 0) {
        const up = button("↑", () => send("move", { key: item.key, offset: -1 }), null, item.key + "-up");
        const down = button("↓", () => send("move", { key: item.key, offset: 1 }), null, item.key + "-down");
        up.disabled = index === 0;
        down.disabled = index === prefs.defaults.length - 1;
        up.title = "위로";
        down.title = "아래로";
        row.append(up, down);
      }
      return row;
    });
  });
  group($("optionsBody"), [prefs, current.visits], () => {
    const toggles = [["항상 위", "topmost"], ["평가 알림 표시", "alerts"], ["전역 키로 빠른 메모", "hotkey"]];
    const nodes = [
      choices("표시 수", "limit", [1, 2, 3, 4, 5, 6].map((item) => [item, item])),
      choices("위치", "position", Object.entries(current.positions)),
      opacity(),
      ...toggles.map(([label, key]) => {
        const row = el("div", "prefrow");
        row.append(checkbox(label, key, prefs[key], (checked) => change(key, checked)));
        return row;
      }),
      choices("전역 키", "key", current.keys.map((key) => [key, key])),
      el("div", "prefinfo", "Ctrl+Space는 한글 입력기 및 Excel 열 선택과 충돌할 수 있어요."),
    ];
    for (const item of current.visits || []) {
      if (item.target?.kind === "note") nodes.push(button(item.label + " 고정", () => send("addPin", { target: item.target }), "cmdrow"));
    }
    return nodes;
  });
}
function renderMemo(memo) {
  if (!memo) return;
  if (memo.reset && draft.value !== memo.text) draft.value = memo.text;
  draft.readOnly = memo.locked || acknowledgedFlush;
  $("memoDate").textContent = memo.date;
  $("memoStatus").textContent = memo.status;
  $("saveMemo").textContent = memo.action;
  $("saveMemo").disabled = memo.busy;
  $("preview").textContent = memo.preview ?? "확인 대기 중";
  if (memo.review && !currentPreviewReview) $("journalPreview").open = true;
  currentPreviewReview = memo.review;
}

let currentPreviewReview = false;
let flushTicket = null;
let acknowledgedFlush = false;

function acknowledgeDraft() {
  if (!flushTicket || composition || compositionCommit !== undefined || acknowledgedFlush) return;
  acknowledgedFlush = true;
  draft.readOnly = true;
  send("draftFlushed", { ticket: flushTicket, text: draft.value });
}

$("searchIcon").append(icon("search"));
$("prefs").append(icon("settings"));
$("prefs").onclick = () => { navigate("settings"); send("recent"); };
$("options").onclick = () => navigate("optionsPanel");
$("pair").onclick = () => send("target", { target: { kind: "connect" } });
$("defaults").onclick = () => send("defaults");
$("quit").onclick = () => send("quit");
$("toggle").onclick = () => expand(widget.classList.contains("mini"));
$("focus").onclick = () => {
  focusMode = !focusMode;
  $("focus").classList.toggle("focusOn", focusMode);
  $("focus").setAttribute("aria-pressed", focusMode);
  renderAlerts();
};
for (const node of document.querySelectorAll("[data-back]")) {
  node.onclick = () => route === "memo" ? $("cancelMemo").click() : back();
}
for (const node of document.querySelectorAll("[data-action]")) node.onclick = () => shortcut(node.dataset.action);
for (const node of document.querySelectorAll("[data-filter]")) node.onclick = () => {
  filter = node.dataset.filter;
  for (const tab of document.querySelectorAll("[data-filter]")) tab.classList.toggle("sel", tab === node);
  renderAlerts();
};
$("cancelMemo").onclick = () => send("cancelMemo");
$("saveMemo").onclick = () => {
  if (composition || flushTicket) return;
  if (compositionCommit !== undefined) {
    saveAfterComposition = true;
    return;
  }
  draft.readOnly = true;
  send("saveMemo", { text: draft.value });
};
function settleComposition() {
  clearTimeout(compositionCommit);
  // A final input can follow compositionend. Keep the textarea writable through delivery.
  compositionCommit = setTimeout(() => {
    compositionCommit = undefined;
    acknowledgeDraft();
    const save = saveAfterComposition;
    saveAfterComposition = false;
    if (save && route === "memo") $("saveMemo").click();
  }, 32);
}
draft.addEventListener("compositionstart", () => {
  clearTimeout(compositionCommit);
  compositionCommit = undefined;
  saveAfterComposition = false;
  composition = true;
});
draft.addEventListener("compositionend", () => {
  composition = false;
  settleComposition();
});
draft.oninput = () => {
  send("draft", { text: draft.value });
  if (compositionCommit !== undefined) settleComposition();
};
query.oninput = () => { selected = 0; renderSearch(); send("search", { query: query.value }); };
query.onkeydown = (event) => {
  if (event.isComposing) return;
  const items = searchItems();
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    selected += event.key === "ArrowDown" ? 1 : -1;
    renderSearch();
    $("results").querySelector(".active")?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && items[selected]) {
    event.preventDefault();
    runItem(items[selected]);
  }
};
document.addEventListener("keydown", (event) => {
  if (event.isComposing || composition || flushTicket) return;
  if (event.ctrlKey && (event.code === "Space" || event.key === " ")) {
    event.preventDefault();
    if (!event.repeat) {
      if (route === "search") back();
      else shortcut("search");
    }
  } else if (route === "memo" && event.ctrlKey && event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat) $("saveMemo").click();
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (route === "memo") $("cancelMemo").click();
    else back();
  }
});
document.addEventListener("click", (event) => {
  if (flushTicket) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
window.chrome.webview.addEventListener("message", ({ data }) => {
  if (data.type === "flushDraft") {
    flushTicket = data.ticket;
    acknowledgedFlush = false;
    saveAfterComposition = false;
    acknowledgeDraft();
    return;
  }
  if (data.type === "resumeDraft") {
    if (flushTicket === data.ticket) {
      flushTicket = null;
      acknowledgedFlush = false;
      draft.readOnly = !!current?.memo?.locked;
    }
    return;
  }
  if (data.first) {
    document.documentElement.style.setProperty("--available", Math.max(115, screen.availHeight - 165) + "px");
    lastBounds = "";
  }
  current = data;
  $("status").textContent = data.status || "";
  group($("pins"), data.pins, () => (data.pins || []).map((item) => {
    const pin = button(null, () => shortcut(item.key), "qbtn", item.key);
    pin.title = item.label;
    pin.append(icon(item.key), el("span", null, item.key === "home" ? "MI Planner" : item.label));
    return pin;
  }));
  renderAlerts();
  renderRecent();
  renderSearch();
  renderSettings();
  renderMemo(data.memo);
  if (data.action === "memo") navigate("memo");
  if (data.action === "recent") shortcut("recent");
  if (data.action === "search") shortcut("search");
  if (data.action === "memo-return" && route === "memo") back();
  if (data.toast) {
    const toast = $("toast");
    toast.textContent = data.toast.message;
    toast.onclick = () => {
      shortcut("alerts");
      filter = "all";
      focusMode = false;
      $("focus").classList.remove("focusOn");
      $("focus").setAttribute("aria-pressed", "false");
      for (const tab of document.querySelectorAll("[data-filter]")) tab.classList.toggle("sel", tab.dataset.filter === "all");
      renderAlerts();
      const detail = [...$("alerts").querySelectorAll("details")].find((node) => node.dataset.cell === data.toast.cell);
      if (detail) {
        detail.open = true;
        detail.scrollIntoView({ block: "nearest" });
        detail.querySelector("summary").focus({ preventScroll: true });
      }
      toast.hidden = true;
    };
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 3600);
  }
  if (!data.preferences.alerts) $("toast").hidden = true;
  fit();
  if (data.first) send("pageReady");
});
let lastBounds = "";
function fit() {
  const rect = widget.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(widget).borderTopLeftRadius);
  const bounds = [Math.ceil(rect.width), Math.ceil(rect.height), Math.round(radius)];
  if (lastBounds !== bounds.join()) {
    lastBounds = bounds.join();
    document.body.style.backgroundSize = bounds[0] + "px " + bounds[1] + "px";
    send("fit", { width: bounds[0], height: bounds[1], radius: bounds[2] });
  }
}
new ResizeObserver(fit).observe(widget);
widget.addEventListener("transitionend", (event) => {
  if (event.target === widget && event.propertyName === "width") fit();
});
