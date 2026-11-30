// node web/test/run_journal_suggest.mjs — V-023: `[[` trigger, candidate ranking and the issue line, no DOM.
import assert from "node:assert/strict";
import { candidates, linkedLine, openTrigger } from "../js/journal-suggest.js";

// trigger: only an unclosed `[[` before the caret in the same line; escaped or closed ones and `@`/`#` do not open it
const v = "- 첫째 줄\n계획 [[평가";
assert.deepEqual(openTrigger(v, v.length), { query: "평가", start: v.length - 4, end: v.length, lineStart: 7, lineEnd: v.length });
assert.equal(openTrigger("[[", 2).query, "");
assert.equal(openTrigger("[[평가]] 끝", 7), null);
assert.equal(openTrigger("\\[[평가", 5), null);
assert.equal(openTrigger("@평가 #12", 4), null);
assert.equal(openTrigger("a\n[[b\nc", 6), null); // caret on another line
const closed = "x [[평가]] y";
assert.equal(openTrigger(closed, 6).end, closed.indexOf("]]") + 2); // an existing `]]` after the caret is replaced too
assert.equal(openTrigger("x [[평가]]", 3), null);

// candidates: pages and issues together, recently linked or changed first, search by title or #id
const now = Date.parse("2026-11-30T03:00:00Z");
const pages = [
  { title: "평가A", path: "평가A" }, { title: "평가B", path: "평가B" }, { title: "평가A", path: "폴더/평가A" },
  { title: "전혀", path: "전혀" },
];
const tasks = [
  { id: 1, title: "평가 일정", status: "todo", updated_at: "2026-10-01T00:00:00", planned_date: null },
  { id: 2, title: "평가 보고서", status: "todo", updated_at: "2026-11-29T01:00:00", planned_date: null },
  { id: 3, title: "평가 끝남", status: "done", updated_at: "2026-09-01T00:00:00", planned_date: null },
  { id: 4, title: "평가 계획일", status: "todo", updated_at: "2026-09-01T00:00:00", planned_date: "2026-11-20" },
];
const recent = { "평가B": "2026-11-25" };
const found = candidates("평", { pages, tasks, recent, now });
assert.deepEqual(found.map((i) => i.kind + ":" + (i.task?.id ?? i.page.path)),
  ["task:2", "page:평가B", "task:4", "task:1", "page:평가A", "page:폴더/평가A"]);
assert.ok(found.some((i) => i.kind === "page") && found.some((i) => i.kind === "task"));
assert.ok(!found.some((i) => i.task?.id === 3), "old finished issues stay out");
assert.deepEqual(candidates("#4", { pages, tasks, recent, now }).map((i) => i.task?.id), [4]);
assert.equal(candidates("없는말", { pages, tasks, recent, now }).length, 0);

// the issue line keeps the issue's own title (the server would otherwise rename it) and its state mark
assert.deepEqual(linkedLine("  ", { id: 7, title: "평가 일정", status: "todo", mark: null }),
  { text: "  - [ ] 평가 일정 → 할일 #7", caret: 13 });
assert.equal(linkedLine("", { id: 8, title: "끝", status: "done" }).text, "- [x] 끝 → 할일 #8");
assert.equal(linkedLine("", { id: 9, title: "별", status: "todo", mark: "star" }).text, "- [*] 별 → 할일 #9");
assert.equal(linkedLine("", { id: 9, title: "a *b* c", status: "todo" }).text, "- [ ] a \\*b\\* c → 할일 #9");
console.log("journal suggest: ok");
