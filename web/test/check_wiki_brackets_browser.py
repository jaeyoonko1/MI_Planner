"""V-077 wiki link regression against a temporary local Edge workspace."""

from pathlib import Path
from socket import socket
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import unquote

from playwright.sync_api import Page, expect, sync_playwright
import uvicorn

from app.main import create_app


def check(page: Page, base: str) -> None:
    title = "[기획] 연결확인"
    for name in ("source", title, "[%]목표", "목표", "[목표]", "a]b", "[`code`]"):
        assert page.request.post(base + "/api/pages", data={"title": name, "type": "note"}).ok
    for route, selector, group in [
        ("/#/page/source", ".note-editor", "mi-wiki-link"),
        ("/#/today", ".panel-body .le-view", "mi-journal-link"),
    ]:
        page.goto(base + route)
        editor = page.locator(selector).first
        editor.click()
        page.keyboard.press("Control+End")
        page.keyboard.insert_text("[[[")
        option = page.get_by_role("option").filter(has_text=title).first
        expect(option).to_be_visible()
        page.keyboard.insert_text("기획]")
        with page.expect_response(lambda r: r.request.method in ("PUT", "PATCH", "POST")
                                  and "/api/" in r.url and r.ok):
            option.click()
        expect(editor).to_contain_text("[[" + title + "]]")
        page.reload()
        expect(editor).to_contain_text("[[" + title + "]]")
        page.wait_for_function("g => CSS.highlights.get(g)?.size > 0", arg=group)
        x, y = page.evaluate("""g => {
            const r = [...CSS.highlights.get(g)][0].getBoundingClientRect();
            return [r.left + 4, r.top + r.height / 2];
        }""", group)
        page.keyboard.down("Control")
        page.mouse.click(x, y)
        page.keyboard.up("Control")
        page.wait_for_url("**/#/page/*")
        expect(page.locator(".page-title")).to_contain_text(title)
        assert unquote(page.url).endswith("/" + title)

    # Type the marker-like title and escaped opener directly, then verify the stored spelling and click target.
    page.goto(base + "/#/page/source")
    editor = page.locator(".note-editor").first
    body = r"[[[%]목표]] · \[[[목표]]] · \[[[[목표]] · [[a\]b]] · [[[`code`]]]"
    with page.expect_response(lambda r: r.request.method == "PUT" and "/api/pages?" in r.url and r.ok):
        editor.fill(body)
    stored = page.request.get(base + "/api/pages", params={"path": "source"}).json()["content"]
    assert stored.strip() == body, repr(stored)
    page.reload()
    expect(editor).to_contain_text("[%]목표")
    page.wait_for_function("CSS.highlights.get('mi-wiki-link')?.size === 2")
    ranges = page.evaluate("[...CSS.highlights.get('mi-wiki-link')].map(String)")
    assert ranges == ["[[[%]목표]]", "[[[`code`]]]"]
    editor.press("Control+End")
    page.keyboard.insert_text("!")
    page.wait_for_function("""async expected => (await (await fetch('/api/pages?path=source')).json())
        .content.trim() === expected""", arg=body + "!")
    x, y = page.evaluate("""() => {
        const r = [...CSS.highlights.get('mi-wiki-link')][0].getBoundingClientRect();
        return [r.left + 4, r.top + r.height / 2];
    }""")
    page.keyboard.down("Control")
    page.mouse.click(x, y)
    page.keyboard.up("Control")
    expect(page.locator(".page-title")).to_have_text("[%]목표")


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
            finally:
                browser.close()
        finally:
            server.should_exit = True
            thread.join()
    print("V-077 Edge PASS")
