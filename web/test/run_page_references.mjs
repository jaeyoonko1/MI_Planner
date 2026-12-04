import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { matchesRevision, sameSource, verifyReference } from "../js/page-references.js";

const target = { path: "대상", meta: { page_uid: "target" } };
const entry = { path: "일지/2026/2026-12", created: "first", date: "2026-12-05", line_key: "line", line: 3 };
const moved = { ...entry, page_uid: "assigned", line: 7, quote: "[[대상]]" };
let response = { issues: [], pages: [], journal: [moved] };
globalThis.fetch = async (url) => {
  const params = new URL(url, "http://localhost").searchParams;
  assert.equal(params.get("path"), target.path);
  assert.equal(params.get("page_uid"), target.meta.page_uid);
  assert.equal(params.get("source"), response.issues.length ? target.path : entry.path);
  return Response.json(response);
};

assert.equal(sameSource(entry, moved), true);
assert.equal(sameSource(moved, { ...moved, page_uid: "replacement" }), false);
assert.deepEqual(await verifyReference(target, "journal", entry), moved);

response.journal = [{ ...moved, created: "replacement" }];
assert.equal(await verifyReference(target, "journal", entry), undefined);
response.journal = [{ ...moved, date: "2026-12-06" }];
assert.equal(await verifyReference(target, "journal", entry), undefined);
response.journal = [moved, { ...moved, line: 3, quote: null }];
assert.equal((await verifyReference(target, "journal", entry)).quote, null);

response.issues = [{ id: 1, title: "바뀐 이슈 번호", issue_uid: "replacement" }];
assert.equal(await verifyReference(target, "issues", { id: 1, issue_uid: "old" }), undefined);
assert.equal((await verifyReference(target, "issues", { id: 1, issue_uid: "replacement" })).id, 1);

const original = "- [[대상]]";
const revision = createHash("sha256").update(original).digest("hex");
assert.equal(await matchesRevision(original, revision), true);
assert.equal(await matchesRevision(`\`\`\`\n${original}\n\`\`\``, revision), false);
console.log("page references: verified source identity, location, duplicate quotes, issue ID reuse and revision");
