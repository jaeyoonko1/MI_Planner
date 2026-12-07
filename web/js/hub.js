// One in-memory picture of "what the server last said" so every mounted view shows the same task / day.
// Writes go through here: the server rewrites linked journal lines, the response says which days changed,
// and the hub pushes those texts into every mounted day editor and tells subscribers to repaint.
import { api } from "./api.js";
import { toast } from "./toast.js";

const tasks = new Map();     // id -> task
const editors = new Map();   // "YYYY-MM-DD" -> Set<editor ctl>
const dayWrites = new Map();
const refreshes = new Map();
const subs = new Set();
let requesters = [];

const monthDay = (date) => [date.slice(0, 7), Number(date.slice(8, 10))];

export const hub = {
  // Views call this when they are replaced: their editors and listeners are gone.
  reset() { editors.clear(); refreshes.clear(); subs.clear(); },
  clearDays() { editors.clear(); },
  hasBusyDays() {
    return [...editors.values()].some((day) => [...day].some((ctl) => ctl.isBusy()));
  },
  async flushDays() {
    const results = await Promise.all([...editors.values()].flatMap((day) => [...day].map((ctl) => ctl.flush())));
    // A day may have changed while a different day's save was still pending.
    return results.every(Boolean) && [...editors.values()].every((day) => [...day].every((ctl) => !ctl.isBusy()));
  },
  task: (id) => tasks.get(Number(id)),
  putTask(t) { if (t && t.id != null) tasks.set(Number(t.id), t); },
  putTasks(list) { for (const t of Array.isArray(list) ? list : Object.values(list || {})) this.putTask(t); },
  get requesters() { return requesters; },
  setRequesters(list) { requesters = list || []; },
  on(fn) { subs.add(fn); return () => subs.delete(fn); },
  emit(info = {}) { [...subs].forEach((f) => { try { f(info); } catch (e) { console.error(e); } }); },

  registerDay(date, ctl) {
    if (!editors.has(date)) editors.set(date, new Set());
    editors.get(date).add(ctl);
    return () => editors.get(date)?.delete(ctl);
  },
  // Task operations report changed dates. Read the body and token together for idle editors.
  applyDays(days) {
    for (const date of Object.keys(days || {})) {
      const targets = [...(editors.get(date) || [])].map((ctl) => [ctl, ctl.getRevision()]);
      if (!targets.length) continue;
      const ticket = {};
      refreshes.set(date, ticket);
      api.journal(date.slice(0, 7)).then((res) => {
        if (refreshes.get(date) !== ticket) return;
        for (const [ctl, before] of targets) {
          if (editors.get(date)?.has(ctl) && !ctl.isBusy() && ctl.getRevision() === before) {
            ctl.syncDay(res.days[date] || "", res.revisions[date], res.draft_source);
          }
        }
      }).catch((error) => console.error("Could not refresh journal date", date, error))
        .finally(() => { if (refreshes.get(date) === ticket) refreshes.delete(date); });
    }
  },

  // ---- writes -----------------------------------------------------------------------------
  async writeDay(date, write) {
    refreshes.delete(date);
    const pending = (dayWrites.get(date) || Promise.resolve()).catch(() => {}).then(write);
    dayWrites.set(date, pending);
    try { return await pending; }
    finally { if (dayWrites.get(date) === pending) dayWrites.delete(date); }
  },
  async saveDay(date, text, revision) {
    const [month, dd] = monthDay(date);
    const res = await api.saveDay(month, dd, text, revision);
    this.putTasks(res.tasks);
    this.applyDays(res.other_days);
    if (res.changed?.length || Object.keys(res.other_days || {}).length) this.emit({ kind: "day", date });
    return res;
  },
  confirmDay(date, previous, content, revision, source, except) {
    refreshes.delete(date);
    for (const ctl of editors.get(date) || []) {
      if (ctl !== except && !ctl.isBusy() && ctl.getRevision() === previous) ctl.syncDay(content, revision, source);
    }
  },
  async patchTask(id, data) {
    const res = await api.patchTodo(id, data);
    const { journal_days: days, ...task } = res;
    this.putTask(task);
    this.applyDays(days);
    this.emit({ kind: "task", id: task.id });
    return task;
  },
  async createTask(data) {
    const { journal_days: days, ...task } = await api.addTodo(data);
    this.putTask(task);
    this.applyDays(days);
    this.emit({ kind: "task", id: task.id });
    return task;
  },
  async deleteTask(id) {
    const res = await api.deleteTodo(id);
    tasks.delete(Number(id));
    this.applyDays(res.journal_days);
    this.emit({ kind: "task", id });
  },
  // Put a task on a day (drop on a cell). Undo puts it back where it was.
  async moveTask(id, date) {
    if (!await this.flushDays()) return;
    const t = this.task(id) || (await api.getTodo(id));
    const prev = t.planned_date || null;
    if (prev === date) return;
    try {
      await this.patchTask(id, { planned_date: date });
    } catch (e) {
      toast(`옮기지 못했어요 · ${e.message}`, { error: true, action: { label: "다시 시도", run: () => this.moveTask(id, date) } });
      return;
    }
    const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
    toast(`#${id} → ${md(date)} 일지로 옮겼어요`, {
      action: { label: "되돌리기", run: async () => { await this.patchTask(id, { planned_date: prev }); toast(prev ? `${md(prev)} 일지로 되돌렸어요` : "날짜 없음으로 되돌렸어요"); } },
    });
  },
};
