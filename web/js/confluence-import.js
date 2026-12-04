import { button, openSheet } from "./sheet.js";
import { el } from "./ui.js";

const issues = {
  unavailable: "일부 하위 문서를 읽을 수 없습니다.",
  invalid_child: "출처를 확인할 수 없는 하위 문서를 제외했습니다.",
  limit: "미리보기 범위를 넘어 일부 하위 문서를 표시하지 못했습니다.",
};

function renderBranch(node, inputs, updateCount, ancestors = []) {
  const item = el("li", "cf-branch");
  const row = el("div", "cf-branch-row");
  const label = el("label", "cf-branch-label");
  const check = el("input");
  check.type = "checkbox";
  check.checked = true;
  inputs.push(check);
  label.append(check, el("span", "", node.source.title));
  const meta = el("div", "cf-branch-meta");
  const link = el("a", "", "원문");
  link.href = node.source.url;
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.setAttribute("aria-label", `${node.source.title} 원문 (새 탭)`);
  meta.append(el("span", "", `v${node.source.version}`), link);
  row.append(label, meta);
  item.append(row);
  for (const issue of node.issues) item.append(el("p", "cf-branch-issue", issues[issue]));
  if (node.children.length) {
    const list = el("ul", "cf-branches");
    list.append(...node.children.map((child) => renderBranch(child, inputs, updateCount, [...ancestors, check])));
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

export function mountConfluenceImport(trigger) {
  trigger.addEventListener("click", openConfluenceImport);
}

function openConfluenceImport() {
  let pending;
  const sheet = openSheet({
    title: "Confluence 가져오기 미리보기",
    wide: true,
    onClose: () => pending?.abort(),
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
  sheet.body.append(form, status, result);
  sheet.foot.append(close);

  input.addEventListener("input", () => {
    result.replaceChildren();
    status.textContent = "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending) return;
    const controller = new AbortController();
    pending = controller;
    preview.disabled = true;
    input.readOnly = true;
    result.replaceChildren();
    status.textContent = "문서 트리를 읽고 있습니다…";
    try {
      const response = await fetch("/api/confluence-import/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-MI-Confluence-Preview": "1" },
        body: JSON.stringify({ url: input.value.trim() }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.root) throw new Error(data.error || "문서 트리를 읽을 수 없습니다.");
      const inputs = [];
      const updateCount = () => {
        const selected = inputs.filter((check) => check.checked).length;
        status.textContent = `문서 ${selected}개 선택 · 조회 ${inputs.length}개`;
      };
      const list = el("ul", "cf-branches");
      list.append(renderBranch(data.root, inputs, updateCount));
      result.append(list);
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
  input.focus();
}
