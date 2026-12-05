import { api } from "./api.js";
import { button, openSheet } from "./sheet.js";
import { el } from "./ui.js";

const issues = {
  unavailable: "일부 하위 문서를 읽을 수 없습니다.",
  invalid_child: "출처를 확인할 수 없는 하위 문서를 제외했습니다.",
  limit: "미리보기 범위를 넘어 일부 하위 문서를 표시하지 못했습니다.",
};

function sourceLink(source, label) {
  const link = el("a", "", label);
  link.href = source.url;
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.setAttribute("aria-label", `${source.title} 원문 (새 탭)`);
  return link;
}

function renderBranch(node, inputs, updateCount, ancestors = [], parentId = null) {
  const item = el("li", "cf-branch");
  const row = el("div", "cf-branch-row");
  const label = el("label", "cf-branch-label");
  const check = el("input");
  check.type = "checkbox";
  check.checked = true;
  inputs.push({ check, id: node.source.id, version: node.source.version, parent_id: parentId });
  label.append(check, el("span", "", node.source.title));
  const meta = el("div", "cf-branch-meta");
  meta.append(el("span", "", `v${node.source.version}`), sourceLink(node.source, "원문"));
  row.append(label, meta);
  item.append(row);
  for (const issue of node.issues) item.append(el("p", "cf-branch-issue", issues[issue]));
  if (node.children.length) {
    const list = el("ul", "cf-branches");
    list.append(...node.children.map((child) =>
      renderBranch(child, inputs, updateCount, [...ancestors, check], node.source.id)));
    item.append(list);
  }
  check.addEventListener("change", () => {
    for (const descendant of item.querySelectorAll('input[type="checkbox"]')) {
      descendant.checked = check.checked;
    }
    if (check.checked) {
      for (const ancestor of ancestors) ancestor.checked = true;
    }
    updateCount();
  });
  return item;
}

export function mountConfluenceImport(trigger, { beforeSave, openPage }) {
  trigger.addEventListener("click", () => openConfluenceImport(beforeSave, openPage));
}

async function requestImport(action, body, signal) {
  const response = await fetch(`/api/confluence-import/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-MI-Confluence-Preview": "1" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Confluence 요청을 처리할 수 없습니다.");
  return data;
}

function noteLocations(tree) {
  const notes = [];
  function visit(nodes, ancestors = []) {
    for (const node of nodes) {
      const trail = [...ancestors, node.title];
      if (node.type === "note" && node.task_id == null && node.path.split("/")[0] !== "일지") {
        notes.push({ path: node.path, label: trail.join(" / ") });
      }
      visit(node.children, trail);
    }
  }
  visit(tree);
  return notes;
}

function locationPicker(onPick) {
  const panel = el("section", "cf-locations");
  panel.hidden = true;
  panel.setAttribute("aria-label", "병합 위치");
  const search = el("input", "cf-location-search");
  search.type = "search";
  search.placeholder = "노트 이름 또는 경로 검색";
  search.setAttribute("aria-label", search.placeholder);
  const list = el("div", "cf-location-list");
  const notice = el("p", "cf-plan");
  panel.append(search, list, notice);
  let notes;
  let selected;

  function paint() {
    const query = search.value.trim().toLocaleLowerCase();
    const found = notes?.filter((note) => `${note.label} ${note.path}`.toLocaleLowerCase().includes(query)) || [];
    list.replaceChildren(...found.slice(0, 50).map((note) => {
      const select = button(note.label, "sm", () => {
        for (const previous of list.querySelectorAll('[aria-pressed="true"]')) previous.setAttribute("aria-pressed", "false");
        selected = note.path;
        select.setAttribute("aria-pressed", "true");
        onPick(note);
      });
      select.setAttribute("aria-pressed", String(note.path === selected));
      return select;
    }));
    notice.textContent = found.length > 50 ? "검색으로 나머지 노트를 찾아보세요."
      : found.length ? "" : "선택할 수 있는 노트가 없습니다.";
  }

  search.addEventListener("input", paint);
  return {
    panel,
    highlight(path) {
      selected = path;
      if (notes) paint();
    },
    async load() {
      panel.hidden = false;
      if (notes) return;
      search.hidden = true;
      notice.textContent = "노트 위치를 불러오고 있습니다…";
      try {
        notes = noteLocations(await api.tree());
        search.hidden = notes.length <= 10;
        paint();
      } catch {
        notice.textContent = "노트 위치를 읽을 수 없습니다.";
        list.replaceChildren(button("다시 읽기", "sm", () => this.load()));
      }
    },
  };
}

function openConfluenceImport(beforeSave, openPage) {
  let pending;
  let saving = false;
  let mode = "tree";
  let inputs = [];
  let root;
  let target;
  let targetLabel = "";
  let choice = 0;
  let adviceRequest;
  const manualFallback = "직접 위치를 고르거나 새 트리로 가져올 수 있습니다.";
  const sheet = openSheet({
    title: "Confluence 가져오기 미리보기",
    wide: true,
    canClose: () => !saving,
    onClose: () => {
      pending?.abort();
      adviceRequest?.abort();
    },
  });
  sheet.dlg.classList.add("cf-import-sheet");
  const form = el("form", "cf-source");
  const label = el("label", "", "승인된 루트 링크");
  const input = el("input");
  input.type = "url";
  input.required = true;
  input.maxLength = 2048;
  input.autocomplete = "off";
  input.spellcheck = false;
  label.append(input);
  const preview = button("트리 조회", "pri");
  preview.type = "submit";
  form.append(label, preview);
  const result = el("section", "cf-results");
  result.setAttribute("aria-label", "문서 트리");
  const status = el("p", "cf-status");
  status.setAttribute("role", "status");
  const close = button("닫기", "", sheet.close);
  const plan = el("section", "cf-placement");
  plan.hidden = true;
  plan.setAttribute("aria-label", "가져오기 위치");
  const modes = el("div", "cf-modes");
  const original = button("새 트리", "sm", () => pickMode("tree"));
  const merge = button("기존 노트에 병합", "sm", () => pickMode("merge"));
  modes.append(original, merge);
  const description = el("p", "cf-plan");
  description.tabIndex = -1;
  async function selectTarget(note) {
    const version = ++choice;
    target = undefined;
    targetLabel = note.label;
    updatePlan();
    try {
      const page = await api.page(note.path);
      if (version !== choice || !sheet.dlg.open) return;
      if (note.created && note.created !== page.meta.created) {
        throw new Error("추천한 노트가 바뀌었습니다. 현재 위치를 다시 선택하세요.");
      }
      target = { path: page.path, page_uid: page.meta.page_uid, revision: page.content_revision };
    } catch (error) {
      if (version === choice && sheet.dlg.open) status.textContent = error.message;
    }
    updatePlan();
    if (note.created && target && version === choice) description.focus();
  }
  const picker = locationPicker(selectTarget);
  plan.append(modes, description, picker.panel);
  const assist = el("section", "cf-advice");
  assist.hidden = true;
  assist.setAttribute("aria-label", "요약 및 위치 추천");
  const ask = button("요약 · 위치 추천", "sm", requestAdvice);
  const adviceStatus = el("p", "cf-plan");
  adviceStatus.setAttribute("role", "status");
  const adviceResult = el("div", "cf-advice-result");
  assist.append(ask, adviceStatus, adviceResult);
  const save = button("가져오기", "pri", () => saveSelection("save"));
  const reload = button("기존 가져오기 갱신", "", () => saveSelection("refresh"));
  const reopen = button("가져온 노트 열기", "pri");
  const childLinks = el("details", "cf-saved-children");
  const childCaption = el("summary");
  const childList = el("div", "cf-location-list");
  childLinks.append(childCaption, childList);
  let savedPath;
  reopen.hidden = true;
  childLinks.hidden = true;
  function reopenPath(path) {
    if (saving || !path) return;
    sheet.close();
    openPage(path);
  }
  reopen.addEventListener("click", () => reopenPath(savedPath));
  save.hidden = true;
  reload.hidden = true;
  sheet.body.append(form, status, childLinks, result, assist, plan);
  sheet.foot.append(close, reload, save, reopen);

  function updatePlan() {
    const count = inputs.filter(({ check }) => check.checked).length;
    ask.disabled = saving || !count || Boolean(adviceRequest);
    reload.disabled = save.disabled = saving || !count || (mode === "merge" && !target);
    const title = root?.source.title;
    description.textContent = mode === "tree"
      ? `최상위에 ‘${title ?? ""}’ 트리를 만들고 선택한 원래 계층을 유지합니다.`
      : target
        ? `‘${targetLabel}’에 원문 구간을 추가하고 그 아래에 선택한 하위 노트를 만듭니다.`
        : "원문 구간과 하위 노트를 넣을 기존 노트를 선택하세요.";
  }

  function pickMode(next) {
    mode = next;
    original.setAttribute("aria-pressed", String(mode === "tree"));
    merge.setAttribute("aria-pressed", String(mode === "merge"));
    if (mode === "merge") picker.load();
    else picker.panel.hidden = true;
    updatePlan();
  }

  function resetResult() {
    root = undefined;
    inputs = [];
    target = undefined;
    targetLabel = "";
    choice++;
    picker.highlight(null);
    result.replaceChildren();
    plan.hidden = true;
    assist.hidden = true;
    resetAdvice();
    save.hidden = true;
    reload.hidden = true;
    reopen.hidden = true;
    childLinks.hidden = true;
    childLinks.open = false;
    status.textContent = "";
  }

  function resetAdvice() {
    adviceRequest?.abort();
    adviceRequest = undefined;
    adviceResult.replaceChildren();
    adviceStatus.textContent = "";
  }

  function selectedPages() {
    return inputs.filter(({ check }) => check.checked).map(({ id, version, parent_id }) => ({
      id, version, parent_id,
    }));
  }

  async function requestAdvice() {
    if (ask.disabled) return;
    const controller = new AbortController();
    adviceRequest = controller;
    adviceResult.replaceChildren();
    adviceStatus.textContent = "승인된 원문에서 요약과 위치 추천을 확인하고 있습니다…";
    updatePlan();
    try {
      const data = await requestImport("advice", { url: input.value.trim(), pages: selectedPages() },
        AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
      if (controller.signal.aborted) return;
      if (data.status === "unavailable") {
        adviceStatus.textContent = `모델을 사용할 수 없습니다. ${manualFallback}`;
        return;
      }
      adviceStatus.textContent = "";
      if (data.summary) {
        const links = el("div", "cf-summary-sources");
        links.append(...data.summary.sources.map((source) =>
          sourceLink(source, `${source.title} · v${source.version}`)));
        adviceResult.append(el("h3", "", "원문 발췌 요약"), el("p", "cf-model-summary", data.summary.text), links);
      }
      if (data.destinations.length) {
        const list = el("ul", "cf-recommendations");
        for (const [index, item] of data.destinations.entries()) {
          const label = item.labels.join(" / ");
          const row = el("li");
          const choose = button(index === 0 ? "추천 위치 선택" : "대안 선택", "sm", () => {
            pickMode("merge");
            picker.highlight(item.path);
            selectTarget({ ...item, label });
          });
          choose.setAttribute("aria-label", `${choose.textContent} · ${label}`);
          row.append(el("strong", "", label), el("p", "", item.reason), choose);
          list.append(row);
        }
        adviceResult.append(el("h3", "", "병합 위치"), list);
      } else {
        adviceStatus.textContent = `추천 위치가 없습니다. ${manualFallback}`;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error.name === "TimeoutError" ? "모델 응답 시간이 초과됐습니다." : error.message;
        adviceStatus.textContent = `${message} ${manualFallback}`;
      }
    } finally {
      if (adviceRequest === controller) {
        adviceRequest = undefined;
        updatePlan();
      }
    }
  }

  input.addEventListener("input", resetResult);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || saving) return;
    resetResult();
    const controller = new AbortController();
    pending = controller;
    preview.disabled = true;
    input.readOnly = true;
    status.textContent = "문서 트리를 읽고 있습니다…";
    try {
      const data = await requestImport("preview", { url: input.value.trim() },
        AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
      root = data.root;
      const updateCount = () => {
        resetAdvice();
        const selected = inputs.filter(({ check }) => check.checked).length;
        status.textContent = `문서 ${selected}개 선택 · 조회 ${inputs.length}개`;
        updatePlan();
      };
      const list = el("ul", "cf-branches");
      list.append(renderBranch(root, inputs, updateCount));
      result.append(list);
      plan.hidden = false;
      assist.hidden = false;
      save.hidden = false;
      reload.hidden = false;
      pickMode("tree");
      updateCount();
    } catch (error) {
      if (controller.signal.aborted) return;
      status.textContent = error.name === "TimeoutError"
        ? "조회 시간이 초과됐습니다. 다시 시도하세요."
        : error.message;
    } finally {
      pending = undefined;
      preview.disabled = false;
      input.readOnly = false;
    }
  });

  async function saveSelection(action) {
    if (saving || save.disabled) return;
    const body = { url: input.value.trim(), mode, pages: selectedPages(), ...(mode === "merge" ? { target } : {}) };
    saving = true;
    form.inert = plan.inert = result.inert = assist.inert = true;
    close.disabled = true;
    reopen.disabled = true;
    childLinks.hidden = true;
    reopen.hidden = true;
    updatePlan();
    const refreshing = action === "refresh";
    status.textContent = refreshing ? "기존 노트의 출처를 갱신하고 있습니다…" : "선택한 문서를 저장하고 있습니다…";
    try {
      if (!await beforeSave()) throw new Error("현재 노트의 변경을 저장한 다음 다시 시도하세요.");
      const saved = await requestImport(action, body, AbortSignal.timeout(60000));
      savedPath = saved.path;
      reopen.hidden = false;
      const paths = saved.child_paths ?? [];
      childCaption.textContent = `하위 노트 ${paths.length}개 열기`;
      childList.replaceChildren(...paths.map((path) => button(path, "sm", () => reopenPath(path))));
      childLinks.hidden = !paths.length;
      status.textContent = refreshing
        ? (saved.updated ? "원문 링크와 버전을 갱신했습니다." : "원문 링크와 버전이 이미 최신입니다.")
        : (saved.created ? "선택한 문서를 저장했습니다." : "이 선택은 이미 저장되어 있습니다.");
    } catch (error) {
      status.textContent = error.name === "TimeoutError" ? "응답이 늦어지고 있습니다. 같은 선택으로 다시 시도하세요." : error.message;
    } finally {
      saving = false;
      form.inert = plan.inert = result.inert = assist.inert = false;
      close.disabled = false;
      reopen.disabled = false;
      updatePlan();
      (reopen.hidden ? (refreshing ? reload : save) : reopen).focus();
    }
  }
  input.focus();
}
