// Decides whether a pointer at the bottom edge may open the dock. Only real editing state blocks it:
// the element under a still pointer (rows, grids, note areas) is not editing, so it must not block.
export const EDITING = "input, textarea, select, [contenteditable], .srow, .le, .note-wrap, "
  + ".memo-wrap, [role=grid], [role=treegrid], [role=gridcell]";
export const OVERLAY = "dialog[open], [role=menu], .wiki-suggest:not([hidden])";

// A focused structure row is only a selection; its title editor is an input and still blocks.
export function typing(element) {
  return Boolean(element?.closest?.(EDITING)) && !element.matches?.(".srow");
}

export function hoverAllowed(doc, composing = false) {
  return !doc.hidden && !composing && !doc.querySelector(OVERLAY) && !typing(doc.activeElement);
}
