import assert from "node:assert/strict";
import { ghostRoots, visibleRoots } from "../js/tree-visibility.js";

const SYSTEM = ["일지", "MI 공정업무"];
const nodes = [{ path: "일지" }, { path: "연구 개발" }, { path: "스터디" }];
assert.deepEqual(visibleRoots(nodes, SYSTEM, false).map((n) => n.path), ["일지", "연구 개발", "스터디"], "default shows everything");
assert.deepEqual(visibleRoots(nodes, SYSTEM, true).map((n) => n.path), ["연구 개발", "스터디"], "hidden: only the person's own trees");
assert.equal(visibleRoots(nodes, SYSTEM, true).length, 2);
assert.deepEqual(ghostRoots(nodes, SYSTEM, false), ["MI 공정업무"], "a missing system tree still offers its ghost row");
assert.deepEqual(ghostRoots(nodes, SYSTEM, true), [], "no ghost rows while the system trees are hidden");
assert.deepEqual(nodes.map((n) => n.path), ["일지", "연구 개발", "스터디"], "the input is never mutated");
console.log("tree visibility: hides only system roots, no ghosts when hidden, input untouched");
