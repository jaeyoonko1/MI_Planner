// Run against an isolated app with a temporary DB and vault. Requires Node 22+ and Chromium/Edge.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const [browser, address, captures] = process.argv.slice(2);
const origin = new URL(address);
assert.equal(origin.hostname, "127.0.0.1");
await mkdir(captures, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "mi-v068-browser-"));
const edge = spawn(browser, [
  "--headless", "--disable-gpu", "--disable-background-networking", "--disable-extensions",
  "--no-first-run", "--remote-debugging-port=0", "--window-size=1280,850",
  `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });

async function until(read, label) {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (value) return value;
    await pause(100);
  }
  throw new Error(label);
}

async function request(path, method = "GET", payload) {
  const raw = Buffer.isBuffer(payload);
  const response = await fetch(new URL(path, origin), {
    method,
    headers: raw || payload === undefined ? undefined : { "Content-Type": "application/json" },
    body: raw ? payload : JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.headers.get("content-type").includes("application/json") ? response.json() : Buffer.from(await response.arrayBuffer());
}

let socket;
try {
  const port = await until(async () => {
    try {
      return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0];
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  }, "Chromium did not expose DevTools");
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await new Promise((yes, no) => {
    socket.addEventListener("open", yes, { once: true });
    socket.addEventListener("error", no, { once: true });
  });
  let id = 0;
  const calls = new Map();
  const events = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      calls.get(message.id)(message);
      calls.delete(message.id);
    } else events.push(message);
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
  const eventAfter = (index, method) => until(() => events.slice(index).find(event => event.method === method), method);
  const mouse = (type, point, buttons) => call("Input.dispatchMouseEvent", {
    type, ...point, buttons, button: type === "mouseMoved" && !buttons ? "none" : "left", clickCount: 1,
  });
  const click = async point => {
    await mouse("mouseMoved", point, 0);
    await mouse("mousePressed", point, 1);
    await mouse("mouseReleased", point, 0);
  };
  const key = async (key, modifiers = 0) => {
    const codes = { ArrowLeft: 37, ArrowRight: 39, Backspace: 8, Delete: 46, Home: 36 };
    const keys = { key, code: key.length === 1 ? "Key" + key.toUpperCase() : key, modifiers,
      windowsVirtualKeyCode: codes[key] ?? key.toUpperCase().charCodeAt(0) };
    const text = !modifiers && key.length === 1 ? key : undefined;
    await call("Input.dispatchKeyEvent", { ...keys, type: text ? "keyDown" : "rawKeyDown", text });
    await call("Input.dispatchKeyEvent", { ...keys, type: "keyUp" });
  };
  const screenshot = async name => {
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    await writeFile(join(captures, name + ".png"), Buffer.from(data, "base64"));
  };
  const navigate = async path => { await call("Page.navigate", { url: new URL(path, origin).href }); };

  await call("Page.enable");
  await call("Runtime.enable");
  await call("Input.setInterceptDrags", { enabled: true });
  await call("Page.setInterceptFileChooserDialog", { enabled: true });
  await navigate("/test/mdconv.html");
  const summary = await until(() => ev("document.querySelector('#out')?.textContent.match(/^(PASS|FAIL) summary: [^\\n]+/)?.[0]"), "Converter suite incomplete");
  assert(summary.startsWith("PASS"), await ev("document.querySelector('#out').textContent.split('\\n').filter(x => /^FAIL|^  /.test(x)).join('\\n')"));
  console.log(summary);

  const makePhoto = (label, color) => ev(`(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 100; canvas.height = 34;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = ${JSON.stringify(color)}; ctx.fillRect(0, 0, 100, 34);
    ctx.font = "14px sans-serif"; ctx.fillStyle = "white"; ctx.fillText(${JSON.stringify(label)}, 8, 22);
    return canvas.toDataURL().split(",")[1];
  })()`).then(base64 => Buffer.from(base64, "base64"));
  const photo = await makePhoto("SYNTH A", "#4358a8");
  const other = await makePhoto("SYNTH B", "#176254");
  const pickerPath = resolve(profile, "picker.png");
  await writeFile(pickerPath, photo);
  const stamp = Date.now();
  const page = (await request("/api/pages", "POST", { title: "V068-" + stamp })).path;
  const pageRoute = "/api/pages?path=" + encodeURIComponent(page);
  const filesRoute = "/api/pages/files?path=" + encodeURIComponent(page);
  const first = (await request(filesRoute + "&name=source.png", "POST", photo)).file;
  const second = (await request(filesRoute + "&name=anchor.png", "POST", other)).file;
  const inlineA = `![SYNTH A](${first}){width=100}`;
  const inlineB = `![SYNTH B](${second}){width=100}`;
  const baseline = `- abcDEF\n  - child\n  -\n    - grandchild\n  - sibling\n- tail\n`;
  const pageHash = "#/page/" + encodeURIComponent(page);
  let reopen = 0;

  async function openPage(markdown, firstColumn = markdown) {
    await request(pageRoute, "PUT", { content: markdown });
    await navigate("/?fixture=" + ++reopen + pageHash);
    await until(() => ev("!!document.querySelector('.note-host .note-editor li')"), "Note page did not mount");
    await bind(".note-host .note-editor");
    await check(firstColumn);
  }

  async function bind(selector) {
    await ev(`(async () => {
      const { htmlToMd } = await import("/js/mdconv.js");
      window.ed = document.querySelector(${JSON.stringify(selector)});
      window.markdown = () => htmlToMd(ed);
      window.lis = ed.querySelectorAll("li");
      window.center = (node, fx = 0.5) => {
        const r = node.getBoundingClientRect();
        return { x: r.left + r.width * fx, y: r.top + r.height / 2 };
      };
      window.atText = (index, offset) => {
        const range = new Range();
        range.setStart(lis[index].firstChild, offset);
        range.collapse(true);
        return center(range);
      };
      window.pick = () => {
        const button = [...ed.closest(".note-layout").querySelectorAll("button")].find(b => b.textContent === "이미지 삽입"
          && b.getBoundingClientRect().width && b.getBoundingClientRect().height);
        if (!button) return null;
        const point = center(button);
        return button.contains(document.elementFromPoint(point.x, point.y)) ? point : null;
      };
      window.dragLog = [];
      for (const type of ["dragstart", "dragover", "drop", "dragend", "beforeinput", "input"]) {
        ed.addEventListener(type, e => dragLog.push([type, e.target.tagName, e.defaultPrevented, e.inputType,
          e.dataTransfer?.dropEffect, e.dataTransfer?.effectAllowed]));
      }
    })()`);
    await until(() => ev("document.querySelector('#note-css')?.sheet && [...ed.querySelectorAll('img')].every(img => img.complete && img.naturalWidth)"), "Note styling and images did not load");
  }

  async function check(expected) { assert.equal(await ev("markdown()"), expected); }
  async function history(before, after) {
    await key("z", 2); await check(before);
    await key("y", 2); await check(after);
  }
  const waitSave = expected => until(async () => (await request(pageRoute)).content === expected, "Page did not save " + expected);

  async function chooseImage() {
    const summary = await ev("document.querySelector('.note-tools-drawer:not([open]) > summary') ? center(document.querySelector('.note-tools-drawer:not([open]) > summary')) : null");
    if (summary && !await ev("ed.closest('.memo-wrap') !== null")) await click(summary);
    const button = await until(() => ev("pick()"), "Image insert button not visible");
    const mark = events.length;
    await click(button);
    const chooser = await eventAfter(mark, "Page.fileChooserOpened");
    await call("DOM.setFileInputFiles", { backendNodeId: chooser.params.backendNodeId, files: [pickerPath] });
  }

  await openPage(baseline);
  await click(await ev("atText(0, 3)"));
  assert.deepEqual(await ev("[getSelection().anchorNode?.textContent, getSelection().anchorOffset]"), ["abcDEF", 3]);
  await mouse("mouseMoved", await ev("atText(5, 1)"), 0);
  assert.deepEqual(await ev("[getSelection().anchorNode?.textContent, getSelection().anchorOffset]"), ["abcDEF", 3]);
  await ev(`(() => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(photo.toString("base64"))}), c => c.charCodeAt(0))],
      "test.png", { type: "image/png" }));
    ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  const pasted = await until(async () => {
    const md = await ev("markdown()");
    return md.includes("![](") && md;
  }, "Clipboard image did not arrive");
  assert.match(pasted, /^- abc!\[\]\(files\/[^)]+\)DEF\n  - child\n/);
  await history(baseline, pasted);
  await waitSave(pasted);

  await click(await ev("(() => { const r=lis[2].getBoundingClientRect(); return {x:r.left+1,y:r.top+4}; })()"));
  await mouse("mouseMoved", await ev("atText(5, 1)"), 0);
  await chooseImage();
  const chosen = await until(async () => {
    const md = await ev("markdown()");
    return md !== pasted && md;
  }, "File selection did not insert").catch(async error => {
    throw new Error(error.message + "\n" + await ev("document.querySelector('.note-layout').innerText"));
  });
  assert.match(chosen, /\n  - !\[\]\(files\/[^)]+\)\n    - grandchild\n  - sibling\n/);
  await history(pasted, chosen);
  await waitSave(chosen);
  await screenshot("V-068-caret-file");

  const inline = `- L${inlineA}R\n  - child\n- sibling\n`;
  await openPage(inline);
  async function startLine() {
    await click(await ev("atText(0, 0)"));
    await key("Home");
  }
  await startLine(); await key("ArrowRight"); await key("Delete");
  await check("- LR\n  - child\n- sibling\n");
  await key("z", 2); await check(inline);
  await startLine(); await key("ArrowRight"); await key("ArrowRight"); await key("Backspace");
  await check("- LR\n  - child\n- sibling\n");
  await key("z", 2); await check(inline);
  await startLine(); await key("ArrowRight"); await key("Backspace");
  await check(`- ${inlineA}R\n  - child\n- sibling\n`);
  await key("z", 2); await check(inline);
  await startLine(); await key("ArrowRight"); await key("x"); await key("ArrowRight"); await key("y");
  const typed = `- Lx${inlineA}yR\n  - child\n- sibling\n`;
  await check(typed);
  await key("Delete");
  await check(typed.replace("yR", "y"));
  await click(await ev("center(ed.querySelector('img'))")); await key("Delete");
  await check("- Lxy\n  - child\n- sibling\n");
  await key("z", 2);
  await waitSave(typed.replace("yR", "y"));

  const pictureOnly = `- ${inlineA}\n  - child\n- sibling\n`;
  await openPage(pictureOnly);
  await click(await ev("center(ed.querySelector('img'))"));
  await key("ArrowLeft"); await key("x"); await key("ArrowRight"); await key("y");
  await check(`- x${inlineA}y\n  - child\n- sibling\n`);

  async function drag(from, to, expected, read = "markdown()") {
    await ev("dragLog.length = 0");
    const count = events.length;
    await mouse("mouseMoved", from, 0);
    await mouse("mousePressed", from, 1);
    await mouse("mouseMoved", { x: from.x + 8, y: from.y + 8 }, 1);
    await pause(120);
    await mouse("mouseMoved", to, 1);
    const { params: { data } } = await eventAfter(count, "Input.dragIntercepted");
    for (const type of ["dragEnter", "dragOver", "drop"]) await call("Input.dispatchDragEvent", { type, ...to, data });
    await mouse("mouseReleased", to, 0);
    assert.equal(await ev(read), expected, JSON.stringify(await ev("dragLog")));
  }
  const image = (alt, portion = 0.5) => ev(`center(ed.querySelector(${JSON.stringify('img[alt="' + alt + '"]')}), ${portion})`);
  const dragStart = `- x${inlineA}X\n  - yY\n    - deep\n  - k${inlineB}K\n- tail\n`;
  const down = `- xX\n  - y${inlineA}Y\n    - deep\n  - k${inlineB}K\n- tail\n`;
  const adjacentLeft = `- xX\n  - yY\n    - deep\n  - k${inlineA}${inlineB}K\n- tail\n`;
  const adjacentRight = `- xX\n  - yY\n    - deep\n  - k${inlineB}${inlineA}K\n- tail\n`;
  await openPage(dragStart);
  await click(await ev("atText(4, 2)"));
  const dragEvents = events.length;
  await call("Network.enable");
  await drag(await image("SYNTH A"), await ev("atText(1, 1)"), down);
  await history(dragStart, down);
  await drag(await image("SYNTH A"), await image("SYNTH B", 0.1), adjacentLeft);
  await drag(await image("SYNTH A"), await image("SYNTH B", 0.9), adjacentRight);
  await history(adjacentLeft, adjacentRight);
  await screenshot("V-068-drop-adjacent");
  await drag(await image("SYNTH A"), await ev("atText(0, 1)"), dragStart);
  await history(adjacentRight, dragStart);
  assert.equal(events.slice(dragEvents).filter(e => e.method === "Network.requestWillBeSent"
    && e.params.request.method === "POST" && e.params.request.url.includes("/files?")).length, 0);
  await key("z", 2);
  await waitSave(adjacentRight);
  await navigate("/#/");
  await until(() => ev("!document.querySelector('.note-host .note-editor')"), "Note did not close");
  await navigate("/" + pageHash);
  await until(() => ev("!!document.querySelector('.note-host .note-editor li')"), "Photo note did not reopen");
  await bind(".note-host .note-editor");
  await check(adjacentRight);
  assert.deepEqual(await request(pageRoute.replace("/pages?", "/pages/file?") + "&name=" + first.slice(6)), photo);
  assert.deepEqual(await request(pageRoute.replace("/pages?", "/pages/file?") + "&name=" + second.slice(6)), other);
  await screenshot("V-068-drop-reopen");

  await openPage(pictureOnly);
  const emptied = `-\n  - ch${inlineA}ild\n- sibling\n`;
  await drag(await image("SYNTH A"), await ev("atText(1, 2)"), emptied);
  await history(pictureOnly, emptied);
  await waitSave(emptied);

  const columnLeft = `- x${inlineA}X\n`;
  const columnRight = "- parent\n  - yY\n";
  const columnBefore = columnLeft + "<!-- column -->\n" + columnRight;
  const columnAfter = `- xX\n<!-- column -->\n- parent\n  - y${inlineA}Y\n`;
  await openPage(columnBefore, columnLeft);
  const bothColumns = "(async()=>{const {htmlToMd}=await import('/js/mdconv.js');return [...document.querySelectorAll('.note-host .note-editor')].map(htmlToMd).join('<!-- column -->\\n')})()";
  const columnTarget = await ev(`(() => {
    const range = new Range();
    range.setStart(document.querySelectorAll(".note-host .note-editor")[1].querySelectorAll("li")[1].firstChild, 1);
    range.collapse(true);
    return center(range);
  })()`);
  await drag(await image("SYNTH A"), columnTarget, columnAfter, bothColumns);
  await key("z", 2); assert.equal(await ev(bothColumns), columnBefore);
  await key("y", 2); assert.equal(await ev(bothColumns), columnAfter);
  await waitSave(columnAfter);

  const protectedSource = `- x${inlineA}X\n  - folded child\n- \`abcDEF\`\n- yY\n`;
  await openPage(protectedSource);
  const codePoint = await ev(`(() => {
    const range = new Range();
    range.setStart(ed.querySelector("code").firstChild, 3);
    range.collapse(true);
    return center(range);
  })()`);
  await drag(await image("SYNTH A"), codePoint, protectedSource);
  await click(codePoint);
  await ev(`(() => {
    const data = new DataTransfer();
    data.setData("text/html", "<ul><li>" + ed.querySelector("img").outerHTML + "</li></ul>");
    ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  await check(protectedSource);
  await chooseImage();
  await check(protectedSource);
  const outside = await ev(`(() => {
    const other = document.createElement("div");
    other.contentEditable = "true";
    other.textContent = "outside";
    other.style.cssText = "position:fixed; top:100px; right:20px; width:120px; z-index:30; background:white";
    document.body.append(other);
    return center(other);
  })()`);
  await drag(await image("SYNTH A"), outside, protectedSource);
  assert.equal(await ev("document.elementFromPoint(" + outside.x + "," + outside.y + ").textContent"), "outside");
  await ev(`(() => {
    lis[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    ed.focus();
    const range = new Range();
    range.selectNodeContents(lis[0]);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  })()`);
  const selectedMove = `- xX\n  - folded child\n- \`abcDEF\`\n- y${inlineA}Y\n`;
  await drag(await image("SYNTH A"), await ev("atText(3, 1)"), selectedMove);
  await history(protectedSource, selectedMove);
  await waitSave(selectedMove);

  const issue = await request("/api/todos", "POST", { title: "V068 memo " + stamp, note: baseline });
  await ev(`import('/js/inspector.js').then(({openInspector}) => openInspector(${issue.id}))`);
  await until(() => ev("!!document.querySelector('.memo-wrap .note-editor li')"), "Issue memo did not mount");
  await bind(".memo-wrap .note-editor");
  await ev("ed.closest('.memo-wrap').scrollIntoView({block:'center', behavior:'instant'})");
  await pause(300);
  await click(await ev("atText(0, 3)"));
  await until(() => ev("document.activeElement === ed"), "Memo did not receive focus");
  await pause(300); // compact toolbar expands above the editable area
  await chooseImage();
  const memo = await until(async () => {
    const md = await ev("markdown()");
    return md.includes("![](") && md;
  }, "Memo file selection did not insert");
  assert.match(memo, /^- abc!\[\]\(files\/[^)]+\)DEF\n  - child\n/);
  await history(baseline, memo);
  await until(async () => (await request("/api/todos/" + issue.id)).note === memo, "Memo did not save");
  await screenshot("V-068-memo-file");
  assert.deepEqual(events.filter(e => e.method === "Runtime.exceptionThrown"), []);
  console.log("PASS native pointer/keyboard, picker, drag, history, note and memo persistence");
} finally {
  socket?.close();
  edge.kill();
}
