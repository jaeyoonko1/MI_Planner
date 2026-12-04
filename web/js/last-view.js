// Remember the last screen and reopen it on the next start (V-039). Pure rules plus guarded storage access.
const KEY = "mi.lastView";
const SCREEN = /^#\/(?:today|todos|month|evaluations|week|plans|doi|rcp|structure(?:\/(?:classes|rules))?)$/;
const PAGE = /^#\/page\/([^?]+)(?:\?.*)?$/;
const TODAY = "#/today";

// Returns the hash worth remembering, or null. Dated or numbered detail routes fall back to their list screen
// so a start never reopens an old week or a removed record.
export function rememberable(hash) {
  if (typeof hash !== "string") return null;
  if (SCREEN.test(hash)) return hash;
  const dated = hash.match(/^#\/week\/\d{4}-\d{2}-\d{2}$/);
  if (dated) return "#/week";
  const numbered = hash.match(/^#\/(plans|doi|rcp)\/\d+$/);
  if (numbered) return "#/" + numbered[1];
  const page = hash.match(PAGE);
  return page ? "#/page/" + page[1] : null;
}

export function saveLastView(storage, hash) {
  const value = rememberable(hash);
  if (!value) return;
  try {
    storage.setItem(KEY, value);
  } catch {
    // Private mode or a full quota only loses the convenience.
  }
}

export const isBlankHash = hash => hash === "" || hash === "#" || hash === "#/";

// undefined: not a page address. null: a page address that does not decode. Otherwise the page path.
export function pagePath(hash) {
  const match = hash.match(PAGE);
  if (!match) return undefined;
  try {
    return match[1].split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
}

// The hash to open when the app starts without a destination; null keeps the address as typed.
export function startTarget(storage, hash, hasPage) {
  if (!isBlankHash(hash)) return null;
  let saved = null;
  try {
    saved = rememberable(storage.getItem(KEY));
  } catch {
    saved = null;
  }
  if (!saved) return TODAY;
  const path = pagePath(saved);
  if (path === undefined) return saved;
  if (path !== null && hasPage(path)) return saved;
  forget(storage); // an undecodable or removed page address is not kept
  return TODAY;
}

function forget(storage) {
  try {
    storage.removeItem(KEY);
  } catch {
    // Nothing more to do when storage is unavailable.
  }
}

export function treeHas(nodes, path) {
  for (const node of nodes || []) {
    if (node.path === path || (path.startsWith(node.path + "/") && treeHas(node.children, path))) return true;
  }
  return false;
}

// True when nothing else holds the focus, so the editor may take it without stealing from another input.
export function mayTakeFocus(doc) {
  const active = doc.activeElement;
  return (!active || active === doc.body) && !doc.querySelector("dialog[open]");
}
