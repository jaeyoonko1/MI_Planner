import { api } from "./api.js";
import { setLeaveGuard } from "./leaveguard.js";
import { button, confirmSheet, openSheet } from "./sheet.js";
import { el, skeleton } from "./ui.js";

const WIDTH = 210, HEIGHT = 150, MAX_COORD = 9000;
const KINDS = { page: "문서", image: "이미지", text: "텍스트" };
const clamp = n => Math.min(MAX_COORD, Math.max(0, Math.round(n)));
const svgNS = "http://www.w3.org/2000/svg";
let markerSequence = 0;

function svg(tag, attrs = {}) {
  const node = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

export function mountCanvasButton(anchor, page, onOpen) {
  if (page.meta.type !== "note" || !page.meta.page_uid) return;
  if (!document.getElementById("page-canvas-css")) {
    const style = el("link");
    style.id = "page-canvas-css";
    style.rel = "stylesheet";
    style.href = "/css/canvas.css";
    document.head.append(style);
  }
  const launcher = button("캔버스", "sm canvas-launch", () => openCanvas(anchor, page, onOpen));
  const after = anchor.nextElementSibling?.classList.contains("page-graph") ? anchor.nextElementSibling : anchor;
  after.after(launcher);
}

function pickSource(kind, onPick) {
  let busy = false;
  const modal = openSheet({ title: kind === "image" ? "원본 이미지 선택" : "참조할 문서 선택", canClose: () => !busy });
  const panel = el("div", "canvas-pick");
  const query = el("input");
  query.type = "search";
  query.placeholder = "문서 이름 또는 경로";
  query.setAttribute("aria-label", "원본 문서 찾기");
  const info = el("p", "canvas-feedback");
  info.setAttribute("role", "status");
  const choices = el("div", "canvas-pick-list");
  panel.append(query, info, choices);
  modal.body.append(panel);
  const close = button("닫기", "", modal.close);
  modal.foot.append(close);
  let pages = [];
  query.addEventListener("input", paintPages);
  query.focus();

  function paintPages() {
    const prefix = query.value.trim().toLocaleLowerCase();
    const matches = pages.filter(item => (item.title + " " + item.path).toLocaleLowerCase().includes(prefix));
    info.textContent = matches.length > 60 ? "검색어를 입력하면 더 많은 문서를 찾을 수 있어요." : "";
    choices.replaceChildren(...matches.slice(0, 60).map(item => button(item.path, "sm", async () => {
      if (busy || !modal.dlg.open) return;
      busy = close.disabled = query.disabled = true;
      try {
        const source = await api.canvasSource(item);
        if (kind === "page") {
          onPick(source);
          modal.close();
          return;
        }
        const names = await api.canvasImages(source);
        info.textContent = names.length ? source.path : "이 문서에 사용할 수 있는 이미지 첨부가 없어요.";
        choices.replaceChildren(button("다른 문서 선택", "sm", () => { paintPages(); query.focus(); }));
        for (const name of names) {
          const option = button(name, "sm canvas-pick-image", () => {
            if (!modal.dlg.open) return;
            onPick(source, name);
            modal.close();
          });
          const thumbnail = el("img");
          thumbnail.src = api.canvasImageUrl(source, name);
          thumbnail.alt = "";
          thumbnail.loading = "lazy";
          option.prepend(thumbnail);
          choices.append(option);
        }
      } catch (error) {
        info.textContent = error.message;
      } finally {
        busy = close.disabled = query.disabled = false;
      }
    })));
    if (!matches.length) info.textContent = "일치하는 문서가 없어요.";
  }

  info.textContent = "문서를 불러오는 중…";
  api.pageCandidates().then(candidates => {
    if (!modal.dlg.open) return;
    pages = candidates;
    paintPages();
  }).catch(error => { info.textContent = error.message; });
  return modal.close;
}

function openCanvas(anchor, page, onOpen) {
  const owner = { path: page.path, page_uid: page.meta.page_uid };
  let data, revision, baseline;
  let sources = new Map();
  let selected = null, selectedArrow = null, linking = false, busy = false;
  let nodes = new Map();
  let closePicker;
  const dirty = () => Boolean(data && JSON.stringify(data) !== baseline);
  const observer = new MutationObserver(() => { if (!anchor.isConnected && modal.dlg.open) modal.close(); });
  const modal = openSheet({
    title: "캔버스 · " + page.meta.title, wide: true, canClose: () => !busy && !dirty(),
    onClose() {
      observer.disconnect();
      closePicker?.();
      if (anchor.isConnected) setLeaveGuard(null);
    },
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setLeaveGuard(() => modal.dlg.open && dirty());
  modal.dlg.classList.add("canvas-sheet");
  const marker = "canvas-head-" + ++markerSequence;
  const toolbar = el("div", "canvas-tools");
  const status = el("p", "canvas-feedback");
  status.setAttribute("role", "status");
  const viewport = el("div", "canvas-viewport");
  viewport.tabIndex = 0;
  viewport.setAttribute("aria-label", "캔버스 작업 공간");
  const stage = el("div", "canvas-stage");
  const arrows = svg("svg", { class: "canvas-arrows", "aria-label": "연결 화살표" });
  const cards = el("div", "canvas-cards");
  stage.append(arrows, cards);
  viewport.append(stage);
  modal.body.append(toolbar, status, viewport);

  const add = Object.entries(KINDS).map(([kind, name]) => button(name + " 추가", "sm", () => {
    if (kind === "text") addCard({ kind, text: "" });
    else closePicker = pickSource(kind, (source, name) => {
      sources.set(source.page_uid, source);
      const { path, page_uid } = source;
      addCard({ kind, path, page_uid, ...(kind === "image" ? { name } : {}) });
    });
  }));
  const connect = button("화살표 연결", "sm", () => {
    linking = !linking;
    if (linking) selectedArrow = null;
    updateUI();
  });
  const remove = button("선택 삭제", "sm", removeSelection);
  toolbar.append(...add, connect, remove);
  const reload = button("저장본 불러오기", "", () => reset(false));
  const close = button("닫기", "", () => reset(true));
  const save = button("캔버스 저장", "pri", write);
  modal.foot.append(reload, close, save);

  function updateUI(message, error = false) {
    const ready = Boolean(data) && !busy;
    save.disabled = !ready || !dirty();
    close.disabled = reload.disabled = busy;
    for (const control of add) control.disabled = !ready || data.cards.length >= 120;
    connect.disabled = !ready || data.cards.length < 2 || data.edges.length >= 240;
    connect.setAttribute("aria-pressed", String(linking));
    remove.disabled = !ready || (!selected && selectedArrow === null);
    viewport.inert = !ready;
    status.classList.toggle("error", error);
    status.textContent = message ?? (linking
      ? (selected ? "화살표가 향할 카드의 머리글을 고르세요." : "화살표가 시작할 카드의 머리글을 고르세요.")
      : dirty() ? "저장하지 않은 변경이 있어요." : data ? "카드 " + data.cards.length + "개 · 화살표 " + data.edges.length + "개" : "");
    for (const [id, node] of nodes) node.classList.toggle("selected", id === selected);
    for (const [i, edge] of [...arrows.querySelectorAll(".canvas-arrow")].entries()) {
      edge.classList.toggle("selected", i === selectedArrow);
      edge.setAttribute("aria-pressed", String(i === selectedArrow));
    }
  }

  async function load() {
    busy = true;
    if (!data) cards.replaceChildren(skeleton(3));
    updateUI("캔버스를 불러오는 중…");
    let failure = null;
    try {
      const result = await api.canvas(owner);
      ({ canvas: data, revision } = result);
      baseline = JSON.stringify(data);
      sources = new Map(Object.entries(result.sources));
      selected = selectedArrow = null;
      linking = false;
      draw();
    } catch (error) {
      failure = error.message;
      if (!data) cards.replaceChildren();
    } finally {
      busy = false;
      updateUI(failure ?? undefined, Boolean(failure));
    }
  }

  async function write() {
    const saving = JSON.stringify(data);
    busy = true;
    updateUI("저장 중…");
    let message, failed = false;
    try {
      const result = await api.saveCanvas(owner, { revision, canvas: JSON.parse(saving) });
      revision = result.revision;
      baseline = saving;
      message = "캔버스를 저장했어요.";
    } catch (error) {
      failed = true;
      message = error.message + " 편집 내용은 이 화면에 남아 있어요.";
    } finally {
      busy = false;
      updateUI(message, failed);
    }
  }

  async function reset(closing) {
    if (dirty()) {
      const leave = await confirmSheet({
        title: "캔버스 변경을 버릴까요?",
        content: [el("p", "", "마지막에 저장한 캔버스를 사용할 수 있어요.")],
        confirmLabel: "변경 버리기",
        danger: true,
      });
      if (!leave) return;
    }
    if (closing) modal.close();
    else await load();
  }

  function addCard(values) {
    const slot = data.cards.length;
    const card = { ...values, id: crypto.randomUUID().replaceAll("-", ""),
      x: clamp(viewport.scrollLeft + 25 + slot % 3 * 240),
      y: clamp(viewport.scrollTop + 28 + Math.floor(slot / 3) * 172) };
    data.cards.push(card);
    selected = card.id;
    selectedArrow = null;
    linking = false;
    draw();
    const node = nodes.get(card.id);
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
    (node.querySelector("textarea") ?? node.querySelector(".canvas-grip")).focus({ preventScroll: true });
  }

  function removeSelection() {
    if (selected) {
      data.cards = data.cards.filter(card => card.id !== selected);
      data.edges = data.edges.filter(arrow => arrow.source !== selected && arrow.target !== selected);
    } else {
      data.edges.splice(selectedArrow, 1);
    }
    selected = selectedArrow = null;
    linking = false;
    draw();
    updateUI("선택한 요소를 제거했어요. 저장하면 캔버스에 반영돼요.");
  }

  function selectCard(id) {
    if (!linking || !selected) {
      selected = id;
      selectedArrow = null;
      updateUI();
    } else if (id !== selected) {
      const pair = { source: selected, target: id };
      linking = false;
      const existing = data.edges.findIndex(edge => edge.source === pair.source && edge.target === pair.target);
      if (existing === -1) data.edges.push(pair);
      selected = null;
      selectedArrow = existing < 0 ? data.edges.length - 1 : existing;
      drawArrows();
      updateUI();
    }
  }

  function position(node, card) {
    node.style.left = card.x + "px";
    node.style.top = card.y + "px";
  }

  function resizeStage() {
    stage.style.width = Math.max(990, ...data.cards.map(card => card.x + WIDTH + 52)) + "px";
    stage.style.height = Math.max(595, ...data.cards.map(card => card.y + HEIGHT + 52)) + "px";
  }

  function attachGrip(grip, node, card) {
    let drag, moved = false;
    grip.addEventListener("pointerdown", event => {
      moved = false;
      if (event.button !== 0 || linking) return;
      selectCard(card.id);
      drag = { id: event.pointerId, x: card.x, y: card.y, clientX: event.clientX, clientY: event.clientY };
      grip.setPointerCapture(event.pointerId);
    });
    function moveTo(x, y) {
      card.x = clamp(x);
      card.y = clamp(y);
      position(node, card);
      resizeStage();
      drawArrows();
      updateUI();
    }
    grip.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.clientX, dy = event.clientY - drag.clientY;
      moved ||= Math.abs(dx) + Math.abs(dy) > 3;
      if (moved) moveTo(drag.x + dx, drag.y + dy);
    });
    grip.addEventListener("pointerup", () => { drag = null; });
    grip.addEventListener("pointercancel", () => {
      if (drag) moveTo(drag.x, drag.y);
      drag = null;
    });
    grip.addEventListener("click", () => { if (!moved) selectCard(card.id); moved = false; });
    grip.addEventListener("keydown", event => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!delta || linking) return;
      event.preventDefault();
      selectCard(card.id);
      const step = event.shiftKey ? 40 : 10;
      moveTo(card.x + delta[0] * step, card.y + delta[1] * step);
    });
  }

  function drawCard(card) {
    const source = sources.get(card.page_uid);
    const node = el("article", "canvas-card");
    node.dataset.id = card.id;
    position(node, card);
    const title = source ? KINDS[card.kind] + " · " + source.title : KINDS[card.kind];
    const grip = el("button", "canvas-grip", title);
    grip.type = "button";
    grip.title = title + " · 끌기 또는 방향키로 이동";
    attachGrip(grip, node, card);
    const body = el("div", "canvas-card-content");
    if (card.kind === "text") {
      const editor = el("textarea");
      editor.setAttribute("aria-label", "캔버스 메모");
      editor.placeholder = "메모를 입력하세요.";
      editor.maxLength = 3000;
      editor.value = card.text;
      editor.addEventListener("focus", () => { if (!linking) selectCard(card.id); });
      editor.addEventListener("input", () => { card.text = editor.value; updateUI(); });
      body.append(editor);
    } else if (!source) {
      body.append(el("p", "canvas-path", "원본을 찾을 수 없어요."), el("small", "canvas-path", card.path));
    } else if (card.kind === "image") {
      const image = el("img");
      image.alt = source.title + " 첨부 이미지";
      image.src = api.canvasImageUrl(source, card.name);
      image.addEventListener("error", () => image.replaceWith(el("p", "canvas-path", "원본 이미지를 찾을 수 없어요.")));
      body.append(image);
    } else {
      body.append(el("small", "canvas-path", source.path), button("문서 열기", "sm", async () => {
        if (dirty()) { updateUI("문서를 열기 전에 캔버스를 저장해 주세요."); return; }
        await onOpen("canvas", source, () => anchor.isConnected && modal.dlg.open);
        if (!anchor.isConnected) modal.close();
      }));
    }
    node.append(grip, body);
    return node;
  }

  function drawArrows() {
    const defs = svg("defs");
    const head = svg("marker", {
      id: marker, markerWidth: 10, markerHeight: 10, refX: 10, refY: 5, orient: "auto", markerUnits: "userSpaceOnUse",
    });
    head.append(svg("path", { class: "canvas-marker", d: "M0 0 L10 5 L0 10 Z" }));
    defs.append(head);
    arrows.replaceChildren(defs);
    const index = new Map(data.cards.map(card => [card.id, card]));
    for (const [order, edge] of data.edges.entries()) {
      const from = index.get(edge.source), to = index.get(edge.target);
      const dx = to.x - from.x, dy = to.y - from.y;
      const horizontal = Math.abs(dx) * HEIGHT >= Math.abs(dy) * WIDTH;
      const x1 = from.x + (horizontal ? (dx < 0 ? 0 : WIDTH) : WIDTH / 2);
      const y1 = from.y + (horizontal ? HEIGHT / 2 : (dy < 0 ? 0 : HEIGHT));
      const x2 = to.x + (horizontal ? (dx < 0 ? WIDTH : 0) : WIDTH / 2);
      const y2 = to.y + (horizontal ? HEIGHT / 2 : (dy < 0 ? HEIGHT : 0));
      const label = card => sources.get(card.page_uid)?.title ?? (card.text?.trim().slice(0, 32) || KINDS[card.kind]);
      const group = svg("g", { class: "canvas-arrow", tabindex: 0, role: "button",
        "aria-label": label(from) + "에서 " + label(to) + "로 연결" });
      const blockers = data.cards.filter(card => card !== from && card !== to
        && card.x < Math.max(x1, x2) && card.x + WIDTH > Math.min(x1, x2)
        && card.y < Math.max(y1, y2) && card.y + HEIGHT > Math.min(y1, y2));
      let d = "M" + x1 + " " + y1 + " L" + x2 + " " + y2;
      if (blockers.length && horizontal) {
        const detour = Math.max(from.y, to.y, ...blockers.map(card => card.y)) + HEIGHT + 22;
        d = "M" + (from.x + WIDTH / 2) + " " + (from.y + HEIGHT)
          + " V" + detour + " H" + (to.x + WIDTH / 2) + " V" + (to.y + HEIGHT);
      } else if (blockers.length) {
        const detour = Math.max(from.x, to.x, ...blockers.map(card => card.x)) + WIDTH + 22;
        d = "M" + (from.x + WIDTH) + " " + (from.y + HEIGHT / 2)
          + " H" + detour + " V" + (to.y + HEIGHT / 2) + " H" + (to.x + WIDTH);
      }
      group.append(svg("path", { class: "canvas-stroke", d, "marker-end": "url(#" + marker + ")" }),
        svg("path", { class: "canvas-hit", d }));
      function pick() {
        linking = false;
        selected = null;
        selectedArrow = order;
        updateUI();
      }
      group.addEventListener("click", pick);
      group.addEventListener("keydown", event => {
        if (!["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        pick();
      });
      arrows.append(group);
    }
  }

  function draw() {
    nodes = new Map(data.cards.map(card => [card.id, drawCard(card)]));
    cards.replaceChildren(...nodes.values());
    resizeStage();
    drawArrows();
    updateUI();
  }

  load();
}
