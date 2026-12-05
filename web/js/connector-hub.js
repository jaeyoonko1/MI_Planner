import { api } from "./api.js";
import { button, openSheet } from "./sheet.js";
import { el } from "./ui.js";

const connectors = new Map([
  ["skills", "로컬 스킬"],
  ["document_service", "문서 서비스"],
  ["sample_documents", "예시 문서"],
  ["sample_records", "예시 기록"],
]);
const capabilities = new Map([["list", "목록 조회"], ["read", "읽기"], ["preview", "미리보기"]]);
const sources = new Map([["built_in", "앱 내장"], ["catalog", "커넥터 목록"], ["fixture", "합성 테스트"]]);
const statuses = new Map([["available", "사용 가능"], ["denied", "권한 없음"], ["unverified", "권한 미확인"]]);

function connectorRow(item) {
  const row = el("li", "connector-entry");
  const head = el("div", "connector-entry-head");
  head.append(el("h3", "", connectors.get(item.id)), el("span", "connector-source", sources.get(item.source)));
  if (item.configuration === "unconfigured") head.append(el("span", "connector-status", "미설정"));

  const details = el("ul", "connector-capabilities");
  for (const capability of item.capabilities) {
    const line = el("li");
    const status = el("span", "connector-status", statuses.get(capability.status));
    status.dataset.access = capability.status;
    line.append(el("span", "", capabilities.get(capability.id)), status);
    details.append(line);
  }
  row.append(head, details);
  return row;
}

function openConnectorHub() {
  let pending;
  const { dlg, body, foot } = openSheet({ title: "커넥터", onClose: () => pending?.abort() });
  const info = el("p", "connector-info");
  info.setAttribute("role", "status");
  const list = el("ul", "connector-list");
  list.setAttribute("aria-label", "커넥터와 지원 기능");
  const scope = el("p", "connector-info", "이 화면은 기능 탐색 전용이에요. 실제 조회·미리보기 실행·쓰기는 미지원입니다.");
  body.append(info, scope, list);
  const refresh = button("다시 확인", "sm", load);
  foot.append(refresh);

  async function load() {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    list.replaceChildren();
    info.textContent = "커넥터 상태를 확인하고 있어요.";
    refresh.disabled = true;
    try {
      const result = await api.connectorDiscovery(request.signal);
      if (request.signal.aborted || !dlg.open) return;
      if (result.version !== 1 || !["local", "synthetic"].includes(result.mode)) throw new Error();
      info.textContent = result.mode === "synthetic"
        ? "합성 테스트 · 예시 접근 상태입니다."
        : "로컬 · 지원 기능과 현재 접근 상태를 확인합니다.";
      list.replaceChildren(...result.connectors.map(connectorRow));
    } catch {
      if (!request.signal.aborted && dlg.open) info.textContent = "커넥터 상태를 불러오지 못했어요. 다시 확인해 주세요.";
    } finally {
      if (pending === request) refresh.disabled = false;
    }
  }

  void load();
}

export function mountConnectorHub() {
  document.getElementById("connector-trigger").addEventListener("click", openConnectorHub);
}
