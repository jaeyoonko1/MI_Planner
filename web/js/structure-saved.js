import { api } from "./api.js";
import { hub } from "./hub.js";
import { openInspector } from "./inspector.js";
import { button, confirmSheet, openSheet } from "./sheet.js";
import { availableConditions, orderedTasks, statusLanes } from "./structure-saved-model.js";
import { taskRow } from "./taskrow.js";
import { choiceFilters, todoQuery, TODO_DUE, TODO_PRIORITY, TODO_STATUS } from "./todo-filters.js";
import { debounce, el, emptyState, errorState, skeleton } from "./ui.js";

const LAYOUTS = [["list", "목록"], ["table", "표"], ["board", "보드"]];
const SORTS = [["due", "납기"], ["priority", "우선순위"], ["title", "제목"]];
const STATUS_LABEL = Object.fromEntries(TODO_STATUS);
const PRIORITY_LABEL = Object.fromEntries(TODO_PRIORITY);
const BATCH = 80;
const fresh = () => ({
  layout: "list", sort: "due", filters: { status: [], priority: [], due: "", requester: "", q: "", fields: {} },
});

function issueButton(task) {
  const node = button(task.title, "saved-issue", () => openInspector(task.id, { expectedUid: task.issue_uid }));
  node.prepend(el("small", "", "#" + task.id));
  node.setAttribute("aria-label", "#" + task.id + " " + task.title);
  return node;
}

function propertyLabel(field, value) {
  if (value === undefined || value === null || value === "") return "—";
  if (Array.isArray(value)) return value.map(item => propertyLabel(field, item)).join(", ") || "—";
  if (field.type === "check") return value ? "예" : "아니오";
  return field.options.find(option => String(option.value) === String(value))?.label ?? String(value);
}

function renderTable(items, fields) {
  const wrapper = el("div", "saved-table-scroll");
  const table = el("table", "saved-table");
  table.setAttribute("aria-label", "저장 보기 이슈 표");
  const head = table.createTHead().insertRow();
  for (const label of ["이슈", "상태", "납기", "우선순위", "요청자", ...fields.map(field => field.label)]) {
    const cell = el("th", "", label);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  for (const task of items) {
    const row = body.insertRow();
    row.insertCell().append(issueButton(task));
    for (const value of [STATUS_LABEL[task.status], task.due_date, PRIORITY_LABEL[task.priority], task.requester,
      ...fields.map(field => propertyLabel(field, task.props?.[field.key]))]) {
      row.insertCell().textContent = value || "—";
    }
  }
  wrapper.append(table);
  return wrapper;
}

function renderBoard(items, limit) {
  const board = el("div", "saved-board");
  const lanes = statusLanes(items);
  for (const lane of lanes) {
    const column = el("section", "saved-lane");
    column.dataset.status = lane.key;
    const heading = el("h3", "", lane.label);
    heading.append(el("small", "", String(lane.items.length)));
    column.append(heading);
    if (!lane.items.length) column.append(el("p", "saved-lane-empty", "이슈 없음"));
    for (const task of lane.items.slice(0, limit)) {
      const card = el("div", "saved-card");
      card.append(issueButton(task));
      const meta = [task.due_date, task.requester].filter(Boolean).join(" · ");
      if (meta) card.append(el("small", "saved-card-meta", meta));
      column.append(card);
    }
    board.append(column);
  }
  return { board, remaining: lanes.reduce((count, lane) => count + Math.max(0, lane.items.length - limit), 0) };
}

function choices(label, items, isPicked, pick) {
  const group = el("div", "saved-choice");
  const heading = el("span", "saved-key", label);
  const chips = el("div", "chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", label);
  const filter = el("input", "field saved-choice-search");
  filter.type = "search";
  filter.placeholder = label + " 찾기";
  filter.setAttribute("aria-label", filter.placeholder);
  function draw() {
    const q = filter.value.trim().toLocaleLowerCase();
    const visible = items.filter(([id, name], index) => q
      ? name.toLocaleLowerCase().includes(q) : index < 10 || isPicked(id));
    chips.replaceChildren();
    if (!visible.length) chips.append(el("small", "saved-muted", "검색 결과 없음"));
    for (const [id, name] of visible) {
      const b = el("button", "chip", name);
      b.type = "button";
      b.setAttribute("aria-pressed", String(isPicked(id)));
      b.addEventListener("click", () => {
        pick(id);
        for (const [index, chip] of [...chips.children].entries()) {
          chip.setAttribute("aria-pressed", String(isPicked(visible[index][0])));
        }
      });
      chips.append(b);
    }
  }
  filter.addEventListener("input", draw);
  group.append(heading, ...(items.length > 10 ? [filter] : []), chips);
  draw();
  return group;
}

export function mountSavedViews(host) {
  let views = [];
  let definitions = [];
  let requesters = [];
  let active = null;
  let draft = fresh();
  let tasks = [];
  let limit = BATCH;
  let request = 0;

  const panel = el("section", "panel saved-views");
  const toolbar = el("div", "saved-toolbar");
  const presets = el("div", "saved-presets");
  const actions = el("div", "saved-actions");
  toolbar.append(presets, actions);
  const modes = el("div", "saved-toolbar saved-modes");
  const filterPanel = el("details", "saved-filters");
  filterPanel.open = true;
  const filterBody = el("div", "saved-filter-body");
  filterPanel.append(el("summary", "", "필터"), filterBody);
  const status = el("p", "saved-feedback");
  status.setAttribute("role", "status");
  const content = el("div", "saved-content");
  panel.append(toolbar, modes, filterPanel, status, content);

  function showResults() {
    status.textContent = "이슈 " + tasks.length + "개";
    content.replaceChildren();
    const props = definitions.filter(field => field.show_row && !field.builtin);
    let remaining = Math.max(0, tasks.length - limit);
    if (draft.layout === "board") {
      const data = renderBoard(tasks, limit);
      content.append(data.board);
      remaining = data.remaining;
    } else if (!tasks.length) {
      content.append(emptyState({ title: "조건에 맞는 이슈가 없어요", icon: "search" }));
    } else if (draft.layout === "table") {
      content.append(renderTable(tasks.slice(0, limit), props));
    } else {
      const list = el("div", "tlist");
      const fieldLabels = Object.fromEntries(props.map(field => [field.key, field]));
      for (const item of tasks.slice(0, limit)) list.append(taskRow(item, { fieldLabels, drag: false }));
      content.append(list);
    }
    if (remaining) {
      content.append(button("더 보기 · " + remaining + "개 남음", "sm saved-more", () => {
        limit += BATCH;
        showResults();
        (content.querySelector(".saved-more") ?? status).focus();
      }));
    }
  }
  status.tabIndex = -1;

  async function refreshItems() {
    queuedSearch.cancel();
    const current = ++request;
    limit = BATCH;
    const checked = availableConditions(draft.filters, definitions);
    if (checked.missing) {
      status.textContent = "보관되거나 사라진 필터 조건이 " + checked.missing + "개 있어요.";
      content.replaceChildren(button("사라진 조건 제거", "sm", () => {
        draft.filters = checked.filters;
        paintControls();
        refreshItems();
      }));
      return;
    }
    status.textContent = "이슈를 불러오는 중…";
    content.replaceChildren(skeleton(4));
    try {
      const data = await api.todos(todoQuery(draft.filters));
      if (current !== request || !panel.isConnected) return;
      hub.putTasks(data.items);
      tasks = orderedTasks(data.items, draft.sort);
      if (JSON.stringify(requesters) !== JSON.stringify(data.requesters)) {
        requesters = data.requesters;
        paintRequesters();
      }
      showResults();
    } catch (e) {
      if (current !== request || !panel.isConnected) return;
      status.textContent = "";
      content.replaceChildren(errorState(e.message, refreshItems));
    }
  }

  const queuedSearch = debounce(refreshItems, 180);
  let requesterSlot;
  function paintRequesters() {
    if (!requesterSlot) return;
    const values = [...new Set([draft.filters.requester, ...requesters].filter(Boolean))];
    requesterSlot.replaceChildren();
    if (!values.length) return;
    requesterSlot.append(choices("요청자", [["", "전체"], ...values.map(value => [value, value])],
      value => draft.filters.requester === value, value => { draft.filters.requester = value; refreshItems(); }));
  }

  function paintControls() {
    modes.replaceChildren(
      choices("표시", LAYOUTS, value => draft.layout === value, value => { draft.layout = value; refreshItems(); }),
      choices("정렬", SORTS, value => draft.sort === value, value => { draft.sort = value; refreshItems(); }),
    );
    const multiple = (name, items, read, write) => choices(name, [[null, "전체"], ...items],
      value => value === null ? !read().length : read().includes(value),
      value => {
        const current = read();
        write(value === null ? [] : current.includes(value) ? current.filter(item => item !== value) : [...current, value]);
        refreshItems();
      });
    const search = el("input", "field saved-query");
    search.type = "search";
    search.placeholder = "제목 또는 본문 검색";
    search.setAttribute("aria-label", "저장 보기 이슈 검색");
    search.maxLength = 200;
    search.value = draft.filters.q;
    search.addEventListener("input", () => {
      draft.filters.q = search.value;
      request++;
      queuedSearch();
    });
    requesterSlot = el("div");
    filterBody.replaceChildren(
      search,
      multiple("상태", TODO_STATUS, () => draft.filters.status, values => { draft.filters.status = values; }),
      multiple("우선순위", TODO_PRIORITY, () => draft.filters.priority, values => { draft.filters.priority = values; }),
      choices("납기", [["", "전체"], ...TODO_DUE], value => draft.filters.due === value,
        value => { draft.filters.due = value; refreshItems(); }),
      requesterSlot,
    );
    paintRequesters();
    for (const field of choiceFilters(definitions)) {
      const options = field.options.filter(option => !option.archived).map(option => [String(option.value), option.label]);
      if (!options.length) continue;
      filterBody.append(multiple(field.label, options, () => draft.filters.fields[field.key] ?? [], values => {
        if (values.length) draft.filters.fields[field.key] = values;
        else delete draft.filters.fields[field.key];
      }));
    }
  }

  function select(item) {
    queuedSearch.cancel();
    active = item;
    draft = item ? structuredClone({ layout: item.layout, sort: item.sort, filters: item.filters }) : fresh();
    paintActions();
    paintControls();
    refreshItems();
  }

  function paintActions() {
    presets.replaceChildren(choices("저장된 보기", [["", "새 보기"], ...views.map(view => [view.id, view.name])],
      id => id === (active?.id ?? ""), id => {
        select(views.find(view => view.id === id) ?? null);
        presets.querySelector('[aria-pressed="true"]')?.focus();
      }));
    actions.replaceChildren(button("보기 저장", "sm pri", () => saveSheet(active)));
    if (active) actions.append(
      button("다른 이름으로 저장", "sm", () => saveSheet(null)),
      button("보기 삭제", "sm", remove),
    );
    actions.append(button("목록 새로고침", "sm quiet", refreshCatalog));
  }

  async function refreshCatalog() {
    try {
      views = await api.savedStructureViews();
      if (panel.isConnected) {
        paintActions();
        status.textContent = "저장 보기 목록을 갱신했어요. 이름을 누르면 저장된 조건을 불러와요.";
      }
    } catch (e) {
      status.textContent = e.message;
    }
  }

  function saveSheet(item) {
    let saving = false;
    const sheet = openSheet({ title: item ? "보기 저장" : "새 보기 저장", canClose: () => !saving });
    const label = el("label", "field saved-name-label", "보기 이름");
    const input = el("input");
    input.type = "text";
    input.maxLength = 50;
    input.value = item?.name ?? "";
    label.append(input);
    const error = el("p", "saved-feedback");
    error.setAttribute("role", "alert");
    sheet.body.append(label, error);
    const cancel = button("취소", "", sheet.close);
    const save = button("저장", "pri", submit);
    sheet.foot.append(cancel, save);
    input.focus();
    input.select();
    input.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); }
    });

    async function submit() {
      if (saving) return;
      const name = input.value.trim();
      if (!name) { error.textContent = "보기 이름을 입력하세요."; return; }
      saving = cancel.disabled = save.disabled = true;
      error.textContent = "";
      try {
        const data = { ...draft, name };
        const saved = item
          ? await api.putSavedStructureView(item.id, { ...data, revision: item.revision })
          : await api.addSavedStructureView(data);
        views = item ? views.map(view => view.id === saved.id ? saved : view) : [...views, saved];
        sheet.close();
        if (panel.isConnected) {
          select(saved);
          actions.querySelector("button")?.focus();
        }
      } catch (e) {
        error.textContent = e.message;
      } finally {
        saving = cancel.disabled = save.disabled = false;
      }
    }
  }

  async function remove() {
    const item = active;
    const accepted = await confirmSheet({ title: "저장 보기 삭제", content: [
      el("p", "", "‘" + item.name + "’ 보기의 표시와 필터 설정을 삭제해요. 이슈는 그대로 남아요."),
    ], confirmLabel: "보기 삭제", danger: true });
    if (!accepted) return;
    try {
      await api.deleteSavedStructureView(item.id, item.revision);
      views = views.filter(view => view.id !== item.id);
      if (panel.isConnected && active === item) select(null);
      else if (panel.isConnected) paintActions();
    } catch (e) {
      status.textContent = e.message;
    }
  }

  async function mount() {
    host.replaceChildren(skeleton(4));
    try {
      [views, definitions] = await Promise.all([api.savedStructureViews(), api.todoFields()]);
      if (!host.isConnected) return;
      host.replaceChildren(panel);
      select(null);
    } catch (e) {
      host.replaceChildren(errorState(e.message, mount));
    }
  }
  mount();
  return async (refreshFields) => {
    if (!panel.isConnected) return;
    if (refreshFields) {
      try {
        definitions = await api.todoFields();
        paintControls();
      } catch (e) {
        status.textContent = e.message;
        return;
      }
    }
    refreshItems();
  };
}
