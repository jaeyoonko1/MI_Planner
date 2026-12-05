import { chipGroup } from "./chips.js";
import { flushNoteForPublish } from "./note.js";
import { button, confirmSheet, openSheet } from "./sheet.js";
import { el } from "./ui.js";

const apiPath = "/api/pages/confluence-publish";
const modes = { inherit: "앱 기본값", on: "켜기", off: "끄기" };
const schedules = { manual: "수동", on_save: "저장 직후", idle_5m: "변경 후 5분", daily: "매일" };
const results = { created: "Confluence에 새 페이지를 게시했어요.", updated: "Confluence 페이지를 갱신했어요.",
  unchanged: "현재 저장본은 이미 게시됐어요." };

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

function targetPicker(targets, value, fallback) {
  const label = el("label", "publish-target", "목적지");
  const select = el("select");
  select.add(new Option(fallback, ""));
  for (const name of targets) select.add(new Option(name, name));
  if (value && !targets.includes(value)) select.add(new Option(`${value} (등록 해제됨)`, value));
  select.value = value || "";
  label.append(select);
  return { label, select };
}

async function requestPolicy(url, update, method = update ? "PUT" : "GET") {
  const response = await fetch(url, {
    method,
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
  const url = apiPath + "?" + query;

  function render(state, feedback = "") {
    summary.textContent = `Confluence 게시 설정 · ${stateLabel(state)}`;
    const form = el("form", "publish-form");
    const fields = el("fieldset", "publish-fields");
    const mode = choices("게시 여부", modes, state.policy.mode);
    const schedule = choices("게시 주기", { "": "페이지 기본값", ...schedules }, state.policy.schedule || "");
    const target = targetPicker(state.targets, state.policy.target, "페이지 기본값");
    const dailyTime = el("input");
    dailyTime.type = "time";
    dailyTime.setAttribute("aria-label", "매일 게시 시각 (한국 시간)");
    dailyTime.value = state.policy.daily_time || "";
    const save = el("button", state.can_publish ? "btn sm ghost" : "btn sm pri", "설정 저장");
    save.type = "submit";
    const publish = button("지금 게시", state.can_publish ? "sm pri" : "sm ghost", submitPublish);
    publish.disabled = !state.can_publish;
    const actions = el("div", "publish-choices");
    actions.append(save, publish);
    const hint = !state.enabled ? "게시하려면 설정에서 켜기를 선택해 주세요."
      : !state.ready ? "등록된 게시 목적지를 먼저 선택해 주세요."
      : !state.can_publish ? "이 목적지에 승인된 게시 연결이 필요해요."
      : "지금 게시를 실행하면 노트를 저장하고 선택한 목적지에 게시해요.";
    const reload = el("button", "btn sm", "다시 불러오기");
    reload.type = "button";
    reload.hidden = true;
    reload.addEventListener("click", load);
    fields.append(
      el("div", "publish-label", "게시 여부"), mode,
      target.label,
      el("div", "publish-label", "게시 주기"), schedule, dailyTime,
      el("p", "publish-hint", state.schedule !== "manual" && state.enabled
        ? `${hint} ${state.automatic_ready ? "자동 게시가 설정되어 있어요." : "자동 게시를 연결하려면 설정을 저장해 주세요."}`
        : hint), actions,
    );
    form.append(fields);
    status.textContent = feedback;
    body.replaceChildren(form, reload, status);
    const selectedPolicy = () => ({ mode: mode.getValue(), target: target.select.value || null,
      schedule: schedule.getValue() || null, daily_time: dailyTime.value || null });

    async function submitPublish() {
      const policy = selectedPolicy();
      if (policy.mode !== state.policy.mode || policy.target !== (state.policy.target || null)
          || policy.schedule !== (state.policy.schedule || null)
          || policy.daily_time !== (state.policy.daily_time || null)) {
        status.textContent = "게시 설정을 먼저 저장해 주세요.";
        return;
      }
      fields.disabled = true;
      status.textContent = "게시할 저장본을 준비하는 중…";
      try {
        const revision = await flushNoteForPublish(page.path);
        if (!revision) throw new Error("노트를 저장하지 못했어요. 편집 화면에서 저장을 확인해 주세요.");
        if (!details.isConnected) return;
        const pending = await requestPolicy(apiPath + "/prepare?" + query,
          { expected: state.policy, target: state.target, binding_revision: state.binding_revision,
            content_revision: revision }, "POST");
        if (!details.isConnected) return;
        status.textContent = "";
        const preview = el("pre", "publish-preview", pending.markdown || "(빈 본문)");
        preview.tabIndex = 0;
        preview.setAttribute("aria-label", "게시할 저장본");
        const confirmed = await confirmSheet({
          title: "Confluence에 지금 게시",
          sub: `목적지 ${pending.alias} · ID ${pending.destination_id}`,
          content: [el("p", "", pending.title), el("p", "publish-status", `저장본 ${pending.revision}`), preview],
          confirmLabel: "이 저장본 게시",
        });
        if (!confirmed || !details.isConnected) return;
        status.textContent = "확인한 저장본을 게시하는 중…";
        const response = await requestPolicy(apiPath + "/now?" + query, { approval: pending.approval }, "POST");
        status.textContent = results[response.result] || "게시 결과를 확인할 수 없어요.";
      } catch (error) {
        status.textContent = error.message;
        reload.hidden = error.status !== 409;
      } finally {
        fields.disabled = false;
        if (details.isConnected) publish.focus();
      }
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const policy = selectedPolicy();
      fields.disabled = true;
      status.textContent = "설정 저장 중…";
      try {
        const useNewDefaults = policy.mode === "inherit" && state.policy.mode !== "inherit";
        const alias = policy.target || (useNewDefaults ? state.inherit_target : state.default_target);
        const bindingRevision = alias && Object.hasOwn(state.target_binding_revisions, alias)
          ? state.target_binding_revisions[alias] : undefined;
        const saved = await requestPolicy(url, { expected: state.policy, policy, binding_revision: bindingRevision });
        if (details.isConnected) {
          render(saved, saved.publish_queue_error || "게시 설정을 저장했어요.");
          body.querySelector('button[type="submit"]').focus();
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

export function mountPublishDefaults(trigger) {
  trigger.addEventListener("click", () => {
    let pending = false;
    const sheet = openSheet({ title: "Confluence 게시 기본값", sub: "앞으로 만드는 일반 노트에 적용돼요.",
      canClose: () => !pending });
    const status = el("p", "publish-status");
    status.setAttribute("role", "status");
    sheet.foot.append(button("닫기", "", () => { if (!pending) sheet.close(); }));
    const url = apiPath + "/defaults";

    async function load() {
      status.textContent = "앱 기본값을 불러오는 중…";
      sheet.body.replaceChildren(status);
      try {
        const state = await requestPolicy(url);
        if (!sheet.dlg.open) return;
        const form = el("form", "publish-form");
        const fields = el("fieldset", "publish-fields");
        const mode = choices("게시 여부", { on: "켜기", off: "끄기" }, state.defaults.enabled ? "on" : "off");
        const target = targetPicker(state.targets, state.defaults.target, "선택 안 함");
        const schedule = choices("게시 주기", schedules, state.defaults.schedule);
        const dailyTime = el("input");
        dailyTime.type = "time";
        dailyTime.setAttribute("aria-label", "기본 매일 게시 시각 (한국 시간)");
        dailyTime.value = state.defaults.daily_time;
        dailyTime.required = true;
        const save = el("button", "btn pri", "기본값 저장");
        fields.append(el("div", "publish-label", "게시 여부"), mode, target.label,
          el("div", "publish-label", "게시 주기"), schedule, dailyTime, save);
        const reload = button("다시 불러오기", "sm", load);
        reload.hidden = true;
        status.textContent = "";
        form.append(fields, reload, status);
        sheet.body.replaceChildren(form);
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          if (pending) return;
          pending = fields.disabled = true;
          status.textContent = "앱 기본값을 저장하는 중…";
          try {
            const defaults = { enabled: mode.getValue() === "on", target: target.select.value || null,
              schedule: schedule.getValue(), daily_time: dailyTime.value };
            const saved = await requestPolicy(url, { expected: state.defaults, defaults });
            state.defaults = saved.defaults;
            reload.hidden = true;
            status.textContent = "새 노트의 기본값을 저장했어요.";
          } catch (error) {
            status.textContent = error.message;
            reload.hidden = error.status !== 409;
          } finally {
            pending = fields.disabled = false;
            save.focus();
          }
        });
      } catch (error) {
        status.textContent = error.message;
        sheet.body.append(button("다시 시도", "sm", load));
      }
    }
    load();
  });
}
