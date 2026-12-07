import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../pulse/pulse.js", import.meta.url), "utf8");

function setup() {
  const nodes = new Map();
  const node = () => Object.assign(new EventTarget(), { append() {}, setAttribute() {} });
  const document = Object.assign(node(), {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id);
    },
    createElementNS: node,
    querySelectorAll: () => [],
  });
  const messages = [];
  const timers = new Map();
  let timerId = 0;
  const webview = Object.assign(node(), { postMessage: (message) => messages.push(message) });
  const context = {
    document, window: { chrome: { webview } },
    ResizeObserver: class { observe() {} },
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  runInNewContext(script + '\nroute = "memo"; current.memo = { locked: false };', context);
  const draft = nodes.get("draft");
  nodes.get("saveMemo").click = () => nodes.get("saveMemo").onclick();
  return {
    draft, messages,
    compose: (kind) => draft.dispatchEvent(new Event(`composition${kind}`)),
    input(text) { draft.value = text; draft.oninput(); },
    key(isComposing = false) {
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", ctrlKey: true, isComposing });
      return document.dispatchEvent(event);
    },
    receive: (type, ticket) => webview.dispatchEvent(new MessageEvent("message", { data: { type, ticket } })),
    settle() {
      for (const [id, callback] of timers) {
        timers.delete(id);
        callback();
      }
    },
  };
}

{
  const page = setup();
  page.compose("start");
  page.input("ㅎ");
  assert.equal(page.messages.at(-1).text, "ㅎ");
  assert.equal(page.key(), true);
  page.receive("flushDraft", "original");
  assert.equal(page.messages.some(({ type }) => type === "draftFlushed"), false);
  page.compose("end");
  page.compose("start");
  page.input("한ㄱ");
  page.settle();
  assert.equal(page.messages.at(-1).type, "draft");
  page.compose("end");
  page.input("한글");
  page.settle();
  const flushed = page.messages.filter(({ type }) => type === "draftFlushed");
  assert.deepEqual(JSON.parse(JSON.stringify(flushed)), [{ type: "draftFlushed", ticket: "original", text: "한글" }]);
  assert.equal(page.draft.readOnly, true);
  page.receive("resumeDraft", "stale");
  assert.equal(page.draft.readOnly, true);
  page.receive("resumeDraft", "original");
  assert.equal(page.draft.readOnly, false);
}

{
  const page = setup();
  assert.equal(page.key(true), true);
  page.compose("start");
  page.input("하");
  page.receive("flushDraft", "expired");
  page.receive("resumeDraft", "expired");
  page.compose("end");
  assert.equal(page.key(), false);
  page.input("한");
  page.settle();
  assert.deepEqual(page.messages.map(({ type, text }) => [type, text]), [["draft", "하"], ["draft", "한"], ["saveMemo", "한"]]);
}
