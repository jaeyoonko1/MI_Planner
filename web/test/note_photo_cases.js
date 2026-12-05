import { mountEditor } from "/js/note.js";
import { api } from "/js/api.js";

export async function checkNotePhotos(ok) {
  const png = document.createElement("canvas").toDataURL();
  const picture = "![](files/shot.png)";
  const tag = '<img src="' + png + '">';
  const tree = '<ul><li data-aria-level="2">A</li><li data-aria-level="3">' + tag
    + '</li><li data-aria-level="4">C</li></ul>';
  const file = new File(["EQ-A01"], "shot.png", { type: "image/png" });
  let upload = async () => "files/shot.png";
  let uploads = 0;
  let saved;
  const note = mountEditor({ save: async md => { saved = md; }, fileUrl: () => png,
    upload: async () => { uploads++; return upload(); } });
  document.body.append(note.el);
  const ed = note.el.querySelector(".note-editor");
  const sel = getSelection();
  const line = text => [...ed.querySelectorAll("li,div")].find(n => n.firstChild?.data?.startsWith(text));
  const at = (node, index = 0) => { ed.focus(); sel.collapse(node, index); };
  const paste = async (html = "", files = []) => {
    const clipboardData = new DataTransfer();
    if (html) clipboardData.setData("text/html", html);
    files.forEach(f => clipboardData.items.add(f));
    ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  const checkMd = (expected, label) => ok(note.getMd() === expected, "photo: " + label, JSON.stringify(note.getMd()));
  const history = (before, after, label) => {
    document.execCommand("undo");
    checkMd(before, label + " undo");
    document.execCommand("redo");
    checkMd(after, label + " redo");
  };
  try {
    for (const [before, position, after] of [
      ["- target tail\n- next\n", 6, "- target\n- A\n  - " + picture + "\n    - C\n- tail\n- next\n"],
      ["- parent\n  - target tail\n    - old\n", 6,
        "- parent\n  - target\n  - A\n    - " + picture + "\n      - C\n  - tail\n    - old\n"],
      ["- parent\n  -\n- next\n", 0, "- parent\n  - A\n    - " + picture + "\n      - C\n- next\n"],
      ["", 0, "- A\n  - " + picture + "\n    - C\n"],
    ]) {
      note.setMd(before);
      at(line("target")?.firstChild || ed.querySelector("br").parentElement, position);
      await paste(tree);
      checkMd(after, "relative depth at " + JSON.stringify(before));
      history(before, after, "relative list paste");
    }

    const before = "- target tail\n  - hidden\n- next\n";
    note.setMd(before);
    line("target").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    at(line("target").firstChild, 6);
    const count = uploads;
    await paste(tree);
    ok(uploads === count && line("target").dataset.lf === "0" && note.getMd() === before,
      "photo: a folded target unfolds before starting an upload");
    await paste(tree);
    checkMd("- target\n- A\n  - " + picture + "\n    - C\n- tail\n  - hidden\n- next\n", "retry keeps former children");

    note.setMd(before);
    at(line("target").firstChild, 6);
    await paste("", [file]);
    const withShot = before.replace("target", "target" + picture);
    checkMd(withShot, "screenshot remains on the target parent");
    history(before, withShot, "bitmap");
    await note.flush();
    ed.querySelector("img").click();
    ok(!sel.isCollapsed && sel.getRangeAt(0).cloneContents().querySelector("img"), "photo: click selects only the image");
    document.execCommand("delete");
    checkMd(before, "delete selected screenshot");
    history(withShot, before, "delete");
    await note.flush();
    note.setMd(saved);
    checkMd(before, "reopen after deletion");

    const blank = "- root\n  -\n    - child\n  - sibling\n";
    note.setMd(blank);
    const blankItem = ed.querySelectorAll("li")[1];
    at(blankItem);
    await paste("", [file]);
    const filled = blank.replace("  -\n", "  - " + picture + "\n");
    checkMd(filled, "blank parent gets the bitmap above its child");
    ok(ed.querySelector("img")?.closest("li") === blankItem, "photo: bitmap keeps the active list item");
    history(blank, filled, "empty parent bitmap");

    note.setMd("plain paragraph\n");
    at(line("plain").firstChild, 5);
    await paste("", [file]);
    checkMd("plain" + picture + " paragraph\n", "bitmap follows the caret in a paragraph");

    for (const offset of [0, 3, 11]) {
      note.setMd(before);
      const item = line("target");
      at(item.firstChild, offset);
      await paste("<ul><li>" + tag + "</li></ul>");
      checkMd(before.slice(0, 2 + offset) + picture + before.slice(2 + offset), "single copied photo stays inline");
      ok(ed.querySelector("img")?.closest("li") === item, "photo: pasted image stays on the parent");
    }

    note.setMd(before);

    at(line("target").firstChild, 3);
    await paste("<p>left" + tag + "right</p>");
    checkMd(before.replace("target", "tarleft" + picture + "rightget"), "caption with picture in one line");

    note.setMd(before);
    at(line("hidden").firstChild);
    let complete;
    upload = () => new Promise(resolve => { complete = resolve; });
    const pending = paste(tree);
    at(line("next").firstChild);
    complete("files/shot.png");
    await pending;
    checkMd(before, "async completion cannot replace a different selection");
    upload = async () => { throw Error("synthetic failure"); };
    ed.focus();
    sel.setBaseAndExtent(line("target").firstChild, 0, line("target").firstChild, 6);
    await paste(tree);
    checkMd(before, "failed upload preserves selected text and subtree");

    let attempts = 0;
    upload = async () => {
      if (++attempts === 1) throw Error("first representation unavailable");
      return "files/shot.png";
    };
    at(line("hidden").firstChild);
    await paste(tag, [file]);
    checkMd(before.replace("  - hidden", "  - " + picture + "hidden"), "single failed HTML photo uses its clipboard bitmap");

    const group = name => "- same\n  - ![](files/" + name + ".png)\n";
    note.setMd(group("a") + group("b"));
    line("same").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    note.setMd(group("b") + group("a"));
    const folded = ed.querySelectorAll('li[data-lf="1"]');
    ok(folded.length === 1 && folded[0].querySelector("img").dataset.file === "files/a.png",
      "photo: fold follows the image when identical text parents move");

    upload = async () => "files/shot.png";
    note.setMd("target\n");
    at(line("target").firstChild);
    const sheet = '<table xmlns:x="urn:schemas-microsoft-com:office:excel"><tr>'
      + '<td x:num="3" x:fmla="=1+2">3</td><td><b>EQ-A01</b>' + tag + '</td></tr></table>';
    await paste(sheet, [file]);
    const imported = note.getMd();
    ok(!!ed.querySelector("[data-excel-id]") && imported.includes("=1+2") && imported.includes("B1 · " + picture)
      && ed.querySelectorAll("img").length === 1, "photo: Excel cells keep their rich source and the real picture is imported once");
    const shortcut = key => ed.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }));
    shortcut("z");
    checkMd("target\n", "compound sheet and photo undo");
    shortcut("y");
    checkMd(imported, "compound sheet and photo redo");
    await note.flush();
    note.setMd(saved);
    checkMd(imported, "compound sheet with picture reopens byte for byte");

    const editorHistory = key => {
      const native = ed.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }));
      if (native) document.execCommand(key === "z" ? "undo" : "redo");
    };
    for (const selected of [false, true]) {
      const initial = "target tail\n\nEQ-A01\n";
      note.setMd(initial);
      at(line("EQ-A01").firstChild, 6);
      document.execCommand("insertText", false, "s");
      const beforePaste = note.getMd();
      at(line("target").firstChild, 3);
      if (selected) sel.extend(line("target").firstChild, 6);
      await paste("<p>one" + tag + "</p><p>two</p>");
      const pasted = note.getMd();
      at(line("EQ-A01").firstChild, 7);
      document.execCommand("insertText", false, "x");
      const typed = note.getMd();
      editorHistory("z");
      checkMd(pasted, "undo subsequent typing");
      editorHistory("z");
      checkMd(beforePaste, "undo earlier photo document");
      editorHistory("z");
      checkMd(initial, "undo typing before photo paste");
      editorHistory("y");
      checkMd(beforePaste, "redo typing before photo paste");
      editorHistory("y");
      checkMd(pasted, "redo earlier photo document");
      editorHistory("y");
      checkMd(typed, "redo subsequent typing");
    }

    const settings = api.settings, putSetting = api.putSetting;
    const scope = "p:LOT-TEST-001";
    let release, written, foldedNote;
    api.settings = () => new Promise(resolve => { release = resolve; });
    api.putSetting = async (_key, value) => { written = JSON.parse(value)[scope]; };
    try {
      foldedNote = mountEditor({ content: group("a") + group("b"), fileUrl: () => png,
        save: async () => {}, foldScope: scope });
      document.body.append(foldedNote.el);
      const [first, second] = foldedNote.el.querySelectorAll("li[data-lk]");
      first.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      release({ memo_folds: JSON.stringify({ [scope]: [second.dataset.lk] }) });
      await new Promise(resolve => setTimeout(resolve, 0));
      ok(first.dataset.lf === "1" && second.dataset.lf === "1", "photo: delayed settings preserve new and saved folds");
      await new Promise(resolve => setTimeout(resolve, 450));
      ok(written?.includes(first.dataset.lk) && written.includes(second.dataset.lk), "photo: both fold keys persist");
    } finally {
      foldedNote?.destroy();
      foldedNote?.el.remove();
      api.settings = settings;
      api.putSetting = putSetting;
    }
  } finally {
    note.destroy();
    note.el.remove();
  }
}
