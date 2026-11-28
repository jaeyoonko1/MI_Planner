import assert from "node:assert/strict";
import { dateTimeAction, dateTimeText } from "../js/editor-datetime.js";

const ctrl = { ctrlKey: true, code: "Semicolon", key: ";" };
assert.equal(dateTimeAction(ctrl, true), "date");
assert.equal(dateTimeAction({ ...ctrl, key: ":", shiftKey: true }, true), "time");
assert.equal(dateTimeAction({ ...ctrl, key: ";", shiftKey: true }, true), "time");
assert.equal(dateTimeAction({ ctrlKey: true, key: ";" }, true), "date");
assert.equal(dateTimeAction({ ctrlKey: true, key: ":", shiftKey: true }, true), "time");
assert.equal(dateTimeAction({ ctrlKey: true, key: ":" }, true), null);
assert.equal(dateTimeAction({ ...ctrl, key: "Unidentified" }, true), "date");
assert.equal(dateTimeAction(ctrl, false), null);
for (const mod of [
  { ctrlKey: false }, { ctrlKey: false, metaKey: true }, { metaKey: true }, { altKey: true },
  { getModifierState: (key) => key === "AltGraph" }, { isComposing: true }, { keyCode: 229 },
  { defaultPrevented: true },
]) assert.equal(dateTimeAction({ ...ctrl, ...mod }, true), null);

const beforeMidnight = new Date("2026-12-31T14:59:59.999Z");
const afterMidnight = new Date("2026-12-31T15:00:00.000Z");
assert.equal(dateTimeText("date", beforeMidnight), "2026-12-31");
assert.equal(dateTimeText("time", beforeMidnight), "23:59");
assert.equal(dateTimeText("date", afterMidnight), "2027-01-01");
assert.equal(dateTimeText("time", afterMidnight), "00:00");
console.log("PASS Ctrl semicolon, IME/event guards, Seoul midnight and year boundary");
