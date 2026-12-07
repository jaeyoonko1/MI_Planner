"""Product UI state and the private stdin/stdout channel to the Windows renderer."""
from __future__ import annotations

import json
import logging
import subprocess
import webbrowser
from collections import deque
from dataclasses import asdict, replace
from http.client import HTTPException
from pathlib import Path
from queue import Empty, SimpleQueue
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic
from uuid import uuid4

from app.eval_wait import now_seoul
from app.pulse import MemoSession
from app.pulse_client import SubmitError, warning_cell, warning_identity
from app.pulse_preferences import DEFAULT_PINS, HOTKEYS, POSITIONS, SHORTCUTS, Preferences
from app.pulse_windows import FocusReturn, ForegroundWatch, foreground, in_overlay, window_identity

ROOT = Path(__file__).resolve().parent.parent
UI_FAILURES = (HTTPException, OSError, ValueError, KeyError, TypeError, SubmitError)
TARGET_KEYS = ("kind", "tab", "start", "path", "page_uid", "created", "evaluation_id", "cell_id", "at")
HINTS = {
    "back": "직전 확인된 업무", "today": "오늘 업무 기록", "structure": "업무 구조 탐색",
    "home": "메인 화면 열기", "recent": "마지막 작업 이어가기", "memo": "현재 업무에서 메모 남기기",
    "alerts": "평가 단계 대기 확인",
}


class OverlayMemo(MemoSession):
    def __init__(self, overlay, draft) -> None:
        super().__init__(overlay.root, overlay.store, overlay.client, draft)
        self.overlay = overlay
        self.text = draft.text
        self.status = "이전 메모의 저장 여부를 확인해 주세요." if draft.pending else ""

    def _value(self) -> str:
        return self.text

    def _focus_action(self) -> None:
        pass

    def _status(self, message: str, *, warning=False) -> None:
        self.status = message
        self.overlay.render()

    def _show_preview(self, preview: dict | None) -> None:
        self.preview = preview

    def _controls(self) -> None:
        self.overlay.render()

    def payload(self, reset: bool) -> dict:
        return {
            "text": self.draft.text, "date": self.draft.day, "locked": self.draft.pending or self.saved,
            "busy": self.busy, "status": self.status, "reset": reset,
            "preview": (self.preview["content"] or "저장된 내용이 없어요.") if self.preview else None,
            "review": self.retry_ready,
            "action": ("닫기" if self.saved else "저장 확인" if self.draft.pending and not self.retry_ready else
                       "다시 연결" if self.preview is None else "일지에 추가"),
        }

    def dismiss(self, _event=None) -> str:
        self.after_id = None if self.saved else self.after_id
        if self._persist_edit():
            self.overlay.leave_memo()
        return "break"


class Overlay:
    def __init__(self, root, store, client, host: Path, runtime: Path | None, *, memo: bool) -> None:
        self.root, self.store, self.client = root, store, client
        self.settings_path = store.path.with_name("preferences.json")
        self.prefs = Preferences.load(self.settings_path)
        self.prefs.save(self.settings_path)
        self.state = {"paired": False, "recent": [], "alerts": []}
        self.connected = False
        self.status = ""
        self.search_query = ""
        self.search_items = []
        self.search_timer = None
        self.memo: OverlayMemo | None = None
        self.memo_visible = False
        self.memo_only = memo
        self.hwnd = None
        self.browser_pid = None
        self.focus = None
        self.foreground_watch = None
        self.ready = False
        self.error = None
        self.exiting = False
        self.incoming = SimpleQueue()
        self.jobs = SimpleQueue()
        self.pending = set()
        self.seen = None
        self.toasts = deque()
        self.toast_timer = None
        self.temporary = TemporaryDirectory(prefix="mi-pulse-render-")
        self.process = None
        self.log = None
        try:
            assets = ROOT / "web" / "pulse"
            html = Path(self.temporary.name) / "index.html"
            html.write_text((assets / "index.html").read_text(encoding="utf-8")
                            .replace("<!-- pulse-style -->", (assets / "pulse.css").read_text(encoding="utf-8"))
                            .replace("<!-- pulse-script -->", (assets / "pulse.js").read_text(encoding="utf-8")),
                            encoding="utf-8")
            profile = store.path.with_name("renderer")
            self.log = store.path.with_name("renderer.log").open("w", encoding="utf-8")
            self.process = subprocess.Popen([str(host), str(html), str(profile), str(runtime or "")],
                                            encoding="utf-8", stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=self.log, creationflags=subprocess.CREATE_NO_WINDOW)
            Thread(target=self.read, daemon=True).start()
        except BaseException:
            self.close()
            raise
        root.after(15, self.poll)
        root.after(30_000, self.periodic_refresh)

    def read(self) -> None:
        try:
            for line in self.process.stdout:
                self.incoming.put(json.loads(line))
        except (OSError, UnicodeError, ValueError):
            self.incoming.put({"type": "error", "message": "Windows 화면 응답을 읽지 못했어요."})
        finally:
            self.incoming.put({"type": "closed"})

    def send(self, kind: str, **data) -> None:
        if self.process and self.process.poll() is None:
            try:
                self.process.stdin.write(json.dumps({"type": kind, **data}) + "\n")
                self.process.stdin.flush()
            except OSError:
                self.incoming.put({"type": "closed"})

    def work(self, key, execute, finish) -> None:
        if key in self.pending:
            return
        self.pending.add(key)

        def run():
            try:
                result = execute()
            except UI_FAILURES as error:
                result = error
            self.jobs.put((key, finish, result))

        Thread(target=run, daemon=True).start()

    def poll(self) -> None:
        while self.jobs.qsize():
            key, finish, result = self.jobs.get_nowait()
            self.pending.discard(key)
            finish(result)
        for _ in range(40):
            try:
                event = self.incoming.get_nowait()
            except Empty:
                break
            try:
                self.handle(event)
            except (OSError, TypeError, ValueError, KeyError):
                logging.getLogger(__name__).exception("Pulse renderer action failed")
                self.message("요청을 처리하지 못했어요. 다시 시도해 주세요.")
        if not self.exiting:
            self.root.after(15, self.poll)

    def poll_memo_requests(self) -> None:
        request = self.store.path.with_name("show-memo.json")
        consumed = request.with_suffix(".received")
        try:
            request.replace(consumed)
            try:
                message = json.loads(consumed.read_bytes())
            finally:
                consumed.unlink(missing_ok=True)
            if 0 <= monotonic() - message["at"] < 10:
                caller = message["caller"]
                identity = window_identity(caller["hwnd"]) if caller else None
                can_activate = bool(identity and asdict(identity) == caller and identity.hwnd == foreground())
                if can_activate:
                    self.capture(identity.hwnd)
                self.open_memo(activate=can_activate)
        except FileNotFoundError:
            pass
        except (OSError, ValueError, TypeError, KeyError):
            logging.getLogger(__name__).exception("Could not read Pulse memo activation request")
        if not self.exiting:
            self.root.after(250, self.poll_memo_requests)

    def capture(self, hwnd) -> None:
        if hwnd and not in_overlay(hwnd, self.hwnd, self.browser_pid):
            if self.focus and self.focus.target and self.focus.target.hwnd == hwnd and not self.focus.invalid:
                return
            self.release()
            self.focus = FocusReturn(hwnd)
            self.focus.monitor(self.hwnd, self.browser_pid)

    def release(self) -> None:
        if self.focus:
            self.focus.close()
            self.focus = None

    def handle(self, event: dict) -> None:
        kind = event.get("type")
        if kind == "ready":
            self.hwnd, self.ready = event["hwnd"], True
            self.browser_pid = event["browser"]
            self.foreground_watch = ForegroundWatch(self.hwnd, self.browser_pid, self.capture, self.release)
            if self.memo_only:
                self.capture(event.get("invoker"))
            self.apply_preferences()
            self.render(first=True)
            self.refresh()
            self.root.after(250, self.poll_memo_requests)
            if self.memo_only:
                self.open_memo(activate=event.get("invoker") == foreground())
        elif kind == "capture":
            self.capture(event.get("hwnd"))
        elif kind == "hotkey":
            if event.get("hwnd") == self.hwnd and self.prefs.key == "Ctrl+Space":
                self.render(action="search")
            else:
                self.capture(event.get("hwnd"))
                self.open_memo(activate=True)
        elif kind == "hotkeyStatus":
            self.message("" if event["success"] else "이 전역 키를 등록할 수 없어요. 다른 키를 선택해 주세요.")
        elif kind == "restored":
            if not event["success"]:
                self.message("이전 창으로 돌아갈 수 없어요.")
            if self.memo_only and event["success"]:
                self.shutdown()
        elif kind == "memo":
            self.open_memo()
        elif kind in {"draft", "saveMemo", "cancelMemo", "quit"}:
            if self.memo and isinstance(event.get("text"), str):
                self.memo.text = event["text"]
                if kind == "draft":
                    self.memo._persist_edit()
                elif kind == "saveMemo":
                    self.memo.action()
                elif kind == "cancelMemo":
                    self.memo.dismiss()
            if kind == "quit" and (not self.memo or self.memo._persist_edit()):
                self.shutdown()
        elif kind in {"recent", "activity"}:
            self.refresh()
        elif kind == "search":
            self.search(event["query"])
        elif kind == "shortcut":
            self.shortcut(event["key"])
        elif kind == "target":
            self.open_target(event["target"])
        elif kind in {"pin", "move", "defaults", "preference", "addPin"}:
            self.update_preferences(kind, event)
        elif kind == "error":
            self.error = "Windows 화면을 시작할 수 없어요. " + event["message"]
        elif kind == "closed":
            if not self.ready and self.error is None:
                self.error = "Windows 화면을 시작할 수 없어요. WebView2 Runtime과 배포 파일을 확인해 주세요."
            self.root.quit()
            self.exiting = True

    def render(self, *, action=None, first=False, reset=False, toast=None) -> None:
        if not self.ready:
            return
        commands = [self.command(key, label) for key, label in SHORTCUTS.items() if key != "search"]
        if self.prefs.alerts:
            commands.append(self.command("alerts", "평가 알림"))
        pin_labels = {**SHORTCUTS, **{key: target["label"] for key, target in self.prefs.custom.items()}}
        prefs = asdict(self.prefs)
        del prefs["profile"]
        del prefs["custom"]
        notes = (self.search_items if self.search_query else [row for row in self.state["recent"] if row["kind"] == "note"])
        self.send(
            "state", first=first, action=action, status=self.status, toast=toast, connected=self.connected,
            paired=self.state["paired"], alerts=[self.alert(row) for row in self.state["alerts"] if self.prefs.alerts],
            visits=[self.entry(row) for row in self.state["recent"]],
            commands=commands, search=[self.entry(row) for row in notes], searchQuery=self.search_query.lower(),
            preferences=prefs, positions=POSITIONS, keys=list(HOTKEYS), pinOptions=[
                self.command(key, pin_labels[key]) for key in dict.fromkeys([*self.prefs.defaults, *pin_labels])
            ], pins=[self.command(key, pin_labels[key]) for key in self.prefs.defaults[:self.prefs.limit]],
            memo=self.memo.payload(reset) if self.memo else None,
        )

    @staticmethod
    def command(key, label) -> dict:
        return {"key": key, "label": label, "hint": HINTS.get(key, "")}

    @staticmethod
    def target(row) -> dict:
        return {key: row[key] for key in TARGET_KEYS if row.get(key) is not None}

    def entry(self, row) -> dict:
        kind = row["kind"]
        return {"key": kind, "id": row.get("path", row.get("start", kind)), "label": row["label"],
                "hint": row.get("message", row.get("path", "")), "target": self.target(row),
                "unavailable": kind == "unavailable"}

    def alert(self, row) -> dict:
        return {"identity": row["lot_no"] or row["label"], "title": row["stage"],
                "level": "risk" if row["severity"] >= 2 else "action", "age": f"{row['age']:g}h",
                "meta": f"{warning_cell(row)} · {row['label']}", "target": self.target(row)}

    def message(self, text) -> None:
        self.status = text
        self.render()

    def open_memo(self, *, activate=False) -> None:
        now = now_seoul()
        if (self.memo is None or self.memo.saved or
                not self.memo_visible and not self.memo.busy and not self.memo.text.strip()
                and not self.memo.draft.pending and self.memo.draft.day != now.date().isoformat()):
            self.memo = OverlayMemo(self, self.store.load(now))
            self.render(action="memo", reset=True)
            if not self.memo.draft.pending:
                self.memo._start("preview")
        else:
            self.render(action="memo")
        self.memo_visible = True
        if activate:
            self.send("activate")

    def leave_memo(self) -> None:
        self.memo_visible = False
        restored = self.focus.restoration_window(self.hwnd) if self.focus else None
        self.release()
        self.render(action="memo-return")
        if restored:
            self.send("restore", hwnd=restored)
        elif restored == 0:
            self.message("이전 창으로 돌아갈 수 없어요.")
        elif self.memo_only:
            self.shutdown()

    def periodic_refresh(self) -> None:
        self.refresh()
        self.root.after(30_000, self.periodic_refresh)

    def refresh(self) -> None:
        alerts = self.prefs.alerts

        def finish(result):
            if alerts != self.prefs.alerts:
                self.refresh()
                return
            self.connected = not isinstance(result, Exception)
            if not self.connected:
                self.message("MI Planner에 연결할 수 없어요.")
                return
            self.state = result
            if self.status == "MI Planner에 연결할 수 없어요.":
                self.status = ""
            if alerts:
                warnings = {warning_identity(row): row for row in result["alerts"]}
                if self.seen is None:
                    self.seen = set(warnings)
                else:
                    self.toasts.extend(row for key, row in warnings.items() if key not in self.seen)
                    self.seen.update(warnings)
                    self.next_toast()
            self.render()

        self.work("catalog", lambda: self.client.catalog(self.store.source, self.prefs.profile, alerts), finish)

    def next_toast(self) -> None:
        if self.toast_timer is None and self.toasts:
            row = self.toasts.popleft()
            self.render(toast={"message": f"평가 알림 · {row['label']} · {warning_cell(row)}",
                               "cell": f"{row['evaluation_id']}:{row['cell_id']}"})
            self.toast_timer = self.root.after(3700, self.advance_toast)

    def advance_toast(self) -> None:
        self.toast_timer = None
        self.next_toast()

    def search(self, query: str) -> None:
        query = query.strip()
        if query == self.search_query:
            return
        self.search_query = query
        self.search_items = []
        self.render()
        if self.search_timer is not None:
            self.root.after_cancel(self.search_timer)
            self.search_timer = None
        if 0 < len(self.search_query) <= 250:
            self.search_timer = self.root.after(180, self.search_notes)

    def search_notes(self) -> None:
        self.search_timer = None
        query = self.search_query

        def finish(result):
            if query != self.search_query:
                if self.search_timer is None and 0 < len(self.search_query) <= 250:
                    self.search_notes()
            elif not isinstance(result, Exception):
                self.search_items = result
                self.render()
            else:
                self.message("노트 검색을 완료하지 못했어요.")

        self.work("search", lambda: self.client.search(self.store.source, query), finish)

    def shortcut(self, key: str) -> None:
        if key in self.prefs.custom:
            self.open_target(self.prefs.custom[key])
        elif key == "back":
            row = next((row for row in self.state["recent"] if row["kind"] != "unavailable"), None)
            if row:
                self.open_target(row)
            else:
                self.render(action="recent")
        elif key in {"home", "today", "structure"}:
            self.open_target({"kind": "connect" if key == "home" and not self.state["paired"] else key})

    def open_target(self, target: dict) -> None:
        if "open" in self.pending:
            return
        self.message("MI Planner에서 확인 중…")
        profile = self.prefs.profile

        def execute():
            return self.client.browser_route(self.store.source, profile, self.target(target),
                                             lambda url: webbrowser.open(url, new=2))

        def finish(result):
            if isinstance(result, SubmitError):
                self.message(str(result))
            elif isinstance(result, Exception):
                self.message("MI Planner 열기를 확인하지 못했어요. 열린 탭을 확인하고 다시 선택해 주세요.")
            else:
                messages = {
                    "background": "열린 Planner 탭으로 이동했어요. 브라우저에서 그 탭을 선택해 주세요.",
                    "launch": "브라우저에 열기를 요청했어요. 열린 탭을 확인하고, 응답이 없으면 60초 뒤 다시 선택해 주세요.",
                    "already_requested": "이미 브라우저에 열기를 요청했어요. 응답이 없으면 요청 후 60초가 지나 다시 선택해 주세요.",
                    "retry_required": "브라우저 이동을 확인하지 못했어요. 열린 탭을 확인하거나 다시 선택해 주세요.",
                    "launch_failed": "브라우저를 시작하지 못했어요. 다시 선택하면 재시도해요.",
                    "gone": "이 요청을 확인할 수 없어요. 열린 탭을 확인한 뒤 다시 선택해 주세요.",
                    "foreground": "",
                }
                self.message(messages.get(result, "이동을 확인하지 못했어요. 열린 Planner 탭을 확인해 주세요."))
                self.root.after(1500, self.refresh)

        self.work("open", execute, finish)

    def apply_preferences(self) -> None:
        modifier, key = HOTKEYS[self.prefs.key] if self.prefs.hotkey else (0, 0)
        self.send("preferences", position=self.prefs.position, topmost=self.prefs.topmost, opacity=self.prefs.opacity,
                  modifier=modifier, key=key)

    def update_preferences(self, kind, event) -> None:
        candidate = replace(self.prefs, defaults=self.prefs.defaults[:], custom=self.prefs.custom.copy())
        pins = candidate.defaults
        key = event.get("key")
        if kind == "defaults":
            candidate.defaults = DEFAULT_PINS[:]
        elif kind == "pin" and key in (set(SHORTCUTS) | candidate.custom.keys()):
            if event["checked"] and key not in pins and len(pins) < 6:
                pins.append(key)
            elif not event["checked"] and key in pins:
                pins.remove(key)
                candidate.custom.pop(key, None)
        elif kind == "move" and key in pins and event["offset"] in (-1, 1):
            index = pins.index(key)
            destination = index + event["offset"]
            if 0 <= destination < len(pins):
                pins[index], pins[destination] = pins[destination], pins[index]
        elif kind == "addPin":
            row = next((row for row in self.state["recent"] if self.target(row) == event["target"]), None)
            if row and row["kind"] == "note" and len(pins) < 6 and row not in candidate.custom.values():
                key = f"note-{uuid4().hex}"
                candidate.custom[key] = row
                pins.append(key)
        elif kind == "preference":
            value = event["value"]
            if key in {"alerts", "hotkey", "topmost"} and type(value) is bool:
                setattr(candidate, key, value)
            elif key == "position" and value in POSITIONS:
                candidate.position = value
            elif key == "key" and value in HOTKEYS:
                candidate.key = value
            elif key in {"opacity", "limit"}:
                value = int(value)
                if value in (range(75, 101) if key == "opacity" else range(1, 7)):
                    setattr(candidate, key, value)
        try:
            candidate.save(self.settings_path)
        except OSError:
            self.message("이 PC에 설정을 저장할 수 없어요.")
            return
        if candidate.alerts != self.prefs.alerts:
            self.seen = None
            self.toasts.clear()
            self.root.after(0, self.refresh)
        self.prefs = candidate
        self.apply_preferences()
        self.render()

    def shutdown(self) -> None:
        self.send("close")

    def close(self) -> None:
        if self.foreground_watch:
            self.foreground_watch.close()
        self.release()
        if self.process:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.process.terminate()
                self.process.wait(timeout=4)
        if self.log:
            self.log.close()
        self.temporary.cleanup()
