// Thin fetch wrapper. Server errors arrive as {"error": "..."}.
async function request(method, url, body, signal, cache) {
  const res = await fetch(url, {
    method,
    signal,
    cache,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status, latest: data.latest });
  return data;
}

async function rawUpload(method, url, blob) {
  const res = await fetch(url, { method, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status });
  return data;
}

const q = (path) => `?path=${encodeURIComponent(path)}`;
const canvasQuery = ({ path, page_uid }, name) => new URLSearchParams({
  path, page_uid, ...(name === undefined ? {} : { name }),
});

export const api = {
  connectorDiscovery: (signal) => request("GET", "/api/connectors/v1/discover", undefined, signal, "no-store"),
  skills: () => request("GET", "/api/skills").then((d) => d.skills),
  search: (q, filters) => request("GET", "/api/search?" + new URLSearchParams({ q, ...filters })),
  treeBlockers: () => request("GET", "/api/pages/tree-blockers").then((d) => d.blocked),
  renameImpact: (path, title) => request("GET", "/api/pages/rename-impact" + q(path) + "&title=" + encodeURIComponent(title)),
  references: (path, uid, source, signal) => {
    const params = new URLSearchParams({ path });
    if (uid) params.set("page_uid", uid);
    if (source !== undefined) params.set("source", source);
    return request("GET", "/api/search/references?" + params, undefined, signal);
  },
  tree: ({ includePageIdentity = false } = {}) => request("GET",
    "/api/pages/tree" + (includePageIdentity ? "?include_page_identity=true" : "")).then((d) => d.tree),
  page: (path) => request("GET", `/api/pages${q(path)}`),
  setPageIcon: (path, body) => request("PATCH", "/api/pages/icon" + q(path), body),
  writePage: (path, content, revision, expectedPageUid) => request("PUT", `/api/pages${q(path)}`, {
    content, content_revision: revision, expected_page_uid: expectedPageUid,
  }),
  canvas: (owner) => request("GET", "/api/pages/canvas?" + canvasQuery(owner)),
  saveCanvas: (owner, data) => request("PUT", "/api/pages/canvas?" + canvasQuery(owner), data),
  canvasSource: (source) => request("GET", "/api/pages/canvas/source?" + canvasQuery(source)),
  canvasImages: (source) => request("GET", "/api/pages/canvas/images?" + canvasQuery(source)).then(data => data.names),
  canvasImageUrl: (source, name) => "/api/pages/canvas/image?" + canvasQuery(source, name),
  externalRefs: (path) => request("GET", `/api/pages/external-refs${q(path)}`),
  getState: (path) => request("GET", `/api/pages/state${q(path)}`),
  putState: (path, state) => request("PUT", `/api/pages/state${q(path)}`, { state }),
  carryCandidates: (date) => request("GET", `/api/journal/carry?date=${encodeURIComponent(date)}`),
  carry: (date, items) => request("POST", "/api/journal/carry", { date, items }),
  journal: (month, signal, includeIdentity = false) => request("GET",
    `/api/journal/${encodeURIComponent(month)}${includeIdentity ? "?include_identity=true" : ""}`, undefined, signal),
  existingJournal: (month, source) => {
    const params = new URLSearchParams(source.page_uid ? { page_uid: source.page_uid } : { created: source.created });
    return request("GET", `/api/journal/${encodeURIComponent(month)}/existing?${params}`);
  },
  saveDay: (month, dd, content, expected_revision) =>
    request("PUT", `/api/journal/${encodeURIComponent(month)}/${dd}`, { content, expected_revision }),
  uploadDayImage: (date, file, expected_revision) => {
    const params = new URLSearchParams({ name: file.name });
    if (expected_revision) params.set("expected_revision", expected_revision);
    return rawUpload("POST", `/api/journal/${date.slice(0, 7)}/${Number(date.slice(8))}/images?${params}`, file);
  },
  journalAuto: (month) => request("GET", `/api/journal/${encodeURIComponent(month)}/auto`),
  excerptDay: (day) => request("GET", `/api/journal/excerpts/day/${encodeURIComponent(day)}`),
  excerptSource: (day, id, index) => request("GET", `/api/journal/excerpts/source/${day}/${id}/${index}`),
  createExcerptNote: (data) => request("POST", "/api/journal/excerpts", data, AbortSignal.timeout(15000)),
  settings: () => request("GET", "/api/settings").then((d) => d.settings),
  putSetting: (key, value) => request("PUT", `/api/settings/${key}`, { value }).then((d) => d.settings),
  todos: (params = {}, signal) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null && v !== false));
    return request("GET", `/api/todos?${qs}`, undefined, signal, params.q ? "no-store" : undefined);
  },
  recentLinkPages: () => request("GET", "/api/search/recent-links").then((d) => d.pages),
  todoJournalLines: (id) => request("GET", `/api/todos/${id}/journal-lines`).then((d) => d.lines),
  getTodo: (id) => request("GET", `/api/todos/${id}`),
  pageCandidates: (q = "") => request("GET", `/api/todos/page-candidates?${new URLSearchParams({ q })}`).then((d) => d.items),
  issuePages: (id) => request("GET", `/api/todos/${id}/pages`).then((d) => d.items),
  linkIssuePages: (id, pages) => request("POST", `/api/todos/${id}/pages`, pages).then((d) => d.items),
  unlinkIssuePage: (id, uid) => request("DELETE", `/api/todos/${id}/pages?${new URLSearchParams({ page_uid: uid })}`).then((d) => d.items),
  todoFields: () => request("GET", "/api/todos/fields?include_archived=false").then((d) => d.items),
  fieldsAll: () => request("GET", "/api/todos/fields?include_archived=true").then((d) => d.items),
  patchField: (key, data) => request("PATCH", `/api/todos/fields/${key}`, data),
  deleteField: (key, purge = false) => request("DELETE", `/api/todos/fields/${key}${purge ? "?purge=true" : ""}`),
  addOption: (key, data) => request("POST", `/api/todos/fields/${key}/options`, data),
  structureView: () => request("GET", "/api/structure/view"),
  saveStructureView: (data) => request("PUT", "/api/structure/view", data),
  savedStructureViews: () => request("GET", "/api/structure/saved-views").then((data) => data.items),
  addSavedStructureView: (data) => request("POST", "/api/structure/saved-views", data),
  putSavedStructureView: (id, data) => request("PUT", `/api/structure/saved-views/${id}`, data),
  deleteSavedStructureView: (id, revision) => request("DELETE", `/api/structure/saved-views/${id}?revision=${revision}`),
  structureFree: () => request("GET", "/api/structure/free"),
  structureFreeMove: (data) => request("POST", "/api/structure/free/move", data),
  structureAddGroup: (data) => request("POST", "/api/structure/free/groups", data),
  structureRenameGroup: (id, label) => request("PATCH", `/api/structure/free/groups/${id}`, { label }),
  structureCopy: (data) => request("POST", "/api/structure/copy", data),
  structureDeletePreview: (data) => request("POST", "/api/structure/delete-preview", data),
  structureDelete: (data) => request("POST", "/api/structure/delete", data),
  structureRestore: (id) => request("POST", `/api/structure/trash/${id}/restore`),
  structureLevels: () => request("GET", "/api/structure/levels").then((d) => d.items),
  addLevel: (data) => request("POST", "/api/structure/levels", data),
  patchLevel: (id, data) => request("PATCH", `/api/structure/levels/${id}`, data),
  orderLevels: (ids) => request("PUT", "/api/structure/levels/order", { ids }).then((d) => d.items),
  deleteLevel: (id) => request("DELETE", `/api/structure/levels/${id}`),
  convertLevels: (data) => request("POST", "/api/structure/levels/convert", data),
  structureClasses: () => request("GET", "/api/structure/classes").then((d) => d.items),
  classImpact: (key) => request("GET", `/api/structure/classes/${key}/impact`),
  addTodo: (data) => request("POST", "/api/todos", data),
  addReviewFollowup: (data) => request("POST", "/api/todos/review-followups", data),
  patchTodo: (id, data) => request("PATCH", `/api/todos/${id}`, data),
  uploadTodoFile: async (id, file, name) => {
    const res = await fetch(`/api/todos/${id}/files?name=${encodeURIComponent(name)}`, { method: "POST", body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data.file;
  },
  deleteTodo: (id) => request("DELETE", `/api/todos/${id}`),
  promoteLine: (date, line_index, expected_revision) =>
    request("POST", "/api/todos/from-line", { date, line_index, expected_revision }),
  doiList: (trash = false) => request("GET", `/api/doi?trash=${trash}`).then((d) => d.items),
  doiGet: (id) => request("GET", `/api/doi/${id}`),
  doiCreate: (body) => request("POST", "/api/doi", body),
  doiPatch: (id, body) => request("PATCH", `/api/doi/${id}`, body),
  doiTrash: (id) => request("DELETE", `/api/doi/${id}`),
  doiRestore: (id) => request("POST", `/api/doi/${id}/restore`),
  doiPatchImage: (id, imageId, caption) => request("PATCH", `/api/doi/${id}/images/${imageId}`, { caption }),
  doiDeleteImage: (id, imageId) => request("DELETE", `/api/doi/${id}/images/${imageId}`),
  doiOrder: (id, ids) => request("PUT", `/api/doi/${id}/images/order`, { ids }),
  // Raw image bytes as the body; the thumbnail is a small JPEG the browser draws on a canvas (no server-side imaging).
  doiAddImage: (id, blob, { width = 0, height = 0 } = {}) => rawUpload("POST", `/api/doi/${id}/images?width=${width}&height=${height}`, blob),
  doiPutThumb: (imageId, blob) => rawUpload("PUT", `/api/doi-images/${imageId}/thumb`, blob),
  // PPT import (P5-03): raw .pptx bytes in, staged preview out; nothing is saved until confirm.
  doiImportPreview: async (file) => {
    const res = await fetch(`/api/doi-import/pptx?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status });
    return data;
  },
  doiImportConfirm: (token, slides) => request("POST", `/api/doi-import/${token}/confirm`, { slides }),
  doiImportCancel: (token) => fetch(`/api/doi-import/${token}`, { method: "DELETE", keepalive: true }).catch(() => {}),
  // Share package (P5-04): export returns a zip blob; import is preview (raw zip in) -> apply (choices per DOI uid).
  doiPackageExport: async (ids, sender, note) => {
    const res = await fetch("/api/doi-package/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, sender, note }) });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status });
    }
    const filename = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || "doi-package.zip";
    return { blob: await res.blob(), filename, count: Number(res.headers.get("X-Doi-Count") || ids.length) };
  },
  doiPackagePreview: async (file) => {
    const res = await fetch(`/api/doi-package/preview?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status });
    return data;
  },
  doiPackageApply: (token, decisions) => request("POST", `/api/doi-package/${token}/apply`, { decisions }),
  doiPackageCancel: (token) => fetch(`/api/doi-package/${token}`, { method: "DELETE", keepalive: true }).catch(() => {}),
  plans: () => request("GET", "/api/plans"),
  plan: (id) => request("GET", `/api/plans/${id}`),
  deletePlan: (id) => request("DELETE", `/api/plans/${id}`),
  // Raw .xlsx bytes as the body; options (sheet, header_row, mapping, product, source_path) travel as JSON in the query.
  importPlans: async (file, dryRun, options) => {
    const qs = new URLSearchParams({ name: file.name, dry_run: String(dryRun), options: JSON.stringify(options) });
    const res = await fetch(`/api/plans/import?${qs}`, { method: "POST", body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `요청 실패 (${res.status})`), { status: res.status });
    return data;
  },
  today: () => request("GET", "/api/dashboard/today"),
  evalTemplates: () => request("GET", "/api/eval-templates").then((data) => data.items),
  evalTemplateUsage: (id) => request("GET", `/api/eval-templates/${id}/usage`),
  createEvalTemplate: (body) => request("POST", "/api/eval-templates", body),
  patchEvalTemplate: (id, body) => request("PATCH", `/api/eval-templates/${id}`, body),
  deleteEvalTemplate: (id) => request("DELETE", `/api/eval-templates/${id}`),
  saveEvaluationAsTemplate: (id, body) => request("POST", `/api/evaluations/${id}/save-as-template`, body),
  evaluations: () => request("GET", "/api/evaluations").then((data) => data.items),
  evaluation: (id) => request("GET", "/api/evaluations/" + id),
  evaluationBoard: (id) => request("GET", "/api/evaluations/" + id + "/board"),
  moveEvalCells: (evaluationId, body) => request("POST", `/api/evaluations/${evaluationId}/cells/stage`, body),
  patchEvalCell: (cellId, body) => request("PATCH", `/api/eval-cells/${cellId}`, body),
  setEvalWarnHours: (evaluationId, warnHours) => request("PUT", `/api/evaluations/${evaluationId}/warn-hours`, { warn_hours: warnHours }),
  setEvaluationStatus: (id, status) => request("PATCH", `/api/evaluations/${id}`, { status }),
  patchEvalEquipment: (evaluationId, id, body) => request("PATCH", `/api/evaluations/${evaluationId}/equipment/${id}`, body),
  patchEvalLot: (evaluationId, id, body) => request("PATCH", `/api/evaluations/${evaluationId}/lots/${id}`, body),
  setEvalStatuses: (evaluationId, targets) => request("POST", `/api/evaluations/${evaluationId}/status`, { targets }),
  excludeEvalCells: (evaluationId, cellIds, excluded) => request("POST", `/api/evaluations/${evaluationId}/cells/exclude`, { cell_ids: cellIds, excluded }),
  evalCellHistory: (cellId) => request("GET", `/api/eval-cells/${cellId}/history`).then((data) => data.items),
  createEvaluation: (body) => request("POST", "/api/evaluations", body),
  pagePreview: (body) => request("POST", "/api/todos/page-preview", body),
  expandPage: (id, override) => request("POST", `/api/todos/${id}/page`, { override }),
  createWithPage: (body) => request("POST", "/api/todos/with-page", body),
  relocatePage: (id, override) => request("POST", `/api/todos/${id}/page/relocate`, { override }),
  pageRules: () => request("GET", "/api/todos/page-rules"),
  savePageRules: (rules, fallback) => request("PUT", "/api/todos/page-rules", { rules, fallback }),
  rulesOverview: (rules, fallback) => request("POST", "/api/todos/page-rules/overview", rules ? { rules, fallback } : {}),
  movePage: (path, data) => request("PATCH", `/api/pages${q(path)}`, data),
  deletePage: (path) => request("DELETE", `/api/pages${q(path)}`),
  restorePage: (trashed, original) => request("POST", "/api/pages/restore", { trashed, original }),
  create: (parent, title, type) => request("POST", "/api/pages", { parent, title, type }),
  // RCP management (P6-02)
  recipeSources: () => request("GET", "/api/recipe-sources").then((d) => d.items),
  recipeProfiles: () => request("GET", "/api/recipe-ftp/profiles").then((d) => d.items),
  recipes: (params = {}) => request("GET", "/api/recipes?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null && v !== false))).then((d) => d.items),
  recipeSnapshot: (id) => request("GET", `/api/recipe-snapshots/${id}`),
  reparseRecipeSnapshot: (id) => request("POST", `/api/recipe-snapshots/${id}/reparse`),
  reparseRecipeSource: (id) => request("POST", `/api/recipe-sources/${id}/reparse`),
  recipeMappings: () => request("GET", "/api/recipe-mappings").then((d) => d.items),
  recipeHistory: (id) => request("GET", `/api/recipes/${id}/history`),
  recipeDiff: (id, a, b) => request("GET", `/api/recipes/${id}/diff?a=${a}&b=${b}`),
  recipeCompare: (ids) => request("GET", `/api/recipe-compare?ids=${encodeURIComponent(ids)}`),
  recipeRuns: (sourceId) => request("GET", `/api/recipe-runs?source_id=${sourceId}&limit=6`).then((d) => d.items),
  recipeRun: (id) => request("GET", `/api/recipe-runs/${id}`).then((d) => d.run),
  runRecipeSource: (id) => request("POST", `/api/recipe-sources/${id}/run`).then((d) => d.run),
  cancelRecipeRun: (id) => request("POST", `/api/recipe-runs/${id}/cancel`),
  createRecipeSource: (data) => request("POST", "/api/recipe-sources", data).then((d) => d.source),
  patchRecipeSource: (id, data) => request("PATCH", `/api/recipe-sources/${id}`, data).then((d) => d.source),
  deleteRecipeSource: (id) => request("DELETE", `/api/recipe-sources/${id}`),
  previewRecipeList: (data) => request("POST", "/api/recipe-preview/list", data),
  previewRecipeFilter: (rules, names) => request("POST", "/api/recipe-preview/filter", { rules, names }),
};
