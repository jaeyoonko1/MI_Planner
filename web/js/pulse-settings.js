const endpoint = "/api/pulse/control";
const headers = { "Content-Type": "application/json", "X-MI-Pulse-Bridge": "1" };

async function control(path, method, body) {
  const response = await fetch(endpoint + path, {
    method, headers, body: JSON.stringify(body), cache: "no-store", credentials: "same-origin",
    signal: AbortSignal.timeout(17_000),
  });
  const data = await response.json();
  if (typeof data.version !== "string") throw new Error(data.error || "MI Pulse 상태를 확인할 수 없어요.");
  return { data, conflict: response.status === 409 };
}

export function initPulseSettings() {
  const trigger = document.getElementById("settings-trigger");
  const dialog = document.getElementById("planner-settings");
  const toggle = document.getElementById("pulse-setting-switch");
  const status = document.getElementById("pulse-setting-status");
  const autostartOff = document.getElementById("pulse-autostart-off");
  let state, interval, operation, checking, notice;
  let epoch = 0;

  function paint() {
    if (state?.running != null) toggle.setAttribute("aria-checked", String(state.running));
    toggle.disabled = !!operation || !state?.available || state.running == null;
    autostartOff.hidden = !state?.available || !state.enabled || state.running !== false;
    autostartOff.disabled = !!operation;
    const scope = [];
    if (state?.previous_windows) scope.push(`이전 설치 창 ${state.previous_windows}개 · 이 스위치는 현재 설치 창만 제어해요.`);
    if (state?.previous_source_in_use) scope.push("이전 보관함을 사용하는 Pulse가 있어요. 이전 창에서 확인해 주세요.");
    if (state?.previous_windows || state?.previous_source_in_use) {
      if (!state.running) scope.push("이전 창에서 메모를 확인하고 종료한 뒤 여기서 켜 주세요.");
    } else if (state?.confirm_install && !state.running) {
      scope.push("새 보관함의 Pulse를 사용하려면 여기서 켜 주세요. 이전 초안은 이전 보관함에서 확인할 수 있어요.");
    }
    const running = state?.running === true ? "실행 중" : state?.running === false ? "꺼짐" : "";
    const text = operation || ([running, ...scope, notice?.message || state?.message].filter(Boolean).join(" · ") || "실행 상태 확인 중…");
    if (status.textContent !== text) status.textContent = text;
  }

  async function refresh() {
    if (operation || checking || !dialog.open || document.hidden) return;
    const requestEpoch = epoch;
    checking = true;
    try {
      const { data } = await control("/status", "POST");
      if (requestEpoch === epoch) {
        state = data;
        if (!data.available || !notice?.conflict) notice = null;
      }
    } catch (error) {
      if (requestEpoch === epoch) {
        state = null;
        notice = { message: error.message };
      }
    } finally {
      checking = false;
      paint();
    }
  }

  async function change(enabled) {
    if (operation || !state?.available) return;
    epoch += 1;
    const version = state.version;
    operation = enabled ? "MI Pulse 시작 중…" : "MI Pulse 종료 확인 중…";
    notice = null;
    paint();
    try {
      const { data, conflict } = await control("", "PUT", { enabled, version });
      state = data;
      notice = conflict ? { conflict, message: data.error } : null;
    } catch (error) {
      state = null;
      notice = { message: error.message };
    } finally {
      operation = null;
      paint();
      refresh();
    }
  }

  trigger.addEventListener("click", () => {
    if (!operation) state = notice = null;
    dialog.showModal();
    paint();
    refresh();
    interval = setInterval(refresh, 1000);
  });
  dialog.addEventListener("close", () => {
    clearInterval(interval);
    trigger.focus();
  });
  document.addEventListener("visibilitychange", refresh);
  toggle.addEventListener("click", () => change(!state.running));
  autostartOff.addEventListener("click", () => change(false));
}
