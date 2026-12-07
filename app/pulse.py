"""Windows Pulse. Start with `pythonw -m app.pulse`."""
from __future__ import annotations

import argparse
import errno
import logging
import os
from dataclasses import asdict, replace
from http.client import HTTPException
from pathlib import Path
from queue import Empty, SimpleQueue
from threading import Thread

from app import db
from app.journal_pulse import MAX_MEMO
from app.pulse_client import Draft, DraftStore, PulseClient, SubmitError, mark_pending
from app.vault import DEFAULT_VAULT_PATH

try:
    import tkinter as tk
except ImportError:
    tk = None  # Only the pre-restoration Windows smoke fixtures use Tk.

BG = "#22344c"
FIELD = "#192a40"
TEXT = "#f6f8ff"
MUTED = "#c5d9ef"
ACCENT = "#bde2ff"
WARN = "#ffe0a6"


class MemoSession:
    def __init__(self, root, store: DraftStore, client: PulseClient, draft: Draft) -> None:
        self.root, self.store, self.client, self.draft = root, store, client, draft
        self.preview: dict | None = None
        self.retry_ready = False
        self.busy = False
        self.saved = False
        self.unwritten = False
        self.results = SimpleQueue()
        self.after_id: str | None = None

    def _persist_edit(self) -> bool:
        if self.draft.pending or self.saved:
            return True
        text = self._value()
        if text == self.draft.text and not self.unwritten:
            return True
        updated = replace(self.draft, text=text)
        try:
            if text.strip():
                self.store.save(updated)
            else:
                self.store.clear()
        except OSError:
            self.unwritten = True
            self._status("이 PC에 초안을 저장할 수 없어요. 다시 시도해 주세요.", warning=True)
            return False
        self.draft, self.unwritten = updated, False
        if not self.busy:
            self._status("이 PC에 초안을 보관했어요." if text.strip() else "")
        return True

    def action(self, _event=None) -> str:
        if self.saved:
            self.dismiss()
        elif not self.busy and self._persist_edit():
            if self.draft.pending and not self.retry_ready:
                self._start("receipt")
            elif self.preview is None:
                self._start("preview")
            elif not self.draft.text.strip() or len(self.draft.text) > MAX_MEMO:
                self._status(f"메모를 1~{MAX_MEMO:,}자로 입력해 주세요.", warning=True)
            else:
                try:
                    self.draft = mark_pending(self.store, self.draft, True)
                except OSError:
                    self._status("이 PC에 초안을 저장할 수 없어요. 다시 시도해 주세요.", warning=True)
                else:
                    self.retry_ready = False
                    self._focus_action()
                    self._start("append")
        return "break"

    def _start(self, operation: str) -> None:
        draft = self.draft
        revision = self.preview["revision"] if self.preview is not None else None
        self.busy = True
        self._controls()
        self._status("저장 중…" if operation == "append" else "일지 확인 중…")

        def work() -> None:
            try:
                if operation == "append":
                    result = self.client.append(draft, revision)
                elif operation == "receipt":
                    receipt = self.client.receipt(draft)
                    result = (receipt, None if receipt else self.client.preview(draft))
                else:
                    result = self.client.preview(draft)
            except (OSError, ValueError, KeyError, TypeError, HTTPException, SubmitError) as error:
                result = error
            self.results.put((operation, result))

        Thread(target=work, daemon=True).start()
        self.after_id = self.root.after(30, self._complete)

    def _complete(self) -> None:
        self.after_id = None
        try:
            operation, result = self.results.get_nowait()
        except Empty:
            self.after_id = self.root.after(30, self._complete)
            return
        self.busy = False
        if isinstance(result, SubmitError) and result.status == 409 and "latest" in result.detail:
            self._show_preview(result.detail["latest"])
            self.retry_ready = True
            self._status("일지가 바뀌었어요. 위 원문을 확인하고 다시 추가해 주세요.", warning=True)
        elif isinstance(result, SubmitError) and result.status == 412:
            self._show_preview(None)
            self._status("메모를 시작한 보관함에 다시 연결해 주세요.", warning=True)
        elif isinstance(result, SubmitError) and operation == "append" and result.status == 400:
            try:
                self.draft = mark_pending(self.store, self.draft, False)
            except OSError:
                self._status("이 PC의 초안을 수정할 수 없어요.", warning=True)
            else:
                self._status(str(result), warning=True)
        elif isinstance(result, Exception):
            self._show_preview(None)
            message = ("저장 여부를 확인할 수 없어요. 다시 확인해 주세요." if self.draft.pending else
                       "일지에 연결할 수 없어요. 초안은 이 PC에 보관돼요.")
            self._status(message, warning=True)
        elif operation == "preview":
            self._show_preview(result)
            self._status("Ctrl+Enter로 이 날짜에 메모를 추가합니다.")
        elif operation == "receipt" and result[0] is None:
            self._show_preview(result[1])
            self.retry_ready = True
            self._status("저장 기록이 없어요. 위 원문을 확인하고 다시 추가해 주세요.", warning=True)
        else:
            receipt = result[0] if operation == "receipt" else result
            if self.draft.matches(receipt):
                try:
                    self.store.clear()
                except OSError:
                    self._status("일지에 저장했어요. 초안 정리를 다시 시도해 주세요.", warning=True)
                else:
                    self.saved = True
                    self._status("일지에 메모를 추가했어요.")
                    self._controls()
                    self.after_id = self.root.after(220, self.dismiss)
                    return
            else:
                self._status("이 메모의 저장을 확인할 수 없어요.", warning=True)
        self._controls()


class QuickMemo(MemoSession):
    def __init__(self, root: tk.Tk | tk.Toplevel, focus, store: DraftStore, client: PulseClient, draft: Draft) -> None:
        from app.pulse_windows import ancestor

        super().__init__(root, store, client, draft)
        self.focus = focus
        root.title("MI Pulse · 빠른 메모")
        root.configure(bg=BG)
        root.resizable(False, False)
        self.scale = root.winfo_fpixels("1i") / 96
        width = round(330 * self.scale)
        self.position("top-right")
        root.columnconfigure(0, weight=1)
        root.rowconfigure(4, weight=1)
        root.protocol("WM_DELETE_WINDOW", self.dismiss)
        root.bind("<Escape>", self.dismiss)

        self._label("MI Pulse   ·   빠른 메모", TEXT, 13, bold=True).grid(row=0, sticky="w", padx=14, pady=(13, 3))
        self._label(f"{draft.day}  ·  서울 일지", MUTED, 9).grid(row=1, sticky="w", padx=14)
        self._label("저장된 일지", MUTED, 9).grid(row=2, sticky="w", padx=14, pady=(9, 2))
        self.original = self._text(2, MUTED)
        self.original.grid(row=3, sticky="ew", padx=14)
        self._show_preview(None)
        self.editor = self._text(4, TEXT, border=ACCENT)
        self.editor.grid(row=4, sticky="nsew", padx=14, pady=(9, 0))
        self.editor.insert("1.0", draft.text)
        self.editor.edit_modified(False)
        self.editor.bind("<<Modified>>", self._input)
        self.editor.bind("<Control-Return>", self.action)
        root.bind("<Control-Return>", self.action)
        self.status = self._label("", MUTED, 9, wrap=width - 28)
        self.status.grid(row=5, sticky="ew", padx=14, pady=(6, 3))
        footer = tk.Frame(root, bg=BG)
        footer.grid(row=6, sticky="ew", padx=14, pady=(0, 12))
        self._label("Ctrl+Enter  ·  Esc", MUTED, 9, parent=footer).pack(side="left")
        self.button = tk.Button(footer, command=self.action, bg=ACCENT, fg=FIELD,
                                activebackground=TEXT, activeforeground=FIELD, disabledforeground="#53677c",
                                relief="flat", padx=12, pady=4, font=("Malgun Gothic", 10, "bold"),
                                highlightthickness=1, highlightbackground=BG, highlightcolor=TEXT)
        self.button.pack(side="right")

        root.update_idletasks()
        self.hwnd = ancestor(root.winfo_id(), 2)
        if self.focus:
            self.focus.monitor(self.hwnd)
        self._controls()
        if draft.pending:
            self._status("이전 메모의 저장 여부를 확인해 주세요.", warning=True)
            self.button.focus_set()
        else:
            self.editor.focus_set()
            self._start("preview")

    def position(self, position: str) -> None:
        vertical, horizontal = position.split("-")
        self.root.geometry(f"{round(330 * self.scale)}x{round(347 * self.scale)}"
                           f"{'-' if horizontal == 'right' else '+'}{round(24 * self.scale)}"
                           f"{'-' if vertical == 'bottom' else '+'}{round(40 * self.scale)}")

    def _label(self, text: str, color: str, size: int, *, bold=False, wrap=0, parent=None) -> tk.Label:
        weight = "bold" if bold else "normal"
        return tk.Label(parent or self.root, text=text, bg=BG, fg=color, font=("Malgun Gothic", size, weight),
                        anchor="w", justify="left", wraplength=wrap)

    def _text(self, height: int, color: str, *, border=FIELD) -> tk.Text:
        return tk.Text(self.root, height=height, width=1, bg=FIELD, fg=color, insertbackground=TEXT,
                       selectbackground="#496f99", selectforeground=TEXT, wrap="word", undo=height > 2,
                       padx=9, pady=6, relief="flat", font=("Malgun Gothic", 10),
                       highlightthickness=1, highlightbackground=FIELD, highlightcolor=border)

    def _status(self, message: str, *, warning=False) -> None:
        self.status.configure(text=message, fg=WARN if warning else MUTED)

    def _controls(self) -> None:
        self.editor.configure(state="disabled" if self.draft.pending or self.saved else "normal")
        label = "닫기" if self.saved else (
            "저장 확인" if self.draft.pending and not self.retry_ready else (
                "다시 연결" if self.preview is None else "일지에 추가"
            )
        )
        self.button.configure(text=label, state="disabled" if self.busy else "normal")

    def _show_preview(self, preview: dict | None) -> None:
        self.preview = preview
        self.original.configure(state="normal")
        self.original.delete("1.0", "end")
        self.original.insert("1.0", (preview["content"] or "저장된 내용이 없어요.") if preview else "확인 대기 중")
        self.original.configure(state="disabled")

    def _input(self, _event=None) -> None:
        if self.editor.edit_modified():
            self.editor.edit_modified(False)
            self._persist_edit()

    def _value(self) -> str:
        return self.editor.get("1.0", "end-1c")

    def _focus_action(self) -> None:
        self.button.focus_set()

    def dismiss(self, _event=None) -> str:
        if self._persist_edit():
            if self.focus and self.focus.restore(self.hwnd) is False:
                self._status("이전 창으로 돌아갈 수 없어요. Esc로 닫습니다.", warning=True)
            else:
                if self.after_id:
                    self.root.after_cancel(self.after_id)
                    self.after_id = None
                self.root.destroy()
        return "break"


def default_renderer_dir(root: Path) -> Path:
    vendor = root / "vendor"
    packaged = vendor / "pulse"
    if (packaged / "runtime").is_dir() or (vendor / "offline-package.json").is_file():
        return packaged
    return root / "native" / "pulse"


def main() -> int:
    if os.name != "nt":
        raise SystemExit("MI Pulse requires Windows")
    import msvcrt

    from app.pulse_overlay import READY_TIMEOUT, ROOT, Overlay
    from app.pulse_rendezvous import Scope, WidgetLink, write
    from app.pulse_windows import PulseLoop, foreground, notify_start_failure, window_identity

    parser = argparse.ArgumentParser(description="MI Pulse · 빠른 메모")
    parser.add_argument("--db", type=Path, default=db.DEFAULT_DB_PATH)
    parser.add_argument("--vault", type=Path, default=DEFAULT_VAULT_PATH)
    parser.add_argument("--port", type=int, default=8765, choices=range(1, 65536), metavar="PORT")
    parser.add_argument("--draft-dir", type=Path, default=Path(os.environ["LOCALAPPDATA"]) / "MI Planner" / "Pulse")
    parser.add_argument("--memo", action="store_true", help="캡슐 대신 빠른 메모 바로 열기")
    parser.add_argument("--managed-generation", help=argparse.SUPPRESS)
    parser.add_argument("--renderer-dir", type=Path, default=default_renderer_dir(ROOT),
                        help="Pulse Windows 렌더러 디렉터리")
    args = parser.parse_args()
    managed = args.managed_generation is not None
    try:
        scope = Scope(args.db, args.vault, args.port)
        store = DraftStore(args.draft_dir, scope.source)
        store.path.parent.mkdir(parents=True, exist_ok=True)
        with store.path.with_suffix(".lock").open("a+b") as lock:
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as error:
                if getattr(error, "winerror", None) != 33 and error.errno != errno.EACCES:
                    raise
                if managed:
                    return 2
                if args.memo:
                    caller = window_identity(foreground())
                    try:
                        if scope.request_memo(asdict(caller) if caller else None, wait=READY_TIMEOUT):
                            return 0
                        write(scope.path / "memo-request.json", state="busy",
                              message="같은 실행 범위에서 열린 Pulse를 확인하지 못했어요. 열린 창을 확인한 뒤 다시 실행해 주세요.")
                    except (OSError, ValueError):
                        logging.getLogger(__name__).exception("Could not route the duplicate Pulse memo request")
                    return 2
                notify_start_failure("이 보관함에 연결된 Pulse가 이미 열려 있어요.", error=False)
                return 2
            link = WidgetLink(scope, args.managed_generation)
            result = "failed"
            try:
                runtime = args.renderer_dir / "runtime"
                host = args.renderer_dir / "PulseWindow.exe"
                required = (host, args.renderer_dir / "WebView2Loader.dll",
                            args.renderer_dir / "Microsoft.Web.WebView2.Core.dll",
                            args.renderer_dir / "Microsoft.Web.WebView2.WinForms.dll")
                if not all(path.is_file() for path in required):
                    logging.getLogger(__name__).warning("Pulse host or WebView2 SDK files are missing")
                    if not managed:
                        notify_start_failure("MI Pulse 실행 파일이 빠져 있어요. Git 설치 파일 또는 오프라인 배포 파일을 복구해 주세요.")
                    return 6
                fixed_runtime = runtime.is_dir() or (ROOT / "vendor" / "offline-package.json").is_file()
                if fixed_runtime and not (runtime / "msedgewebview2.exe").is_file():
                    raise FileNotFoundError("MI Pulse packaged WebView2 Runtime is missing")
                if fixed_runtime:
                    from app.windows_bootstrap import SetupError, prepare_pulse_runtime

                    try:
                        prepare_pulse_runtime(runtime)
                    except SetupError as error:
                        raise PermissionError(str(error)) from error
                root = PulseLoop()
                overlay = Overlay(root, store, PulseClient(args.port), host.resolve(),
                                  runtime.resolve() if runtime.is_dir() else None, memo=args.memo, link=link)
                try:
                    root.mainloop()
                finally:
                    clean_tree = overlay.close()
                if overlay.normal_exit and clean_tree:
                    result = "exited"
                    return 0
                if overlay.error:
                    logging.getLogger(__name__).error("%s", overlay.error)
                    if not managed:
                        notify_start_failure(overlay.error)
                return overlay.exit_code
            finally:
                link.finish(result)
    except (OSError, ValueError, TypeError, RuntimeError) as error:
        logging.getLogger(__name__).exception("Pulse could not start")
        if not managed:
            notify_start_failure("Pulse를 시작할 수 없어요. 오프라인 배포 파일과 일지 보관함을 확인해 주세요.")
        if isinstance(error, FileExistsError):
            return 2
        if isinstance(error, PermissionError):
            return 4
        if isinstance(error, FileNotFoundError):
            return 3
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
