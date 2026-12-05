import { segment } from "./mdblocks.js";

export const SAMPLE_URL = "/js/data-review-samples.json";
const EVIDENCE_FENCE = "```sample-evidence-v1";

function evidenceKey({ source, dataVersion, queryId }) {
  return JSON.stringify([
    source.adapterId, source.instanceId, source.originalId, source.version, dataVersion, queryId,
  ]);
}

export function assessSample({ value, uncertainty, upperLimit }) {
  const missing = [];
  if (!Number.isSafeInteger(value)) missing.push("측정값 누락 또는 형식 오류");
  if (!Number.isSafeInteger(uncertainty) || uncertainty < 0) missing.push("측정 불확실성 누락 또는 형식 오류");
  if (!Number.isSafeInteger(upperLimit)) missing.push("상한 기준 누락 또는 형식 오류");
  if (missing.length) return { label: "판정 보류", reason: missing.join(" · ") };

  const measured = BigInt(value);
  const margin = BigInt(uncertainty);
  const limit = BigInt(upperLimit);
  if (measured - margin > limit) return { label: "기준 초과", reason: "불확실성을 포함한 구간 전체가 상한보다 높아요." };
  if (measured + margin <= limit) return { label: "기준 이내", reason: "불확실성을 포함한 구간 전체가 상한 이내예요." };
  return { label: "판정 보류", reason: "불확실성을 포함한 구간에 기준 이내와 초과 값이 모두 있어요." };
}

export function buildDraft(sample) {
  const { source, queryId, filters, analysis, unit, dataVersion, history } = sample;
  const required = [source?.adapterId, source?.instanceId, source?.originalId, source?.version,
    source?.retrievedAt, source?.timeZone, dataVersion, unit];
  const urlAllowed = history
    ? source?.adapterId === "sample_records" && [history.previous?.source?.url, source.url].every((value) => {
      try {
        const url = new URL(value);
        return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
      } catch {
        return false;
      }
    })
    : source?.url === SAMPLE_URL;
  if (required.some((value) => typeof value !== "string" || !value.trim())
    || !urlAllowed || queryId !== "sample-reading"
    || !filters || !analysis || analysis.rule !== "upper-limit-with-uncertainty") {
    throw new Error("샘플의 출처, 쿼리 또는 분석 조건을 확인해 주세요.");
  }
  const assessment = assessSample(sample);
  const evidence = { ...sample, assessment };
  const heading = `## ${history?.label ?? "데이터 검토"} · ${assessment.label}`;
  const summary = history ? [`${history.previous.state} → ${history.current.state}`, ""] : [];
  const markdown = [heading, "", ...summary, assessment.reason, "", EVIDENCE_FENCE,
    JSON.stringify(evidence, null, 2), "```", ""].join("\n");
  return { evidence, markdown };
}

export function reviewRecords(content) {
  const records = [];
  for (const { kind, src } of segment(content).blocks) {
    if (kind !== "code") continue;
    const lines = src.split(/\r\n|\r|\n/);
    if (lines[0] !== EVIDENCE_FENCE) continue;
    try {
      if (lines.at(-1) !== "```") throw new Error("Unclosed evidence block");
      const evidence = JSON.parse(lines.slice(1, -1).join("\n"));
      records.push({ key: evidenceKey(evidence), evidence });
    } catch {
      throw new Error("노트에 손상된 근거 블록이 있어요. 해당 노트를 확인해 주세요.");
    }
  }
  return records;
}

export function appendDraft(content, draft) {
  const key = evidenceKey(draft.evidence);
  if (reviewRecords(content).some((record) => record.key === key)) return null;
  const { eol } = segment(content);
  const updated = (content ? content + eol + eol : "") + draft.markdown.replaceAll("\n", eol);
  if (!reviewRecords(updated).some((record) => record.key === key)) {
    throw new Error("노트 끝의 열린 코드 블록이나 주석을 닫고 다시 시도해 주세요.");
  }
  return updated;
}
