import assert from "node:assert/strict";
import { decodeWiki, encodeWiki, wikiTokens, wikiTrigger } from "../js/wiki-syntax.js";
for (const title of ["[기획] 연결확인", "제목 [X]", "[제목]", "[a] [b]", "[a[b]]", "[", "]", "a]]b", "a[[b", "[%]x"]) {
  const text = "[[" + encodeWiki(title) + "]]";
  const [token] = wikiTokens(text);
  assert.ok(token.closed);
  assert.equal(token.end, text.length);
  assert.equal(decodeWiki(token.raw), title);
}
assert.equal(wikiTrigger("[[[기획]", 6).query, "[기획]");
assert.deepEqual([...wikiTokens("[[[연결확인]][[B]]")].map(t => t.raw), ["[연결확인", "B"]);

assert.equal(encodeWiki("[%]목표"), "[%]목표");
assert.equal(decodeWiki("[%]목표"), "[%]목표");
assert.equal(decodeWiki("[%]%ZZ"), "[%]%ZZ");
assert.equal(decodeWiki("[%:]%ZZ%5B"), "[%:]%ZZ%5B");
