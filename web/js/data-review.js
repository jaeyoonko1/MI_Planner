import { api } from "./api.js";
import { appendDraft, buildDraft, SAMPLE_URL } from "./data-review-model.js";
import { readApprovedHistory, sameHistory, saveApprovedHistory } from "./data-review-history.js";
import { button, openSheet } from "./sheet.js";
import { toast } from "./toast.js";
import { el } from "./ui.js";
import { pageHash } from "./wikilinks.js";

function ordinaryNotes(nodes) {
  return nodes.flatMap((node) => [
    ...(node.type === "note" && node.task_id == null ? [node.path] : []),
    ...ordinaryNotes(node.children),
  ]);
}

function renderPreview(preview, { evidence }) {
  const { source, dataVersion, queryId, filters, analysis, unit, upperLimit, value, uncertainty, assessment, history } = evidence;
  const list = el("dl");
  const sourceLabel = `${source.adapterId} / ${source.instanceId} / ${source.originalId}`;
  const sourceLink = el(history ? "span" : "a", history ? "" : "link", sourceLabel);
  if (!history) {
    sourceLink.href = source.url;
    sourceLink.target = "_blank";
    sourceLink.rel = "noopener";
  }
  const entries = [
    ["측정값 / 상한", `${value ?? "누락"} / ${upperLimit ?? "누락"} (${unit})`],
    ["측정 불확실성", uncertainty == null ? "누락" : `±${uncertainty} ${unit}`],
    ["원본", sourceLink], ["버전", `원본 ${source.version} · 데이터 ${dataVersion}`],
    ["조회 시각", `${source.retrievedAt} (${source.timeZone})`], ["승인 쿼리", queryId],
    ["필터", JSON.stringify(filters)], ["분석 조건", JSON.stringify(analysis)],
  ];
  if (history) {
    entries.unshift([history.label, `${history.previous.state} → ${history.current.state}`],
      ["이전 관측", history.previous.observedAt], ["현재 관측", history.current.observedAt]);
  }
  for (const [label, value] of entries) {
    const cell = el("dd");
    cell.append(value);
    list.append(el("dt", "", label), cell);
  }
  preview.replaceChildren(el("h3", "", assessment.label), el("p", "", assessment.reason), list);
}

function checkDestination(page) {
  if (page.linked_issues.length) {
    throw new Error("이 노트는 이슈에 연결되어 있어요. 연결되지 않은 일반 노트를 선택해 주세요.");
  }
  if (page.meta.type !== "note" || page.meta.task_id != null
    || !page.meta.page_uid || !page.content_revision) {
    throw new Error("현재 저장할 수 있는 일반 노트를 선택해 주세요.");
  }
}

export async function openDataReview() {
  let busy = false;
  let checking = false;
  let reading = false;
  let samples = [];
  let draft;
  let target;
  let updated;
  let sequence = 0;
  const sheet = openSheet({ title: "데이터 검토 초안", wide: true, canClose: () => !busy });
  sheet.dlg.classList.add("sample-review");
  const versions = el("div", "sample-review-switch");
  versions.setAttribute("aria-label", "샘플 버전");
  const modes = el("div", "sample-review-switch");
  const sampleMode = button("기본 샘플", "sm", () => {
    markMode(false);
    showDrafts(samples.map(buildDraft));
  });
  const readHistory = button("승인 이력 조회", "sm", loadHistory);
  modes.append(sampleMode, readHistory);
  const preview = el("section", "panel sample-review-preview");
  preview.setAttribute("aria-live", "polite");
  const search = el("input", "");
  search.type = "search";
  const searchField = el("label", "eval-field", "노트 경로 검색");
  searchField.append(search);
  searchField.hidden = true;
  const targets = el("div", "sample-review-targets");
  const destination = el("p", "muted", "이슈에 연결되지 않은 일반 노트를 선택해 주세요.");
  const status = el("p", "ferr");
  status.setAttribute("role", "alert");
  const close = button("닫기", "", sheet.close);
  const save = button("검토한 근거 추가", "pri", saveDraft);
  sheet.body.append(modes, versions, preview,
    el("h3", "", "저장할 노트"), searchField, targets, destination, status);
  sheet.foot.append(close, save);

  function markMode(history) {
    sampleMode.setAttribute("aria-pressed", String(!history));
    readHistory.setAttribute("aria-pressed", String(history));
    versions.setAttribute("aria-label", history ? "승인 이력 비교" : "샘플 버전");
  }

  function sync() {
    versions.inert = busy || reading;
    targets.inert = busy;
    search.disabled = busy;
    close.disabled = busy;
    for (const mode of modes.children) mode.disabled = busy || reading || !samples.length;
    save.disabled = busy || checking || reading || !updated;
    save.textContent = busy ? "저장 중…" : "검토한 근거 추가";
  }

  function showDrafts(drafts, emptyMessage = "승인된 이전·현재 관측 쌍이 없어요.") {
    draft = null;
    versions.replaceChildren();
    for (const candidate of drafts) {
      const { history, dataVersion } = candidate.evidence;
      const control = button(history?.label ?? `버전 ${dataVersion}`, "sm", () => {
        draft = candidate;
        for (const choice of versions.children) choice.setAttribute("aria-pressed", String(choice === control));
        renderPreview(preview, draft);
        prepare();
      });
      versions.append(control);
    }
    if (versions.firstElementChild) versions.firstElementChild.click();
    else {
      preview.textContent = emptyMessage;
      prepare();
    }
  }

  async function loadHistory() {
    const openDraft = draft?.evidence.history ? draft : null;
    const unavailable = (message) => {
      if (openDraft) status.textContent = message;
      else showDrafts([], message);
    };
    markMode(true);
    reading = true;
    unavailable("승인된 이력을 확인하는 중…");
    sync();
    try {
      const drafts = await readApprovedHistory(samples);
      if (!sheet.dlg.open) return;
      if (openDraft && !drafts.some((candidate) => sameHistory(openDraft, candidate))) {
        unavailable("승인 범위나 관측 버전이 바뀌었어요. 이력을 다시 확인해 주세요.");
      } else {
        showDrafts(drafts);
      }
    } catch (error) {
      if (sheet.dlg.open) unavailable(error.message);
    } finally {
      reading = false;
      sync();
    }
  }

  function prepare() {
    updated = null;
    status.textContent = "";
    if (draft && target) {
      try {
        updated = appendDraft(target.content, draft);
        if (updated === null) status.textContent = "이 버전의 근거가 이미 선택한 노트에 있어요.";
      } catch (error) {
        status.textContent = error.message;
      }
    }
    sync();
  }

  async function selectTarget(path, control) {
    const request = ++sequence;
    target = null;
    checking = true;
    for (const entry of targets.querySelectorAll("button")) entry.setAttribute("aria-pressed", String(entry === control));
    destination.textContent = `${path} · 확인 중…`;
    prepare();
    try {
      const page = await api.page(path);
      if (request !== sequence || !sheet.dlg.open) return;
      checkDestination(page);
      target = page;
      destination.textContent = `추가 위치 · ${page.path}`;
      prepare();
    } catch (error) {
      if (request !== sequence || !sheet.dlg.open) return;
      control.setAttribute("aria-pressed", "false");
      destination.textContent = "저장할 노트를 다시 선택해 주세요.";
      status.textContent = error.message;
    } finally {
      if (request === sequence) {
        checking = false;
        sync();
      }
    }
  }

  async function saveDraft() {
    if (save.disabled) return;
    busy = true;
    sync();
    try {
      const fresh = await api.page(target.path);
      checkDestination(fresh);
      if (fresh.meta.page_uid !== target.meta.page_uid || fresh.content_revision !== target.content_revision) {
        throw new Error("노트가 바뀌었어요. 노트를 다시 선택하고 초안을 검토해 주세요.");
      }
      if (draft.evidence.history) {
        const authorized = await readApprovedHistory(samples);
        if (!authorized.some((candidate) => sameHistory(draft, candidate))) {
          throw new Error("승인 범위나 관측 버전이 바뀌었어요. 이력을 다시 조회해 주세요.");
        }
        await saveApprovedHistory(draft, target);
      } else {
        await api.writePage(target.path, updated, target.content_revision, target.meta.page_uid);
      }
      toast("검토 근거를 노트에 추가했어요");
      sheet.close();
      location.hash = pageHash(target.path);
    } catch (error) {
      if (!draft.evidence.history) {
        target = null;
        updated = null;
        targets.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
        destination.textContent = "저장할 노트를 다시 선택해 주세요.";
      }
      status.textContent = error.message;
    } finally {
      busy = false;
      sync();
    }
  }

  markMode(false);
  sync();
  preview.append(el("p", "muted", "샘플 불러오는 중…"));
  try {
    const [loaded, tree] = await Promise.all([
      fetch(SAMPLE_URL).then((response) => {
        if (!response.ok) throw new Error("샘플을 불러오지 못했어요.");
        return response.json();
      }),
      api.tree(),
    ]);
    if (!sheet.dlg.open) return;
    const drafts = loaded.map(buildDraft);
    samples = loaded;
    showDrafts(drafts);
    const paths = ordinaryNotes(tree);
    const paintTargets = () => {
      const query = search.value.trim().toLocaleLowerCase();
      const matches = paths.filter((path) => path.toLocaleLowerCase().includes(query));
      const items = matches.slice(0, 10).map((path) => {
        const control = button(path, "sm", () => selectTarget(path, control));
        control.setAttribute("aria-pressed", String(target?.path === path));
        return control;
      });
      if (matches.length > 10) items.push(el("p", "muted", "경로를 검색하면 다른 노트를 찾을 수 있어요."));
      if (!items.length) items.push(el("p", "muted", paths.length
        ? "검색에 맞는 노트가 없어요." : "먼저 일반 노트를 만들어 주세요."));
      targets.replaceChildren(...items);
    };
    searchField.hidden = paths.length <= 10;
    search.addEventListener("input", paintTargets);
    paintTargets();
  } catch (error) {
    preview.textContent = "초안을 불러오지 못했어요.";
    status.textContent = error.message;
  }
}
