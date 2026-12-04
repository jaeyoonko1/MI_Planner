import { el } from "./ui.js";
import { pageHash } from "./wikilinks.js";

function renderGraph({ center, incoming, outgoing }) {
  const diagram = el("div", "page-graph-diagram");
  function neighbors(label, nodes) {
    const group = el("section", "page-graph-side");
    group.append(el("h3", "", label));
    if (!nodes.length) {
      group.append(el("p", "page-graph-empty", "없음"));
      return group;
    }
    const list = el("ul");
    for (const node of nodes) {
      const item = el("li");
      const link = el("a", "page-graph-node", node.title);
      link.href = pageHash(node.path);
      if (node.path !== node.title) link.append(el("small", "", node.path));
      item.append(link);
      list.append(item);
    }
    group.append(list);
    return group;
  }
  function arrow(visible) {
    const element = el("span", "page-graph-arrow", visible ? "→" : "");
    element.setAttribute("aria-hidden", "true");
    return element;
  }
  const current = el("div", "page-graph-node page-graph-center");
  current.append(el("small", "", "현재 문서"), el("strong", "", center.title));
  if (center.path !== center.title) current.append(el("small", "", center.path));
  diagram.append(neighbors("이 문서를 참조", incoming), arrow(incoming.length), current,
    arrow(outgoing.length), neighbors("이 문서에서 참조", outgoing));
  return diagram;
}

export function mountPageGraph(after, page) {
  const details = el("details", "page-graph");
  const summary = el("summary", "", "문서 연결 그래프");
  const panel = el("div", "references-body page-graph-body");
  const status = el("p", "references-status");
  status.setAttribute("role", "status");
  const result = el("div");
  panel.append(status, result);
  details.append(summary, panel);
  after.after(details);
  let request;

  async function load() {
    request?.abort();
    const controller = request = new AbortController();
    const active = () => details.isConnected && details.open && request === controller;
    const params = new URLSearchParams({ path: page.path });
    if (page.meta.page_uid) params.set("page_uid", page.meta.page_uid);
    status.textContent = "문서 연결을 찾는 중…";
    result.replaceChildren();
    try {
      const response = await fetch("/api/search/page-graph?" + params, { signal: controller.signal });
      if (!active()) return;
      if (response.status === 404) {
        status.textContent = "페이지가 이동했거나 바뀌었어요. 트리에서 문서를 다시 열어 주세요.";
        return;
      }
      if (!response.ok) throw new Error("Graph request failed");
      const data = await response.json();
      if (!active()) return;
      const hasConnections = data.incoming.length || data.outgoing.length;
      status.textContent = data.incomplete ? "표시 또는 탐색 한도까지 찾았어요. 연결이 더 있을 수 있어요."
        : hasConnections ? "" : "저장된 문서 연결이 없어요.";
      if (hasConnections) result.append(renderGraph(data));
    } catch {
      if (!active()) return;
      status.textContent = "문서 연결을 불러오지 못했어요.";
      const retry = el("button", "btn sm", "다시 시도");
      retry.type = "button";
      retry.addEventListener("click", load);
      result.append(retry);
    }
  }

  details.addEventListener("toggle", () => {
    if (details.open) load();
    else request?.abort();
  });
}
