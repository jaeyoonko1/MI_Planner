export const TODO_STATUS = [["todo", "할일"], ["doing", "진행"], ["hold", "보류"], ["done", "완료"]];
export const TODO_PRIORITY = [[1, "높음"], [2, "보통"], [3, "낮음"]];
export const TODO_DUE = [["overdue", "지남"], ["soon", "3일 이내"], ["week", "7일 이내"]];

export function choiceFilters(fields) {
  return fields.filter(field => field.show_filter && !field.builtin && !field.archived
    && ["choice", "multi"].includes(field.type));
}

export function todoQuery({ status, priority, requester, q, due, fields }) {
  const params = { status: [...status].join(","), priority: [...priority].join(","), requester, q };
  if (due === "overdue") params.overdue = true;
  if (due === "soon") params.due_within = 3;
  if (due === "week") params.due_within = 7;
  for (const [key, values] of Object.entries(fields)) {
    const valuesCsv = [...values].join(",");
    if (valuesCsv) params[`field_${key}`] = valuesCsv;
  }
  return params;
}
