const KEY = "mi.documentScroll";
const LIMIT = 120;

export function documentScrollKey(pane, page, day = "") {
  const { path, page_uid, created } = page ?? {};
  if (typeof path !== "string" || !path) return null;
  const byCreation = typeof created === "string" && created;
  if (day && byCreation) return JSON.stringify([pane, day, path, created]);
  if (typeof page_uid === "string" && page_uid) return JSON.stringify([pane, day, page_uid]);
  if (byCreation) return JSON.stringify([pane, day, path, created]);
  return null;
}

function storedPositions() {
  try {
    const entries = JSON.parse(localStorage.getItem(KEY));
    return new Map(Array.isArray(entries) ? entries.filter(entry => Array.isArray(entry)
      && typeof entry[0] === "string" && Number.isFinite(entry[1]) && entry[1] >= 0) : []);
  } catch {
    return new Map();
  }
}

export function trackDocumentScroll(port, key) {
  if (!key) return null;
  const remembered = storedPositions().get(key);
  const top = remembered ?? 0;
  const events = new AbortController();
  let timer, observer, pending = top > 0, lastSaved = remembered;

  function stopRestoring() {
    observer?.disconnect();
    pending = false;
  }

  function restore() {
    port.scrollTo({ top, behavior: "instant" });
    if (port.scrollHeight - port.clientHeight >= top) stopRestoring();
  }

  function save() {
    if (pending) return;
    const current = Math.max(0, Math.round(port.scrollTop));
    if (current === lastSaved) return;
    try {
      const positions = storedPositions();
      positions.delete(key);
      positions.set(key, current);
      localStorage.setItem(KEY, JSON.stringify([...positions].slice(-LIMIT)));
      lastSaved = current;
    } catch { /* Scroll restoration is optional when storage is unavailable. */ }
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    save();
  }

  if (pending) {
    restore();
    if (pending) {
      observer = new ResizeObserver(restore);
      observer.observe(port);
      for (const child of port.children) observer.observe(child);
    }
  } else if (port.scrollTop) {
    port.scrollTo({ top: 0, behavior: "instant" });
  }
  const options = { signal: events.signal, passive: true };
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) port.addEventListener(type, stopRestoring, options);
  port.addEventListener("scroll", () => {
    if (timer === undefined) save();
    clearTimeout(timer);
    timer = setTimeout(flush, 120);
  }, options);
  port.addEventListener("scrollend", flush, options);
  window.addEventListener("pagehide", flush, options);
  return { hasPosition: remembered !== undefined, stop() {
    flush();
    events.abort();
    observer?.disconnect();
  } };
}
