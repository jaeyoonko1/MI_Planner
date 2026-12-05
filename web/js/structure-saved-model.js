import { choiceFilters, TODO_STATUS } from "./todo-filters.js";

const titleSort = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });

export function orderedTasks(items, sort) {
  if (sort === "title") return [...items].sort((a, b) => titleSort.compare(a.title, b.title));
  if (sort === "priority") return [...items].sort((a, b) => (a.priority ?? 4) - (b.priority ?? 4));
  return items; // /api/todos already orders by due date, priority, then id.
}

export function statusLanes(items) {
  const lanes = new Map(TODO_STATUS.map(([key, label]) => [key, { key, label, items: [] }]));
  for (const item of items) lanes.get(item.status)?.items.push(item);
  return [...lanes.values()];
}

export function availableConditions(filters, definitions) {
  const choices = new Map(choiceFilters(definitions).map(field => [
    field.key, new Set(field.options.filter(option => !option.archived).map(option => String(option.value))),
  ]));
  const available = {};
  let missing = 0;
  for (const [key, values] of Object.entries(filters.fields)) {
    const valid = values.filter(value => choices.get(key)?.has(value));
    if (valid.length) available[key] = valid;
    missing += values.length - valid.length;
  }
  return { filters: { ...filters, fields: available }, missing };
}
