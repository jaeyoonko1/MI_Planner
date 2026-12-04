import { el } from "./ui.js";
import { progressTotals, UNASSIGNED } from "./eval-board-model.js";

const STATE = { active: "진행 중", done: "완료", hold: "보류" };
const HEX = /^#[0-9a-fA-F]{6}$/;

export function evaluationCard(evaluation, pageHref, countLabel) {
  const card = el(evaluation.page_path ? "a" : "article", "card eval-row");
  if (evaluation.page_path) card.href = pageHref(evaluation.page_path);
  const top = el("div", "eval-card-head");
  top.append(el("h2", "", evaluation.name), el("span", "chip", evaluation.page_path ? STATE[evaluation.status] : "연결 페이지 없음"));
  card.append(top, el("p", "muted", countLabel));
  const summary = evaluation.progress;
  if (!summary) { card.append(el("p", "muted", "진행 요약을 불러오지 못했어요.")); return card; }
  const counts = new Map(Object.entries(summary.counts));
  const last = evaluation.stages.at(-1);
  const progress = progressTotals(counts, summary.active, last?.key);
  const label = `${progress.done} / ${progress.active}칸 완료 · ${progress.percent}%`;
  const status = el("div", "eval-card-progress");
  status.append(el("strong", "", label), el("span", summary.warned ? "eval-card-late" : "muted", `기준시간 초과 ${summary.warned}칸`));
  const meter = el("div", "sr-only");
  meter.setAttribute("role", "progressbar");
  meter.setAttribute("aria-label", "완료 비율");
  meter.setAttribute("aria-valuemin", "0"); meter.setAttribute("aria-valuemax", "100");
  meter.setAttribute("aria-valuenow", String(progress.percent));
  meter.setAttribute("aria-valuetext", label);
  const distribution = el("div", "eval-card-distribution"); distribution.setAttribute("aria-hidden", "true");
  const legend = el("ul", "eval-card-legend");
  const parts = [...evaluation.stages.map(stage => ({...stage, count: counts.get(stage.key) || 0})),
    {key: UNASSIGNED, label: "미배정", color: null, count: counts.get(UNASSIGNED) || 0}];
  for (const part of parts) {
    if (!part.count) continue;
    const color = HEX.test(part.color) ? part.color : part.key === UNASSIGNED ? "var(--dim)" : "#8f9bb5";
    const segment = el("i"); segment.style.flexGrow = String(part.count); segment.style.background = color;
    distribution.append(segment);
    const item = el("li"); const dot = el("i"); dot.style.background = color;
    item.append(dot, `${part.label} ${part.count}칸`); legend.append(item);
  }
  legend.hidden = !progress.active;
  card.append(status, meter, distribution, legend);
  if (!progress.active) card.append(el("p", "muted", "평가할 칸이 없어요."));
  return card;
}
