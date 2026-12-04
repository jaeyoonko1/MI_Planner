"""Run the synthetic adapter in isolated Chromium processes."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread


def check(chromium: Path, captures: Path) -> None:
    root = Path(__file__).resolve().parents[1]
    handler = partial(SimpleHTTPRequestHandler, directory=str(root))
    captures.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, TemporaryDirectory() as profile:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            page = f"http://127.0.0.1:{server.server_port}/test/excel-richtext-adapter.html"
            for name, query in [("dark", "mode=dark"), ("light", "mode=light&reopen=1"),
                                ("composition", "mode=dark&reopen=1&composition=1")]:
                image = captures / f"{name}.png"
                result = subprocess.run([
                    str(chromium), "--headless", "--disable-gpu", "--disable-background-networking",
                    "--disable-extensions", "--no-first-run", "--no-default-browser-check",
                    "--window-size=1280,800", "--force-device-scale-factor=1.25",
                    f"--user-data-dir={profile}", "--dump-dom", f"--screenshot={image}",
                    f"{page}?{query}",
                ], capture_output=True, check=True, timeout=60)
                output = result.stdout.decode("utf-8").partition("<output>")[2].partition("</output>")[0]
                if output != "PASS" or not image.is_file():
                    raise RuntimeError(f"{name}: {output}")
                print(f"{name}: PASS ({image.name})")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", required=True, type=Path)
    parser.add_argument("--captures", required=True, type=Path)
    args = parser.parse_args()
    check(args.chromium, args.captures)
