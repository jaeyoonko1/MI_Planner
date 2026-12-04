import assert from "node:assert/strict";

const urls = [];
const revoked = [];
globalThis.URL.createObjectURL = blob => { const url = "blob:" + blob.tag; urls.push(url); return url; };
globalThis.URL.revokeObjectURL = url => revoked.push(url);
const waiting = new Map();
globalThis.fetch = (url) => new Promise(resolve => waiting.set(url, tag => resolve({
  ok: true, headers: { get: () => "image/png" }, blob: async () => ({ tag }),
})));
const { forgetIcons, iconUrls, loadIcon } = await import("../js/launcher-icon-cache.js");
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// Normal: one request per id and version, the result is kept.
const first = loadIcon("a", "v1");
loadIcon("a", "v1");
await tick();
assert.deepEqual([...waiting.keys()], ["/api/launcher/entries/a/icon?v=v1"]);
waiting.get("/api/launcher/entries/a/icon?v=v1")("old");
assert.equal(await first, "blob:old");
assert.equal(iconUrls.get("a"), "blob:old");

// The target was edited (new list version) while a request for the old one was still running.
forgetIcons();
assert.equal(iconUrls.size, 0);
const stale = loadIcon("b", "v1");
await tick();
forgetIcons();                         // the list version changed
const fresh = loadIcon("b", "v2");     // asks again, with the new version in the URL
await tick();
assert.ok(waiting.has("/api/launcher/entries/b/icon?v=v2"));
waiting.get("/api/launcher/entries/b/icon?v=v1")("old-b");   // the old request ends late
assert.equal(await stale, undefined);
assert.equal(iconUrls.has("b"), false, "a late old icon is not stored");
assert.ok(revoked.includes("blob:old-b"), "and its object URL is released");
waiting.get("/api/launcher/entries/b/icon?v=v2")("new-b");
assert.equal(await fresh, "blob:new-b");
assert.equal(iconUrls.get("b"), "blob:new-b");

// An in-flight request for the same id is not reused after the list changed.
const one = loadIcon("c", "v2");
await tick();
forgetIcons();
loadIcon("c", "v3");
await tick();
assert.ok(waiting.has("/api/launcher/entries/c/icon?v=v3"));
void one;
console.log("launcher icons: versioned URLs, no stale icon stored after an edit, object URLs released");
