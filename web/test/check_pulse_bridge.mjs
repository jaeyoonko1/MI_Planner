// Run through scripts.smoke_pulse_windows against its temporary profile and server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [executable, address, evidence] = process.argv.slice(2);
const origin = new URL(address);
assert.equal(origin.hostname, "127.0.0.1");
const profile = await mkdtemp(join(tmpdir(), "mi-pulse-edge-"));
const edge = spawn(executable, ["--headless", "--no-first-run", "--disable-gpu", "--disable-background-networking",
  "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });

async function wait(read, message) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await pause(90);
  }
  throw new Error(message);
}

async function api(path, method = "GET", data) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, origin), { method, headers: { "X-MI-Pulse": "1", "Content-Type": "application/json" } }, (response) => {
      response.setEncoding("utf8");
      let content = "";
      response.on("data", chunk => { content += chunk; });
      response.on("end", () => {
        if (response.statusCode !== 200 && response.statusCode !== 201) {
          reject(new Error(`${method} ${path}: ${response.statusCode} ${content}`));
        } else {
          try { resolve(JSON.parse(content)); } catch (error) { reject(error); }
        }
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error(`${method} ${path}: timed out`)));
    req.on("error", reject);
    req.end(data === undefined ? undefined : JSON.stringify(data));
  });
}

let socket;
try {
  const port = await wait(async () => {
    try { return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]; }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }, "Isolated Edge did not start");
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const awaiting = new Map();
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(data);
    awaiting.get(reply.id)?.(reply);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const command = ++id;
    const timeout = setTimeout(() => {
      awaiting.delete(command);
      reject(new Error(`Edge debugger timed out: ${method}`));
    }, 10000);
    awaiting.set(command, reply => {
      clearTimeout(timeout);
      awaiting.delete(command);
      if (reply.error) reject(new Error(JSON.stringify(reply.error)));
      else resolve(reply.result);
    });
    socket.send(JSON.stringify({ id: command, method, params }));
  });
  const evaluate = async expression => {
    const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert(!result.exceptionDetails, result.exceptionDetails?.text);
    return result.result.value;
  };
  const go = hash => call("Page.navigate", { url: new URL("/" + hash, origin).href });
  const today = await api("/api/dashboard/today");
  const source = today.draft_source;
  assert.match(source, /^[0-9a-f]{64}$/);
  const browserProfile = randomBytes(32).toString("base64url");
  const issue = async (target, reuse = false) => (await api("/api/pulse/open", "POST",
    { source, profile: browserProfile, target, reuse })).ticket;
  const catalog = () => api("/api/pulse/catalog?" + new URLSearchParams({ source, profile: browserProfile, alerts: "false" }));
  const title = "Synthetic Pulse Browser Note";
  const note = await api("/api/pages", "POST", { title, type: "note" });
  const hash = "#/page/" + encodeURIComponent(note.path);
  await go("#/pulse/" + await issue({ kind: "connect" }));
  await wait(async () => (await catalog()).paired, "Browser pairing did not complete");
  assert.equal(await evaluate("location.hash"), "#/");
  await go(hash);
  await wait(async () => (await catalog()).recent.find(row => row.path === note.path), "Browser visit was not recorded");
  const saved = (await catalog()).recent.find(row => row.path === note.path);
  assert(saved.page_uid || saved.created);
  await go("#/pulse/" + await issue({ kind: "structure", tab: "rules" }));
  await wait(() => evaluate("location.hash === '#/structure/rules'"), "Verified Structure destination did not open");
  await go("#/pulse/" + await issue(saved));
  await wait(() => evaluate(`document.querySelector('.page-title')?.textContent === ${JSON.stringify(title)}`),
    "Verified note was not rendered");
  assert.equal(await evaluate("location.hash"), hash);
  const pageCount = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
    .filter(tab => tab.type === "page").length;
  const initialCount = await pageCount();
  for (let index = 0; index < 3; index++) {
    await issue({ kind: "today" }, true);
    await wait(() => evaluate("location.hash === '#/today'"), "Existing Pulse tab did not open Today");
    await issue(saved, true);
    await wait(() => evaluate(`location.hash === ${JSON.stringify(hash)}`), "Existing Pulse tab did not reopen the note");
    assert.equal(await pageCount(), initialCount);
  }
  await wait(() => evaluate("Boolean(document.querySelector('.note-editor'))"), "Note editor missing");
  await evaluate("document.querySelector('.note-editor').focus()");
  const blocked = await issue({ kind: "today" }, true);
  await pause(1500);
  assert.deepEqual(await api("/api/pulse/fallback", "POST", { source, profile: browserProfile, token: blocked }), { result: "busy" });
  assert.equal(await evaluate("location.hash"), hash);
  assert.equal(await pageCount(), initialCount);
  await evaluate("document.activeElement.blur()");
  const capture = await call("Page.captureScreenshot", { format: "png" });
  await writeFile(join(evidence, "pulse-verified-note.png"), Buffer.from(capture.data, "base64"));

  const { evaluation } = await api("/api/evaluations", "POST", {
    name: "Synthetic Pulse Evaluation", template_id: 1, equipment: [{ name: "Synthetic equipment" }],
    lots: [{ lot_no: "SYNTH-PULSE", wafers: ["01"] }],
  });
  const boardRoute = `/api/evaluations/${evaluation.id}`;
  const board = await api(boardRoute + "/board");
  const stage = evaluation.stages[0].key;
  const cellId = board.cells[0].id;
  await api(boardRoute + "/warn-hours", "PUT", { warn_hours: { [stage]: 1 } });
  const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  await api(boardRoute + "/cells/stage", "POST", { moves: [{ cell_id: cellId, stage_key: stage, at: fourHoursAgo }] });
  const activity = await api("/api/pulse/catalog?" + new URLSearchParams({ source, profile: browserProfile }));
  const alert = activity.alerts.find(item => item.evaluation_id === evaluation.id);
  assert.equal(alert.cell_id, cellId);
  await go("#/pulse/" + await issue(alert));
  await wait(() => evaluate(`Boolean(document.querySelector('[data-id="${cellId}"][aria-selected="true"]'))`),
    "The actual evaluation warning did not select its source cell");
  await writeFile(join(evidence, "pulse-evaluation-destination.png"),
    Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64"));

  const dayPath = `/api/journal/${today.month}/${Number(today.date.slice(-2))}`;
  const seed = await api(dayPath, "PUT", { content: "Browser original", expected_revision: today.revision });
  await go("#/today");
  await wait(() => evaluate("document.querySelector('.panel-body.le .le-view .le-text')?.textContent.includes('Browser original')"),
    "Today journal did not load");
  await evaluate(`(() => {
    const editor = document.querySelector('.panel-body.le .le-view');
    const range = document.createRange();
    range.selectNodeContents(editor.querySelector('.le-text'));
    range.collapse(false);
    editor.focus();
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
    const savedFetch = window.fetch.bind(window);
    let release;
    const pauseWrite = new Promise(resolve => { release = resolve; });
    window.pulseTest = { release, status: null, blocked: false };
    window.fetch = async (url, options) => {
      const matches = options?.method === 'PUT' && String(url) === ${JSON.stringify(dayPath)};
      if (matches) { pulseTest.blocked = true; await pauseWrite; }
      const response = await savedFetch(url, options);
      if (matches) pulseTest.status = response.status;
      return response;
    };
  })()`);
  await call("Input.insertText", { text: " Browser draft" });
  await wait(() => evaluate("Object.values(sessionStorage).some(value => value.includes('Browser draft'))"),
    "Browser input did not become an unsaved draft");
  await wait(() => evaluate("window.pulseTest.blocked"), "Browser draft PUT did not start");
  const capturedAt = `${today.date}T00:00:00+09:00`;
  await api("/api/journal/pulse", "POST", { source, request_id: randomUUID(), captured_at: capturedAt,
    text: "Pulse other writer", expected_revision: seed.revisions[today.date] });
  await evaluate("window.pulseTest.release()");
  await wait(() => evaluate("window.pulseTest.status === 409"), "Browser draft PUT did not conflict with Pulse");
  assert(await evaluate("Object.values(sessionStorage).some(value => value.includes('Browser draft'))"));
  assert.equal((await api(`/api/journal/${today.month}`)).days[today.date], "Browser original\n\n00:00 · Pulse other writer");

  await evaluate("localStorage.removeItem('mi.pulse.browser.v1')");
  const unreachable = await issue(saved);
  await go("?separate-profile=1#/pulse/" + unreachable);
  await wait(() => evaluate("document.body?.textContent.includes('연결한 브라우저 프로필')"), "Unpaired profile was not rejected");
  assert.equal(await evaluate("Boolean(document.querySelector('.page-title'))"), false);
  console.log("PASS isolated Edge pairing, three same-tab round trips, editing guard, Structure, warning cell, 409 draft and profile refusal");
} finally {
  socket?.close();
  edge.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(error => {
    if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
  });
}
