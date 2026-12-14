import assert from "node:assert/strict";
import { buildIssueTree, flatten, visibleRows } from "../js/structmodel.js";
import { searchProjection, fieldText } from "../js/structure-filter.js";

const tree = buildIssueTree([{ id: 1 }, { id: 2, parent_task_id: 1 }, { id: 3 }], []);
const data = new Map([[1, {title: "상위"}], [2, {title: "하위", status: "진행", note: "old mirror"}], [3, {note: "old mirror", status: "완료"}]]);
const projection = searchProjection(flatten(tree), null, "내용", new Map([["status", "진행"]]), n => data.get(n.task.id), new Set([2, 3]));
assert.deepEqual(visibleRows(tree, new Set(["i1"]), projection).map(r => r.node.id), ["i1", "i2"]);
assert.deepEqual([...projection.context], ["i1"]);
assert.equal(searchProjection(flatten(tree), null, "old mirror", new Map(), n => data.get(n.task.id)).ids.size, 0);
assert.equal(fieldText({options: [{value:"a",label:"측정"}]}, ["a", "b"]), "측정, b");
console.log("structure filter checks passed");
