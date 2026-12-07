"""The Windows desktop capsule and its interaction with the local MI browser."""
from __future__ import annotations

import tkinter as tk
import webbrowser
from collections import deque
from http.client import HTTPException
from queue import Empty, SimpleQueue
from threading import Thread
from tkinter import ttk
from uuid import uuid4

from app.eval_wait import now_seoul
from app.pulse import ACCENT, BG, FIELD, MUTED, TEXT, WARN, QuickMemo
from app.pulse_client import DraftStore, PulseClient, SubmitError, warning_cell, warning_identity
from app.pulse_preferences import HOTKEYS, POSITIONS, SHORTCUTS, Preferences
from app.pulse_windows import (
    CapsuleEvents, FocusReturn, _activate, ancestor, foreground, prevent_activation, style_capsule, window_identity,
)

UI_FAILURES = (HTTPException, OSError, ValueError, KeyError, TypeError, SubmitError)


class Capsule:
    def __init__(self, root: tk.Tk, store: DraftStore, client: PulseClient, invoker: FocusReturn) -> None:
        self.root, self.store, self.client = root, store, client
        self.invoker: FocusReturn | None = invoker
        self.settings_path = store.path.with_name("preferences.json")
        self.prefs = Preferences.load(self.settings_path)
        self.prefs.save(self.settings_path)
        self.width = round(330 * root.winfo_fpixels("1i") / 96)
        self.results = SimpleQueue()
        self.mode = "alerts"
        self.catalog: dict = {"paired": False, "recent": [], "alerts": []}
        self.pending = set()
        self.catalog_active = False
        self.alert_filter = "all"
        self.alert_epoch = 0
        self.alerts_enabled = self.prefs.alerts
        self.seen_alerts: set[tuple] | None = None
        self.alert_queue: deque[dict] = deque()
        self.toast: tk.Toplevel | None = None
        self.toast_timer: str | None = None
        self.alert_canvas: tk.Canvas | None = None
        self.expanded = True
        self.fit_timer: str | None = None
        self.memo: tk.Toplevel | None = None
        self.preferences: tk.Toplevel | None = None
        root.title("MI Pulse")
        root.configure(bg=BG)
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.bind("<Escape>", self.escape)

        self.outer = tk.Frame(root, bg=BG, padx=12, pady=9)
        self.outer.pack(fill="both", expand=True)
        header = tk.Frame(self.outer, bg=BG)
        header.pack(fill="x")
        mark = tk.Canvas(header, width=20, height=22, bg=BG, highlightthickness=0)
        mark.create_line(1, 13, 5, 13, 8, 6, 11, 16, 14, 9, 19, 9, fill=ACCENT, width=2)
        mark.pack(side="left", padx=(0, 5))
        self._label(header, "MI Pulse", size=13, bold=True).pack(side="left")
        self._button(header, "설정", self.open_preferences).pack(side="right")
        self.collapse = self._button(header, "접기", self.toggle)
        self.collapse.pack(side="right", padx=3)

        self.detail = tk.Frame(self.outer, bg=BG)
        self.pins = tk.Frame(self.detail, bg=BG)
        self.pins.pack(fill="x", pady=(8, 5))
        self.commands = tk.Frame(self.detail, bg=BG)
        self.commands.pack(fill="x", pady=(1, 6))
        self._button(self.commands, "빠른 메모", self.open_memo, accent=True).pack(side="left", padx=(0, 4))
        self._button(self.commands, "최근 작업", lambda: self.switch("recent")).pack(side="left", padx=3)
        self._button(self.commands, "검색", lambda: self.switch("search")).pack(side="left", padx=3)
        self.alert_button = self._button(self.commands, "알림", lambda: self.switch("alerts"))
        self.alert_button.pack(side="left", padx=3)
        self.panel = tk.Frame(self.detail, bg=FIELD, padx=7, pady=6)
        self.panel.pack(fill="x")
        self.status_box = tk.Frame(self.outer, bg=BG)
        self.status_box.pack(fill="x")
        self.status = self._label(self.status_box, "", color=MUTED, size=9, wrap=self.width - 24)
        self.detail.pack(fill="x", before=self.status_box)

        root.update_idletasks()
        self.hwnd = ancestor(root.winfo_id(), 2)
        style_capsule(self.hwnd)
        self.events = CapsuleEvents(self.hwnd, self.capture, self.hotkey, self.release_invoker)
        self.apply_preferences()
        self.render_panel()
        self.refresh()
        self.poll_timer = root.after(40, self.poll)
        self.refresh_timer = root.after(30_000, self.periodic_refresh)

    def _label(self, parent, text: str, *, color=TEXT, size=10, bold=False, wrap=0) -> tk.Label:
        return tk.Label(parent, text=text, bg=parent.cget("bg"), fg=color, anchor="w", justify="left",
                        font=("Malgun Gothic", size, "bold" if bold else "normal"), wraplength=wrap)

    def _button(self, parent, title: str, callback, *, accent=False) -> tk.Button:
        return tk.Button(parent, text=title, command=callback, bg=ACCENT if accent else FIELD,
                         fg=FIELD if accent else TEXT, activebackground=ACCENT, activeforeground=FIELD,
                         disabledforeground="#9db0c7", relief="flat", padx=5, pady=3,
                         highlightthickness=1, highlightcolor=ACCENT, highlightbackground=parent.cget("bg"),
                         font=("Malgun Gothic", 9, "bold" if accent else "normal"))

    def message(self, text: str, warning=False) -> None:
        self.status.configure(text=text, fg=WARN if warning else MUTED)
        if text:
            self.status.pack(fill="x", pady=(5, 0))
        else:
            self.status.pack_forget()
        if self.fit_timer is None:
            self.fit_timer = self.root.after_idle(self.fit_after_message)

    def fit_after_message(self) -> None:
        self.fit_timer = None
        self.fit()

    def capture(self, focus: FocusReturn) -> None:
        if self.memo or self.preferences or not focus.target or focus.invalid:
            focus.close()
            return
        self.release_invoker()
        self.invoker = focus

    def release_invoker(self) -> None:
        if self.invoker:
            self.invoker.close()
            self.invoker = None

    def hotkey(self, focus: FocusReturn | None) -> None:
        if self.memo or self.preferences:
            if focus:
                focus.close()
            return
        expected = foreground()

        def open_from_key():
            if foreground() != expected or self.memo or self.preferences:
                if focus:
                    focus.close()
                return
            if focus:
                self.capture(focus)
            self.open_memo(activate=True)

        self.root.after_idle(open_from_key)

    def settings_message(self) -> str:
        if self.events.registered:
            return f"{self.prefs.key}  ·  Windows에 등록됨"
        if self.prefs.hotkey:
            return f"{self.prefs.key} 키를 등록할 수 없어요."
        return ""

    def apply_preferences(self) -> None:
        if self.alerts_enabled != self.prefs.alerts:
            self.alerts_enabled = self.prefs.alerts
            self.alert_epoch += 1
            self.seen_alerts = None
            self.catalog["alerts"] = []
            self.alert_queue.clear()
            self.close_toast()
        self.events.configure_key(HOTKEYS[self.prefs.key] if self.prefs.hotkey else None)
        self.root.attributes("-alpha", self.prefs.opacity / 100)
        self.root.attributes("-topmost", self.prefs.topmost)
        self.set_position()
        self.render_pins()
        if self.prefs.alerts:
            if not self.alert_button.winfo_manager():
                self.alert_button.pack(side="left", padx=3)
        else:
            self.alert_button.pack_forget()
        self.message(self.settings_message(), warning=self.prefs.hotkey and not self.events.registered)

    def set_position(self) -> None:
        vertical, horizontal = self.prefs.position.split("-")
        width = self.width if self.expanded else round(self.width * 258 / 330)
        self.root.geometry(f"{width}x{self.root.winfo_reqheight()}"
                           f"{'-' if horizontal == 'right' else '+'}20"
                           f"{'-' if vertical == 'bottom' else '+'}40")

    def fit(self) -> None:
        self.root.update_idletasks()
        self.set_position()

    def render_pins(self) -> None:
        for child in self.pins.winfo_children():
            child.destroy()
        columns = self.prefs.defaults[: self.prefs.limit]
        for index in range(4):
            self.pins.columnconfigure(index, weight=int(index < len(columns)), uniform="pulse-pin")
        for index, key in enumerate(columns):
            if key in self.prefs.custom:
                label = self.prefs.custom[key]["label"]
            else:
                label = SHORTCUTS[key]
            button = self._button(self.pins, label, lambda item=key: self.run_shortcut(item))
            button.configure(wraplength=max(38, (self.width - 30) // min(len(columns), 4) - 13), padx=4)
            button.grid(row=index // 4, column=index % 4, sticky="nsew", padx=1, pady=1)

    def toggle(self) -> None:
        self.expanded = not self.expanded
        if self.expanded:
            self.detail.pack(fill="x", before=self.status_box)
            self.collapse.configure(text="접기")
            self.refresh()
        else:
            self.detail.pack_forget()
            self.collapse.configure(text="펼치기")
        self.fit()

    def escape(self, _event=None) -> str:
        invoker, self.invoker = self.invoker, None
        if invoker:
            if (invoker.target and not invoker.invalid and window_identity(invoker.target.hwnd) == invoker.target
                    and invoker.restore(self.hwnd) is False):
                self.message("이전 창으로 돌아갈 수 없어요.", warning=True)
            invoker.close()
        if self.expanded:
            self.toggle()
        return "break"

    def open_memo(self, *, activate=False) -> None:
        if self.memo:
            return
        try:
            draft = self.store.load(now_seoul())
        except UI_FAILURES:
            self.message("이 PC의 초안을 열 수 없어요.", warning=True)
            return
        focus, self.invoker = self.invoker, None
        window = tk.Toplevel(self.root)
        window.attributes("-topmost", self.prefs.topmost)
        self.memo = window

        def clear(event):
            if event.widget is window:
                self.memo = None
                self.memo_editor = None
                if focus:
                    focus.close()

        window.bind("<Destroy>", clear)
        editor = QuickMemo(window, focus, self.store, self.client, draft)
        self.memo_editor = editor
        editor.position(self.prefs.position)
        window.lift()
        if activate:
            _activate(editor.hwnd)

    def in_background(self, name: str, work, finish) -> None:
        if name in self.pending:
            return
        self.pending.add(name)

        def run() -> None:
            try:
                self.results.put((name, finish, work()))
            except UI_FAILURES as error:
                self.results.put((name, finish, error))

        Thread(target=run, daemon=True).start()

    def poll(self) -> None:
        try:
            while True:
                name, finish, result = self.results.get_nowait()
                self.pending.remove(name)
                finish(result)
        except Empty:
            pass
        self.poll_timer = self.root.after(40, self.poll)

    def periodic_refresh(self) -> None:
        if self.expanded or self.prefs.alerts:
            self.refresh()
        self.refresh_timer = self.root.after(30_000, self.periodic_refresh)

    def refresh(self) -> None:
        profile, alerts, alert_epoch = self.prefs.profile, self.prefs.alerts, self.alert_epoch

        def finish(result):
            if alert_epoch != self.alert_epoch:
                self.refresh()
                return
            if isinstance(result, Exception):
                self.catalog_active = False
                self.message("MI Planner에 연결할 수 없어요.", warning=True)
            else:
                self.catalog, self.catalog_active = result, True
                if alerts:
                    self.notify_alerts(result["alerts"])
            if self.mode != "search":
                self.render_panel()

        self.in_background("catalog", lambda: self.client.catalog(self.store.source, profile, alerts), finish)

    def open_target(self, target: dict) -> None:
        if "open" in self.pending:
            return
        self.release_invoker()
        self.message("MI Planner에서 확인 중…")
        profile = self.prefs.profile

        def work():
            url = self.client.browser_target(self.store.source, profile, target)
            if not webbrowser.open(url, new=2):
                raise OSError("browser launch failed")

        def finish(result):
            if isinstance(result, SubmitError):
                self.message(str(result), warning=True)
                self.refresh()
            elif isinstance(result, Exception):
                self.message("MI Planner를 열지 못했어요.", warning=True)
            else:
                self.message(self.settings_message())
                self.root.after_cancel(self.refresh_timer)
                self.refresh_timer = self.root.after(1600, self.periodic_refresh)

        self.in_background("open", work, finish)

    def run_shortcut(self, key: str) -> None:
        if key == "memo":
            self.open_memo()
        elif key in {"recent", "search"}:
            self.switch(key)
        elif key == "back":
            recent = next((item for item in self.catalog["recent"] if item["kind"] != "unavailable"), None)
            if self.catalog_active and recent:
                self.open_target(recent)
            else:
                self.switch("recent")
        elif key == "home" and not self.catalog["paired"]:
            self.open_target({"kind": "connect"})
        elif key in self.prefs.custom:
            self.open_target(self.prefs.custom[key])
        else:
            self.open_target({"kind": key})

    def switch(self, mode: str) -> None:
        self.mode = mode
        self.render_panel()
        if mode != "search":
            self.refresh()

    def card(self, parent, label: str, hint: str, callback=None, *, severity=0) -> None:
        frame = tk.Frame(parent, bg=BG, padx=6, pady=3)
        frame.pack(fill="x", pady=2)
        if severity:
            accent = "#ff9e9e" if severity >= 2 else "#ffd094"
            tk.Frame(frame, bg=accent, width=3).pack(side="left", fill="y", padx=(0, 6))
        label = label if len(label) <= 58 else label[:55] + "…"
        if callback:
            button = self._button(frame, label, callback)
            button.configure(anchor="w", wraplength=self.width - 62, padx=2, bg=BG)
            button.pack(fill="x")
        else:
            self._label(frame, label, color=MUTED, wrap=self.width - 54).pack(fill="x")
        if hint:
            self._label(frame, hint, color=WARN if severity else MUTED, size=9, wrap=self.width - 54).pack(fill="x")

    def render_panel(self) -> None:
        offset = self.alert_canvas.yview()[0] if self.alert_canvas else 0
        self.alert_canvas = None
        for child in self.panel.winfo_children():
            child.destroy()
        if self.mode == "search":
            self.search_panel()
        elif self.mode == "recent":
            self._label(self.panel, "최근 작업", bold=True).pack(fill="x", pady=(2, 4))
            if not self.catalog["paired"]:
                self._button(self.panel, "브라우저 연결", lambda: self.open_target({"kind": "connect"})).pack(anchor="w")
            if self.catalog_active:
                for entry in self.catalog["recent"][:6]:
                    disabled = entry["kind"] == "unavailable"
                    self.card(self.panel, entry["label"], entry.get("message", ""),
                              None if disabled else lambda item=entry: self.open_target(item))
                if self.catalog["paired"] and not self.catalog["recent"]:
                    self._label(self.panel, "아직 확인된 최근 작업이 없어요.", color=MUTED, size=9).pack(fill="x")
        elif self.prefs.alerts:
            self.alert_panel(offset)
        else:
            self.panel.pack_forget()
        if (self.mode != "alerts" or self.prefs.alerts) and not self.panel.winfo_manager():
            self.panel.pack(fill="x")
        self.fit()

    def alert_panel(self, offset: float) -> None:
        items = self.catalog["alerts"] if self.catalog_active else []
        header = tk.Frame(self.panel, bg=FIELD)
        header.pack(fill="x")
        self._label(header, "알림", bold=True).pack(side="left")
        for source, label in (("evaluation", "평가"), ("all", "전체")):
            self._button(header, label, lambda key=source: self.select_alert_source(key),
                         accent=self.alert_filter == source).pack(side="right", padx=(4, 0))
        urgent = sum(item["severity"] >= 2 for item in items)
        if self.catalog_active:
            self._label(self.panel, f"전체 {len(items)}  ·  조치 필요 {urgent}  ·  대기 확인 {len(items) - urgent}",
                        color=MUTED, size=9).pack(fill="x", pady=(4, 2))
            if not self.catalog["paired"]:
                self._button(self.panel, "브라우저 연결", lambda: self.open_target({"kind": "connect"})).pack(anchor="w")
            if not items:
                self._label(self.panel, "확인할 평가 알림이 없어요.", color=MUTED, size=9).pack(fill="x")
        self._label(self.panel, "Lot Watch 미연결", color=MUTED, size=9).pack(fill="x", pady=(2, 0))
        if not items:
            return
        container = tk.Frame(self.panel, bg=FIELD)
        container.pack(fill="x", pady=(3, 0))
        canvas = tk.Canvas(container, bg=FIELD, highlightthickness=0, width=1)
        self.alert_canvas = canvas
        scrollbar = ttk.Scrollbar(container, orient="vertical", command=canvas.yview)
        canvas.configure(yscrollcommand=scrollbar.set)
        canvas.pack(side="left", fill="x", expand=True)
        cards = tk.Frame(canvas, bg=FIELD)
        embedded = canvas.create_window(0, 0, anchor="nw", window=cards)
        canvas.bind("<Configure>", lambda event: canvas.itemconfigure(embedded, width=event.width))
        cards.bind("<Configure>", lambda _: canvas.configure(scrollregion=canvas.bbox("all")))
        for item in items:
            status = "조치 필요" if item["severity"] >= 2 else "대기 확인"
            hint = f"{warning_cell(item)}\n{status} · {item['stage']} · {item['age']:g}시간 대기"
            self.card(cards, item["label"], hint, lambda entry=item: self.open_target(entry),
                      severity=item["severity"])
        canvas.update_idletasks()
        natural_height = cards.winfo_reqheight()
        max_height = round(240 * self.width / 330)
        canvas.configure(height=min(natural_height, max_height), scrollregion=canvas.bbox("all"))
        if natural_height > max_height:
            scrollbar.pack(side="right", fill="y")
        canvas.yview_moveto(offset)

        def scroll(event):
            canvas.yview_scroll(-int(event.delta / 120), "units")
            return "break"

        for frame in cards.winfo_children():
            frame.bind("<MouseWheel>", scroll)
            for widget in frame.winfo_children():
                widget.bind("<MouseWheel>", scroll)
        canvas.bind("<MouseWheel>", scroll)

    def select_alert_source(self, source: str) -> None:
        self.alert_filter = source
        self.render_panel()

    def close_toast(self) -> None:
        if self.toast_timer is not None:
            self.root.after_cancel(self.toast_timer)
            self.toast_timer = None
        if self.toast:
            self.toast.destroy()
            self.toast = None

    def notify_alerts(self, items: list[dict]) -> None:
        current = {warning_identity(item): item for item in items}
        if self.seen_alerts is None:
            self.seen_alerts = set(current)
            return
        self.alert_queue.extend(item for identity, item in current.items() if identity not in self.seen_alerts)
        self.seen_alerts.update(current)
        self.show_next_toast()

    def show_next_toast(self) -> None:
        if self.toast or not self.alert_queue or not self.prefs.alerts:
            return
        item = self.alert_queue.popleft()
        window = tk.Toplevel(self.root, takefocus=False)
        window.withdraw()
        window.overrideredirect(True)
        window.attributes("-topmost", self.prefs.topmost)
        window.configure(bg=FIELD, padx=11, pady=8, highlightbackground=ACCENT, highlightthickness=1)
        status = "조치 필요" if item["severity"] >= 2 else "대기 확인"
        self._label(window, f"평가 알림 · {status}", bold=True).pack(fill="x")
        self._label(window, f"{item['label']}\n{warning_cell(item)}", color=WARN, size=9,
                    wrap=self.width - 38).pack(fill="x", pady=(3, 0))
        window.update_idletasks()
        offset = self.root.winfo_height() + 47
        vertical, horizontal = self.prefs.position.split("-")
        window.geometry(f"{self.width}x{window.winfo_reqheight()}"
                        f"{'-' if horizontal == 'right' else '+'}20"
                        f"{'-' if vertical == 'bottom' else '+'}{offset}")
        if not prevent_activation(ancestor(window.winfo_id(), 2)):
            window.destroy()
            self.alert_queue.clear()
            return
        self.toast = window
        window.deiconify()
        self.toast_timer = self.root.after(3500, self.advance_toast)

    def advance_toast(self) -> None:
        self.toast_timer = None
        self.close_toast()
        self.show_next_toast()

    def search_panel(self) -> None:
        self._label(self.panel, "명령 또는 노트 검색", bold=True).pack(fill="x", pady=(2, 4))
        query = tk.StringVar(self.panel)
        text = tk.Entry(self.panel, textvariable=query, bg=BG, fg=TEXT, insertbackground=TEXT,
                        font=("Malgun Gothic", 10), relief="flat")
        text.pack(fill="x", ipady=4)
        rows = tk.Frame(self.panel, bg=FIELD)
        rows.pack(fill="x", pady=4)
        results = tk.Listbox(rows, bg=BG, fg=TEXT, selectbackground=ACCENT, selectforeground=FIELD,
                             relief="flat", height=5, exportselection=False, highlightthickness=1,
                             highlightcolor=ACCENT, font=("Malgun Gothic", 10))
        scrollbar = ttk.Scrollbar(rows, orient="vertical", command=results.yview)
        results.configure(yscrollcommand=scrollbar.set)
        results.pack(side="left", fill="x", expand=True)
        scrollbar.pack(side="right", fill="y")
        hint = self._label(self.panel, "", color=MUTED, size=9)
        hint.pack(fill="x")
        choices: list[tuple[str, str | dict]] = []
        commands = {key: label for key, label in SHORTCUTS.items() if key != "search"}
        if self.prefs.alerts:
            commands["alerts"] = "평가 알림"
        revision = 0
        timer = None
        busy = False

        def draw(notes=(), status="↑↓ 선택 · Enter 실행"):
            selected = results.curselection()
            previous = choices[selected[0]] if selected else None
            term = query.get().strip().casefold()
            choices[:] = [(label, key) for key, label in commands.items()
                          if term in label.casefold() or term in key]
            choices.extend((f"노트 · {item['label']}", item) for item in notes)
            results.delete(0, "end")
            for label, _ in choices:
                results.insert("end", label)
            if choices:
                index = choices.index(previous) if previous in choices else 0
                results.selection_set(index)
                results.activate(index)
                results.see(index)
            hint.configure(text=status)

        def lookup():
            nonlocal busy, timer
            timer = None
            term, requested = query.get().strip(), revision
            if busy or not term or len(term) > 250:
                return
            busy = True

            def finish(value):
                nonlocal busy
                if not text.winfo_exists():
                    return
                busy = False
                if revision != requested:
                    if timer is None:
                        lookup()
                elif isinstance(value, Exception):
                    draw(status="노트 검색을 완료하지 못했어요.")
                else:
                    draw(value, "↑↓ 선택 · Enter 실행" if choices or value else "일치하는 명령이나 노트가 없어요.")

            self.in_background(f"search:{text}", lambda: self.client.search(self.store.source, term), finish)

        def update(*_):
            nonlocal revision, timer
            revision += 1
            cancel_lookup()
            term = query.get().strip()
            if 0 < len(term) <= 250:
                draw(status="노트 검색 중…")
                timer = text.after(180, lookup)
            elif term:
                draw(status="검색어를 250자 이내로 입력해 주세요.")
            else:
                draw([item for item in self.catalog["recent"] if item["kind"] == "note"] if self.catalog_active else ())

        def cancel_lookup(_event=None):
            nonlocal timer
            if timer is not None:
                text.after_cancel(timer)
                timer = None

        def move(offset):
            if choices:
                selected = results.curselection()
                index = ((selected[0] if selected else 0) + offset) % len(choices)
                results.selection_clear(0, "end")
                results.selection_set(index)
                results.activate(index)
                results.see(index)
            return "break"

        def run(_event=None):
            selected = results.curselection()
            if selected:
                target = choices[selected[0]][1]
                if target == "alerts":
                    self.switch("alerts")
                elif isinstance(target, str):
                    self.run_shortcut(target)
                else:
                    self.open_target(target)
            elif timer is not None:
                cancel_lookup()
                lookup()
            return "break"

        query.trace_add("write", update)
        text.bind("<Destroy>", cancel_lookup)
        text.bind("<Up>", lambda _: move(-1))
        text.bind("<Down>", lambda _: move(1))
        text.bind("<Return>", run)
        results.bind("<Return>", run)
        results.bind("<Double-Button-1>", run)
        update()
        text.focus_set()

    def open_preferences(self) -> None:
        if self.preferences:
            return
        window = tk.Toplevel(self.root)
        self.preferences = window
        window.title("MI Pulse · 설정")
        window.configure(bg=BG, padx=12, pady=9)
        window.transient(self.root)
        window.resizable(False, False)
        window.protocol("WM_DELETE_WINDOW", window.destroy)
        window.bind("<Escape>", lambda _: window.destroy())

        def removed(event):
            if event.widget is window:
                self.preferences = None

        window.bind("<Destroy>", removed)
        status = self._label(window, self.settings_message(), color=MUTED, size=9, wrap=295)
        pins = tk.Listbox(window, selectmode="single", height=6, width=32, exportselection=False,
                          bg=FIELD, fg=TEXT, selectbackground="#486c91", highlightthickness=1,
                          highlightcolor=ACCENT, font=("Malgun Gothic", 10), relief="flat")
        self._label(window, "바로가기와 순서", bold=True).pack(fill="x")
        pins.pack(fill="x", pady=4)

        def label(key):
            return SHORTCUTS[key] if key in SHORTCUTS else self.prefs.custom[key]["label"]

        def draw(index=None):
            pins.delete(0, "end")
            for key in self.prefs.defaults:
                pins.insert("end", label(key))
            if index is not None:
                pins.selection_set(index)

        def persist() -> None:
            try:
                self.prefs.save(self.settings_path)
            except OSError:
                status.configure(text="이 PC에 설정을 저장할 수 없어요.", fg=WARN)
                return
            self.apply_preferences()
            self.render_panel()
            self.refresh()
            status.configure(text=self.settings_message(), fg=MUTED)

        def move(offset):
            current = pins.curselection()
            if not current:
                return
            index, last = current[0], len(self.prefs.defaults) - 1
            other = index + offset
            if offset and 0 <= other <= last:
                self.prefs.defaults[index], self.prefs.defaults[other] = self.prefs.defaults[other], self.prefs.defaults[index]
                draw(other)
            elif not offset:
                key = self.prefs.defaults.pop(index)
                self.prefs.custom.pop(key, None)
                draw(min(index, last - 1) if last else None)
            persist()

        sort = tk.Frame(window, bg=BG)
        sort.pack(fill="x")
        for name, offset in (("위로", -1), ("아래로", 1), ("빼기", 0)):
            self._button(sort, name, lambda delta=offset: move(delta)).pack(side="left", padx=2)
        add = ttk.Combobox(window, state="readonly", values=list(SHORTCUTS.values()), width=27)
        add.set("기본 바로가기 추가")
        add.pack(fill="x", pady=4)

        def add_default(_event):
            key = list(SHORTCUTS)[add.current()]
            if key not in self.prefs.defaults:
                self.prefs.defaults.append(key)
                draw(len(self.prefs.defaults) - 1)
                persist()

        add.bind("<<ComboboxSelected>>", add_default)
        notes = [item for item in self.catalog["recent"] if item["kind"] == "note"] if self.catalog_active else []
        custom = ttk.Combobox(window, state="readonly", values=[note["label"] for note in notes], width=27)
        custom.set("최근 노트를 바로가기로 추가")
        custom.pack(fill="x", pady=4)
        if not notes:
            custom.configure(state="disabled")

        def add_custom(_event):
            note = notes[custom.current()]
            if not any(item.get("page_uid") == note.get("page_uid") and item["path"] == note["path"]
                       and item.get("created") == note.get("created") for item in self.prefs.custom.values()):
                key = "note-" + uuid4().hex
                self.prefs.custom[key] = note
                self.prefs.defaults.append(key)
                draw(len(self.prefs.defaults) - 1)
                persist()

        custom.bind("<<ComboboxSelected>>", add_custom)
        appearance = tk.Frame(window, bg=BG)
        appearance.pack(fill="x", pady=6)
        self._label(appearance, "표시 수").grid(row=0, column=0, sticky="w")
        count = ttk.Combobox(appearance, state="readonly", values=list(range(1, 7)), width=4)
        count.set(str(self.prefs.limit))
        count.grid(row=0, column=1, sticky="w", padx=4)
        self._label(appearance, "위치").grid(row=1, column=0, sticky="w")
        position = ttk.Combobox(appearance, state="readonly", values=list(POSITIONS.values()), width=12)
        position.set(POSITIONS[self.prefs.position])
        position.grid(row=1, column=1, sticky="w", padx=4, pady=3)
        self._label(appearance, "불투명도").grid(row=2, column=0, sticky="w")
        opacity = ttk.Combobox(appearance, state="readonly", values=[75, 80, 85, 90, 95, 100], width=5)
        opacity.set(str(self.prefs.opacity))
        opacity.grid(row=2, column=1, sticky="w", padx=4)

        def change_appearance(_event):
            self.prefs.limit = int(count.get())
            self.prefs.position = list(POSITIONS)[position.current()]
            self.prefs.opacity = int(opacity.get())
            persist()

        for control in (count, position, opacity):
            control.bind("<<ComboboxSelected>>", change_appearance)
        toggles = []
        for key, title in (("topmost", "항상 위"), ("alerts", "평가 알림 표시"), ("hotkey", "전역 키로 빠른 메모")):
            value = tk.BooleanVar(window, getattr(self.prefs, key))
            toggles.append(value)

            def change_toggle(attribute=key, setting=value):
                setattr(self.prefs, attribute, setting.get())
                persist()

            tk.Checkbutton(window, text=title, command=change_toggle, variable=value, fg=TEXT, bg=BG,
                           activebackground=BG, activeforeground=TEXT, selectcolor=FIELD,
                           font=("Malgun Gothic", 10)).pack(anchor="w")
        hotkey = ttk.Combobox(window, state="readonly", values=list(HOTKEYS), width=18)
        hotkey.set(self.prefs.key)
        hotkey.pack(anchor="w", pady=2)

        def change_key(_event):
            self.prefs.key = hotkey.get()
            persist()

        hotkey.bind("<<ComboboxSelected>>", change_key)
        self._label(window, "전역 키는 한글 입력기, 웹 Dock 및 Excel 열 선택과 충돌할 수 있어요.",
                    color=MUTED, size=9, wrap=295).pack(fill="x", pady=3)
        status.pack(fill="x", pady=(0, 5))
        self._button(window, "MI Planner 브라우저 연결", lambda: self.open_target({"kind": "connect"})).pack(anchor="w")
        draw()

    def close_for_server(self) -> bool:
        if self.memo:
            # The append worker starts only after the pending receipt key has been saved.
            if not self.memo_editor._persist_edit():
                return False
            if self.memo_editor.after_id:
                self.memo.after_cancel(self.memo_editor.after_id)
            self.memo.destroy()
        self.close()
        return True

    def close(self) -> None:
        if self.memo:
            return
        self.release_invoker()
        self.close_toast()
        self.events.close()
        for timer in (self.fit_timer, self.poll_timer, self.refresh_timer):
            if timer:
                self.root.after_cancel(timer)
        self.root.destroy()
