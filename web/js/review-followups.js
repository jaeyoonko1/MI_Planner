import { api } from "./api.js";
import { reviewRecords } from "./data-review-model.js";
import { hub } from "./hub.js";
import { button, openSheet } from "./sheet.js";
import { openParentSheet } from "./structissue.js";
import { toast } from "./toast.js";
import { el } from "./ui.js";

export function mountReviewFollowups(host, page, { flush, openTask }) {
  if (!page.content.includes("```sample-evidence-v1")) return;
  host.append(button("후속 할일", "sample-followup-entry sm", () => openFollowups(page, flush, openTask)));
}

async function openFollowups(page, flush, openTask) {
  let busy = false;
  let ready = false;
  let parent = null;
  const sheet = openSheet({ title: "검토 근거에서 후속 할일 추가", canClose: () => !busy });
  sheet.dlg.classList.add("sample-followup-sheet");
  const choice = el("select");
  choice.append(el("option", "", "근거를 선택하세요"));
  choice.firstElementChild.value = "";
  const title = el("input");
  title.type = "text";
  title.maxLength = 120;
  const field = (label, control) => {
    const wrapper = el("label", "eval-field", label);
    wrapper.append(control);
    return wrapper;
  };
  const parentText = el("span", "muted", "최상위");
  const parentChoice = button("상위 이슈 지정…", "sm");
  const parentRow = el("div", "sample-followup-parent");
  parentRow.append(parentText, parentChoice);
  const status = el("p", "ferr");
  status.setAttribute("role", "alert");
  const cancel = button("취소", "", sheet.close);
  const submit = button("할일 추가", "pri", save);
  sheet.body.append(el("p", "muted", `출처 · ${page.path}`), field("검토 근거", choice),
    field("할일 제목", title), parentRow, status);
  sheet.foot.append(cancel, submit);

  let current;
  function sync() {
    cancel.disabled = busy;
    choice.disabled = title.disabled = parentChoice.disabled = busy || !ready;
    submit.disabled = busy || !ready || !choice.value || !title.value.trim();
    submit.textContent = busy ? "추가 중…" : "할일 추가";
  }

  async function save() {
    if (submit.disabled) return;
    busy = true;
    sync();
    status.textContent = "";
    try {
      const { task, created } = await api.addReviewFollowup({
        path: current.path,
        page_uid: current.meta.page_uid,
        content_revision: current.content_revision,
        record_key: JSON.parse(choice.value),
        title: title.value.trim(),
        parent_task_id: parent,
      });
      hub.putTask(task);
      hub.emit({ kind: "task", id: task.id });
      sheet.close();
      toast(created ? `할일 #${task.id}을 추가했어요` : `이미 연결된 할일 #${task.id}이 있어요`, {
        action: { label: "할일 열기", run: () => openTask(task) },
      });
    } catch (error) {
      if (error.status === 409) {
        ready = false;
        status.textContent = `${error.message} 닫고 다시 확인해 주세요.`;
      } else {
        if (error.status === 410) ready = false;
        status.textContent = error.message;
      }
    } finally {
      busy = false;
      sync();
    }
  }

  choice.addEventListener("change", () => {
    if (!title.value.trim() && choice.value) title.value = "검토 결과 후속 확인";
    sync();
  });
  title.addEventListener("input", sync);
  title.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save(); }
  });
  sync();
  try {
    if (!await flush()) throw new Error("편집 중인 노트를 저장한 뒤 다시 열어 주세요.");
    const [fresh, { items }, levels] = await Promise.all([
      api.page(page.path), api.todos({}), api.structureLevels(),
    ]);
    if (!sheet.dlg.open) return;
    if (fresh.meta.page_uid !== page.meta.page_uid) throw new Error("원본 노트가 바뀌었어요. 다시 열어 주세요.");
    const records = reviewRecords(fresh.content).filter(({ evidence }) => evidence.source.adapterId === "sample_records");
    const counts = new Map();
    for (const { key } of records) counts.set(key, (counts.get(key) || 0) + 1);
    for (const { key, evidence } of records) {
      if (counts.get(key) !== 1) continue;
      const option = el("option", "", `${evidence.source.originalId} · 데이터 ${evidence.dataVersion} · ${evidence.assessment?.label || "검토 근거"}`);
      option.value = key;
      choice.append(option);
    }
    if (choice.options.length === 1) throw new Error("선택할 수 있는 저장된 검토 근거가 없어요.");
    current = fresh;
    parentChoice.addEventListener("click", () => openParentSheet({
      task: { id: null, parent_task_id: parent }, tasks: items, levels,
      onPick: (id) => {
        parent = id;
        const picked = items.find((task) => task.id === id);
        parentText.textContent = picked ? `#${picked.id} ${picked.title}` : "최상위";
      },
    }));
    ready = true;
    sync();
    choice.focus();
  } catch (error) {
    if (sheet.dlg.open) status.textContent = error.message;
  }
}
