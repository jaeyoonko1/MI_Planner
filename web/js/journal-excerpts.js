import { api } from "./api.js";
import { hub } from "./hub.js";
import { journalFileUrl, journalMonthPath } from "./journal-excerpt-links.js";
import { segment } from "./mdblocks.js";
import { mdToHtml } from "./mdconv.js";
import { button, openSheet } from "./sheet.js";
import { toast } from "./toast.js";
import { el, svg, todayISO } from "./ui.js";
import { pageHash } from "./wikilinks.js";

const PENDING = "mi.journalExcerpt.pending";

function readPending() {
  return JSON.parse(localStorage.getItem(PENDING));
}

function claimPending(request) {
  return navigator.locks.request(PENDING, () => {
    if (readPending()) return false;
    localStorage.setItem(PENDING, JSON.stringify(request));
    return true;
  });
}

function clearPending(requestId) {
  return navigator.locks.request(PENDING, () => {
    if (readPending()?.requestId === requestId) localStorage.removeItem(PENDING);
  });
}

const countBreaks = (text) => text.split("\n").length - 1;
const keyOf = ({ date, startLine, endLine }) => `${date}/${startLine}/${endLine}`;

function ranges(content) {
  const { pre, blocks } = segment(content);
  let start = countBreaks(pre);
  return blocks.flatMap(({ src, gap, kind }) => {
    // A bullet is an independent journal row. Fences, tables and quotes remain whole.
    const chunks = kind === "list" ? src.split("\n") : [src];
    const items = chunks.map((text) => {
      const startLine = start;
      start += countBreaks(text) + 1;
      return { text, startLine, endLine: start };
    });
    start += countBreaks(gap) - 1;
    return items;
  });
}

function preview(text, day) {
  const box = el("div", "excerpt-text");
  box.innerHTML = mdToHtml(text, (rel) => journalFileUrl(day.slice(0, 7), rel), true);
  for (const link of box.querySelectorAll("a")) {
    link.removeAttribute("href");
    link.removeAttribute("tabindex");
  }
  return box;
}

export function excerptButton(getDate = todayISO, compact = false) {
  const open = button("문단 모으기", compact ? "quiet sm" : "quiet", () => openExcerptSheet(getDate()));
  open.prepend(svg("copy", "i s"));
  return open;
}

async function openExcerptSheet(initialDay) {
  if (document.querySelector("dialog.excerpt-sheet")) return;
  let checking = true;
  let pending = null;
  let busy = false;
  let loading = false;
  let seenDay = null;
  let locationsReady = false;
  let sequence = 0;
  const picks = new Map();
  const sheet = openSheet({
    title: "일지 문단 모으기",
    sub: "날짜를 바꿔가며 필요한 문단을 고르세요. 선택한 내용은 날짜순으로 새 페이지에 복사돼요.",
    wide: true,
    canClose: () => !busy,
  });
  sheet.dlg.classList.add("excerpt-sheet");
  const title = el("input", "excerpt-input");
  title.type = "text";
  title.maxLength = 40;
  title.placeholder = "예) 12월 공정 점검 기록";
  const parent = el("select", "excerpt-input");
  const date = el("input", "excerpt-input");
  date.type = "date";
  date.min = "0001-01-01";
  date.max = "9999-12-31";
  date.value = initialDay;
  const reload = button("다시 읽기", "quiet sm", () => selectDay());
  const list = el("div", "excerpt-list");
  const count = el("h3", "", "선택한 문단");
  count.setAttribute("aria-live", "polite");
  const selected = el("div", "excerpt-list excerpt-selected");
  const notice = el("p", "ferr");
  notice.setAttribute("role", "alert");
  const close = button("취소", "", () => sheet.close());
  const submit = button("페이지 만들기", "pri", save);
  sheet.foot.append(el("span", "grow"), close, submit);
  const field = (name, input) => {
    const label = el("label", "excerpt-field");
    label.append(el("span", "", name), input);
    return label;
  };
  const dateBar = el("div", "excerpt-date");
  dateBar.append(field("일지 날짜", date), reload);
  const available = el("section", "excerpt-column");
  available.append(dateBar, list);
  const collected = el("section", "excerpt-column");
  collected.append(count, selected);
  const columns = el("div", "excerpt-columns");
  columns.append(available, collected);
  const fields = el("div", "excerpt-fields");
  fields.append(field("새 페이지 제목", title), field("만들 위치", parent));
  sheet.body.append(columns, fields, notice);

  function syncControls() {
    const locked = checking || busy || Boolean(pending);
    for (const control of [date, reload, title, parent]) control.disabled = locked || (control === parent && !locationsReady);
    columns.inert = locked;
    sheet.dlg.querySelector(".sheet-h .ib").disabled = busy;
    close.disabled = busy;
    close.textContent = pending ? "닫기" : "취소";
    submit.disabled = checking || busy || (!pending && (loading || !locationsReady || !picks.size || !title.value.trim()));
    submit.textContent = busy ? "저장 중…" : pending ? "같은 요청 다시 확인" : "페이지 만들기";
  }

  function paintSelected() {
    count.textContent = `선택한 문단 ${picks.size}개`;
    const ordered = [...picks.values()].sort((a, b) => a.date.localeCompare(b.date) || a.startLine - b.startLine);
    selected.replaceChildren(...(ordered.length ? ordered.map((item) => {
      const row = el("div", "excerpt-chosen");
      const summary = el("div", "");
      const short = item.summary.length > 85 ? item.summary.slice(0, 85) + "…" : item.summary;
      summary.append(el("time", "", item.date), el("div", "excerpt-summary", short));
      const remove = button("빼기", "quiet sm", () => {
        picks.delete(keyOf(item));
        const checkbox = [...list.querySelectorAll("input")].find((control) => control.value === keyOf(item));
        if (checkbox) checkbox.checked = false;
        paintSelected();
        (selected.querySelector("button") || date).focus();
      });
      remove.setAttribute("aria-label", `${item.date}, ${item.startLine + 1}번째 줄 문단 빼기`);
      row.append(summary, remove);
      return row;
    }) : [el("p", "excerpt-empty", "고른 문단이 여기에 모여요.")]));
    syncControls();
  }

  async function selectDay() {
    const day = date.value;
    const mine = ++sequence;
    seenDay = null;
    list.replaceChildren();
    notice.textContent = "";
    if (!day || !date.validity.valid) {
      loading = false;
      list.append(el("p", "excerpt-empty", "일지 날짜를 골라 주세요."));
      syncControls();
      return;
    }
    loading = true;
    syncControls();
    list.append(el("p", "excerpt-empty", "일지 불러오는 중…"));
    try {
      const { content, dayRevision } = await api.excerptDay(day);
      if (mine !== sequence || !sheet.dlg.open) return;
      let stale = false;
      for (const [key, pick] of picks) {
        if (pick.date === day && pick.dayRevision !== dayRevision) {
          picks.delete(key);
          stale = true;
        }
      }
      if (stale) notice.textContent = "이 날짜의 일지가 바뀌었어요. 지금 보이는 문단에서 다시 골라 주세요.";
      const entries = ranges(content);
      list.replaceChildren(...(entries.length ? entries.map((entry) => {
        const content = preview(entry.text, day);
        const summary = content.textContent.trim() || content.querySelector("img")?.alt || entry.text;
        const item = { ...entry, summary, date: day, dayRevision };
        const row = el("label", "excerpt-choice");
        const box = el("input");
        box.type = "checkbox";
        box.value = keyOf(item);
        box.checked = picks.has(box.value);
        box.addEventListener("change", () => {
          if (!box.checked) picks.delete(box.value);
          else if (picks.size < 200) picks.set(box.value, item);
          else {
            box.checked = false;
            notice.textContent = "한 페이지에 문단을 최대 200개까지 담을 수 있어요.";
          }
          paintSelected();
        });
        row.append(box, content);
        return row;
      }) : [el("p", "excerpt-empty", "이 날짜에는 저장된 문단이 없어요.")]));
      seenDay = day;
      paintSelected();
    } catch (err) {
      if (mine === sequence && sheet.dlg.open) {
        list.replaceChildren(el("p", "excerpt-empty", "일지를 불러오지 못했어요."));
        notice.textContent = err.message;
      }
    } finally {
      if (mine === sequence && sheet.dlg.open) {
        loading = false;
        syncControls();
      }
    }
  }

  async function save() {
    if (submit.disabled) return;
    busy = true;
    syncControls();
    notice.textContent = "";
    try {
      if (!await hub.flushDays()) {
        notice.textContent = "저장하지 못한 일지가 있어요. 일지 편집으로 돌아가 저장한 뒤 계속하세요.";
        return;
      }
      if (!pending) {
        const request = {
          requestId: crypto.randomUUID(),
          title: title.value.trim(),
          parent: parent.value,
          picks: [...picks.values()].map(({ date, startLine, endLine, dayRevision }) => ({
            date, startLine, endLine, dayRevision,
          })),
        };
        let claimed;
        try {
          claimed = await claimPending(request);
        } catch {
          notice.textContent = "재시도 정보를 브라우저에 저장하지 못했어요. 브라우저 저장소를 확인하고 다시 시도하세요.";
          return;
        }
        if (!claimed) {
          notice.textContent = "확인할 저장 요청이 있어요. 문단 모으기를 다시 열어 이전 결과를 확인해 주세요.";
          return;
        }
        pending = request;
      }
      const result = await api.createExcerptNote(pending);
      if (typeof result.path !== "string" || !result.path) throw new Error("페이지 경로를 받지 못했어요.");
      await clearPending(pending.requestId);
      pending = null;
      sheet.close();
      document.dispatchEvent(new CustomEvent("tree-reload"));
      toast("선택한 일지 문단으로 페이지를 만들었어요");
      location.hash = pageHash(result.path);
    } catch (err) {
      if (pending && [400, 409, 422].includes(err.status)) {
        try {
          await clearPending(pending.requestId);
          pending = null;
        } catch {
          notice.textContent = "브라우저에 남은 저장 요청을 정리하지 못했어요. 같은 요청을 다시 확인해 주세요.";
          return;
        }
        if (err.status === 409 || !seenDay) await selectDay();
        notice.textContent = err.message;
      } else {
        notice.textContent = pending
          ? "저장 결과를 확인하지 못했어요. 같은 요청을 다시 확인하면 페이지가 중복 생성되지 않아요."
          : err.message;
      }
    } finally {
      busy = false;
      syncControls();
    }
  }

  title.addEventListener("input", syncControls);
  date.addEventListener("change", selectDay);
  syncControls();
  try {
    if (!await hub.flushDays()) {
      sheet.close();
      toast("일지를 저장한 뒤 문단 모으기를 다시 열어 주세요.", { error: true });
      return;
    }
    if (!sheet.dlg.open) return;
    pending = readPending();
    checking = false;
    if (pending) {
      title.value = pending.title;
      count.textContent = `저장 요청 문단 ${pending.picks.length}개`;
      selected.replaceChildren(el("p", "excerpt-empty", [...new Set(pending.picks.map((pick) => pick.date))].join(" · ")));
      notice.textContent = "이전 저장 결과를 확인할 수 있어요.";
    } else {
      paintSelected();
    }
    const root = el("option", "", "최상위");
    root.value = "";
    parent.append(root);
    await Promise.all([api.tree().then((nodes) => {
      const add = (items) => {
        for (const node of items) {
          const option = el("option", "", node.path);
          option.value = node.path;
          parent.append(option);
          add(node.children);
        }
      };
      add(nodes);
      parent.value = pending?.parent ?? "";
      locationsReady = true;
    }), pending ? Promise.resolve() : selectDay()]);
  } catch (err) {
    if (sheet.dlg.open) notice.textContent = err.message;
  } finally {
    checking = false;
    if (sheet.dlg.open) syncControls();
  }
}

export async function renderExcerptSource(container, day, requestId, index) {
  const { content, startLine, endLine } = await api.excerptSource(day, requestId, index);
  if (!container.isConnected) return;
  const month = day.slice(0, 7);
  const title = el("h1", "h1", `${day} 일지`);
  const monthLink = el("a", "btn quiet", "월간 일지 열기");
  monthLink.href = pageHash(journalMonthPath(month));
  const header = el("div", "hero");
  title.classList.add("grow");
  header.append(title, monthLink);
  const panel = el("section", "panel excerpt-source");
  const message = el("p", "excerpt-status", startLine === null
    ? "원래 문단을 정확히 찾을 수 없어 이 날짜의 일지를 열었어요."
    : "복사한 문단의 원문을 표시했어요.");
  message.setAttribute("role", "status");
  panel.append(message);
  // Split at the verified bounds so an adjacent editable block never receives the highlight.
  const lines = content.split("\n");
  const append = (text) => { if (text.trim()) panel.append(preview(text, day)); };
  if (startLine === null) append(content);
  else {
    append(lines.slice(0, startLine).join("\n"));
    const target = preview(lines.slice(startLine, endLine).join("\n"), day);
    target.classList.add("excerpt-match");
    target.tabIndex = -1;
    target.setAttribute("aria-label", "복사한 원문");
    panel.append(target);
    append(lines.slice(endLine).join("\n"));
  }
  if (!content.trim()) panel.append(el("p", "excerpt-empty", "저장된 본문이 없어요."));
  container.replaceChildren(header, panel);
  const matched = panel.querySelector(".excerpt-match");
  matched?.focus({ preventScroll: true });
  matched?.scrollIntoView({ block: "center" });
}
