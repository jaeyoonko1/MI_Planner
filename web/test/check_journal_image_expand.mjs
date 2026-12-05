// Run with an isolated temporary app: node web/test/check_journal_image_expand.mjs <Edge executable> <app URL>
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [browser, address] = process.argv.slice(2);
const origin = new URL(address);
assert.equal(origin.hostname, "127.0.0.1");
const profile = await mkdtemp(join(tmpdir(), "mi-journal-image-expand-"));
const edge = spawn(browser, ["--headless", "--disable-gpu", "--disable-background-networking",
  "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });

async function until(read, message) {
  for (let i = 0; i < 150; i++) {
    const result = await read();
    if (result) return result;
    await pause(100);
  }
  throw new Error(message);
}

async function request(path, content) {
  const response = await fetch(new URL(path, origin), content === undefined ? {} : {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(content),
  });
  assert(response.ok, `${response.status} ${path}`);
  return response.json();
}

let socket;
try {
  const port = await until(async () => {
    try { return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }, "Edge DevTools unavailable");
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise((yes, no) => {
    socket.addEventListener("open", yes, { once: true });
    socket.addEventListener("error", no, { once: true });
  });
  let id = 0;
  const calls = new Map();
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    if (!response.id) return;
    calls.get(response.id)(response);
    calls.delete(response.id);
  });
  const call = (method, params = {}) => new Promise((yes, no) => {
    calls.set(++id, response => response.error ? no(new Error(JSON.stringify(response.error))) : yes(response.result));
    socket.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const reply = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert(!reply.exceptionDetails, reply.exceptionDetails?.exception?.description);
    return reply.result.value;
  };
  const el = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const today = await request("/api/dashboard/today");
  const monthPath = `/api/journal/${today.month}`;
  const dayPath = `${monthPath}/${Number(today.date.slice(8))}`;
  const readDay = async () => (await request(monthPath)).days[today.date];
  const seeds = ["SYNTH journal body", "SYNTH conflict body"];
  const inline = ".panel-body.le .le-view";
  const expanded = ".le-sheet[open] .le-view";
  const close = ".le-sheet[open] .le-close";
  const ref = body => body.match(/!\[\]\((files\/[^)]+)\)/)?.[1];
  const openToday = async seed => {
    const { revision } = await request("/api/dashboard/today");
    await request(dayPath, { content: seed, expected_revision: revision });
    await call("Page.navigate", { url: new URL("/?test=" + Date.now() + "#/today", origin).href });
    await until(() => ev(`${el(inline)}?.textContent.includes(${JSON.stringify(seed)})`), "Today editor did not load");
  };
  const stageAndExpand = async () => {
    const base64 = await ev(`(async () => {
      const input = document.querySelector('.panel-body.le input[type=file]');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      canvas.getContext('2d').fillRect(0, 0, 8, 8);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const bytes = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      const real = window.fetch.bind(window);
      let releaseUpload;
      const barrier = new Promise(resolve => { releaseUpload = resolve; });
      window.imageRace = { requested: false, releaseUpload, writes: [] };
      window.fetch = async (url, options) => {
        const uploading = options?.method === 'POST' && String(url).includes('/images?');
        if (uploading) {
          window.imageRace.requested = true;
          await barrier;
        }
        const response = await real(url, options);
        if (uploading) window.imageRace.uploadStatus = response.status;
        if (options?.method === 'PUT' && String(url) === ${JSON.stringify(dayPath)}) {
          window.imageRace.writes.push({ status: response.status, ...JSON.parse(options.body) });
        }
        return response;
      };
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'synthetic.png', { type: 'image/png' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return bytes;
    })()`);
    await until(() => ev("window.imageRace.requested"), "Image request not delayed");
    const point = await ev(`(() => {
      const bounds = ${el(inline + " .le-text")}.getBoundingClientRect();
      return { x: bounds.left + 16, y: bounds.top + bounds.height / 2 };
    })()`);
    for (const clickCount of [1, 2]) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await call("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount });
      }
    }
    await until(() => ev(`Boolean(${el(expanded)})`), "Double-click did not open expanded editor");
    return Buffer.from(base64, "base64");
  };
  const focusFirstLineEnd = () => ev(`(() => {
      const view = ${el(expanded)};
      const last = view.querySelector('.le-text');
      const range = document.createRange();
      range.selectNodeContents(last);
      range.collapse(false);
      view.focus();
      document.getSelection().removeAllRanges();
      document.getSelection().addRange(range);
    })()`);
  const appendEdit = async text => {
    await focusFirstLineEnd();
    await call("Input.insertText", { text });
  };
  const verifyImage = async (reference, bytes) => {
    const path = `일지/${Number(today.month.slice(0, 4))}/${today.month}`;
    const query = new URLSearchParams({ path, name: reference.slice(6) });
    const response = await fetch(new URL(`/api/pages/file?${query}`, origin));
    assert(response.ok);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  };

  await openToday(seeds[0]);
  const first = await stageAndExpand();
  await ev("window.imageRace.releaseUpload()");
  const firstRef = await until(async () => ref(await readDay()), "Image reference did not save after upload");
  await appendEdit(" · expanded edit");
  await ev(`${el(close)}.click()`);
  await until(() => ev(`!${el(expanded)}`), "Expanded editor did not close");
  const final = await readDay();
  assert(final.includes(seeds[0] + " · expanded edit"), final);
  assert.equal(ref(final), firstRef, `Expanded save overwrote the attachment: ${JSON.stringify(await ev("window.imageRace.writes"))}`);
  await verifyImage(firstRef, first);
  await ev("document.querySelector('.day-nav button').click()");
  await until(() => ev(`document.querySelector('.day-pick').value !== ${JSON.stringify(today.date)}`), "Previous day did not open");
  assert.equal(await ev(`Boolean(${el(inline + " img")})`), false);
  await ev("document.querySelectorAll('.day-nav button')[1].click()");
  await until(() => ev(`Boolean(${el(inline + " img")}) && ${el(inline)}.textContent.includes('expanded edit')`), "Saved content did not reopen");
  console.log("PASS late upload, expanded edit, date reopen and original image bytes");

  await openToday("SYNTH composing");
  const compositionImage = await stageAndExpand();
  await focusFirstLineEnd();
  await call("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
  await ev("window.imageRace.releaseUpload()");
  await until(() => ev("window.imageRace.uploadStatus === 200"), "Upload did not settle during composition");
  assert(await ev(`${el(expanded)}.textContent.includes('SYNTH composing한')`), "Upload interrupted composing text");
  await call("Input.insertText", { text: "한글" });
  await ev(`${el(close)}.click()`);
  await until(() => ev(`!${el(expanded)}`), "Expanded editor did not close after composition");
  const composed = await readDay();
  assert(composed.includes("SYNTH composing한글"), composed);
  await verifyImage(ref(composed), compositionImage);
  console.log("PASS synthetic Chromium composition commits without losing the attachment");

  await openToday(seeds[1]);
  const second = await stageAndExpand();
  await appendEdit(" · unsaved expanded edit");
  await ev(`(() => {
    const real = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      if (options?.method === 'PUT' && String(url) === ${JSON.stringify(dayPath)} && JSON.parse(options.body).content.includes('![](')) {
        const { expected_revision } = JSON.parse(options.body);
        const result = await real(url, { ...options, body: JSON.stringify({ content: 'SYNTH remote version', expected_revision }) });
        window.imageRace.remoteStatus = result.status;
        window.fetch = real;
      }
      return real(url, options);
    };
  })()`);
  await ev(`${el(close)}.click()`);
  assert(await ev(`Boolean(${el(expanded)})`), "Closing dropped the still-pending attachment");
  await ev("window.imageRace.releaseUpload()");
  await until(() => ev("window.imageRace.writes.some(write => write.status === 409)"), "Expected a real stale PUT");
  assert.equal(await ev("window.imageRace.remoteStatus"), 200);
  assert.equal(await readDay(), "SYNTH remote version");
  const opened = await ev(`${el(expanded)}?.textContent`);
  assert(opened?.includes(seeds[1] + " · unsaved expanded edit"), opened);
  const secondRef = ref(opened);
  assert(secondRef, opened);
  assert(await ev(`Object.values(sessionStorage).some(value => value.includes(${JSON.stringify(secondRef)}) && value.includes('unsaved expanded edit'))`));
  await verifyImage(secondRef, second);
  console.log("PASS typing before upload settles, early close, 409 remote text and open attachment draft");

} finally {
  socket?.close();
  if (edge.exitCode === null && edge.signalCode === null) {
    const exited = once(edge, "exit");
    edge.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
