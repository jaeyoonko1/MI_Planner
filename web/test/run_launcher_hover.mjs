import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { allowHoverUntilEditing, hoverAllowed } from "../js/launcher-hover.js";

const el = (selectors, parent) => ({
  matches: s => selectors.includes(s),
  closest: s => (selectors.some(x => s.split(",").map(t => t.trim()).includes(x)) ? el(selectors) : parent?.closest?.(s) ?? null),
});
const doc = ({ hidden = false, overlay = false, active = null } = {}) => ({
  hidden, activeElement: active, querySelector: () => (overlay ? {} : null),
});

assert.equal(hoverAllowed(doc({ active: null })), true, "fresh app with no focus must open");
assert.equal(hoverAllowed(doc({ active: el([]) })), true, "plain focused control opens");
assert.equal(hoverAllowed(doc({ active: el([".srow"]) })), true, "a selected structure row is not editing");
for (const sel of ["input", "textarea", "select", "[contenteditable]", ".le", ".note-wrap", ".memo-wrap", "[role=grid]"]) {
  assert.equal(hoverAllowed(doc({ active: el([sel]) })), false, sel + " editing blocks");
}
assert.equal(hoverAllowed(doc({ overlay: true })), false, "open dialog or menu blocks");
assert.equal(hoverAllowed(doc({ hidden: true })), false, "hidden page blocks");
assert.equal(hoverAllowed(doc(), true), false, "IME composition blocks");

for (const event of ["pointerdown", "keydown", "beforeinput", "compositionstart", "focusout", "journal-draft-changed"]) {
  const editor = Object.assign(new EventTarget(), el(["[contenteditable]"]));
  const page = doc({ active: editor });
  allowHoverUntilEditing(editor);
  assert.equal(hoverAllowed(page), true, "automatic idle journal focus allows bottom reveal");
  assert.equal(hoverAllowed(doc({ active: editor, overlay: true })), false, "startup focus keeps the overlay guard");
  assert.equal(hoverAllowed(page, true), false, "startup focus keeps the composition guard");
  editor.dispatchEvent(new Event(event));
  assert.equal(hoverAllowed(page), false, event + " ends the startup exception");
}
const source = readFileSync(new URL("../js/launcher.js", import.meta.url), "utf8");
assert(!/hoverAllowed\(event\.target\)/.test(source), "the element under a still pointer must not block the bottom edge");
assert(source.includes("./launcher-hover.js"), "launcher uses the shared hover rule");
console.log("launcher hover: fresh start, selected row, editing, overlay, hidden and composition rules pass");
