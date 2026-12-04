import assert from "node:assert/strict";
import { navTargets, nextLabel, prevLabel, validDate } from "../js/day-nav.js";

assert.equal(validDate("2026-12-04"), true);
for (const bad of ["2026-02-30", "2026-13-01", "26-12-04", "", null, "2026-12-4", "2026-12-04T00:00"]) assert.equal(validDate(bad), false, String(bad));
assert.deepEqual(navTargets("2026-12-04", "2026-12-04"), { prev: "2026-12-03", next: "2026-12-05", today: "2026-12-04", isToday: true });
assert.equal(navTargets("2026-12-01", "2026-12-04").prev, "2026-11-30", "crosses a month start");
assert.equal(navTargets("2026-12-31", "2026-12-04").next, "2027-01-01", "crosses a year end");
assert.equal(navTargets("2028-02-28", "2026-12-04").next, "2028-02-29", "leap day");
assert.equal(navTargets("2026-12-03", "2026-12-04").isToday, false);
assert.equal(prevLabel(true), "◀ 어제");
assert.equal(prevLabel(false), "◀ 전날");
assert.equal(nextLabel(true), "▶ 내일");
assert.equal(nextLabel(false), "▶ 다음날");
console.log("day navigation: date validation, month and year borders, leap day and labels pass");
