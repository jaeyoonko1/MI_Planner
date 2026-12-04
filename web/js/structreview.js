export const reviewKey = (source) => `mi.structure.review.v1.${source}`;

export function checkpoint(tasks) {
  const issues = Object.fromEntries(tasks.map((t) => [
    t.id, { uid: t.issue_uid, status: t.status, due: t.due_date || null },
  ]));
  return { version: 1, issues };
}

export function readCheckpoint(raw) {
  try {
    const data = JSON.parse(raw);
    const issues = data?.issues;
    if (data?.version !== 1 || !issues || typeof issues !== "object" || Array.isArray(issues)) return null;
    const valid = Object.entries(issues).every(([id, value]) =>
      /^\d+$/.test(id) && /^[a-f0-9]{32}$/.test(value?.uid ?? "") &&
      typeof value.status === "string" && (value.due === null || typeof value.due === "string"));
    return valid ? data : null;
  } catch {
    return null;
  }
}

export function reviewChanges(tasks, baseline) {
  const changes = new Map();
  if (!baseline) return changes;
  for (const t of tasks) {
    const before = baseline.issues[t.id];
    const id = `i${t.id}`;
    if (!before || before.uid !== t.issue_uid) {
      changes.set(id, { added: true });
      continue;
    }
    const delta = {};
    const due = t.due_date || null;
    if (before.status !== t.status) delta.status = [before.status, t.status];
    if (before.due !== due) delta.due = [before.due, due];
    if (delta.status || delta.due) changes.set(id, delta);
  }
  return changes;
}

// Reuse the tree's filtered traversal and force open only the paths needed to reach changes.
export function reviewProjection(index, changes) {
  const ids = new Set(changes.keys());
  const context = new Set();
  for (const id of changes.keys()) {
    for (let p = index.get(id)?.parent; p && !context.has(p.id); p = p.parent) {
      context.add(p.id);
      ids.add(p.id);
    }
  }
  return { ids, context };
}
