import { chipGroup } from "./chips.js";
import { el } from "./ui.js";

const modes = { inherit: "앱 기본값", on: "켜기", off: "끄기" };
const schedules = { manual: "수동", on_save: "저장 직후", idle_5m: "변경 후 5분", daily: "매일" };

function choices(label, values, initial) {
  const options = Object.entries(values).map(([value, label]) => ({ value, label }));
  const group = chipGroup(options, initial);
  group.classList.add("publish-choices");
  group.setAttribute("aria-label", label);
  return group;
}

function stateLabel(state) {
  if (!state.enabled) return "꺼짐";
  if (!state.ready) return "목적지 필요";
  return `${state.target} · ${schedules[state.schedule]}`;
}

async function requestPolicy(url, update) {
  const response = await fetch(url, {
    method: update ? "PUT" : "GET",
    mode: "same-origin",
    headers: { "X-MI-Publish-Policy": "1", ...(update && { "Content-Type": "application/json" }) },
    body: update ? JSON.stringify(update) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "게시 설정을 불러올 수 없어요."), { status: response.status });
  }
  return data;
}

export function mountPublishPolicy(view, page) {
  if (page.meta.type !== "note" || !page.meta.page_uid || page.path.split("/")[0] === "일지") return;
  const anchor = view.querySelector(":scope > .page-references")
    || view.querySelector(":scope > .page-title");
  if (!anchor) return;
  const details = el("details", "publish-policy");
  const summary = el("summary", "", "Confluence 게시 설정");
  const body = el("div", "publish-body");
  const status = el("p", "publish-status");
  status.setAttribute("role", "status");
  details.append(summary, body);
  anchor.after(details);
  const query = new URLSearchParams({ path: page.path, page_uid: page.meta.page_uid });
  const url = "/api/pages/confluence-publish?" + query;

  function render(state, feedback = "") {
    summary.textContent = `Confluence 게시 설정 · ${stateLabel(state)}`;
    const form = el("form", "publish-form");
    const fields = el("fieldset", "publish-fields");
    const mode = choices("게시 여부", modes, state.policy.mode);
    const schedule = choices("게시 주기", { "": "앱 기본값", ...schedules }, state.policy.schedule || "");
    const targetLabel = el("label", "publish-target", "목적지");
    const target = el("select");
    target.add(new Option("앱 기본값", ""));
    for (const name of state.targets) target.add(new Option(name, name));
    if (state.policy.target && !state.targets.includes(state.policy.target)) {
      target.add(new Option(`${state.policy.target} (등록 해제됨)`, state.policy.target));
    }
    target.value = state.policy.target || "";
    const save = el("button", "btn sm pri", "설정 저장");
    const reload = el("button", "btn sm", "다시 불러오기");
    reload.type = "button";
    reload.hidden = true;
    reload.addEventListener("click", load);
    targetLabel.append(target);
    fields.append(
      el("div", "publish-label", "게시 여부"), mode,
      targetLabel,
      el("div", "publish-label", "게시 주기"), schedule,
      el("p", "publish-hint", "설정만 저장돼요. 실제 게시 연결은 준비 중이에요."), save,
    );
    form.append(fields);
    status.textContent = feedback;
    body.replaceChildren(form, reload, status);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const policy = { mode: mode.getValue(), target: target.value || null, schedule: schedule.getValue() || null };
      fields.disabled = true;
      status.textContent = "설정 저장 중…";
      try {
        const saved = await requestPolicy(url, { expected: state.policy, policy });
        if (details.isConnected) {
          render(saved, "게시 설정을 저장했어요.");
          body.querySelector('button.btn.pri').focus();
        }
      } catch (error) {
        if (details.isConnected) {
          status.textContent = error.message;
          reload.hidden = error.status !== 409;
        }
      } finally {
        fields.disabled = false;
      }
    });
  }

  async function load() {
    status.textContent = "게시 설정을 불러오는 중…";
    body.replaceChildren(status);
    try {
      const state = await requestPolicy(url);
      if (details.isConnected) render(state);
    } catch (error) {
      if (!details.isConnected) return;
      status.textContent = error.message;
      const retry = el("button", "btn sm", "다시 시도");
      retry.addEventListener("click", load);
      body.append(retry);
    }
  }

  details.addEventListener("toggle", () => {
    if (details.open && !body.hasChildNodes()) load();
  });
}
