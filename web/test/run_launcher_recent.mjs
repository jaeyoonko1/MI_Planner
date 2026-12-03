import assert from "node:assert/strict";
import { createRecentViews } from "../js/launcher-recent.js";

const data = new Map();
const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
let time = 1760000000000;
const created = "2000-01-01T00:00:00.001000+00:00";
const browser = createRecentViews(storage, () => time);
const note = { kind: "note", path: "Root/First", created };
const nodes = (path, token = created) => [{ type: "note", path, title: "Current label", created: token, children: [] }];

assert.deepEqual(browser.list([]), []);
browser.visit(note);
browser.visit({ kind: "today" });
browser.visit({ kind: "structure", tab: "classes" });
browser.visit({ kind: "structure", tab: "rules" });
browser.visit(note);
assert.deepEqual(browser.list(nodes(note.path)).map(x => x.href), ["#/page/Root/First", "#/structure/rules", "#/today"]);
assert(![...data.values()][0].includes("Current label"));
assert.deepEqual(browser.list(undefined).map(x => x.href), ["#/structure/rules", "#/today"]);
assert(browser.needsTree);

browser.move("Root", "Renamed");
const reloaded = createRecentViews(storage, () => time);
assert.equal(reloaded.list(nodes("Renamed/First"))[0].href, "#/page/Renamed/First");
assert(!reloaded.list(nodes("Renamed/First", "2001")).some(x => x.id.startsWith("note:")));
browser.remove("Renamed");
assert(!reloaded.needsTree);

for (let d = 1; d <= 10; d++) browser.visit({ kind: "week", start: "2000-01-" + String(d).padStart(2, "0") });
assert.equal(reloaded.list([]).length, 8);
assert.equal(reloaded.list([])[0].href, "#/week/2000-01-10");
time += 30 * 24 * 60 * 60 * 1000;
assert.deepEqual(reloaded.list([]), []);
const denied = createRecentViews({ getItem() { throw Error(); } }, () => time);
denied.visit({ kind: "today" });
assert.equal(denied.list([])[0].href, "#/today");
console.log("launcher recents: order, dedup, move, replacement, deletion, retention and unavailable storage pass");