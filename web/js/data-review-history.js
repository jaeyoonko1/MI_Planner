import { buildDraft } from "./data-review-model.js";

const INSTANCE = "sample-history";
const ADAPTER = "sample_records";

export async function readApprovedHistory(samples) {
  const signal = AbortSignal.timeout(10000);
  const response = await fetch("/api/connectors/v1/read", { cache: "no-store", signal });
  if (!response.ok) throw new Error(response.status === 403
    ? "이력을 읽을 권한을 확인할 수 없어요." : "승인 이력을 불러오지 못했어요.");
  // The browser and the save validator use the same fixture without making it a startup module.
  const series = await fetch(new URL("./data-review-history-series.json", import.meta.url), { signal });
  if (!series.ok) throw new Error("승인 이력을 불러오지 못했어요.");
  return historyDrafts(await response.json(), samples, await series.json());
}

function sourceOf(source) {
  if (source?.adapter !== ADAPTER || source.instance !== INSTANCE) return null;
  const stamp = source.retrieved_at;
  if (typeof stamp !== "string" || !stamp.endsWith("+09:00") || !Number.isFinite(Date.parse(stamp))) return null;
  return {
    adapterId: source.adapter, instanceId: source.instance, originalId: source.source_id,
    url: source.link, version: source.version, retrievedAt: stamp, timeZone: "Asia/Seoul",
  };
}

export function historyDrafts(result, samples, series) {
  if (result?.mode !== "synthetic" || !Array.isArray(result.items) || result.count !== result.items.length) {
    throw new Error("승인된 합성 이력 응답을 확인할 수 없어요.");
  }
  const indexed = new Map();
  for (const item of result.items) {
    const source = sourceOf(item?.source);
    if (!source) continue;
    const id = source.originalId;
    indexed.set(id, indexed.has(id) ? null : source);
  }
  return Object.entries(series).flatMap(([id, { label, states }]) => {
    const [before, after] = states.map((state, index) => {
      const version = String(index + 1);
      const sample = samples.find((item) => item.dataVersion === version);
      const source = indexed.get(`${id}-${version}`);
      if (!sample || source?.version !== version) return null;
      return { state, observedAt: sample.source.retrievedAt, source, sample };
    });
    if (!before || !after) return [];
    const { sample: previousSample, ...previous } = before;
    const { sample, ...current } = after;
    const analysis = { ...sample.analysis, historyComparison: "previous-approved-observation" };
    // The comparison uses structured local fixtures; Hub snippets never become measurements.
    return [buildDraft({ ...sample, source: current.source, analysis, history: {
      kind: id, label,
      previous: { ...previous, dataVersion: previousSample.dataVersion },
      current: { ...current, dataVersion: sample.dataVersion },
    } })];
  });
}

export async function saveApprovedHistory(draft, target) {
  const { kind, previous, current } = draft.evidence.history;
  const reference = ({ source }) => ({ version: source.version, link: source.url });
  const response = await fetch("/api/connectors/v1/review-history-note", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: target.path, page_uid: target.meta.page_uid,
      content_revision: target.content_revision, kind, previous: reference(previous), current: reference(current) }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "승인 이력을 저장하지 못했어요.");
  }
}

export function sameHistory(left, right) {
  const key = ({ evidence }) => {
    const { previous, current } = evidence.history;
    return JSON.stringify([previous.source, current.source].map(({ originalId, instanceId, adapterId, version, url }) =>
      [adapterId, instanceId, originalId, version, url]));
  };
  return key(left) === key(right);
}
