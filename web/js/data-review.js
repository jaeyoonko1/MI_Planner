import { api } from "./api.js";
import { appendDraft, buildDraft, SAMPLE_URL } from "./data-review-model.js";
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
  const { source, dataVersion, queryId, filters, analysis, unit, upperLimit, value, uncertainty, assessment } = evidence;
  const list = el("dl");
  const sourceLink = el("a", "link", `${source.adapterId} / ${source.instanceId} / ${source.originalId}`);
  sourceLink.href = source.url;
  sourceLink.target = "_blank";
  sourceLink.rel = "noopener";
  const entries = [
    ["측정값 / 상한", `${value ?? "누락"} / ${upperLimit ?? "누락"} (${unit})`],
    ["측정 불확실성", uncertainty == null ? "누락" : `±${uncertainty} ${unit}`],
    ["원본", sourceLink], ["버전", `원본 ${source.version} · 데이터 ${dataVersion}`],
    ["조회 시각", `${source.retrievedAt} (${source.timeZone})`], ["승인 쿼리", queryId],
    ["필터", JSON.stringify(filters)], ["분석 조건", JSON.stringify(analysis)],
  ];
  for (const [label, value] of entries) {
    const cell = el("dd");
    cell.append(value);
    list.append(el("dt", "", label), cell);
  }
  preview.replaceChildren(el("h3", "", assessment.label), el("p", "", assessment.reason), list);
}

function checkDestination(page) {
  if (page.meta.type !== "note" || page.meta.task_id != null || page.linked_issues.length
    || !page.meta.page_uid || !page.content_revision) {
    throw new Error("현재 저장할 수 있는 일반 노트를 선택해 주세요.");
  }
}

export async function openDataReview() {
  let busy = false;
  let checking = false;
  let draft;
  let target;
  let updated;
  let sequence = 0;
  const sheet = openSheet({ title: "데이터 검토 초안", wide: true, canClose: () => !busy });
  sheet.dlg.classList.add("sample-review");
  const versions = el("div", "sample-review-switch");
  versions.setAttribute("aria-label", "샘플 버전");
  const preview = el("section", "panel sample-review-preview");
  preview.setAttribute("aria-live", "polite");
  const search = el("input", "");
  search.type = "search";
  const searchField = el("label", "eval-field", "노트 경로 검색");
  searchField.append(search);
  searchField.hidden = true;
  const targets = el("div", "sample-review-targets");
  const destination = el("p", "muted", "저장할 일반 노트를 선택해 주세요.");
  const status = el("p", "ferr");
  status.setAttribute("role", "alert");
  const close = button("닫기", "", sheet.close);
  const save = button("검토한 근거 추가", "pri", saveDraft);
  sheet.body.append(el("h3", "", "합성 데이터 버전"), versions, preview,
    el("h3", "", "저장할 노트"), searchField, targets, destination, status);
  sheet.foot.append(close, save);

  function sync() {
    versions.inert = busy;
    targets.inert = busy;
    search.disabled = busy;
    close.disabled = busy;
    save.disabled = busy || checking || !updated;
    save.textContent = busy ? "저장 중…" : "검토한 근거 추가";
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
      destination.textContent = "저장할 일반 노트를 선택해 주세요.";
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
      await api.writePage(target.path, updated, target.content_revision, target.meta.page_uid);
      toast("검토 근거를 노트에 추가했어요");
      sheet.close();
      location.hash = pageHash(target.path);
    } catch (error) {
      target = null;
      updated = null;
      targets.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      destination.textContent = "같은 노트를 다시 선택하면 현재 저장 결과를 확인할 수 있어요.";
      status.textContent = error.status === 409
        ? "노트가 바뀌었어요. 노트를 다시 선택하고 초안을 검토해 주세요." : error.message;
    } finally {
      busy = false;
      sync();
    }
  }

  sync();
  preview.append(el("p", "muted", "샘플 불러오는 중…"));
  try {
    const [samples, tree] = await Promise.all([
      fetch(SAMPLE_URL).then((response) => {
        if (!response.ok) throw new Error("샘플을 불러오지 못했어요.");
        return response.json();
      }),
      api.tree(),
    ]);
    if (!sheet.dlg.open) return;
    for (const sample of samples) {
      const candidate = buildDraft(sample);
      const control = button(`버전 ${sample.dataVersion}`, "sm", () => {
        draft = candidate;
        for (const choice of versions.children) choice.setAttribute("aria-pressed", String(choice === control));
        renderPreview(preview, draft);
        prepare();
      });
      versions.append(control);
    }
    versions.firstElementChild.click();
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
