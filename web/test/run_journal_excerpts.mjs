import assert from "node:assert/strict";
import { excerptFileUrl, journalSourceLink } from "../js/journal-excerpt-links.js";
import { mdToHtml } from "../js/mdconv.js";

const source = "#/journal-source/2026-11-30/281ab659-bb0a-4be4-b434-6b80a4d9cdf1/0";
assert.ok(journalSourceLink.test(source));
assert.match(mdToHtml(`[원문 보기](${source})`), /<a href="#\/journal-source\/.*tabindex="0"/);
assert.doesNotMatch(mdToHtml("[원문 보기](#/journal-source/../../todos)"), /<a href/);
assert.doesNotMatch(mdToHtml("[링크](#/todos)"), /<a href/);
assert.match(mdToHtml("[링크](https://example.invalid)"), /<a href="https:\/\/example.invalid"/);

const image = new URL(excerptFileUrl("files/.journal-2026-12/photo.png"), "http://localhost");
assert.equal(image.searchParams.get("path"), "일지/2026/2026-12");
assert.equal(image.searchParams.get("name"), "photo.png");
assert.equal(excerptFileUrl("files/.journal-2026-12/../../private.png"), null);
assert.equal(excerptFileUrl("files/photo.png"), null);

const numbered = "  8. **선택한 하위 문단**";
assert.match(mdToHtml(numbered, undefined, true), /<ol[^>]*--note-depth:1[^>]*--note-list-step, 22px[^>]*start="8"/);
assert.match(mdToHtml(numbered), /data-base-depth="1"/);
assert.doesNotMatch(mdToHtml(numbered), /start="8"/);
console.log("Journal excerpt renderer checks passed");
