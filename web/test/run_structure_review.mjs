import assert from "node:assert/strict";
import { buildIssueTree, flatten, issueBranch, visibleRows } from "../js/structmodel.js";
import { checkpoint, readCheckpoint, reviewChanges, reviewProjection } from "../js/structreview.js";

const issue = (id, patch = {}) => ({
  id, issue_uid: String(id).padStart(32, "0"), status: "todo", due_date: null, ...patch,
});
const before = [issue(1), issue(2, { parent_task_id: 1 }), issue(3)];
const baseline = checkpoint(before);
assert.deepEqual(readCheckpoint(JSON.stringify(baseline)), baseline);
assert.equal(readCheckpoint('{"version":0}'), null);
assert.equal(readCheckpoint("{broken"), null);
assert.equal(readCheckpoint('{"version":1,"issues":{"1":null}}'), null);
assert.deepEqual(Object.keys(baseline.issues["1"]), ["uid", "status", "due"]);

const after = [
  issue(1, { title: "제목만 수정", updated_at: "later" }),
  issue(2, { parent_task_id: 1, status: "doing", due_date: "2026-12-24" }),
  issue(3, { issue_uid: "a".repeat(32), status: "done" }),
  issue(4, { parent_task_id: 2 }),
  issue(5),
];
assert.equal(reviewChanges(after, null).size, 0);
const changes = reviewChanges(after, baseline);
assert.deepEqual([...changes], [
  ["i2", { status: ["todo", "doing"], due: [null, "2026-12-24"] }],
  ["i3", { added: true }],
  ["i4", { added: true }],
  ["i5", { added: true }],
]);
assert.equal(reviewChanges(before, baseline).size, 0, "reverted and restored values match");
assert.equal(reviewChanges(before.slice(1), baseline).size, 0, "deleted rows have no current row");

const tree = buildIssueTree(after, []);
const index = new Map(flatten(tree).map((n) => [n.id, n]));
const branch = issueBranch(index.get("i2"));
const global = reviewProjection(index, changes);
assert.deepEqual([...global.context], ["i1", "i2"]);
assert.deepEqual(
  visibleRows(tree, new Set(["i1", "i2"]), global).map(({ node, depth }) => [node.id, depth]),
  [["i1", 0], ["i2", 1], ["i4", 2], ["i3", 0], ["i5", 0]],
);
assert.deepEqual(visibleRows(tree, new Set(), branch).map(({ node }) => node.id), ["i1", "i2", "i4"]);
assert.equal(reviewChanges(after, checkpoint(after)).size, 0);
assert.equal(reviewProjection(index, new Map()).ids.size, 0);
console.log("structure review checks passed");
