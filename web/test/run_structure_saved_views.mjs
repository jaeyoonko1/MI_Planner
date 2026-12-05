import assert from "node:assert/strict";
import { availableConditions, orderedTasks, statusLanes } from "../js/structure-saved-model.js";
import { todoQuery } from "../js/todo-filters.js";

const tasks = [
  { id: 3, title: "측정 10", priority: 2, status: "hold" },
  { id: 1, title: "측정 2", priority: 1, status: "doing" },
  { id: 2, title: "측정 3", priority: 1, status: "doing" },
];
assert.equal(orderedTasks(tasks, "due"), tasks);
assert.deepEqual(orderedTasks(tasks, "title").map(task => task.id), [1, 2, 3]);
assert.deepEqual(orderedTasks(tasks, "priority").map(task => task.id), [1, 2, 3]);
assert.deepEqual(statusLanes(tasks).map(lane => [lane.key, lane.items.map(task => task.id)]),
  [["todo", []], ["doing", [1, 2]], ["hold", [3]], ["done", []]]);
assert.deepEqual(tasks.map(task => task.id), [3, 1, 2]);

const filters = { status: ["doing", "hold"], priority: [1, 3], requester: "합성", q: "실험", due: "soon",
  fields: { product: ["current", "retired"], archived_key: ["old"] } };
const field = { key: "product", type: "choice", show_filter: true,
  options: [{ value: "current" }, { value: "retired", archived: true }] };
const checked = availableConditions(filters, [field]);
assert.equal(checked.missing, 2);
assert.deepEqual(checked.filters.fields, { product: ["current"] });
assert.equal(filters.fields.product.length, 2);
assert.deepEqual(todoQuery(checked.filters), {
  status: "doing,hold", priority: "1,3", requester: "합성", q: "실험", due_within: 3, field_product: "current",
});
assert.deepEqual(todoQuery({ ...checked.filters, due: "overdue", fields: { product: new Set() } }),
  { status: "doing,hold", priority: "1,3", requester: "합성", q: "실험", overdue: true });
console.log("structure saved views passed");
