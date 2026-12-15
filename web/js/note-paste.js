// Pasting a document into a note (V-007): OneNote / Word / Outlook / web clipboard HTML -> note blocks.
// The pure conversion lives in paste-doc.js. This file does the parts that need the browser: storing the pictures through
// the page's files API, putting the blocks into the editor, and the "paste options" bar with undo.
import { hidePasteChip, showPasteChip } from "./paste-chip.js";
import { DOC_LIMITS, classifyImageSrc, decodeDataUri, describeDoc, docHasContent, docNotes, docToMarkdown, inlineMarkdown, isInlineDoc } from "./paste-doc.js";
import { htmlToMd, inlineToHtml, mdToHtml } from "./mdconv.js";
import { toast } from "./toast.js";

const IMAGE_EXT = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp" };
const SOURCE_ATTRS = ["data-gap", "data-i", "data-pre", "data-end", "data-sig"];

export function isPhotoPosition(node) {
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return Boolean(element && !element.closest('a, code, pre, [contenteditable="false"]'));
}

/** Reads every picture the HTML refers to that the browser may read and stores it. Returns { refs, failed }. */
export async function storeImages(images, { upload, fileUrl, origin = globalThis.location?.origin, onProgress, read = fetch }) {
  const refs = new Map();
  const failed = { file: 0, web: 0, other: 0, unsupported: 0, big: 0, error: 0 };
  let done = 0;
  for (const image of images) {
    const kind = classifyImageSrc(image.src, origin);
    try {
      let file = null;
      if (kind === "data") {
        const data = decodeDataUri(image.src);
        if (!data) { failed.unsupported++; continue; }
        if (data.bytes.length > DOC_LIMITS.imageBytes) { failed.big++; continue; }
        file = new File([data.bytes], "image" + data.ext, { type: data.type });
      } else if (kind === "blob" || kind === "app") { // our own origin only: never an outside address
        const url = new URL(image.src, origin);
        const res = await read(url, { mode: "same-origin", redirect: "error" });
        if (!res.ok) throw new Error("read failed");
        const name = url.searchParams.get("name");
        if (kind === "app" && name && !/[)\s\/\\]/.test(name) && fileUrl) {
          const rel = "files/" + name;
          if (new URL(fileUrl(rel), origin).href === url.href) {
            await res.body?.cancel();
            refs.set(image.src, rel);
            continue;
          }
        }
        const blob = await res.blob();
        const type = (blob.type || "").toLowerCase().replace("image/jpg", "image/jpeg");
        if (!IMAGE_EXT[type]) { failed.unsupported++; continue; }
        if (blob.size > DOC_LIMITS.imageBytes) { failed.big++; continue; }
        file = new File([blob], "image" + IMAGE_EXT[type], { type });
      } else {
        failed[kind === "file" ? "file" : kind === "web" ? "web" : "other"]++;
        continue;
      }
      onProgress?.(++done, images.length);
      refs.set(image.src, await upload(file, file.name));
    } catch {
      failed.error++;
    }
  }
  return { refs, failed };
}

// Native list insertion inherits the list container's base depth, but not an orphan item's extra indent.
export function listPasteHtml(lists, target) {
  const destination = target?.closest("li");
  const extra = Number(destination?.dataset.indent) || 0;
  const plain = destination?.hasAttribute("data-plain");
  if (extra || plain) {
    lists = lists.map(list => list.cloneNode(true));
    for (const list of lists) for (const item of list.children) {
      if (plain && !item.hasAttribute("data-m")) item.setAttribute("data-plain", "");
      const depth = extra + (Number(item.dataset.indent) || 0);
      item.dataset.indent = depth;
      item.style.setProperty("--note-depth", Math.min(depth, 10));
    }
  }
  return lists.map(list => list.outerHTML).join("");
}

/**
 * ctx: { ed, fileUrl, upload(file, name) -> rel, noteTables, setStatus, schedule, applyFolds }
 * returns { pasteDoc(block, guardBulletPaste) -> Promise<{ done, notes }> }  (done false: nothing could be written, the caller falls back)
 */
export function createNotePaste(ctx) {
  const { ed, fileUrl, upload, noteTables, setStatus, schedule, applyFolds } = ctx;
  const eol = () => ed.dataset.eol || "\n";
  let editVersion = 0;
  const edited = () => { editVersion++; };
  const onInput = e => { if (e.target.closest?.(".note-editor")) edited(); };
  document.addEventListener("input", onInput, true);

  function bookmark() {
    const sel = getSelection();
    if (!sel.rangeCount || !ed.contains(sel.getRangeAt(0).commonAncestorContainer)) return null;
    const { startContainer, startOffset, endContainer, endOffset } = sel.getRangeAt(0);
    const element = startContainer.nodeType === Node.ELEMENT_NODE ? startContainer : startContainer.parentElement;
    if (element.closest('[contenteditable="false"]')) return null;
    const version = editVersion;
    return {
      restore() {
        if (!valid()) return moved();
        const range = document.createRange();
        range.setStart(startContainer, startOffset);
        range.setEnd(endContainer, endOffset);
        ed.focus({ preventScroll: true });
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      },
      current() {
        const r = sel.rangeCount && sel.getRangeAt(0);
        if (valid() && ed.contains(document.activeElement) && r && r.startContainer === startContainer && r.startOffset === startOffset
            && r.endContainer === endContainer && r.endOffset === endOffset) return true;
        return moved();
      },
    };
    function valid() {
      return ed.isConnected && version === editVersion && ed.contains(startContainer) && ed.contains(endContainer);
    }
    function moved() {
      if (ed.isConnected) setStatus("이미지 삽입 위치가 바뀌었어요. 다시 붙여넣어 주세요.", true);
      return false;
    }
  }

  function caretTop() {
    const anchor = getSelection()?.anchorNode;
    if (!anchor || !ed.contains(anchor)) return null;
    let top = anchor.nodeType === Node.ELEMENT_NODE ? anchor : anchor.parentElement;
    while (top && top !== ed && top.parentElement !== ed) top = top.parentElement;
    return top && top !== ed ? top : null;
  }
  const emptyLine = node => node.matches("div:not([data-raw]),p") && !node.textContent.trim() && !node.querySelector("img,table,ul,ol");

  /** markdown -> editor blocks. Typed-looking blocks lose their file bookkeeping (they are new), raw blocks keep their text. */
  function nodesFor(md) {
    const template = document.createElement("template");
    template.innerHTML = mdToHtml(md, fileUrl);
    return [...template.content.children].map((node) => {
      SOURCE_ATTRS.forEach((name) => node.removeAttribute(name));
      if (!node.hasAttribute("data-raw")) node.removeAttribute("data-src");
      return node;
    });
  }

  function placeCaret(target) {
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(true);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function insertBlocks(nodes) {
    const top = caretTop();
    let replaced = null;
    if (top && emptyLine(top)) { replaced = top; top.replaceWith(...nodes); }
    else if (top) top.after(...nodes);
    else ed.append(...nodes);
    let trailing = null;
    const last = nodes[nodes.length - 1];
    if (!last.nextElementSibling) { // keep an empty line after the paste to continue typing
      trailing = document.createElement("div");
      trailing.append(document.createElement("br"));
      last.after(trailing);
    }
    return { replaced, trailing };
  }

  function finish(nodes, trailing) {
    noteTables.refresh();
    applyFolds();
    ed.focus({ preventScroll: true });
    placeCaret(trailing || nodes[nodes.length - 1].nextElementSibling || nodes[nodes.length - 1]);
    (trailing || nodes[nodes.length - 1]).scrollIntoView?.({ block: "nearest" });
    schedule();
  }

  function nativePhotoPaste(block, refs, notes, markup) {
    const insert = format => document.execCommand("insertHTML", false, markup(format));
    if (!insert(true)) {
      setStatus("이미지를 이 위치에 붙일 수 없어요.", true);
      return;
    }
    let version = editVersion;
    let saved = htmlToMd(ed);
    const undo = () => {
      if (ed.isConnected && version === editVersion && htmlToMd(ed) === saved) {
        ed.focus({ preventScroll: true });
        if (document.execCommand("undo")) return true;
      }
      toast("내용이 바뀌어서 되돌릴 수 없어요.", { error: true });
      return false;
    };
    showPasteChip({
      message: "그림이 있는 내용을 붙여넣었어요",
      notes: [describeDoc(block, refs.size), ...notes],
      canFormat: block.hasFormat, format: true, onUndo: undo,
      onFormat(value) {
        if (!undo()) return false;
        if (!insert(value)) { document.execCommand("redo"); return false; }
        version = editVersion;
        saved = htmlToMd(ed);
        return true;
      },
    });
  }

  async function pasteFiles(files, guard) {
    const destination = bookmark();
    if (!destination) return;
    if (!isPhotoPosition(getSelection().getRangeAt(0).startContainer)) {
      setStatus("이미지는 링크·코드 밖의 본문에 넣어 주세요.", true);
      return;
    }
    if (guard()) return;
    const pictures = [];
    setStatus("이미지 저장 중…");
    try {
      for (const file of files) {
        const ext = IMAGE_EXT[file.type];
        if (!ext) throw new Error("지원하지 않는 이미지 형식이에요.");
        const rel = await upload(file, "image" + ext);
        const image = document.createElement("img");
        image.src = fileUrl(rel);
        image.dataset.file = rel;
        image.alt = "";
        pictures.push(image.outerHTML);
      }
      if (!destination.current() || guard()) return;
      if (!document.execCommand("insertHTML", false, pictures.join(" "))) throw new Error("본문에 삽입할 수 없어요.");
      setStatus("이미지 붙여넣음 · 눌러서 크기 변경");
    } catch (error) {
      setStatus("이미지 실패: " + error.message, true);
    }
  }

  async function pasteDoc(block, guardBulletPaste, hasBitmap = false) {
    const sel = getSelection();
    const hadSelection = sel?.rangeCount && !sel.isCollapsed && ed.contains(sel.anchorNode);
    let stored = { refs: new Map(), failed: {} };
    if (block.images.length) {
      if (!isPhotoPosition(sel?.rangeCount && sel.getRangeAt(0).startContainer)) {
        setStatus("이미지는 링크·코드 밖의 본문에 넣어 주세요.", true);
        return { done: true, notes: [] };
      }
      const destination = bookmark();
      if (!destination || guardBulletPaste()) return { done: true, notes: [] };
      stored = await storeImages(block.images, {
        upload, fileUrl,
        onProgress: (done, total) => setStatus("그림 저장 중… " + done + "/" + total),
      });
      if (!destination.current() || guardBulletPaste()) return { done: true, notes: [] };
      if (stored.failed.error) {
        if (hasBitmap && !docHasContent(block, stored.refs)) return { done: false, notes: docNotes(block, stored.failed) };
        setStatus("이미지를 읽거나 저장하지 못했어요. 다시 붙여넣어 주세요.", true);
        return { done: true, notes: [] };
      }
      setStatus("");
    }
    const { refs, failed } = stored;
    const richTables = new Map();
    for (const item of block.items) {
      if (item.k === "table" && item.block.excel) richTables.set(item.block, noteTables.clipboardTable(item.block));
    }
    const notes = docNotes(block, failed, refs, richTables);
    if (!docHasContent(block, refs)) return { done: false, notes };
    if (isInlineDoc(block)) { // a formatted phrase: goes into the line, the browser's own undo handles it
      document.execCommand("insertHTML", false, inlineToHtml(inlineMarkdown(block, true), fileUrl));
      schedule();
      return { done: true, notes };
    }

    let format = true;
    const tableSource = (table, format) => richTables.get(table)?.sourceFor(format);
    const render = format => nodesFor(docToMarkdown(block, { format, refs, eol: eol(), tableSource }));
    let nodes = render(format);
    if (!nodes.length) return { done: false, notes };
    const range = sel?.rangeCount && sel.getRangeAt(0);
    const caret = range?.startContainer;
    const target = caret?.nodeType === Node.ELEMENT_NODE ? caret : caret?.parentElement;
    const bullets = block.items.every(item => item.k === "li") && nodes.every(node => node.matches("ul"));
    // A single copied photo line fits in the current item just like a clipboard bitmap.
    const photoItem = block.items.length === 1 && block.items[0].k === "li" && nodes[0].firstElementChild;
    if (block.images.length && photoItem && target?.closest("li")
        && !target.closest('[contenteditable="false"]') && !photoItem.hasAttribute("data-m")) {
      nativePhotoPaste(block, refs, notes, value => (value ? nodes : render(false))[0].firstElementChild.innerHTML);
      return { done: true, notes };
    }
    // The converter already rebases a copied list to its shallowest item. Let the native edit splice it at
    // the caret's depth and keep the split and insertion together in one undo/redo transaction.
    if (bullets && (range?.collapsed || block.images.length || target?.closest("ul")) && target && ed.contains(target)
        && !target.closest('ol, pre, code, [data-raw], [contenteditable="false"]')) {
      if (guardBulletPaste()) return { done: true, notes };
      const listHtml = list => listPasteHtml(list, target);
      if (block.images.length) {
        nativePhotoPaste(block, refs, notes, value => listHtml(value ? nodes : render(false)));
        return { done: true, notes };
      }
      if (document.execCommand("insertHTML", false, listHtml(nodes))) return { done: true, notes };
    }

    // A picture with its caption is one inline fragment, including when it replaces a selected picture.
    if (block.images.length && nodes.length === 1 && block.items[0].k === "p" && !block.items[0].level) {
      nativePhotoPaste(block, refs, notes, value => (value ? nodes : render(false))[0].innerHTML);
      return { done: true, notes };
    }

    if (hadSelection && !document.execCommand("delete")) return { done: false, notes };
    let { replaced, trailing } = insertBlocks(nodes);
    const nextSibling = (trailing || nodes.at(-1)).nextSibling;
    finish(nodes, trailing);

    let version = editVersion;
    const attached = () => ed.isConnected && nodes.every(node => node.parentNode === ed);
    let afterUndo;
    let afterPaste = htmlToMd(ed);
    const putBack = () => {
      const content = trailing ? [...nodes, trailing] : nodes;
      if (replaced) {
        if (replaced.parentNode !== ed) return false;
        replaced.replaceWith(...content);
      }
      else if (nextSibling?.parentNode === ed) nextSibling.before(...content);
      else if (!nextSibling) ed.append(...content);
      else return false;
      return true;
    };
    const entry = noteTables.remember(() => {
      if (!attached() || (hadSelection && version !== editVersion)) return false;
      if (replaced) nodes[0].before(replaced);
      nodes.forEach((node) => node.remove());
      trailing?.remove();
      if (hadSelection) {
        ed.focus({ preventScroll: true });
        if (!document.execCommand("undo")) { putBack(); return false; }
      }
      version = editVersion;
      afterUndo = htmlToMd(ed);
      hidePasteChip();
      noteTables.refresh();
      applyFolds();
      schedule();
      return true;
    }, () => {
      if (!ed.isConnected || htmlToMd(ed) !== afterUndo) return false;
      if (hadSelection) {
        if (version !== editVersion) return false;
        ed.focus({ preventScroll: true });
        if (!document.execCommand("redo")) return false;
        ({ replaced, trailing } = insertBlocks(nodes));
      } else if (!putBack()) return false;
      finish(nodes, trailing);
      version = editVersion;
      return true;
    }, applied => {
      if ((applied && !attached()) || htmlToMd(ed) !== (applied ? afterPaste : afterUndo)) return false;
      version = editVersion;
      return true;
    });
    const restyle = (value) => {
      format = value;
      const next = render(format);
      if (!next.length || entry.stale || !attached()) return false;
      nodes[0].before(...next);
      nodes.forEach((node) => node.remove());
      nodes = next;
      noteTables.refresh();
      applyFolds();
      afterPaste = htmlToMd(ed);
      schedule();
    };

    showPasteChip({
      message: (block.source ? block.source + " 내용을 " : "서식을 ") + "변환해 붙여넣었어요",
      notes: [describeDoc(block, refs.size), ...notes].filter(Boolean),
      canFormat: block.hasFormat,
      format,
      onFormat: restyle,
      onUndo: () => {
        if (!noteTables.undo(entry)) toast("이미 내용이 바뀌어서 되돌릴 수 없어요.", { error: true });
      },
    });
    return { done: true, notes };
  }

  return { pasteDoc, pasteFiles, bookmark, hide: hidePasteChip, invalidate: edited,
    destroy() { edited(); document.removeEventListener("input", onInput, true); } };
}
