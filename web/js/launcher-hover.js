// Decides whether a pointer at the bottom edge may open the dock. Only real editing state blocks it:
// the element under a still pointer (rows, grids, note areas) is not editing, so it must not block.
export const EDITING = "input, textarea, select, [contenteditable], .srow, .le, .note-wrap, "
  + ".memo-wrap, [role=grid], [role=treegrid], [role=gridcell]";
export const OVERLAY = "dialog[open], [role=menu], .wiki-suggest:not([hidden])";
const idleStartupEditors = new WeakSet();

// Today's journal places a caret on startup so the first keystroke can go directly to it.
// That automatic focus alone does not imply the person is editing.
export function allowHoverUntilEditing(editor) {
  idleStartupEditors.add(editor);
  const listeners = new AbortController();
  const endIdleFocus = () => {
    idleStartupEditors.delete(editor);
    listeners.abort();
  };
  for (const event of ["pointerdown", "keydown", "beforeinput", "compositionstart", "focusout", "journal-draft-changed"]) {
    editor.addEventListener(event, endIdleFocus, { capture: true, signal: listeners.signal });
  }
}

// A focused structure row is only a selection; its title editor is an input and still blocks.
export function typing(element) {
  return Boolean(element?.closest?.(EDITING)) && !element.matches?.(".srow");
}

export function hoverAllowed(doc, composing = false) {
  return !doc.hidden && !composing && !doc.querySelector(OVERLAY)
    && (idleStartupEditors.has(doc.activeElement) || !typing(doc.activeElement));
}
