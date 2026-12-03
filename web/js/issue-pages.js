import { api } from "./api.js";
import { el } from "./ui.js";

// One picker for drafts and persisted issues; only the relationship is ever removed.
export function pageLinks({ taskId = null } = {}) {
  const root = el("section", "pg-values issue-pages");
  root.setAttribute("aria-label", "연결 페이지");
  const list = el("div", "pg-values");
  const input = el("input", "txt-in");
  input.type = "search";
  input.placeholder = "기존 페이지 제목·경로 검색";
  input.setAttribute("aria-label", "기존 페이지 검색");
  const results = el("div", "chips");
  const status = el("p", "hint");
  status.setAttribute("role", "status");
  root.append(list, input, results, status);
  let selected = [], candidates = [], seq = 0, timer, busy = false, changes = 0;

  function paint() {
    list.replaceChildren();
    if (!selected.length) list.append(el("span", "hint", "연결된 페이지 없음"));
    for (const p of selected) {
      const row = el("div", "chips");
      const available = p.available !== false;
      const label = `${p.title || p.path || p.page_path}${p.is_default ? " · 기본" : ""}${available ? "" : " · 휴지통/없음"}`;
      const title = el(available ? "a" : "span", "pg-link", label);
      if (available) title.href = "#/page/" + (p.path || p.page_path).split("/").map(encodeURIComponent).join("/");
      const remove = el("button", "btn quiet sm", "연결 해제");
      remove.type = "button";
      remove.disabled = busy;
      remove.setAttribute("aria-label", `${p.title || p.page_path} 연결 해제`);
      remove.addEventListener("click", () => mutate(async () => {
        selected = taskId ? await api.unlinkIssuePage(taskId, p.page_uid) : selected.filter((v) => v.page_uid !== p.page_uid);
      }));
      row.append(title, remove);
      list.append(row);
    }
    results.replaceChildren();
    for (const p of candidates) {
      const attached = selected.some((v) => v.page_uid === p.page_uid);
      const b = el("button", "chip", `${p.path}${attached ? " · 연결됨" : " · 연결"}`);
      b.type = "button";
      b.disabled = attached || busy;
      b.addEventListener("click", () => mutate(async () => {
        selected = taskId ? await api.linkIssuePages(taskId, [p]) : [...selected, p];
      }));
      results.append(b);
    }
  }

  async function mutate(action) {
    if (busy) return;
    changes++;
    busy = true;
    paint();
    try { await action(); status.textContent = "관계만 변경했어요. 페이지 본문은 그대로예요."; }
    catch (e) { status.textContent = e.message; }
    finally { busy = false; paint(); }
  }

  async function search(ticket) {
    try {
      const found = await api.pageCandidates(input.value.trim());
      if (ticket !== seq) return;
      candidates = found;
      status.textContent = found.length ? "여러 이슈가 같은 페이지를 연결할 수 있어요." : "검색 결과 없음";
      paint();
    } catch (e) { if (ticket === seq) status.textContent = e.message; }
  }
  input.addEventListener("input", () => {
    const ticket = ++seq;
    clearTimeout(timer);
    candidates = [];
    paint();
    timer = setTimeout(() => search(ticket), 180);
  });
  input.addEventListener("focus", () => search(++seq));
  if (taskId) api.issuePages(taskId).then((items) => {
    if (!changes) { selected = items; paint(); }
  }).catch((e) => { if (!changes) status.textContent = e.message; });
  paint();
  return {
    el: root,
    value: () => selected.map((p) => ({ path: p.path || p.page_path, page_uid: p.page_uid })),
    reset: () => { selected = []; candidates = []; input.value = ""; seq++; paint(); },
  };
}
