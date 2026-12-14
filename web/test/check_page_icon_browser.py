"""V-076 synthetic Edge check. Run as python -m web.test.check_page_icon_browser."""

from contextlib import contextmanager
from pathlib import Path
from socket import socket
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep

import uvicorn
from playwright.sync_api import expect, sync_playwright

from app.main import create_app


@contextmanager
def server(root):
    app = create_app(root / "sample.db", root / "vault")
    with socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        instance = uvicorn.Server(uvicorn.Config(app, access_log=False, log_level="error"))
        thread = Thread(target=instance.run, kwargs={"sockets": [listener]})
        thread.start()
        try:
            deadline = monotonic() + 10
            while not instance.started:
                if not thread.is_alive() or monotonic() >= deadline:
                    raise RuntimeError("Synthetic server failed to start")
                sleep(0.02)
            yield f"http://127.0.0.1:{port}", app.state.vault
        finally:
            instance.should_exit = True
            thread.join()


def check(page, root):
    with server(root) as (base, vault):
        vault.create("", "Group")
        vault.create("Group", "Sample")
        vault.create("", "Destination")
        page.goto(base + "/#/structure")
        path = "Group/Sample"

        def row():
            return page.locator(f'.tree-row[data-path="{path}"]')

        def menu(label):
            row().click(button="right")
            page.get_by_text(label, exact=True).click()

        def choose(group, label):
            menu(group)
            with page.expect_response(lambda r: "/api/pages/icon?" in r.url) as response:
                page.get_by_role("menuitemradio", name=label, exact=True).click()
            return response.value.status

        def shape(name):
            expect(row().locator(".ty use")).to_have_attribute("href", "#" + name)

        def color(name):
            expect(row().locator(".ty")).to_have_attribute("style", f"color: var(--{name});")

        assert choose("아이콘 모양", "깃발") == 200
        shape("flag")
        assert choose("아이콘 색", "파랑") == 200
        color("blue")
        page.reload()
        shape("flag")
        color("blue")
        page.route("**/api/pages/icon?*", lambda route: route.fulfill(status=503, json={"error": "합성 저장 실패"}))
        assert choose("아이콘 색", "보라") == 503
        expect(page.get_by_text("합성 저장 실패", exact=True)).to_be_visible()
        color("blue")
        page.unroute("**/api/pages/icon?*")
        menu("아이콘 색")
        vault.set_meta(path, icon_color="cyan")
        with page.expect_response(lambda r: "/api/pages/icon?" in r.url) as response:
            page.get_by_role("menuitemradio", name="보라").click()
        assert response.value.status == 409
        color("cyan")
        assert choose("아이콘 색", "기본값") == 200
        color("dim")
        shape("flag")
        assert choose("아이콘 색", "초록") == 200
        color("green")
        assert choose("아이콘 모양", "기본값") == 200
        shape("note")
        color("green")
        assert choose("아이콘 모양", "책") == 200
        shape("book")
        moved = page.request.patch(base + "/api/pages", params={"path": path},
                                   data={"parent": "Destination", "title": "Renamed"})
        assert moved.ok
        path = moved.json()["path"]
        page.reload()
        shape("book")
        color("green")
    with server(root) as (base, _):
        page.goto(base + "/#/structure")
        shape("book")
        color("green")


if __name__ == "__main__":
    with TemporaryDirectory() as temporary, sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--disable-background-networking"])
        try:
            check(browser.new_page(), Path(temporary))
            print("PASS V-076 Edge")
        finally:
            browser.close()
