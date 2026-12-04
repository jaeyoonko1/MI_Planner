import assert from "node:assert/strict";
import { carryLabel } from "../js/carry.js";

assert.equal(carryLabel(3), "어제까지 못 끝낸 ☐ 3개 → 가져오기");
console.log("carry label passes");
