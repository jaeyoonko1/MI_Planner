// V-041: "못 끝낸 ☐ N개 → 가져오기" on today's journal card.
import { api } from "./api.js";
import { hub } from "./hub.js";
import { toast } from "./toast.js";
import { el } from "./ui.js";

const dayLabel = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
const SYM = { " ": "☐", "*": "★", "!": "!" };

export function carryLabel(count) {
  return `어제까지 못 끝낸 ☐ ${count}개 → 가져오기`;
}

// host: where the bar goes. today: the server's today. shown(): whether today's own journal is on screen.
export function mountCarry(host, { today, shown }) {
  let items = [];
  let open = false;
  let busy = false;
  let seq = 0;
  host.className = "carry";
  host.hidden = true;

  async function refresh() {
    const mine = ++seq;
    if (!shown()) { host.hidden = true; return; }
    try {
      const res = await api.carryCandidates(today);
      if (mine !== seq) return;
      items = res.items;
    } catch {
      if (mine === seq) host.hidden = true; // an offer that cannot load must not get in the way of writing
      return;
    }
    paint();
  }

  async function bring(picks) {
    if (busy || !picks.length) return;
    busy = true;
    paint();
    try {
      if (!await hub.flushDays()) {
        toast("저장하지 못한 변경이 있어 가져오지 않았어요", { error: true });
        return;
      }
      const res = await api.carry(today, picks.map(({ day, index, expected_revision }) => ({ day, index, expected_revision })));
      hub.putTasks(res.tasks);
      hub.applyDays(res.days);
      hub.emit({ kind: "day", date: today });
      const n = res.carried.length;
      const skipped = res.skipped.length;
      toast(`${n}개 가져왔어요${skipped ? ` · ${skipped}개는 바뀌어서 건너뛰었어요` : ""}`);
    } catch (e) {
      toast(`가져오지 못했어요 · ${e.message}`, { error: true });
    } finally {
      busy = false;
      await refresh();
    }
  }

  function paint() {
    host.hidden = !shown() || !items.length;
    if (host.hidden) return;
    const head = el("button", "btn quiet sm carry-head", carryLabel(items.length));
    head.type = "button";
    head.setAttribute("aria-expanded", String(open));
    head.addEventListener("click", () => { open = !open; paint(); });
    const parts = [head];
    if (open) {
      const list = el("ul", "carry-list");
      const boxes = [];
      for (const item of items) {
        const row = el("li", "carry-row");
        const label = el("label", "carry-item");
        const box = el("input");
        box.type = "checkbox";
        box.checked = true;
        boxes.push([box, item]);
        label.append(box, el("span", "carry-day", dayLabel(item.day)), el("span", "carry-sym", SYM[item.sym] || "☐"), el("span", "carry-title", item.title));
        row.append(label);
        list.append(row);
      }
      const picked = () => boxes.filter(([b]) => b.checked).map(([, i]) => i);
      const some = el("button", "btn sm", "선택한 줄 가져오기");
      const all = el("button", "btn sm primary", `모두 가져오기 (${items.length})`);
      for (const b of [some, all]) { b.type = "button"; b.disabled = busy; }
      const sync = () => { const n = picked().length; some.disabled = busy || !n; some.textContent = `선택한 ${n}줄 가져오기`; };
      boxes.forEach(([b]) => b.addEventListener("change", sync));
      some.addEventListener("click", () => bring(picked()));
      all.addEventListener("click", () => bring(items));
      sync();
      const actions = el("div", "carry-actions");
      actions.append(some, all, el("span", "muted", "이슈에 연결된 줄은 오늘로 옮기고, 그냥 줄은 복사해 오며 원래 줄에 ‘보류’를 남겨요."));
      parts.push(list, actions);
    }
    host.replaceChildren(...parts);
  }

  return { refresh };
}
