// A day's journal text in the shared line editor, wired to the hub (same text in today / weekly / monthly).
import { api } from "./api.js";
import { hub } from "./hub.js";
import { toast } from "./toast.js";
import { flash } from "./shell.js";
import { el, WD, parseISO } from "./ui.js";
import { mountLineEditor } from "./lineeditor.js";
import { flushInspectorMemo, openInspector } from "./inspector.js";
import { button, openSheet } from "./sheet.js";
import { journalFileUrl } from "./journal-excerpt-links.js";
import { floatingItem } from "./floating.js";
import { pageHash } from "./wikilinks.js";

const PROMOTABLE = /^\s*[-*]\s+\[[ xX*!]\]\s?(.*)$/;
const IMAGE_LINE = /^!\[([^\]]*)\]\((files\/[^/\\\s)]+)\)$/;

export function dayTitle(date) {
  const d = parseISO(date);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일 일지`;
}

export function mountDay(host, date, content, opts = {}) {
  let ctl = null;
  let revision = opts.revision;
  const source = opts.draftSource;
  const draftKey = `mi.journalDraft.v1:${source}:${date}`;
  let draft = null;
  try { draft = source ? JSON.parse(sessionStorage.getItem(draftKey)) : null; } catch { /* storage unavailable */ }
  let conflict = Boolean(draft);
  let parked = false;
  let persisted = Boolean(draft);
  const recoveryButtons = new Set();

  function remember(text) {
    draft = text === null ? null : { text, revision };
    persisted = false;
    parked = false;
    try {
      if (source && draft) {
        sessionStorage.setItem(draftKey, JSON.stringify(draft));
        persisted = true;
      }
      else if (source) sessionStorage.removeItem(draftKey);
    } catch {
      if (draft) flash(false, "이 탭을 닫기 전에 일지 초안을 복사해 주세요.");
    }
  }

  function setConflict(active) {
    conflict = active;
    for (const b of recoveryButtons) {
      if (b.isConnected) b.hidden = !active;
      else recoveryButtons.delete(b);
    }
  }

  function recovery(editor) {
    const b = button("충돌 확인", "sm journal-recovery", async () => {
      if (!draft) return;
      b.disabled = true;
      try {
        const latest = await api.journal(date.slice(0, 7));
        if (latest.draft_source !== source) throw new Error("데이터 위치가 바뀌었어요. 초안을 복사해 주세요.");
        const original = draft;
        const current = latest.days[date] || "";
        const sheet = openSheet({ title: dayTitle(date), sub: "최신 원문과 미저장 초안을 확인하고 저장할 본문을 직접 편집하세요.", wide: true });
        function field(label, value, readOnly = false) {
          const wrap = el("label", "field");
          const input = el("textarea", "input");
          input.rows = 5;
          input.value = value;
          input.readOnly = readOnly;
          wrap.append(el("span", "", label), input);
          sheet.body.append(wrap);
          return input;
        }
        field("최신 원문", current, true);
        field("미저장 초안", original.text, true);
        const merged = field("저장할 병합본", current);
        const park = button("초안 보관하고 닫기", "", () => {
          if (draft !== original || !persisted) return;
          parked = true;
          if (editor !== ctl) ctl.setValue(draft.text);
          sheet.close();
        });
        if (persisted) sheet.foot.append(park);
        sheet.foot.append(
          button("초안 복사", "", async () => {
            try { await navigator.clipboard.writeText(original.text); toast("초안을 복사했어요"); }
            catch { toast("미저장 초안 칸에서 직접 복사해 주세요.", { error: true }); }
          }),
          button("병합본 적용", "primary", () => {
            if (draft !== original) { toast("초안이 바뀌었어요. 충돌 확인을 다시 열어 주세요.", { error: true }); return; }
            revision = latest.revisions[date];
            ctl.setValue(current);
            if (editor !== ctl) editor.setValue(current);
            remember(null);
            setConflict(false);
            editor.replaceDraft(merged.value);
            sheet.close();
          }),
        );
      } catch (e) {
        toast(e.message, { error: true });
        // The editor keeps the draft available even if its data source has changed.
        const copy = openSheet({ title: "미저장 일지 초안" });
        const text = el("textarea", "input");
        text.value = draft?.text ?? "";
        text.readOnly = true;
        text.rows = 8;
        copy.body.append(text);
        text.select();
      } finally { b.disabled = false; }
    });
    // Blurring the editor collapses its toolbar and moves the button before mouseup.
    b.addEventListener("mousedown", e => e.preventDefault());
    b.hidden = !conflict;
    recoveryButtons.add(b);
    return b;
  }

  function promoteButton(raw, idx) {
    const m = raw.match(PROMOTABLE);
    if (!m || !m[1].trim() || m[1].includes("→ 할일 #")) return null;
    const b = el("button", "jpromote", "→ 할일");
    b.type = "button";
    b.title = "이 줄을 할일로 만들기 (같은 날 같은 제목은 중복되지 않아요)";
    b.addEventListener("click", (e) => { e.stopPropagation(); promote(idx, raw); });
    return b;
  }

  async function promote(idx, raw) {
    try {
      if (!await ctl.flush()) return; // line indexes must match the file
      const before = revision;
      const res = await hub.writeDay(date, () => {
        if (revision !== before || ctl.isBusy() || ctl.getValue().split("\n")[idx] !== raw) {
          throw new Error("일지 줄이 바뀌었어요. 다시 선택하세요.");
        }
        return api.promoteLine(date, idx, before);
      });
      hub.putTasks(res.tasks);
      hub.putTask(res.task);
      hub.confirmDay(date, before, res.days[date], res.revisions[date], source, ctl);
      if (!ctl.isBusy() && revision === before) ctl.syncDay(res.days[date], res.revisions[date], source);
      hub.emit({ kind: "task", id: res.task.id });
      toast(res.reused ? `기존 할일 #${res.task.id}에 연결했어요` : `할일 #${res.task.id} 만들었어요`);
    } catch (e) {
      toast(e.message, { error: true });
    }
  }

  let upload;
  ctl = mountLineEditor(host, {
    value: draft?.text ?? content ?? "",
    onDraft: remember,
    onClean: (text) => { if (!conflict && draft?.text === text) remember(null); },
    blocked: () => conflict,
    parked: () => parked,
    recovery,
    save: (text) => hub.writeDay(date, async () => {
      if (conflict) throw new Error("충돌 확인에서 최신 원문과 초안을 확인하세요.");
      const before = revision;
      try {
        const res = await hub.saveDay(date, text, before);
        revision = res.revisions[date];
        if (draft?.text === text) remember(null);
        opts.onSnapshot?.(res.content, revision);
        hub.confirmDay(date, before, res.content, revision, res.draft_source, ctl);
        return res.content;
      } catch (error) {
        if (error.status === 409 || error.status === 428) {
          if (!draft) remember(text);
          setConflict(true);
        }
        throw error;
      }
    }),
    placeholder: opts.placeholder ?? "",
    toolbar: !!opts.toolbar,
    expand: { title: dayTitle(date) },
    settleDraft: () => upload,
    foldKey: date,
    taskInfo: (id) => hub.task(id),
    onOpenTask: (id) => openInspector(id),
    linkGrip: true,
    lineExtra: promoteButton,
    lineAttachment(text) {
      const match = IMAGE_LINE.exec(text.trim());
      if (!match) return null;
      const preview = el("div", "le-image-preview");
      const img = el("img");
      img.src = journalFileUrl(date.slice(0, 7), match[2]);
      img.alt = match[1] || "일지 첨부 이미지";
      img.loading = "lazy";
      preview.append(img);
      return preview;
    },
    onState: (k, msg) => {
      if (k === "error") flash(false, msg);
      else if (k === "saved") flash(true, "저장됨");
      opts.onState?.(k, msg);
    },
  });
  ctl.getRevision = () => revision;
  const editorView = host.querySelector(".le-view");
  ctl.preview = () => floatingItem(date + " 일지", ctl.getValue, async active => {
    if (editorView?.isConnected) return ctl.expand();
    const identity = opts.identity;
    if (!identity?.path) throw new Error("일지 화면에서 이 날짜를 다시 선택해 주세요.");
    if (!await flushInspectorMemo()) throw new Error("이슈 메모를 저장하지 못했어요.");
    if (!active()) return;
    const query = new URLSearchParams(identity.page_uid
      ? { calendar_day: date, page_uid: identity.page_uid } : { calendar_day: date, created: identity.created });
    location.hash = pageHash(identity.path) + "?" + query;
  });
  ctl.syncDay = (text, token, dataSource) => {
    if (dataSource !== source || conflict) return;
    revision = token;
    opts.onSnapshot?.(text, token);
    if (ctl.getValue() !== text) ctl.setValue(text);
  };
  if (opts.attachImage) {
    const pick = el("input");
    pick.type = "file";
    pick.accept = ".png,.jpg,.jpeg,.gif,.webp,.bmp";
    pick.hidden = true;
    const add = button("이미지 추가", "sm quiet", () => pick.click());
    const flush = ctl.flush;
    const isBusy = ctl.isBusy;
    ctl.flush = async () => {
      await upload;
      return flush();
    };
    ctl.isBusy = () => Boolean(upload) || isBusy();
    pick.addEventListener("change", () => {
      const file = pick.files[0];
      pick.value = "";
      if (!pick.isConnected || !file || upload) return;
      if (conflict) {
        toast("충돌 확인에서 일지 초안을 먼저 정리하세요.", { error: true });
        return;
      }
      add.disabled = true;
      upload = hub.writeDay(date, () => api.uploadDayImage(date, file, revision)).then(({ file: ref }) => {
        if (pick.isConnected) return ctl.appendDraftLine(`![](${ref})`);
      }).catch(error => toast(`이미지를 추가하지 못했어요 · ${error.message}`, { error: true }))
        .finally(() => { upload = null; add.disabled = false; });
    });
    host.append(add, pick);
  }
  hub.registerDay(date, ctl);
  return ctl;
}

// Drop target for "task -> day": cells/blocks marked [data-day] accept dragged tasks (rows or line grips).
export function enableDayDrops(root) {
  const cell = (e) => e.target.closest?.("[data-day]");
  const has = (e) => [...(e.dataTransfer?.types || [])].includes("application/x-mi-task");
  const clear = () => root.querySelectorAll("[data-day].drop").forEach((c) => c.classList.remove("drop"));
  root.addEventListener("dragover", (e) => {
    const c = cell(e);
    if (!c || !has(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!c.classList.contains("drop")) { clear(); c.classList.add("drop"); }
  });
  root.addEventListener("dragleave", (e) => { if (!root.contains(e.relatedTarget)) clear(); });
  root.addEventListener("drop", (e) => {
    const c = cell(e);
    clear();
    if (!c || !has(e)) return;
    e.preventDefault();
    const id = Number(e.dataTransfer.getData("application/x-mi-task"));
    if (id) hub.moveTask(id, c.dataset.day);
  });
  root.addEventListener("dragend", clear);
}
