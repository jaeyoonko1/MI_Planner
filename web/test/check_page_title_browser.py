"""V-075 inline title regression against a temporary local Edge workspace."""

from pathlib import Path
from socket import socket
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import Page, expect, sync_playwright
import uvicorn

from app.main import create_app
from app.vault import Vault


def check(page: Page, base: str) -> None:
    api = page.request
    for title in ("start", "sibling"):
        assert api.post(base + "/api/pages", data={"title": title, "type": "note"}).ok
    assert api.get(base + "/api/pages", params={"path": "sibling"}).ok
    page.goto(base + "/#/page/start")
    button = page.locator(".page-title button")
    field = page.locator(".page-title input")
    button.click()
    field.fill("discard")
    field.press("Escape")
    expect(button).to_have_text("start")
    button.press("Enter")
    field.fill("   ")
    field.press("Enter")
    expect(button).to_have_text("start")
    button.click()
    field.fill("sibling")
    field.press("Enter")
    expect(button).to_be_enabled()
    expect(button).to_have_text("start")

    editor = page.locator(".note-editor").first
    page.route("**/api/pages?*", lambda r: r.fulfill(status=409, json={"error": "synthetic conflict"})
               if r.request.method == "PUT" else r.continue_())
    editor.fill("draft")
    button.click()
    field.fill("blocked")
    field.press("Enter")
    expect(button).to_be_enabled()
    expect(editor).to_contain_text("draft")
    assert page.url.endswith("/start")
    assert not api.get(base + "/api/pages", params={"path": "blocked"}).ok
    page.unroute("**/api/pages?*")
    # A conflict requires explicit user recovery. Use a fresh session for normal saves.
    page.reload()
    editor.fill("saved body")
    button.click()
    field.fill("")
    cdp = page.context.new_cdp_session(page)
    cdp.send("Input.imeSetComposition", {"text": "한글", "selectionStart": 2, "selectionEnd": 2})
    field.press("Enter")
    expect(field).to_be_visible()
    cdp.send("Input.insertText", {"text": "한글"})
    expect(field).to_have_value("한글")
    field.fill("renamed")
    field.press("Enter")
    expect(button).to_have_text("renamed")
    expect(page.locator(".tree-row.active")).to_contain_text("renamed")
    assert page.url.endswith("/renamed")
    assert "saved body" in api.get(base + "/api/pages", params={"path": "renamed"}).json()["content"]
    button.click()
    field.fill("again")
    field.press("Tab")
    expect(button).to_have_text("again")
    expect(page.locator(".tree-row.active")).to_contain_text("again")
    assert page.url.endswith("/again")

    # Warn about a real incoming link and cancel without moving the page.
    page.goto(base + "/#/page/sibling")
    expect(button).to_have_text("sibling")
    editor.fill("[[again]]")
    page.goto(base + "/#/page/again")
    expect(button).to_have_text("again")
    button.click()
    field.fill("third")
    field.press("Enter")
    expect(page.get_by_role("dialog")).to_be_visible()
    page.keyboard.press("Escape")
    expect(button).to_be_enabled()
    assert page.url.endswith("/again")

    # Navigation during the impact request must cancel the stale edit.
    held = []
    page.route("**/api/pages/rename-impact?*", lambda route: held.append(route))
    button.click()
    field.fill("obsolete")
    with page.expect_request("**/api/pages/rename-impact?*"):
        field.press("Enter")
    page.goto(base + "/#/page/sibling")
    expect(button).to_have_text("sibling")
    held.pop().continue_()
    assert api.get(base + "/api/pages", params={"path": "again"}).ok
    assert not api.get(base + "/api/pages", params={"path": "obsolete"}).ok

    page.unroute("**/api/pages/rename-impact?*")
    row = page.locator(".tree-row.active")
    row.click(button="right")
    page.get_by_text("이름 변경", exact=True).click()
    tree_input = row.locator(".tree-edit")
    tree_input.fill("sidebar")
    tree_input.press("Enter")
    expect(button).to_have_text("sidebar")
    expect(row).to_have_attribute("data-path", "sidebar")

    # A route request during a committed move cannot reopen the old folder.
    pending = []
    page.route("**/api/pages?*", lambda r: pending.append(r) if r.request.method == "PATCH" else r.continue_())
    button.click()
    field.fill("last")
    with page.expect_request(lambda req: req.method == "PATCH"):
        field.press("Enter")
    page.evaluate("location.hash = '#/page/again'")
    page.wait_for_function("location.hash === '#/page/sidebar'")
    pending.pop().continue_()
    expect(button).to_have_text("last")
    expect(row).to_have_attribute("data-path", "last")
    page.unroute("**/api/pages?*")

    # A system root alias keeps its canonical path.
    system = "MI 공정업무"
    if not api.get(base + "/api/pages", params={"path": system}).ok:
        assert api.post(base + "/api/pages", data={"title": system}).ok
    page.goto(base + "/#/page/" + system)
    page.reload()  # Refresh sidebar data after out-of-band fixture creation.
    expect(button).to_have_text(system)
    url = page.url
    button.click()
    field.fill("시스템 표시")
    field.press("Enter")
    expect(button).to_have_text("시스템 표시")
    expect(row).to_contain_text("시스템 표시")
    assert page.url == url
    assert api.get(base + "/api/pages", params={"path": system}).ok

    assert api.get(base + "/api/journal/2026-11").ok
    page.goto(base + "/#/page/일지/2026/2026-11")
    expect(page.locator("#view .journal")).to_be_visible()
    expect(button).to_have_count(0)


def check_patch_races(page: Page, base: str, vault: Vault) -> None:
    api = page.request
    url = base + "/api/pages"
    parent = "race-parent"
    assert api.post(url, data={"title": parent}).ok

    def create(title: str, content: str) -> str:
        response = api.post(url, data={"parent": parent, "title": title})
        assert response.ok
        path = response.json()["path"]
        assert api.put(url, params={"path": path}, data={"content": content}).ok
        return path

    source = create("source", "original")
    vault.set_meta(source, icon="book")
    pending = []
    page.route("**/api/pages?*", lambda r: pending.append(r) if r.request.method == "PATCH" else r.continue_())
    page.goto(base + "/#/page/" + source)
    button = page.locator(".page-title button")
    field = page.locator(".page-title input")
    for race in ("reuse", "duplicate"):
        if race == "reuse":
            page.locator(".note-editor").first.fill("original draft")
        button.click()
        field.fill("target")
        with page.expect_request(lambda req: req.method == "PATCH"):
            field.press("Enter")
        req = pending.pop()
        uid = req.request.post_data_json["expected_page_uid"]
        assert uid and req.request.post_data_json["expected_title"] == "source"
        if race == "reuse":
            assert api.patch(url, params={"path": source}, data={"title": "original"}).ok
            create("source", "replacement")
        else:
            create("target", "neighbor")
        with page.expect_response(lambda res: res.request.method == "PATCH") as rejected:
            req.continue_()
        assert rejected.value.status == 409
        expect(button).to_be_enabled()
        assert page.url.endswith(source)
        assert api.get(url, params={"path": source}).json()["content"] == "replacement"
        original = api.get(url, params={"path": parent + "/original"}).json()
        assert original["content"] == "original draft" and original["meta"]["icon"] == "book"
        target = api.get(url, params={"path": parent + "/target"})
        if race == "reuse":
            assert original["meta"]["page_uid"] == uid and target.status == 404
            page.reload()
        else:
            assert target.json()["content"] == "neighbor"
            assert not api.get(url, params={"path": parent + "/target (2)"}).ok

    # An unvisited legacy sidebar row cannot authorize a rename of a reused path.
    legacy = create("legacy", "first legacy")
    assert not vault.read(legacy)["meta"].get("page_uid")
    page.reload()
    row = page.locator('.tree-row[data-path="race-parent/legacy"]')
    expect(row).to_be_visible()
    row.click(button="right")
    page.get_by_text("이름 변경", exact=True).click()
    field = row.locator(".tree-edit")
    field.fill("incorrect")
    assert api.patch(url, params={"path": legacy}, data={"title": "away"}).ok
    create("legacy", "second legacy")
    with page.expect_response(lambda r: "/api/pages/tree?" in r.url):
        field.press("Enter")
    expect(page.get_by_text("페이지를 확인했어요. 목록에서 다시 선택해 이름을 바꿔 주세요.")).to_be_visible()
    assert not pending
    assert not api.get(url, params={"path": parent + "/incorrect"}).ok
    assert vault.read(legacy)["content"] == "second legacy"
    assert vault.read(parent + "/away")["content"] == "first legacy"


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, socket() as sock, sync_playwright() as pw:
        root = Path(tmp)
        sock.bind(("127.0.0.1", 0))
        app = create_app(root / "test.db", root / "vault")
        server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        thread = Thread(target=server.run, kwargs={"sockets": [sock]})
        thread.start()
        try:
            browser = pw.chromium.launch(channel="msedge", args=["--disable-background-networking"])
            try:
                base = f"http://127.0.0.1:{sock.getsockname()[1]}"
                check(browser.new_page(), base)
                check_patch_races(browser.new_page(), base, app.state.vault)
            finally:
                browser.close()
        finally:
            server.should_exit = True
            thread.join()
    print("V-075 Edge PASS")
