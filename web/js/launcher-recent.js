import { pageHash } from "./wikilinks.js";

const STORAGE_KEY = "mi.launcher.recent.v1";
const LIMIT = 8;
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value));
const validMonth = value => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const validPath = path => typeof path === "string" && path.length <= 2048
  && !path.includes("\\") && path.split("/").every(part => part && part !== "." && part !== "..");
const tabs = { tree: "이슈 구조", classes: "분류 관리", rules: "페이지 위치 규칙" };

function target(entry) {
  switch (entry?.kind) {
    case "note": return validPath(entry.path) && typeof entry.created === "string" && entry.created.length <= 64
      ? { kind: "note", path: entry.path, created: entry.created,
        ...(typeof entry.page_uid === "string" && { page_uid: entry.page_uid }) } : null;
    case "today": return { kind: "today" };
    case "week": return validDate(entry.start) ? { kind: "week", start: entry.start } : null;
    case "month": return validMonth(entry.month) ? { kind: "month", month: entry.month,
      ...(validPath(entry.path) && { path: entry.path, page_uid: entry.page_uid, created: entry.created }) } : null;
    case "structure": return typeof entry.tab === "string" && Object.hasOwn(tabs, entry.tab) ? { kind: "structure", tab: entry.tab } : null;
    default: return null;
  }
}

const key = entry => [entry.kind, entry.month || entry.path || entry.start || ""].join(":");
const containsPath = (path, parent) => path === parent || path.startsWith(parent + "/");

export function createRecentViews(storage, now = Date.now) {
  let memory = [];
  let persistent = true;

  function normalize(entries) {
    const seen = new Set();
    const time = now();
    return (Array.isArray(entries) ? entries : []).flatMap(entry => {
      const value = target(entry);
      if (!value || !Number.isFinite(entry.at) || entry.at <= time - MAX_AGE || entry.at > time || seen.has(key(value))) return [];
      seen.add(key(value));
      return [{ ...value, at: entry.at }];
    }).slice(0, LIMIT);
  }

  function read() {
    if (persistent) {
      try { memory = JSON.parse((storage ?? globalThis.localStorage).getItem(STORAGE_KEY) || "[]"); }
      catch { persistent = false; }
    }
    return normalize(memory);
  }

  function write(entries) {
    memory = normalize(entries);
    if (persistent) {
      try { (storage ?? globalThis.localStorage).setItem(STORAGE_KEY, JSON.stringify(memory)); }
      catch { persistent = false; }
    }
  }

  return {
    snapshot: read,
    visit(entry) {
      const value = target(entry);
      if (value) write([{ ...value, at: now() }, ...read()]);
    },
    move(from, to) {
      if (from !== to) write(read().map(entry => entry.kind === "note" && containsPath(entry.path, from)
        ? { ...entry, path: to + entry.path.slice(from.length) } : entry));
    },
    remove(path) {
      write(read().filter(entry => entry.kind !== "note" || !containsPath(entry.path, path)));
    },
    get needsTree() { return read().some(entry => entry.kind === "note"); },
    list(tree) {
      const notes = new Map();
      const pending = Array.isArray(tree) ? [...tree] : [];
      while (pending.length) {
        const node = pending.pop();
        if (node.type === "note") notes.set(node.path, node);
        if (node.children) pending.push(...node.children);
      }
      const entries = read();
      const matching = entry => {
        const node = notes.get(entry.path);
        return node && (node.created || "") === entry.created;
      };
      write(entries);
      return entries.flatMap(entry => {
        const id = key(entry);
        switch (entry.kind) {
          case "note": {
            const node = notes.get(entry.path);
            return matching(entry) ? [{ id, href: pageHash(node.path), label: node.title, icon: "note" }] : [];
          }
          case "today": return [{ id, href: "#/today", label: "오늘 일지", icon: "cal" }];
          case "week": return [{ id, href: "#/week/" + entry.start, label: "주간 일지 " + entry.start, icon: "cal" }];
          case "month": return [{ id, href: pageHash("일지/" + entry.month.slice(0, 4) + "/" + entry.month),
            label: "월간 일지 " + entry.month, icon: "cal" }];
          case "structure": return [{ id, href: "#/structure" + (entry.tab === "tree" ? "" : "/" + entry.tab),
            label: tabs[entry.tab], icon: "board" }];
        }
      });
    },
  };
}
