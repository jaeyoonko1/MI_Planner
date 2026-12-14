"""Measure V-071 through Chromium and the real local API with synthetic data."""

import json
from pathlib import Path
from socket import socket
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep
from urllib.parse import parse_qs, urlsplit

import uvicorn
from playwright.sync_api import Page, expect, sync_playwright

from app import db
from app.main import create_app
from app.repositories import tasks
from app.vault import Vault


def seed(database: Path, vault: Vault) -> Path:
    conn = db.connect(database)
    try:
        with conn:
            for i in range(1, 2001):
                note = {1: "mirror-only", 2000: "standalone-marker"}.get(i, "")
                tasks.insert(conn, {"title": f"synthetic-{i}", "note": note})
            for i in range(1, 202):
                marker = {1: "primary-marker", 201: "aux-marker"}.get(i, "")
                path = vault.create("", f"sample-{i}", content="synthetic content " * 120 + marker)["path"]
                uid = f"sample-uid-{i}"
                vault.set_meta(path, page_uid=uid)
                primary = i <= 200
                tid = i if primary else 1
                conn.execute("INSERT INTO issue_page_links VALUES(?,?,?,?,?,?)", (tid, uid, path, i, "sample", primary))
                if primary:
                    conn.execute("UPDATE tasks SET page_path=?,default_page_uid=? WHERE id=?", (path, uid, tid))
        return vault.root / path / "index.md"
    finally:
        conn.close()


def check(page: Page, base: str, extra: Path) -> None:
    page.goto(base + "/#/structure")
    rows = page.locator(".srows .srow")
    expect(rows).to_have_count(2000)
    field = page.get_by_role("searchbox", name="구조 전체 검색")
    calls = []
    timings = []

    def record(request):
        url = urlsplit(request.url)
        if url.path.startswith("/api/"):
            calls.append((url.path, parse_qs(url.query).get("q"), round(request.timing["responseEnd"])))

    page.on("requestfinished", record)
    field.evaluate("""input => {
        const status = document.querySelector(".worksheet-controls .slive");
        let start;
        input.addEventListener("input", () => { start = performance.now(); });
        new MutationObserver(() => {
            if (!status.textContent) input.dataset.elapsed = Math.round(performance.now() - start);
        }).observe(status, {childList: true});
    }""")

    def query(term: str, expected: list[str], *, rapid: bool = False) -> None:
        if rapid:
            field.fill(term[:1])
            field.fill(term[:3])
        field.fill(term)
        expect(page.locator(".worksheet-controls .slive")).to_be_empty()
        expect(rows).to_have_count(len(expected))
        assert rows.evaluate_all("rows => rows.map(r => r.dataset.id)") == expected
        timings.append((term, int(field.get_attribute("data-elapsed"))))

    query("aux-marker", ["i1"], rapid=True)
    query("primary-marker", ["i1"])
    extra.write_text("new-marker", encoding="utf-8")
    query("aux-marker", [])
    query("new-marker", ["i1"])
    query("standalone-marker", ["i2000"])
    query("mirror-only", [])
    assert [(path, q) for path, q, _ in calls] == [("/api/todos", [term]) for term, _ in timings]
    print(json.dumps({"issues": 2000, "pages": 201, "http_ms": calls, "input_to_rows_ms": timings}))

    field.fill("")
    picker = page.locator(".worksheet-controls details")
    picker.locator("summary").click()
    picker.get_by_label("번호", exact=True).check()
    picker.locator("summary").click()
    header = page.locator(".shead")
    header.locator('[data-column="id"]').drag_to(header.locator('[data-column="title"]'))
    first = header.locator("button").first
    expect(first).to_have_attribute("data-column", "id")
    first.click(button="right")
    page.get_by_role("textbox", name="번호 포함").fill("#2000")
    page.locator(".worksheet-filter-editor button").click()
    expect(rows).to_have_count(1)
    expect(rows.first.locator(":scope > *").first).to_have_text("#2000")
    page.locator(".worksheet-filters button").click()
    expect(rows).to_have_count(2000)
    picker.locator("summary").click()
    picker.get_by_label("번호", exact=True).uncheck()
    picker.get_by_label("번호", exact=True).check()
    picker.locator("summary").click()
    expect(first).to_have_attribute("data-column", "id")
    tabs = page.locator(".tabsw")
    tabs.get_by_text("저장 보기", exact=True).click()
    tabs.get_by_text("이슈 구조", exact=True).click()
    expect(first).to_have_attribute("data-column", "id")
    page.reload()
    expect(first).to_have_attribute("data-column", "title")
    expect(header.locator('[data-column="id"]')).to_have_count(0)


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, socket() as sock, sync_playwright() as pw:
        root = Path(tmp)
        database = root / "test.db"
        app = create_app(database, root / "vault")
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="error"))
        thread = Thread(target=server.run, kwargs={"sockets": [sock]})
        thread.start()
        try:
            deadline = monotonic() + 10
            while not server.started:
                if not thread.is_alive() or monotonic() >= deadline:
                    raise RuntimeError("Synthetic server failed to start")
                sleep(0.02)
            extra = seed(database, app.state.vault)
            browser = pw.chromium.launch(channel="msedge", args=["--disable-background-networking"])
            try:
                check(browser.new_page(), f"http://127.0.0.1:{sock.getsockname()[1]}", extra)
                conn = db.connect(database)
                try:
                    assert conn.execute("SELECT note FROM tasks WHERE id=1").fetchone()[0] == "mirror-only"
                finally:
                    conn.close()
            finally:
                browser.close()
        finally:
            server.should_exit = True
            thread.join()
