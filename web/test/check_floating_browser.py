"""V-080 floating previews on an isolated Edge profile and synthetic vault."""

from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from web.test.check_page_icon_browser import server


def check(page, base, vault):
    vault.create("", "Preview")
    vault.create("Preview", "Sample")
    vault.write("Preview/Sample", "<button>sample body</button>")
    task = page.request.post(base + "/api/todos", data={"title": "Sample task", "note": "sample memo"})
    assert task.ok
    today = page.request.get(base + "/api/dashboard/today").json()["date"]
    month = today[:7]
    snapshot = page.request.get(base + "/api/journal/" + month).json()
    saved = page.request.put(base + f"/api/journal/{month}/{int(today[-2:])}",
                             data={"content": "Journal " + today, "expected_revision": snapshot["revisions"][today]})
    assert saved.ok
    page.add_init_script("localStorage.setItem('mi.month.weekends', 'true')")
    page.goto(base + "/#/todos")
    preview = page.get_by_role("dialog", name="플로팅 창")

    def open_menu(target):
        target.click(button="right")
        page.get_by_role("menuitem", name="플로팅 창으로 열기").click()
        expect(preview).to_be_visible()

    row = page.locator('.tree-row[data-path="Preview/Sample"]')
    open_menu(row)
    expect(preview.locator("pre")).to_have_text("<button>sample body</button>")
    expect(preview.locator("pre button")).to_have_count(0)
    bar = preview.locator("strong").bounding_box()
    page.mouse.move(bar["x"] + 5, bar["y"] + 5)
    page.mouse.down()
    page.mouse.move(0, 0)
    page.mouse.up()
    assert preview.bounding_box()["x"] == preview.bounding_box()["y"] == 0
    if page.evaluate("Boolean(window.documentPictureInPicture)"):
        preview.get_by_role("button", name="맨 위 고정").click()
        page.wait_for_function("""() => window.documentPictureInPicture.window?.document
            .querySelector('.floating-preview.detached') || document.querySelector('.floating-preview.pinned')""")
        detached = page.evaluate("Boolean(window.documentPictureInPicture.window)")
        if detached:
            page.evaluate("""() => {
                const doc = window.documentPictureInPicture.window.document;
                const button = [...doc.querySelectorAll('button')].find(b => b.textContent === '앱에서 최대화');
                if (!button || button.disabled) throw Error('Missing enabled app maximize control');
                button.click();
            }""")
            expect(preview.get_by_role("button", name="맨 위 고정")).to_have_attribute("aria-pressed", "false")
            assert preview.bounding_box() == dict(x=0, y=0, **page.viewport_size)
            preview.get_by_role("button", name="복원").click()
            assert preview.bounding_box()["width"] < page.viewport_size["width"]
        else:
            preview.get_by_role("button", name="맨 위 고정").click()
        print("Document PiP:", "detached" if detached else "browser declined")
    page.evaluate("Object.defineProperty(window, 'documentPictureInPicture', {value: undefined, configurable: true})")
    preview.get_by_role("button", name="맨 위 고정").click()
    expect(preview.get_by_role("status")).to_contain_text("앱 안에서만")
    preview.get_by_role("button", name="맨 위 고정").click()
    preview.get_by_role("button", name="최대화").click()
    preview.get_by_role("button", name="복원").click()
    original_viewport = page.viewport_size
    page.set_viewport_size({"width": 320, "height": 420})
    header = preview.locator("header").bounding_box()
    content = preview.locator("pre").bounding_box()
    title = preview.locator("strong").bounding_box()
    assert title["width"] >= 48 and content["height"] > 0
    for control in preview.locator("header button").all():
        box = control.bounding_box()
        assert 0 <= box["x"] and box["x"] + box["width"] <= 320
        assert box["y"] + box["height"] <= content["y"]
    page.mouse.move(title["x"] + 4, title["y"] + 4)
    page.mouse.down()
    page.mouse.move(title["x"] + 4, title["y"] + 44)
    page.mouse.up()
    assert preview.locator("header").bounding_box()["y"] == header["y"] + 40
    page.set_viewport_size(original_viewport)
    preview.get_by_role("button", name="닫기").click()
    open_menu(page.get_by_text("Sample task", exact=True).first)
    expect(preview.locator("pre")).to_contain_text("sample memo")
    preview.press("Escape")
    for route, target in [("today", ".panel:has(.day-pick) h2"),
                          ("week", f'.wday[data-day="{today}"] header'), ("month", f'.jc[data-day="{today}"] .dn')]:
        page.goto(base + "/#/" + route)
        cell = page.locator(target).first
        cell.wait_for()
        day = (page.locator(".day-pick").input_value() if route == "today" else
               cell.evaluate("el => el.closest('[data-day]').dataset.day"))
        open_menu(cell)
        expect(preview).to_contain_text(day)
        expect(preview.locator("pre")).to_have_text("Journal " + today)
        preview.press("Escape")
        editor = (page.locator(".panel:has(.day-pick) .le-view") if route == "today" else
                  page.locator(f'[data-day="{today}"] .le-view')).first
        editor.locator(".le-line").first.click(button="right")
        expect(page.get_by_text("서식 지우기", exact=True)).to_be_visible()
        page.get_by_role("menuitem", name="플로팅 창으로 열기").click()
        expect(preview.locator("pre")).to_have_text("Journal " + today)
        preview.get_by_role("button", name="원본 열기").click()
        sheet = page.locator("dialog.le-sheet[open]")
        expect(sheet).to_contain_text("Journal " + today)
        sheet.get_by_role("button", name="닫기").click()
        preview.press("Escape")
    blank = page.locator(f'.jc[data-day]:not([data-day="{today}"])').first
    blank_day = blank.get_attribute("data-day")
    open_menu(blank.locator(".dn"))
    expect(preview.locator("pre")).to_have_text("내용이 비어 있어요.")
    page.evaluate("location.hash = '#/todos'")
    expect(page.locator(".trow").first).to_be_visible()
    preview.get_by_role("button", name="원본 열기").click()
    expect(page.locator(f'.jc[data-day="{blank_day}"] .reference-hit')).to_be_visible()


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, server(Path(tmp)) as (base, vault), sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--disable-background-networking"])
        try:
            check(browser.new_page(), base, vault)
            print("PASS V-080 Edge")
        finally:
            browser.close()
