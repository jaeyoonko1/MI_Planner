"""Verify calendar layout, draft recovery and sidebar in an isolated Edge profile."""

from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import Page, expect, sync_playwright

from web.test.check_page_icon_browser import server


def check_month(page: Page, base: str) -> None:
    page.goto(base + "/#/month")
    grid = page.locator(".jgrid")
    grid.wait_for()
    week = page.get_by_role("button", name="주차 열", exact=True)
    days = page.get_by_role("button", name="요일 열", exact=True)
    expect(week).to_have_attribute("aria-pressed", "true")
    editor = grid.locator(".jc[data-day] .le-view").first
    old = editor.element_handle()

    def verify(transposed: bool, columns: int) -> None:
        labels = grid.locator(".jd")
        expect(labels).to_have_count(columns)
        assert labels.all_text_contents() == list("월화수목금토일"[:columns])
        assert grid.evaluate("""(g, transposed) => {
          const rect = n => n.getBoundingClientRect();
          const days = [...g.querySelectorAll('.jd')].map(rect);
          const weeks = [...g.querySelectorAll('.jh b')].map(n=>rect(n.parentElement));
          return [...g.querySelectorAll('.jc')].every((cell,i)=>{
            const d = days[Math.floor(i/weeks.length)], w = weeks[i%weeks.length];
            const box = rect(cell);
            return box.x === (transposed ? d.x : w.x) && box.y === (transposed ? w.y : d.y);
          });
        }""", transposed)

    verify(False, 5)
    editor.click()
    page.keyboard.insert_text("Layout sample")
    days.click()
    verify(True, 5)
    assert old.evaluate("e=>e.isConnected")
    expect(editor).to_contain_text("Layout sample")
    page.get_by_role("button", name="주말", exact=True).click()
    verify(True, 7)
    page.reload()
    expect(days).to_have_attribute("aria-pressed", "true")
    verify(True, 7)
    expect(grid).to_contain_text("Layout sample")
    week.click()
    verify(False, 7)


def check_recovery(page: Page, base: str) -> None:
    recovery = page.get_by_role("button", name="충돌 확인", exact=True)
    for screen, selector in (("today", ".day-pick"), ("week", ".wday"), ("month", ".jgrid")):
        page.goto(base + "/#/" + screen)
        page.locator(selector).first.wait_for()
        page.locator(".le-view").first.wait_for()
        expect(recovery).to_have_count(0)
    cell = page.locator(".jc[data-day]").last
    date = cell.get_attribute("data-day")
    url = base + "/api/journal/" + date[:7]
    snap = page.request.get(url).json()
    response = page.request.put(url + "/" + str(int(date[-2:])), data={
        "content": "Concurrent edit", "expected_revision": snap["revisions"][date],
    })
    assert response.ok
    cell.locator(".le-view").click()
    page.keyboard.insert_text("Draft sample")
    expect(recovery).to_have_count(1)
    recovery.click()
    fields = page.locator("dialog[open] textarea")
    expect(fields.nth(0)).to_have_value("Concurrent edit")
    expect(fields.nth(1)).to_have_value("Draft sample")
    fields.nth(2).fill("Resolved")
    page.get_by_role("button", name="병합본 적용").click()
    expect(recovery).to_have_count(0)


def check_rail(page: Page, base: str) -> None:
    page.goto(base + "/#/month")
    page.locator(".jgrid").wait_for()
    rail = page.locator("#sidebar")
    button = page.locator("#btn-rail")
    button.click()
    expect(rail).to_be_hidden()
    page.wait_for_function("()=>document.querySelector('.main').getBoundingClientRect().x===0")
    page.mouse.move(2, 300)
    page.mouse.move(-15, 300)
    # Wait beyond the hover delay to detect a late open after leaving the window.
    page.wait_for_timeout(350)
    expect(rail).to_be_hidden()
    page.mouse.move(1, 300)
    page.mouse.move(1, 400, steps=32)
    assert rail.is_visible(), "Moving along the edge should not restart the hover delay"
    expect(rail).to_be_visible()
    page.wait_for_function("()=>document.querySelector('#sidebar').getBoundingClientRect().x===0")
    assert page.locator(".main").bounding_box()["x"] == 0
    assert page.evaluate("localStorage.getItem('mi.rail')") == "off"
    expect(button).to_have_attribute("aria-expanded", "true")
    page.mouse.move(100, 300)
    page.mouse.move(600, 300)
    expect(rail).to_be_hidden()
    page.reload()
    expect(rail).to_be_hidden()
    page.keyboard.press("[")
    expect(rail).to_be_visible()
    expect(button).to_have_attribute("aria-expanded", "true")
    assert page.evaluate("localStorage.getItem('mi.rail')") == "on"


if __name__ == "__main__":
    with TemporaryDirectory() as tmp, server(Path(tmp)) as (base, vault), sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--disable-background-networking"])
        try:
            for check in (check_recovery, check_month, check_rail):
                page = browser.new_page()
                check(page, base)
                page.close()
                print("PASS", check.__name__)
        finally:
            browser.close()
