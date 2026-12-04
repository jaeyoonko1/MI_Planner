import assert from "node:assert/strict";
import { isBlankHash, mayTakeFocus, pagePath, rememberable, saveLastView, startTarget, treeHas } from "../js/last-view.js";

const store = (seed = {}) => {
  const data = { ...seed };
  return { data, getItem: k => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: k => { delete data[k]; } };
};
const tree = [{ path: "노트", children: [{ path: "노트/하나", children: [] }] }];
const has = path => treeHas(tree, path);

assert.deepEqual(["", "#", "#/"].map(isBlankHash), [true, true, true]);
assert.equal(isBlankHash("#/today"), false);
for (const ok of ["#/today", "#/todos", "#/month", "#/evaluations", "#/structure", "#/structure/rules", "#/week", "#/plans", "#/page/노트/하나"]) {
  assert.equal(rememberable(ok), ok, ok);
}
assert.equal(rememberable("#/week/2026-12-01"), "#/week", "an old week is not reopened");
assert.equal(rememberable("#/plans/7"), "#/plans");
assert.equal(rememberable("#/rcp/3"), "#/rcp");
assert.equal(rememberable("#/page/노트/하나?cell=4"), "#/page/노트/하나", "cell selections are dropped");
for (const bad of ["#/", "", "#/unknown", "javascript:alert(1)", "#/page/", "#//today", null, 5, "#/today?x=1"]) {
  assert.equal(rememberable(bad), null, String(bad));
}

assert.equal(pagePath("#/page/a%20b/c"), "a b/c");
assert.equal(pagePath("#/page/%E0%A4%A"), null, "a page address that does not decode");
assert.equal(pagePath("#/today"), undefined, "not a page address");

// Starting with an address already typed keeps it.
assert.equal(startTarget(store({ "mi.lastView": "#/todos" }), "#/todos", has), null);
assert.equal(startTarget(store({ "mi.lastView": "#/todos" }), "#/page/노트/하나", has), null);
// A blank start reopens the last screen, today when there is none or it is unusable.
assert.equal(startTarget(store(), "", has), "#/today");
assert.equal(startTarget(store({ "mi.lastView": "#/todos" }), "", has), "#/todos");
assert.equal(startTarget(store({ "mi.lastView": "#/todos" }), "#/", has), "#/todos");
assert.equal(startTarget(store({ "mi.lastView": "#/page/노트/하나" }), "", has), "#/page/노트/하나");
assert.equal(startTarget(store({ "mi.lastView": "#/page/노트/사라짐" }), "", has), "#/today", "a removed page falls back to today");
assert.equal(startTarget(store({ "mi.lastView": "<script>" }), "", has), "#/today");
const broken = store({ "mi.lastView": "#/page/%E0%A4%A" });
assert.equal(startTarget(broken, "", has), "#/today", "an undecodable saved page falls back to today");
assert.equal("mi.lastView" in broken.data, false, "and the bad value is forgotten");
const gone = store({ "mi.lastView": "#/page/노트/사라짐" });
assert.equal(startTarget(gone, "", has), "#/today");
assert.equal("mi.lastView" in gone.data, false, "a removed page is forgotten too");
assert.equal(startTarget({ getItem: () => "#/page/%E0%A4%A", removeItem() { throw new Error("denied"); } }, "", has), "#/today", "even when storage refuses removal");
assert.equal(startTarget({ getItem() { throw new Error("denied"); } }, "", has), "#/today");

const s = store();
saveLastView(s, "#/week/2026-12-01");
assert.equal(s.data["mi.lastView"], "#/week");
saveLastView(s, "#/unknown");
assert.equal(s.data["mi.lastView"], "#/week", "unknown routes never overwrite it");
saveLastView({ setItem() { throw new Error("full"); } }, "#/today"); // must not throw

assert.equal(treeHas(tree, "노트"), true);
assert.equal(treeHas(tree, "노트/둘"), false);
assert.equal(treeHas(tree, "노"), false);
assert.equal(treeHas(undefined, "a"), false);

const doc = (active, dialog = false) => ({ body: "BODY", activeElement: active, querySelector: () => (dialog ? {} : null) });
assert.equal(mayTakeFocus(doc("BODY")), true, "nothing focused");
assert.equal(mayTakeFocus(doc(null)), true);
assert.equal(mayTakeFocus(doc({ tag: "input" })), false, "another input keeps its focus");
assert.equal(mayTakeFocus(doc("BODY", true)), false, "an open dialog keeps its focus");
console.log("last view: remember, normalize, restore, fall back to today, keep typed address and focus rules pass");
