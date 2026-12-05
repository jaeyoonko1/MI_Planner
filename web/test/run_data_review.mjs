import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { appendDraft, assessSample, buildDraft } from "../js/data-review-model.js";

const samples = JSON.parse(await readFile(new URL("../js/data-review-samples.json", import.meta.url), "utf8"));

test("classifies only when the entire uncertainty interval agrees", () => {
  assert.deepEqual(samples.map((sample) => assessSample(sample).label), ["기준 이내", "기준 초과", "판정 보류"]);
  assert.equal(assessSample({ value: 11, uncertainty: 1, upperLimit: 10 }).label, "판정 보류");
  assert.equal(assessSample({ value: 9, uncertainty: 1, upperLimit: 10 }).label, "기준 이내");
  assert.equal(assessSample({ value: 10, uncertainty: 0, upperLimit: 10 }).label, "기준 이내");
  assert.match(assessSample({ ...samples[0], uncertainty: -1 }).reason, /불확실성/);
  assert.match(assessSample({ ...samples[0], upperLimit: null }).reason, /상한 기준 누락/);
  assert.match(assessSample(samples[2]).reason, /측정값 누락.*불확실성/);
});

test("keeps original note and prior evidence exactly and blocks a retry of any saved version", () => {
  const note = "# Existing text\r\n\r\nKeep  this exactly.\r\n";
  const [first, second] = samples.map(buildDraft);
  const saved = appendDraft(note, first);
  const updated = appendDraft(saved, second);
  assert.ok(saved.startsWith(note));
  assert.ok(updated.startsWith(saved));
  assert.match(updated, /"dataVersion": "1"[\s\S]+"dataVersion": "2"/);
  assert.equal(appendDraft(updated, first), null);
  assert.equal(appendDraft(updated, second), null);
  const json = first.markdown.split("```sample-evidence-v1\n")[1].split("\n```")[0];
  const { assessment, ...evidence } = JSON.parse(json);
  assert.deepEqual(evidence, samples[0]);
  assert.equal(assessment.label, "기준 이내");
});

test("rejects an unapproved query, non-local source and ambiguous storage context", () => {
  assert.throws(() => buildDraft({ ...samples[0], queryId: "other" }), /쿼리/);
  assert.throws(() => buildDraft({ ...samples[0], source: { ...samples[0].source, url: "//example.invalid/" } }), /출처/);
  const draft = buildDraft(samples[0]);
  assert.throws(() => appendDraft("```sample-evidence-v1\n{}\n```", draft), /손상/);
  assert.throws(() => appendDraft("```text\nopen", draft), /열린 코드 블록/);
});
