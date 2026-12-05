import { api } from "./api.js";
import { mountCanvasButton } from "./page-canvas.js";
import { mountPageGraph } from "./page-graph.js";
import { el } from "./ui.js";

export function sameSource(previous, current) {
  return previous.page_uid
    ? previous.page_uid === current.page_uid
    : Boolean(previous.created) && previous.created === current.created;
}

export async function verifyReference(page, kind, entry) {
  if (kind === "canvas") return api.canvasSource(entry);
  const result = await api.references(page.path, page.meta.page_uid, entry.path || page.path);
  if (kind === "issues") return result.issues.find(issue => issue.issue_uid === entry.issue_uid);
  const lines = result[kind].filter(line => sameSource(entry, line) && line.date === entry.date
    && line.line_key === entry.line_key);
  if (lines.length === 1) return lines[0];
  const sameLine = lines.find(line => line.line === entry.line);
  return sameLine && { ...sameLine, quote: null };
}

export function mountReferences(host, page, onOpen) {
  const details = el("details", "page-references");
  const summary = el("summary", "", "이 문서를 쓰는 곳");
  const panel = el("div", "references-body");
  const status = el("p", "references-status");
  status.setAttribute("role", "status");
  const results = el("div", "references-results");
  panel.append(status, results);
  details.append(summary, panel);
  const title = host.querySelector(":scope > .page-title");
  if (title) title.after(details);
  else host.prepend(details);
  mountPageGraph(details, page);
  mountCanvasButton(details, page, onOpen);
  let request;
  let opening = false;

  function group(kind, label, rows) {
    const section = el("section", "references-group");
    section.append(el("h3", "", label));
    const list = el("ul");
    for (const entry of rows) {
      const li = el("li");
      const button = el("button", "references-source");
      button.type = "button";
      button.append(el("strong", "", kind === "issues" ? entry.title : entry.date || entry.title));
      if (kind !== "issues") button.append(el("span", "references-quote", entry.snippet));
      if (kind !== "journal") {
        button.append(el("small", "", kind === "issues" ? `#${entry.id}` : entry.path));
      }
      button.addEventListener("click", async () => {
        if (opening) return;
        opening = true;
        const active = () => button.isConnected && details.open;
        status.textContent = "원문 위치를 확인하는 중…";
        try {
          await onOpen(kind, entry, active);
        } finally {
          opening = false;
          if (active()) status.textContent = "";
        }
      });
      li.append(button);
      list.append(li);
    }
    section.append(list);
    return section;
  }

  async function load() {
    request?.abort();
    const controller = request = new AbortController();
    const active = () => details.isConnected && details.open && controller === request;
    status.textContent = "참조를 찾는 중…";
    results.replaceChildren();
    try {
      const data = await api.references(page.path, page.meta.page_uid, undefined, controller.signal);
      if (!active()) return;
      const groups = [["issues", "이슈"], ["journal", "일지"], ["pages", "페이지"]]
        .filter(([kind]) => data[kind].length)
        .map(([kind, label]) => group(kind, label, data[kind]));
      results.replaceChildren(...groups);
      status.textContent = groups.length ? "" : "저장된 참조가 없어요.";
    } catch {
      if (!active()) return;
      status.textContent = "참조를 불러오지 못했어요.";
      const retry = el("button", "btn sm", "다시 시도");
      retry.type = "button";
      retry.addEventListener("click", load);
      results.replaceChildren(retry);
    }
  }

  details.addEventListener("toggle", () => {
    if (details.open) load();
    else request?.abort();
  });
}

export function markSource(element) {
  element.classList.add("reference-hit");
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
  const editor = element.closest("[contenteditable]");
  editor?.addEventListener("input", () => element.classList.remove("reference-hit"), { once: true });
}

export function revealPageQuote(body, page, source) {
  if (!source?.quote || page.content.split(/\r?\n/).filter(line => line === source.quote).length !== 1) return;
  const matches = body.matches(".content")
    ? (body.textContent.trim() === source.quote.trim() ? [body] : [])
    : [...body.querySelectorAll(".note-editor > [data-src]:not([data-raw])")]
      .filter(element => element.dataset.src === source.quote);
  if (matches.length === 1) markSource(matches[0]);
}

export async function matchesRevision(text, revision) {
  if (!revision || !globalThis.crypto?.subtle) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("") === revision;
}
