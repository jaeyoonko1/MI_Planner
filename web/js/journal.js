// Monthly journal (P2B-05): shared day editors with weeks or weekdays as columns.
// The tray on the right lists tasks without a date; drop one on a cell to plan it (undo in the toast).
import { api } from "./api.js";
import { hub } from "./hub.js";
import { enableDayDrops, mountDay } from "./dayeditor.js";
import { registerContext } from "./contextmenu.js";
import { excerptButton } from "./journal-excerpts.js";
import { editorKeys } from "./lineeditor.js";
import { monthPreview } from "./month-preview.js";
import { markSource, matchesRevision } from "./page-references.js";
import { taskRow } from "./taskrow.js";
import { addDays, debounce, el, emptyState, errorState, fmtMD, iso, mondayOf, skeleton, store, svg, todayISO, WD } from "./ui.js";

const pad = (n) => String(n).padStart(2, "0");

export function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

// Weeks (Mon-start) covering the month; each week is 7 ISO dates.
function weeksOf(month) {
  const [y, m] = month.split("-").map(Number);
  const first = iso(new Date(y, m - 1, 1));
  const last = iso(new Date(y, m, 0));
  const weeks = [];
  for (let d = mondayOf(first); d <= last; d = addDays(d, 7)) weeks.push([...Array(7)].map((_, i) => addDays(d, i)));
  return weeks;
}

function switchBtn(label, on, onClick) {
  const b = el("button", "chip");
  b.type = "button";
  b.setAttribute("aria-pressed", String(on));
  b.append(...[].concat(label));
  b.addEventListener("click", onClick);
  return b;
}

export async function loadJournal(month, source = null) {
  const extras = [
    api.journalAuto(month),
    api.todos({ unplanned: true, open_only: true }),
    api.todos({ status: "todo,doing,hold" }),
  ];
  // Load the guarded month last so the caller can display that snapshot directly.
  if (source) {
    const [auto, unplanned, all] = await Promise.all(extras);
    return [await api.existingJournal(month, source), auto, unplanned, all];
  }
  return Promise.all([api.journal(month, undefined, true), ...extras]);
}

// onNavigate(month) opens another month page (the app creates it first).
export async function renderJournal(container, month, onNavigate, onViewed, source = null, initial = null) {
  const today = todayISO();
  const [y, m] = month.split("-").map(Number);
  let showWeekend = store.get("mi.month.weekends", false);
  let weekdayColumns = store.get("mi.month.weekdayColumns", false);
  const weeks = weeksOf(month);
  const sourceWeekday = source ? new Date(source.date + "T12:00:00").getDay() : -1;
  if (sourceWeekday === 0 || sourceWeekday === 6) showWeekend = true;
  let showTray = store.get("mi.month.tray", true);
  container.replaceChildren(skeleton(8));

  let data, autoData, unplanned;
  function setData([d, a, u, all]) {
    if (!container.isConnected) return;
    data = d; autoData = a; unplanned = u.items;
    hub.putTasks(d.tasks);
    hub.putTasks(unplanned);
    hub.setRequesters(all.requesters);
  }
  try {
    setData(initial ?? await loadJournal(month, source));
  } catch (e) {
    container.replaceChildren(errorState(e.message, () => renderJournal(container, month, onNavigate, onViewed, source)));
    return;
  }
  if (!container.isConnected) return;

  const hero = el("div", "hero");
  const grid = el("div", "jgrid");
  const scroll = el("div", "jscroll");
  scroll.append(grid);
  const layout = el("div", "jlayout");
  const trayBox = el("aside", "tray");
  const trayList = el("div", "tlist");
  let previews = [];
  let openSource;

  // Reflow the existing cells so switching axes never discards an editor or draft.
  function positionGrid() {
    const dayCount = showWeekend ? 7 : 5;
    grid.classList.toggle("weekday-columns", weekdayColumns);
    grid.style.gridTemplateColumns = weekdayColumns
      ? `72px repeat(${dayCount}, minmax(0, 1fr))`
      : `32px repeat(${weeks.length}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = weekdayColumns ? `auto repeat(${weeks.length}, auto)` : "";
  }

  function paintHero() {
    const grow = el("div", "grow");
    const lead = el("p", "lead");
    lead.append("칸에 바로 쓰세요. ", el("b", "", "☐ ☑ ★ ! 줄 = 할일"), " (Ctrl+1) · 오른쪽 할일을 칸에 끌어 놓으면 그날로 옮겨져요.");
    grow.append(el("div", "eyebrow", "월간 일지"), el("h1", "h1", `${y}년 ${m}월`), lead);
    const step = (label, delta, aria) => {
      const b = el("button", "btn", label);
      b.type = "button";
      b.setAttribute("aria-label", aria);
      b.addEventListener("click", () => onNavigate(delta === 0 ? todayISO().slice(0, 7) : shiftMonth(month, delta)));
      return b;
    };
    const tools = el("div", "hero-actions");
    tools.append(
      step("이전 달", -1, "이전 달"), step("이번 달", 0, "이번 달"), step("다음 달", 1, "다음 달"),
      excerptButton(() => today.startsWith(month) ? today : `${month}-01`),
    );
    const opts = el("div", "chips hero-chips");
    const axes = el("div", "month-axes");
    axes.setAttribute("role", "group");
    axes.setAttribute("aria-label", "월간 일지 열 배치");
    for (const [value, label] of [[false, "주차 열"], [true, "요일 열"]]) {
      axes.append(switchBtn(label, weekdayColumns === value, (event) => {
        if (weekdayColumns === value) return;
        weekdayColumns = value;
        store.set("mi.month.weekdayColumns", value);
        for (const b of axes.children) b.setAttribute("aria-pressed", String(b === event.currentTarget));
        positionGrid();
      }));
    }
    opts.append(
      axes,
      switchBtn("주말", showWeekend, async () => {
        if (!await hub.flushDays() || !grid.isConnected) return;
        showWeekend = !showWeekend;
        store.set("mi.month.weekends", showWeekend);
        paintHero(); paintGrid();
      }),
      switchBtn([svg("todo", "i s"), `날짜 없는 할일 ${unplanned.length}`], showTray, () => { showTray = !showTray; store.set("mi.month.tray", showTray); paintHero(); paintLayout(); }),
      switchBtn("납기 표시", autoData.enabled, async () => {
        try {
          await api.putSetting("journal_auto_show", autoData.enabled ? "off" : "on");
          autoData = await api.journalAuto(month);
          paintHero(); paintAutoBoxes();
        } catch (e) { import("./toast.js").then(({ toast }) => toast(e.message, { error: true })); }
      }),
      switchBtn("줄 단축키", editorKeys.on, () => { editorKeys.set(!editorKeys.on); paintHero(); }),
    );
    hero.replaceChildren(grow, tools, opts);
  }

  function autoBox(key) {
    const items = autoData.days?.[key] || [];
    if (!items.length) return null;
    const box = el("div", "jauto");
    box.title = "납기 할일 (자동 표시, 일지 파일에는 저장되지 않아요)";
    items.forEach((t, i) => {
      const row = el("div", key < today ? "jauto-item late" : "jauto-item", `⏰ ${t.title}`);
      row.title = t.title;
      row.hidden = i >= 2;
      box.append(row);
    });
    if (items.length > 2) {
      const more = el("button", "jmore", `+${items.length - 2}개 납기 펼치기`);
      more.type = "button";
      more.setAttribute("aria-expanded", "false");
      more.addEventListener("click", () => {
        const open = more.getAttribute("aria-expanded") !== "true";
        [...box.querySelectorAll(".jauto-item")].forEach((row, i) => { row.hidden = !open && i >= 2; });
        more.setAttribute("aria-expanded", String(open));
        more.textContent = open ? "납기 접기" : `+${items.length - 2}개 납기 펼치기`;
      });
      box.append(more);
    }
    return box;
  }

  function paintGrid() {
    previews.forEach((preview) => preview.destroy());
    previews = [];
    hub.clearDays();
    const rows = showWeekend ? 7 : 5;
    positionGrid();
    const cells = [el("div", "jh")];
    weeks.forEach((w, i) => {
      const h = el("div", "jh" + (w[0] <= today && today <= w[6] ? " cur" : ""));
      h.append(el("b", "", `${i + 1}주차`), `${fmtMD(w[0])} – ${fmtMD(w[rows - 1])}`);
      cells.push(h);
    });
    for (let r = 0; r < rows; r++) {
      cells.push(el("div", "jd" + (r >= 5 ? " weekend" : ""), WD[(r + 1) % 7]));
      for (const week of weeks) {
        const key = week[r];
        const inMonth = key.slice(0, 7) === month;
        const cell = el("div", "jc" + (inMonth ? "" : " out") + (key === today ? " today" : "") + (r >= 5 ? " weekend" : ""));
        const dn = el("span", "dn", String(Number(key.slice(8))));
        if (key === today) dn.setAttribute("aria-label", `오늘 ${dn.textContent}일`);
        cell.append(dn);
        if (inMonth) {
          cell.dataset.day = key;
          const host = el("div", "jcell-view");
          cell.append(host);
          const controller = mountDay(host, key, data.days[key] || "", {
            revision: data.revisions[key], draftSource: data.draft_source, identity: data.identity ?? { ...data.meta, path: data.path },
            onSnapshot: (body, revision) => { data.days[key] = body; data.revisions[key] = revision; },
          });
          const preview = monthPreview(host, controller, key);
          registerContext(cell, () => [controller.preview()]);
          previews.push(preview);
          cell.append(preview.button);
          const a = autoBox(key);
          if (a) cell.append(a);
          if (key === source?.date && !openSource) {
            openSource = async () => {
              const value = controller.getValue();
              const verified = source.quote != null && await matchesRevision(value, source.day_revision);
              if (!cell.isConnected || controller.isEditing() || controller.isBusy()) return;
              const hits = !verified || controller.getValue() !== value ? [] : value.split("\n")
                .flatMap((line, index) => line === source.quote ? [index] : []);
              cell.scrollIntoView({ block: "nearest", inline: "nearest" });
              cell.querySelector(".dn")?.classList.add("reference-hit");
              if (source.day_revision) controller.openSource(hits.length === 1 ? hits[0] : null, markSource);
            };
          }
        }
        cells.push(cell);
      }
    }
    grid.replaceChildren(...cells);
  }

  function paintTray() {
    trayList.replaceChildren(...(unplanned.length
      ? unplanned.map((t) => taskRow(t, { drag: true, showPlanned: false }))
      : [emptyState({ title: "모두 배치됨", desc: "날짜 없는 할일이 없어요.", icon: "check" })]));
    const count = trayBox.querySelector(".panel-head small");
    if (count) count.textContent = String(unplanned.length);
  }

  function buildTray() {
    const panel = el("section", "panel");
    const head = el("div", "panel-head");
    const h = el("h2");
    h.append(svg("todo"), "날짜 없는 할일 ", el("small", "", String(unplanned.length)));
    head.append(h);
    const foot = el("div", "panel-foot");
    foot.append(el("span", "", "칸에 끌어 놓기 = 하기로 한 날"));
    panel.append(head, trayList, foot);
    trayBox.replaceChildren(panel);
  }

  function paintLayout() {
    layout.classList.toggle("no-tray", !showTray);
    layout.replaceChildren(scroll, ...(showTray ? [trayBox] : []));
  }

  function paintAutoBoxes() {
    grid.querySelectorAll(".jauto").forEach((n) => n.remove());
    grid.querySelectorAll(".jc[data-day]").forEach((c) => { const a = autoBox(c.dataset.day); if (a) c.append(a); });
  }

  const refresh = debounce(async () => {
    try { setData(await loadJournal(month, source)); } catch { return; }
    if (!container.isConnected) return;
    paintHero();
    paintTray();
    paintAutoBoxes();
  }, 60);
  hub.on((info) => { if (info.kind === "task" || info.kind === "day") refresh(); });

  paintHero();
  paintGrid();
  buildTray();
  paintTray();
  paintLayout();
  container.replaceChildren(hero, layout);
  enableDayDrops(container);
  openSource?.();
  onViewed?.();
}
