import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { historyDrafts, sameHistory } from "../js/data-review-history.js";
import { appendDraft, reviewRecords } from "../js/data-review-model.js";

const samples = JSON.parse(await readFile(new URL("../js/data-review-samples.json", import.meta.url), "utf8"));
const stamp = "2026-02-02T09:00:00+09:00";
const item = (id, version, source = {}) => ({
  title: "Example", snippet: "999999 irrelevant units", source: {
    adapter: "sample_records", instance: "sample-history", source_id: `${id}-${version}`,
    link: `https://example.invalid/${id}/${version}`, version: String(version), retrieved_at: stamp, ...source,
  },
});
const envelope = (...items) => ({ mode: "synthetic", items, count: items.length });

test("three approved snapshot pairs retain source, observation time, unit and analysis in the note", () => {
  const result = envelope(...["batch", "device", "procedure"].flatMap((kind) => [item(kind, 1), item(kind, 2)]));
  const drafts = historyDrafts(result, samples);
  assert.deepEqual(drafts.map(({ evidence }) => evidence.history.kind), ["batch", "device", "procedure"]);
  let content = "# Existing note\n";
  for (const draft of drafts) content = appendDraft(content, draft);
  assert.ok(content.startsWith("# Existing note\n"));
  assert.doesNotMatch(content, /999999/);
  const [record] = reviewRecords(content);
  assert.equal(record.evidence.source.retrievedAt, stamp);
  assert.equal(record.evidence.history.previous.source.originalId, "batch-1");
  assert.equal(record.evidence.history.current.observedAt, samples[1].source.retrievedAt);
  assert.equal(record.evidence.unit, "count");
  assert.equal(record.evidence.value, 13);
  assert.equal(record.evidence.queryId, "sample-reading");
  assert.equal(record.evidence.analysis.rule, "upper-limit-with-uncertainty");
  assert.equal(record.evidence.analysis.historyComparison, "previous-approved-observation");
  assert.equal(appendDraft(content, drafts[0]), null);
});

test("missing, duplicate, wrong adapter and wrong version records never become changes", () => {
  const a = item("batch", 1);
  const b = item("batch", 2);
  assert.deepEqual(historyDrafts(envelope(a), samples), []);
  assert.deepEqual(historyDrafts(envelope(a, a, b), samples), []);
  assert.deepEqual(historyDrafts(envelope(a, item("batch", 2, { version: "3" })), samples), []);
  assert.deepEqual(historyDrafts(envelope(a, item("batch", 2, { adapter: "sample_documents" })), samples), []);
  assert.throws(() => historyDrafts({ ...envelope(a, b), mode: "local" }, samples), /합성 이력/);
  assert.throws(() => historyDrafts(envelope(a, item("batch", 2, { link: "javascript:void(0)" })), samples), /출처/);
});

test("a recheck matches the reviewed version and reference, allowing a newer retrieval time", () => {
  const first = item("batch", 1);
  const [original] = historyDrafts(envelope(first, item("batch", 2)), samples);
  const [later] = historyDrafts(envelope(first, item("batch", 2, { retrieved_at: "2026-02-02T10:00:00+09:00" })), samples);
  const [changed] = historyDrafts(envelope(first, item("batch", 2, { link: "https://example.invalid/other" })), samples);
  assert.ok(sameHistory(original, later));
  assert.ok(!sameHistory(original, changed));
});
