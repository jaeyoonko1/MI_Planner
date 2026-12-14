"""Exercise V-073 in a local Chromium profile with a temporary vault and database."""

import json
from pathlib import Path
from urllib.parse import unquote
from socket import socket
from tempfile import TemporaryDirectory
from threading import Thread

import uvicorn
from playwright.sync_api import Page, expect, sync_playwright

from app.main import create_app


def editor_round_trip(page: Page, selector: str) -> None:
    editor = page.locator(selector).first
    editor.click()
    page.keyboard.insert_text("abcd")
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("Shift+ArrowLeft")
    before = editor.inner_text()
    selected = page.evaluate("getSelection().toString()")
    assert selected == "c"
    editor.dispatch_event("keydown", {"key": "/", "ctrlKey": True, "isComposing": True})
    palette = page.locator("#search-palette")
    expect(palette).to_be_hidden()
    page.keyboard.press("Control+/")
    expect(palette).to_be_visible()
    if selector == ".le-view":
        # Model the row replacement performed after a normalized journal save.
        editor.locator(".le-line").first.evaluate("row => row.replaceWith(row.cloneNode(true))")
    page.keyboard.press("Escape")
    expect(editor).to_be_focused()
    assert editor.inner_text() == before
    assert page.evaluate("getSelection().toString()") == selected
    page.keyboard.press("/")
    expect(palette).to_be_hidden()
    assert "ab/d" in editor.inner_text()


def check(page: Page, base: str) -> None:
    api = page.request
    assert api.post(base + "/api/pages", data={"title": "sample note", "type": "note"}).ok
    task = api.post(base + "/api/todos", data={"title": "sample linked"}).json()
    assert api.post(f"{base}/api/todos/{task['id']}/page", data={}).ok
    assert api.post(base + "/api/todos", data={"title": "sample standalone"}).ok
    assert api.post(base + "/api/ppt/upload", params={"path": "sample note", "name": "sample.pptx"},
                    data=b"synthetic").ok
    page.goto(base + "/#/page/sample%20note")
    editor_round_trip(page, ".note-editor")
    page.goto(base + "/#/today")
    editor_round_trip(page, ".le-view")
    page.keyboard.insert_text(" sample")
    page.locator(".le-view").first.dblclick()
    editor_round_trip(page, ".le-sheet .le-view")
    page.keyboard.press("Escape")
    expect(page.locator(".le-sheet")).to_have_count(0)
    page.locator("#search-trigger").focus()
    page.keyboard.press("/")
    field = page.locator("#search-palette input")
    field.fill("sample")
    for group in ["일지", "첨부"]:
        expect(page.get_by_role("group", name=group, exact=True)).to_be_visible()
    for label in ["페이지", "할일 페이지", "이슈 상세"]:
        expect(page.locator(".search-kind").filter(has_text=label).first).to_be_visible()
    assert set(page.locator(".search-kind").all_text_contents()) == {"페이지", "할일 페이지", "이슈 상세"}
    page.keyboard.press("ArrowDown")
    expect(field).to_have_attribute("aria-activedescendant", "search-result-1")
    page.keyboard.press("Escape")
    page.keyboard.press("Control+k")
    expect(field).to_be_focused()
    expect(page.get_by_role("group", name="명령")).to_be_visible()
    field.fill("sample standalone")
    expect(page.get_by_role("option", name="이슈 상세 sample standalone", exact=False)).to_be_visible()
    page.keyboard.press("Enter")
    expect(page.locator("#insp")).to_be_visible()


def check_destinations(page: Page, base: str, vault: Path) -> None:
    api = page.request

    def create_page(title: str) -> str:
        response = api.post(base + "/api/pages", data={"title": title})
        assert response.ok
        return response.json()["path"]

    regular = create_page("route regular")
    secondary = create_page("route secondary")
    obsolete = create_page("route obsolete")
    linked = api.post(base + "/api/todos", data={"title": "route linked"}).json()
    standalone = api.post(base + "/api/todos", data={"title": "route standalone"}).json()
    secondary_meta = api.get(base + "/api/pages", params={"path": secondary}).json()["meta"]
    assert api.post(f"{base}/api/todos/{linked['id']}/pages",
                    data=[{"path": secondary, "page_uid": secondary_meta["page_uid"]}]).ok

    # Synthetic surviving page from an old issue whose numeric ID was reused.
    old_file = vault / obsolete / "_page.json"
    old_meta = json.loads(old_file.read_text(encoding="utf-8"))
    old_meta.update(task_id=standalone["id"], task_uid="former-synthetic-issue")
    old_file.write_text(json.dumps(old_meta, ensure_ascii=False), encoding="utf-8")

    page.goto(base + "/#/today")
    expect(page.locator(".le-view").first).to_be_visible()
    # Another client expands this issue after the navigation tree has loaded.
    linked_path = api.post(f"{base}/api/todos/{linked['id']}/page", data={}).json()["path"]
    discrepancies = []

    def result(query: str, group: str):
        page.keyboard.press("Control+k")
        page.locator("#search-palette input").fill(query)
        row = page.get_by_role("group", name=group, exact=True).get_by_role("option")
        expect(row).to_have_count(1)
        return row

    for path, title, owner in [
        (regular, regular, None), (secondary, secondary, None),
        (obsolete, obsolete, None), (linked_path, linked["title"], linked["id"]),
    ]:
        row = result(title, "페이지")
        badge = row.locator(".search-kind").inner_text()
        with page.expect_response(lambda r: r.request.method == "GET" and r.url.split("?")[0] == base + "/api/pages") as read:
            row.click()
        opened = read.value.json()
        assert opened["path"] == path and opened["meta"].get("task_id") == owner
        if path == secondary:
            assert [issue["id"] for issue in opened["linked_issues"]] == [linked["id"]]
        expect(page.locator(".page-title")).to_have_text(title)
        assert unquote(page.url.split("#", 1)[1]) == "/page/" + path
        expected = "페이지" if owner is None else "할일 페이지"
        if badge != expected:
            discrepancies.append((title, badge, expected))

    for task in (linked, standalone):
        row = result(task["title"], "할일 · 이슈")
        expect(row.locator(".search-kind")).to_have_text("이슈 상세")
        before = page.url
        row.click()
        expect(page.locator("#insp .insp-identity .k")).to_have_text(f"이슈 #{task['id']}")
        assert page.url == before
        page.locator("#insp").press("Escape")
    assert not discrepancies, discrepancies


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, socket() as sock, sync_playwright() as pw:
        root = Path(tmp)
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(create_app(root / "test.db", root / "vault"), log_level="error"))
        thread = Thread(target=server.run, kwargs={"sockets": [sock]})
        thread.start()
        try:
            browser = pw.chromium.launch(channel="msedge", args=["--disable-background-networking"])
            try:
                base = f"http://127.0.0.1:{sock.getsockname()[1]}"
                check(browser.new_page(), base)
                check_destinations(browser.new_page(), base, root / "vault")
            finally:
                browser.close()
        finally:
            server.should_exit = True
            thread.join()
    print("V-073 Chromium PASS")
