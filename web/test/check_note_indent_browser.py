"""V-078 note outline regression against a temporary local Edge workspace."""

from pathlib import Path
from socket import socket
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import Page, expect, sync_playwright
import uvicorn

from app.main import create_app


def check(page: Page, base: str) -> None:
    assert page.request.post(base + "/api/pages", data={"title": "outline", "type": "note"}).ok
    endpoint = base + "/api/pages?path=outline"
    editor = page.locator(".note-editor").first

    def seed(content):
        assert page.request.put(endpoint, data={"content": content}).ok
        page.goto(base + "/#/page/outline")
        page.reload()
        editor.locator("li,div").first.wait_for()
        editor.press("Control+Home")

    def saved(expected):
        for _ in range(50):
            actual = page.request.get(endpoint).json()["content"]
            if actual == expected:
                return
            page.wait_for_timeout(100)
        assert actual == expected, (actual, expected)

    def excerpt_meta(route):
        if route.request.method != "GET":
            route.continue_()
            return
        response = route.fetch()
        data = response.json()
        data["meta"]["journal_excerpt_id"] = "synthetic-excerpt"
        route.fulfill(response=response, json=data)

    for is_excerpt, step in ((True, 22), (False, 24)):
        if is_excerpt:
            page.route(endpoint, excerpt_meta)
        seed("  - first\n")
        listing = editor.locator(":scope > ul").first
        expect(listing).to_have_css("margin-inline-start", f"{step}px")
        editor.press("Tab")
        expect(listing).to_have_css("margin-inline-start", f"{2 * step}px")
        at_edit = listing.locator("li").bounding_box()["x"]
        saved("    - first\n")
        page.reload()
        expect(listing).to_have_css("margin-inline-start", f"{2 * step}px")
        reopened = listing.locator("li").bounding_box()["x"]
        assert reopened == at_edit, (at_edit, reopened)
        print(f"{step}px step, depth 2: {at_edit}px at edit and {reopened}px after reload")
        if is_excerpt:
            page.unroute(endpoint, excerpt_meta)

    seed("- 상위\n  - 하위\n- 다음\n")
    editor.evaluate("""ed => getSelection().collapse(ed.querySelector('li li').firstChild, 2)""")
    editor.press("Control+.")
    editor.evaluate("""ed => {const data = new DataTransfer(); data.setData('text/plain','하나\\n\\n둘');
        ed.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}""")
    saved("- 상위\n  하위\n  하나\n\n  둘\n- 다음\n")
    page.reload()
    expect(editor).to_contain_text("둘")
    page.wait_for_function("document.querySelector('#note-css')?.sheet")
    positions = editor.evaluate("""ed => ['하위', '하나', '둘'].map(text => {
        const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) if (walker.currentNode.data === text) {
            const range = document.createRange();
            range.selectNodeContents(walker.currentNode);
            return range.getBoundingClientRect().left;
        }
        throw Error(text);
    })""")
    assert len(set(positions)) == 1, positions
    print("Nested text positions", positions)

    seed("first\n")
    editor.press("End")
    page.keyboard.insert_text("x")
    editor.press("Control+.")
    saved("- firstx\n")
    editor.press("Control+z")
    saved("firstx\n")
    editor.press("Control+z")
    saved("first\n")
    editor.press("Control+y")
    saved("firstx\n")
    editor.press("Control+y")
    saved("- firstx\n")

    for rich in (False, True):
        seed("  - first\n")
        editor.press("End")
        editor.press("Control+.")
        saved("  first\n")
        editor.evaluate("""(ed, rich) => {const data = new DataTransfer();
            data.setData('text/plain','a\\r\\n\\r\\nb');
            if (rich) data.setData('text/html','<p>a</p><p><br></p><p><b>b</b></p>');
            ed.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}""", rich)
        expected = "  first\n  a\n\n  " + ("**b**" if rich else "b") + "\n"
        saved(expected)
        editor.press("Control+z")
        saved("  first\n")
        editor.press("Control+y")
        saved(expected)
        page.reload()
        editor.press("Control+End")
        page.keyboard.insert_text("!")
        actual = "**b!**" if rich else "b!"
        saved("  first\n  a\n\n  " + actual + "\n")

    for html, second in [
        ("<p>하나</p><p><br></p><p>둘</p>", "둘"),
        ("<p>하나</p><p><br></p><p><b>둘</b></p>", "**둘**"),
        ("<ul><li>하나</li></ul><p><br></p><ul><li><b>둘</b></li></ul>", "**둘**"),
    ]:
        original = "- 상위\n  - 시작끝\n- 다음\n"
        seed(original)
        editor.evaluate("""ed => getSelection().collapse(ed.querySelector('li li').firstChild, 2)""")
        editor.evaluate("""(ed, [text, html]) => {const data = new DataTransfer();
            data.setData('text/plain',text); data.setData('text/html',html);
            ed.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}""",
                        ["하나\r\n\r\n둘", html])
        expected = f"- 상위\n  - 시작\n  - 하나\n  -\n  - {second}\n  - 끝\n- 다음\n"
        saved(expected)
        editor.press("Control+z")
        saved(original)
        editor.press("Control+y")
        saved(expected)
        page.reload()
        expect(editor.locator("li li")).to_have_count(5)
        if second == "**둘**":
            expect(editor.locator("li li :is(b,strong)")).to_have_text("둘")
        editor.press("Control+End")
        page.keyboard.insert_text("!")
        saved(expected.rstrip() + "!\n")

    for start in ("- first", "first"):
        seed(start + "\n")
        editor.press("Tab")
        editor.press("Tab")
        saved("    " + start + "\n")
        editor.press("Control+.")
        toggled = "first" if start.startswith("-") else "- first"
        saved("    " + toggled + "\n")
        page.reload()
        editor.press("Control+Home")
        editor.press("Shift+Tab")
        saved("  " + toggled + "\n")

    seed("- parent\n    - child\n- peer\n")
    editor.press("Control+.")
    saved("parent\n    - child\n- peer\n")
    page.reload()
    expect(editor.locator("li[data-plain] li")).to_have_text("child")
    editor.press("Control+Home")
    editor.press("Control+.")
    saved("- parent\n    - child\n- peer\n")

    seed("-\n- second\n")
    editor.press("Tab")
    page.keyboard.insert_text("typed")
    saved("  - typed\n- second\n")
    editor.evaluate("""ed => {const rows = ed.querySelectorAll('li');
        getSelection().setBaseAndExtent(rows[0].firstChild,0,rows[1].firstChild,2)}""")
    editor.press("Tab")
    saved("    - typed\n  - second\n")
    editor.press("Shift+Tab")
    saved("  - typed\n- second\n")

    for mime, payload in [("text/plain", "one\n\nthree"),
                          ("text/html", "<ul><li>one</li></ul><p><br></p><ul><li>three</li></ul>")]:
        seed("  - leftXXright\n")
        editor.evaluate("""ed => getSelection().setBaseAndExtent(ed.querySelector('li').firstChild,4,
            ed.querySelector('li').firstChild,6)""")
        editor.evaluate("""(ed, [mime, payload]) => {const data = new DataTransfer();
            data.setData(mime, payload); ed.dispatchEvent(new ClipboardEvent('paste',
            {clipboardData:data,bubbles:true,cancelable:true}));}""", [mime, payload])
        expected = "  - left\n  - one\n  -\n  - three\n  - right\n"
        saved(expected)
        editor.press("Control+z")
        saved("  - leftXXright\n")
        editor.press("Control+y")
        saved(expected)
        page.reload()
        expect(editor.locator("li")).to_have_count(5)
        editor.press("Control+End")
        page.keyboard.insert_text("!")
        saved(expected.rstrip() + "!\n")

    seed("    - target\n- peer\n")
    editor.press("End")
    editor.evaluate("""ed => {const data = new DataTransfer(); data.setData('text/plain','one\\n\\ntwo');
        ed.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));}""")
    saved("    - target\n    - one\n    -\n    - two\n- peer\n")

    page.goto(base + "/test/mdconv.html")
    page.wait_for_function("document.querySelector('#out')?.textContent.includes('summary:')")
    result = page.locator("#out").inner_text()
    assert result.startswith("PASS"), [line for line in result.splitlines() if line.startswith("FAIL")]
    print(result.splitlines()[0])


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
    print("V-078 Edge PASS")
