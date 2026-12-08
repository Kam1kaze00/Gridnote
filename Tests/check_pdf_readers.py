"""Compare the same iPad-exported exercise PDF in Apple PDFKit and desktop Firefox."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import tempfile
from threading import Thread

from selenium import webdriver
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait


TESTS = Path(__file__).resolve().parent


@contextmanager
def serve(pdf):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/exercise.pdf":
                content, mime = pdf, "application/pdf"
            elif self.path == "/":
                content, mime = b'<textarea aria-label="Paste here"></textarea>', "text/html"
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def firefox_copy(browser, url, count):
    browser.get(url)
    receiver = browser.current_window_handle
    browser.switch_to.new_window("tab")
    viewer = browser.current_window_handle
    results = []
    for page in range(1, count + 1):
        browser.switch_to.window(receiver)
        field = browser.find_element(By.TAG_NAME, "textarea")
        # A failed copy must never pass by reusing the previous page's clipboard.
        browser.execute_script("arguments[0].value = arguments[1]; arguments[0].select()",
                               field, f"Gridnote clipboard check, page {page}")
        ActionChains(browser).key_down(Keys.COMMAND).send_keys("c").key_up(Keys.COMMAND).perform()
        browser.switch_to.window(viewer)
        # Reopen this page so a pending scroll in the previous page cannot clear the selection.
        browser.get("about:blank")
        browser.get(f"{url}/exercise.pdf#page={page}&zoom=page-fit")
        selector = f'.page[data-page-number="{page}"] .textLayer'
        WebDriverWait(browser, 20).until(lambda driver: driver.execute_script("""
            const layer = document.querySelector(arguments[0]);
            if (!layer?.querySelector('.endOfContent')) return false;
            const nodes = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
            const first = nodes.nextNode();
            if (!first || !first.length) return false;
            let last = first;
            while (nodes.nextNode()) last = nodes.currentNode;
            const range = document.createRange();
            range.setStart(first, 0);
            range.setEnd(last, last.length);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            return true;
        """, selector))
        ActionChains(browser).key_down(Keys.COMMAND).send_keys("c").key_up(Keys.COMMAND).perform()
        browser.switch_to.window(receiver)
        field.clear()
        field.click()
        ActionChains(browser).key_down(Keys.COMMAND).send_keys("v").key_up(Keys.COMMAND).perform()
        results.append(field.get_property("value"))
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--lines", type=Path, default=TESTS / "fixtures/ipad-pdf-lines.json",
                        help="JSON array with the original full line for each page")
    parser.add_argument("--firefox", help="path to the Firefox executable")
    parser.add_argument("--geckodriver", help="path to geckodriver")
    args = parser.parse_args()
    lines = json.loads(args.lines.read_text(encoding="utf-8"))
    if not isinstance(lines, list) or not lines or not all(isinstance(line, str) and line for line in lines):
        parser.error("expected a nonempty array of exercise lines")
    pdf = args.pdf.read_bytes()
    print(f"{args.pdf.name}  SHA-256 {sha256(pdf).hexdigest()}", flush=True)
    with tempfile.TemporaryDirectory() as scratch:
        snapshot = Path(scratch) / "exercise.pdf"
        snapshot.write_bytes(pdf)
        reader = Path(scratch) / "reader"
        subprocess.run(["swiftc", "-DGRIDNOTE_PDF_READER_CLI", "-parse-as-library",
                        TESTS / "PDFReaderSelection.swift", "-o", reader], check=True)
        apple = json.loads(subprocess.check_output([reader, snapshot, args.lines]))
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
    options.set_preference("clipboard.useInternalClipboard", True)
    options.set_preference("pdfjs.disabled", False)
    if args.firefox:
        options.binary_location = args.firefox
    with serve(pdf) as url, webdriver.Firefox(options=options, service=Service(args.geckodriver)) as browser:
        print(f"Firefox {browser.capabilities['browserVersion']}", flush=True)
        firefox = firefox_copy(browser, url, len(lines))
    passed = True
    for page, (expected, a, f) in enumerate(zip(lines, apple, firefox), 1):
        apple_ok = a["selection"] == expected and a["foundOnPage"]
        print(f"Page {page}: Apple copy/search {'PASS' if apple_ok else 'FAIL'}, "
              f"Firefox copy {'PASS' if f == expected else 'FAIL'}")
        if not apple_ok or f != expected:
            print(f"  Expected {expected!r}\n  Apple    {a['selection']!r} "
                  f"(found={a['foundOnPage']})\n  Firefox  {f!r}")
            passed = False
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
