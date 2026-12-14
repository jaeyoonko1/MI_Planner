import { el } from "./ui.js";

const normalized = value => String(value ?? "").normalize("NFC").toLowerCase().trim();

export function fieldText(field, value) {
  if (Array.isArray(value)) return value.map(v => fieldText(field, v)).join(", ");
  if (value == null || value === "") return "";
  if (field?.type === "check") return value ? "예" : "아니오";
  return String(field?.options?.find(o => String(o.value) === String(value))?.label ?? value);
}

export function searchProjection(nodes, base, query, filters, valuesOf, bodyMatches = new Set()) {
  const needle = normalized(query);
  if (!needle && !filters.size) return base;
  const context = new Set(), ids = new Set();
  for (const n of nodes) {
    if (base && !base.ids.has(n.id)) continue;
    const values = valuesOf(n);
    // The server searches the authoritative memo and linked bodies. A default page may supersede its DB mirror.
    if (needle && !bodyMatches.has(n.task?.id)
      && !Object.entries(values).some(([key, v]) => key !== "note" && normalized(v).includes(needle))) continue;
    if (![...filters].every(([key, value]) => normalized(values[key]).includes(normalized(value)))) continue;
    ids.add(n.id);
    for (let p = n.parent; p && !context.has(p.id); p = p.parent) {
      context.add(p.id);
      ids.add(p.id);
    }
  }
  return { ids, context };
}

export function worksheetControls(draw) {
  const bar = el("div", "worksheet-controls");
  const search = el("input");
  search.type = "search";
  search.placeholder = "구조 전체 검색";
  search.setAttribute("aria-label", search.placeholder);
  search.oninput = () => draw("search");
  const picker = el("details");
  const menu = el("div", "worksheet-fields");
  picker.append(el("summary", "chip", "표시 필드"), menu);
  const filterBox = el("div", "worksheet-filters");
  const filterEditor = el("div", "worksheet-filter-editor");
  const filters = new Map();
  const order = [];
  const hidden = new Set();
  let customized = false, dragged = null;
  let menuSignature = "", filterSignature = "";
  bar.append(search, picker, filterBox, filterEditor);

  function editFilter(key, label) {
    filterEditor.replaceChildren();
    const input = el("input");
    input.placeholder = label + " 포함";
    input.setAttribute("aria-label", input.placeholder);
    input.value = filters.get(key) || "";
    const form = el("form");
    const apply = el("button", "chip", "적용");
    form.append(input, apply);
    form.onsubmit = event => {
      event.preventDefault();
      const value = input.value.trim();
      if (value) filters.set(key, value);
      else filters.delete(key);
      filterEditor.replaceChildren();
      draw();
    };
    form.onkeydown = event => { if (event.key === "Escape") { filterEditor.replaceChildren(); search.focus(); } };
    filterEditor.append(form);
    input.focus();
  }

  function columns(labels, defaults) {
    const keys = [...new Set([...order, ...defaults])].filter(k => labels.has(k) && !hidden.has(k));
    const signature = JSON.stringify([...labels]);
    if (signature !== menuSignature) {
      menuSignature = signature;
      menu.replaceChildren();
      for (const [key, label] of labels) {
        const item = el("label");
        const box = el("input");
        box.type = "checkbox";
        box.dataset.field = key;
        box.disabled = key === "title";
        box.onchange = () => {
          if (!customized) order.push(...defaults);
          customized = true;
          if (box.checked) {
            hidden.delete(key);
            if (!order.includes(key)) order.push(key);
          } else {
            hidden.add(key);
            filters.delete(key);
          }
          draw();
        };
        item.append(box, document.createTextNode(label));
        menu.append(item);
      }
    }
    for (const box of menu.querySelectorAll("input")) box.checked = keys.includes(box.dataset.field);
    for (const key of filters.keys()) if (!labels.has(key)) filters.delete(key);
    const chips = JSON.stringify([...filters].map(([key, value]) => [key, labels.get(key), value]));
    if (chips !== filterSignature) {
      filterSignature = chips;
      filterBox.replaceChildren();
      for (const [key, value] of filters) {
        const chip = el("button", "chip", labels.get(key) + " · " + value + " ×");
        chip.title = "열 필터 해제";
        chip.onclick = () => { filters.delete(key); draw(); };
        filterBox.append(chip);
      }
    }
    return keys;
  }

  function header(key, labels, keys) {
    const cell = el("button", "worksheet-heading", labels.get(key));
    cell.dataset.column = key;
    cell.draggable = true;
    cell.title = "끌어서 열 이동 · 클릭 또는 우클릭으로 필터";
    cell.onclick = () => editFilter(key, labels.get(key));
    cell.oncontextmenu = event => {
      if (event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      cell.click();
    };
    cell.ondragstart = e => { dragged = key; e.dataTransfer.setData("text/plain", key); };
    cell.ondragend = () => { dragged = null; };
    cell.ondragover = e => { if (dragged) e.preventDefault(); };
    cell.ondrop = e => {
      if (!dragged || dragged === key) return;
      e.preventDefault();
      // Retain the slots of hidden columns when the visible headers are rearranged.
      const next = [...new Set([...order, ...keys])];
      const destination = next.indexOf(key);
      next.splice(next.indexOf(dragged), 1);
      next.splice(destination, 0, dragged);
      order.splice(0, order.length, ...next);
      customized = true;
      dragged = null;
      draw();
    };
    return cell;
  }
  return { bar, search, filters, columns, header, get customized() { return customized; },
    get active() { return Boolean(search.value.trim() || filters.size); } };
}
