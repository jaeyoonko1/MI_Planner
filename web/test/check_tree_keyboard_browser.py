"""V-079 keyboard navigation through the sidebar in an isolated Edge session."""

from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import Page, expect, sync_playwright

from web.test.check_page_icon_browser import server


def check_inspector(page: Page, base: str) -> None:
    created = page.request.post(base + "/api/todos", data={"title": "Inspector sample", "note": "original"})
    assert created.ok
    task_url = base + "/api/todos/" + str(created.json()["id"])
    page.goto(base + "/#/todos")
    task = page.locator("#view").get_by_text("Inspector sample", exact=True).first
    task.dblclick()
    memo = page.locator("#insp .note-editor").first
    pending = []

    def intercept(route):
        if route.request.method == "PATCH":
            route.fulfill(status=503, json={"error": "synthetic outage"})
        else:
            route.continue_()

    page.route(task_url, intercept)
    memo.fill("first draft")
    row = page.locator('.tree-row[data-path="Group/A"]')
    row.focus()
    page.keyboard.press("ArrowDown")
    save_error = page.locator(".toast.show").filter(has_text="이슈 메모를 저장하지 못했어요.")
    retry = save_error.get_by_role("button", name="저장하고 이동")
    expect(retry).to_be_visible()
    expect(memo).to_have_text("first draft")
    assert page.url.endswith("/#/todos")
    assert page.request.get(task_url).json()["note"] == "original"

    page.unroute(task_url, intercept)
    page.route(task_url, lambda r: pending.append(r), times=1)
    with page.expect_request(lambda r: r.method == "PATCH" and r.url == task_url):
        retry.click()
    memo.fill("new input during retry")
    pending.pop().continue_()
    expect(page.get_by_text("이동 중 편집 내용이 바뀌었어요.", exact=False)).to_be_visible()
    expect(memo).to_have_text("new input during retry")
    assert page.url.endswith("/#/todos")
    row.focus()
    page.keyboard.press("ArrowDown")
    expect(page.locator(".page-title button")).to_have_text("Child")
    assert page.request.get(task_url).json()["note"] == "new input during retry"
    page.goto(base + "/#/todos")
    task.dblclick()
    expect(memo).to_have_text("new input during retry")
    page.route(task_url, intercept)
    memo.fill("draft before changing destination")
    row.focus()
    page.keyboard.press("ArrowDown")
    expect(retry).to_be_visible()
    page.unroute(task_url, intercept)
    page.route(task_url, lambda r: pending.append(r), times=1)
    with page.expect_request(lambda r: r.method == "PATCH" and r.url == task_url):
        retry.click()
    destination = page.locator('.tree-row[data-path="Group/B"]')
    destination.click()
    pending.pop().continue_()
    expect(page.locator(".page-title button")).to_have_text("B")
    expect(destination).to_be_focused()
    assert page.request.get(task_url).json()["note"] == "draft before changing destination"


def check(page: Page, root: Path) -> None:
    with server(root) as (base, vault):
        for parent, title in [("", "Group"), ("Group", "A"), ("Group/A", "Child"), ("Group", "B")]:
            vault.create(parent, title)
        page.goto(base + "/#/page/Group")

        def row(path):
            return page.locator(f'.tree-row[data-path="{path}"]')

        def current(path):
            expect(page.locator(".page-title button")).to_have_text(path.split("/")[-1])
            expect(row(path)).to_have_attribute("aria-selected", "true")
            expect(row(path)).to_be_focused()

        row("Group").click()
        page.keyboard.press("ArrowDown")
        current("Group/A")
        page.keyboard.press("ArrowLeft")
        expect(row("Group/A/Child")).to_have_count(0)
        current("Group/A")
        page.keyboard.press("ArrowLeft")
        current("Group/A")
        page.keyboard.press("ArrowDown")
        current("Group/B")
        page.keyboard.press("ArrowUp")
        current("Group/A")
        page.keyboard.press("ArrowRight")
        expect(row("Group/A/Child")).to_be_visible()
        current("Group/A")
        page.keyboard.press("ArrowRight")
        current("Group/A")
        held = []
        page.route("**/api/pages?*", lambda r: held.append(r) if "Child" in r.request.url else r.continue_())
        with page.expect_request(lambda r: "/api/pages?" in r.url and "Child" in r.url):
            page.keyboard.press("ArrowDown")
        expect(row("Group/A/Child")).to_be_focused()
        page.keyboard.press("ArrowDown")
        current("Group/B")
        held.pop().continue_()
        page.unroute("**/api/pages?*")
        page.keyboard.press("Shift+ArrowUp")
        current("Group/B")
        row("Group/B").click(button="right")
        page.get_by_text("이름 변경", exact=True).click()
        rename = row("Group/B").locator(".tree-edit")
        rename.press("ArrowUp")
        expect(rename).to_be_focused()
        expect(page.locator(".page-title button")).to_have_text("B")
        rename.press("Escape")

        editor = page.locator(".note-editor").first
        page.route("**/api/pages?*", lambda r: r.fulfill(status=409, json={"error": "synthetic conflict"})
                   if r.request.method == "PUT" else r.continue_())
        editor.fill("synthetic draft")
        editor.press("ArrowUp")
        expect(editor).to_be_focused()
        row("Group/B").focus()
        page.keyboard.press("ArrowUp")
        expect(page.get_by_text("노트를 저장하지 못했어요.", exact=False)).to_be_visible()
        current("Group/B")
        expect(editor).to_contain_text("synthetic draft")
        assert page.url.endswith("/Group/B")
        page.unroute("**/api/pages?*")
        page.reload()
        check_inspector(page, base)


if __name__ == "__main__":
    with TemporaryDirectory() as temporary, sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge", args=["--disable-background-networking"])
        try:
            check(browser.new_page(), Path(temporary))
            print("PASS V-079 Edge")
        finally:
            browser.close()
