import assert from "node:assert/strict";

const bs = String.fromCharCode(92);
import { arrowFor } from "../js/note-arrows.js";

assert.equal(arrowFor("a->", ">"), "→");
assert.equal(arrowFor("a <-", "-"), "←");
assert.equal(arrowFor("->", ">"), "→");
assert.equal(arrowFor("a-->", ">"), null); // comment end / dash rule
assert.equal(arrowFor("a--->", ">"), null);
assert.equal(arrowFor("a - >", ">"), null);
assert.equal(arrowFor("a-", "-"), null);
assert.equal(arrowFor("a<", "-"), null);
assert.equal(arrowFor("a->", "-"), null); // only the keystroke that completes the pair converts
assert.equal(arrowFor("보기 http://x.kr/a->", ">"), null);
assert.equal(arrowFor("www.x.kr/a<-", "-"), null);
assert.equal(arrowFor("C:" + String.fromCharCode(92) + "d" + String.fromCharCode(92) + "a->", ">"), null);
assert.equal(arrowFor("http://x.kr 다음 ->", ">"), "→"); // the URL token ended at the space
assert.equal(arrowFor(bs+bs+"server"+bs+"share"+bs+"a->", ">"), null); // UNC path
console.log("note arrows ok");
