import assert from "node:assert/strict";
import { foldText } from "../js/lineeditor-core.js";

// V-041: the hold note does not change a line's fold identity (V-024 keys on date + trimmed text).
assert.equal(foldText("- [ ] 합성 A"), "- [ ] 합성 A");
assert.equal(foldText("- [ ] 합성 A · 보류 → 12/4"), foldText("- [ ] 합성 A"));
assert.equal(foldText("  - [ ] 합성 A  · 보류 → 1/31  "), "- [ ] 합성 A");
assert.equal(foldText("- [ ] 보류 → 12/4 설명"), "- [ ] 보류 → 12/4 설명", "only a trailing note is ignored");
console.log("fold text: hold note keeps fold identity");
