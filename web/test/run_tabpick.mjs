import assert from "node:assert/strict";
import { firstFilledTab } from "../js/tabpick.js";

const keys = ["plan", "due", "inbox"];
assert.equal(firstFilledTab(keys, "plan", { plan: 0, due: 1, inbox: 7 }), "due", "empty remembered tab yields the first filled one");
assert.equal(firstFilledTab(keys, "inbox", { plan: 3, due: 0, inbox: 7 }), "inbox", "a remembered tab that has items is respected");
assert.equal(firstFilledTab(keys, "plan", { plan: 0, due: 0, inbox: 0 }), "plan", "all empty keeps the remembered tab");
assert.equal(firstFilledTab(keys, "due", { plan: 0, due: 0, inbox: 2 }), "inbox");
console.log("tab pick: respects a filled tab, replaces an empty one, keeps all-empty");
