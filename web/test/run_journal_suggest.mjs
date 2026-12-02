// node web/test/run_journal_suggest.mjs — V-023: `[[` trigger, candidate ranking and the issue line, no DOM.
import assert from "node:assert/strict";
import { candidates, issueLinkEdit, issueLinkRefusal, linkedLine, openTrigger, relocateTrigger, withoutFragment } from "../js/journal-suggest.js";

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
// review 2: a refused or cancelled pick takes the `[[...` piece back out; it never stays in the line
{
  const text = "- 평가 일정 정리 [[평 → 할일 #1"; // the editor keeps the task tail at the end of the line
  const at = openTrigger(text, text.indexOf(" →"));
  assert.ok(issueLinkRefusal(text, at, 1), "an already linked line is refused");
  assert.equal(withoutFragment(text, at).v.replace(/\s+/g, " "), "- 평가 일정 정리 → 할일 #1");
  const again = "- 가 → 할일 #5\n- 나 [[평";
  assert.ok(issueLinkRefusal(again, openTrigger(again, again.length), 5), "the same issue twice in a day is refused");
  assert.equal(issueLinkRefusal("- 나 [[평", openTrigger("- 나 [[평", 8), 5), "");
  const withSpace = "- [ ] First → 할일 #5  \n- Second [[";
  assert.ok(issueLinkRefusal(withSpace, openTrigger(withSpace, withSpace.length), 5));
  assert.equal(withoutFragment(closed, openTrigger(closed, 6)), null, "cancelling inside a saved link preserves it");
  const esc = "계획 [[평가";
  assert.equal(withoutFragment(esc, openTrigger(esc, esc.length)).v, "계획 ");
}

// review 3: an issue added under a line with other text goes after that line's sub-lines, as its sibling
{
  const text = "- Intro [[평\n  - 하나\n    - 둘\n  - 셋\n- 다음";
  const edit = issueLinkEdit(text, openTrigger(text, 11), { id: 3, title: "평가 보고서", status: "todo" });
  assert.equal(edit.v, "- Intro\n  - 하나\n    - 둘\n  - 셋\n- [ ] 평가 보고서 → 할일 #3\n- 다음");
  const lines = edit.v.split("\n");
  assert.deepEqual(lines.slice(1, 4), ["  - 하나", "    - 둘", "  - 셋"], "sub-lines keep their parent");
  const nested = "  - 부모 [[평\n    - 자식\n  - 형제";
  assert.equal(issueLinkEdit(nested, openTrigger(nested, 10), { id: 4, title: "T", status: "todo" }).v,
    "  - 부모\n    - 자식\n  - [ ] T → 할일 #4\n  - 형제");
  // an empty line becomes the issue line in place and keeps its sub-lines under it
  const empty = "- [[평\n  - 아래";
  assert.equal(issueLinkEdit(empty, openTrigger(empty, 5), { id: 5, title: "X", status: "todo" }).v, "- [ ] X → 할일 #5\n  - 아래");
  // review 1 (client half): the line text is the title that was passed in, i.e. the fresh one from the server
  assert.ok(issueLinkEdit("- [[평", openTrigger("- [[평", 5), { id: 6, title: "방금 바뀐 제목", status: "todo" }).v.includes("방금 바뀐 제목"));
}
// review 2/2: after a slow lookup the pick is applied only where its line can still be found; stale offsets never write
{
  const then = "- [ ] 첫째\n- [ ] 둘째 [[평\n- [ ] 셋째";
  const trigger = openTrigger(then, then.indexOf("[[평") + 3);
  // another line was added above meanwhile: the trigger moves with its line
  const moved = "- [ ] 새 줄\n" + then;
  const at = relocateTrigger(moved, then, trigger);
  assert.equal(withoutFragment(moved, at).v, "- [ ] 새 줄\n- [ ] 첫째\n- [ ] 둘째 \n- [ ] 셋째");
  // the target line itself was typed on, merged or deleted meanwhile: nothing is located, so nothing is written
  assert.equal(relocateTrigger("- [ ] 첫째\n- [ ] 둘째 [[평가\n- [ ] 셋째", then, trigger), null);
  assert.equal(relocateTrigger("- [ ] 첫째 - [ ] 둘째 [[평\n- [ ] 셋째", then, trigger), null);
  assert.equal(relocateTrigger("- [ ] 첫째\n- [ ] 셋째", then, trigger), null);
  assert.equal(relocateTrigger(then, then, trigger), trigger);
  // the old way, offsets of the old text on the changed text, ate the line break between two other lines:
  const stale = withoutFragment("- [ ] 가\n- [ ] 나\n- [ ] 다\n- [ ] 둘째 [[평", { start: 5, end: 8, lineStart: 0, lineEnd: 8 }).v;
  assert.notEqual(stale, "- [ ] 가\n- [ ] 나\n- [ ] 다\n- [ ] 둘째 [[평", "demonstrates why stale offsets are unsafe");
}
console.log("journal suggest: ok");
