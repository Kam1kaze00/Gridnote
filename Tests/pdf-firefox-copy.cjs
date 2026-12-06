const assert = require("node:assert/strict");
const {createServer} = require("node:http");
const {readFile, writeFile} = require("node:fs/promises");
const engines = require("playwright");

const phrases = [
  "מהירות 12 m/s",
  "המהירות היא 12.5 km/h בזמן t = 3 s",
  "Speed: מהירות 12 m/s at t = 3 s",
  "בזמן t = 2.5 s המהירות היא −12.5 m/s",
  "במעלות (25 °C) ולחץ 101.3 kPa",
  "מדידה 5–10 m/s²",
  "שָׁלוֹם 12 m/s",
  "היחס x < 5 כאשר t > 3",
];

// Exercise Firefox's own PDF viewer, its Copy command, and paste into a real
// text field. Use Firefox's private clipboard so the user's clipboard is safe.
async function checkClipboard(context, bytes, lines) {
  const server = createServer((req, res) => {
    if (req.url === "/notes.pdf") {
      res.writeHead(200, {"Content-Type":"application/pdf", "Content-Length":bytes.length});
      res.end(bytes);
    } else {
      res.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
      res.end('<textarea aria-label="Paste here"></textarea>');
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port;
  const viewer = await context.newPage(), receiver = await context.newPage();
  try {
    await receiver.goto(url);
    await viewer.goto(url + "/notes.pdf");
    const layer = viewer.locator('.textLayer span[role="presentation"]');
    await layer.first().waitFor();
    for (const phrase of lines) {
      await viewer.bringToFront();
      const copied = await viewer.evaluate(phrase => {
        const spans = [...document.querySelectorAll('.textLayer span[role="presentation"]')].filter(s => s.firstChild?.nodeType === Node.TEXT_NODE);
        for (let i = 0; i < spans.length; i++) {
          let text = "";
          for (let j = i; j < spans.length && text.length < phrase.length; j++) {
            text += spans[j].textContent;
            if (text !== phrase) continue;
            const selection = getSelection(), range = document.createRange();
            range.setStart(spans[i].firstChild, 0);
            range.setEnd(spans[j].firstChild, spans[j].textContent.length);
            selection.removeAllRanges();
            selection.addRange(range);
            return selection.toString();
          }
        }
        return null;
      }, phrase);
      assert.equal(copied, phrase);
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      await viewer.keyboard.press(mod + "+c");
      await receiver.bringToFront();
      const field = receiver.getByRole("textbox");
      await field.fill("");
      await field.focus();
      await receiver.keyboard.press(mod + "+v");
      assert.equal(await field.inputValue(), phrase);
    }
  } finally {
    await viewer.close();
    await receiver.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const options = engine === "firefox" ? {firefoxUserPrefs:{"pdfjs.disabled":false, "clipboard.useInternalClipboard":true}} :
    engine === "chromium" && process.env.BROWSER_BIN ? {executablePath:process.env.BROWSER_BIN} : {};
  const browser = await engines[engine].launch(options);
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    if (process.env.GRIDNOTE_READER_PDF) {
      assert.equal(engine, "firefox");
      await checkClipboard(context, await readFile(process.env.GRIDNOTE_READER_PDF),
        (process.env.GRIDNOTE_READER_PHRASES || phrases.join("\n")).split("\n"));
      console.log("PASS Firefox clipboard from externally exported PDF");
      return;
    }
    await page.goto(process.env.GRIDNOTE_URL);
    const fixture = await page.evaluate(async phrases => {
      const {blank, inks} = await import("./engine.mjs");
      const book = blank();
      book.objects = phrases.map((text, i) => ({
        id:crypto.randomUUID(), frame:[[35, 40+i*58], [520, 42]],
        content:{text:{_0:text, _1:inks[0], _2:18}},
      }));
      return book;
    }, phrases);
    await page.setInputFiles("#file", {name:"Measurements.gridnote",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(fixture))});
    await page.waitForFunction(() => document.getElementById("name").textContent === "Measurements");
    const pending = page.waitForEvent("download");
    if (engine === "firefox") {
      await page.getByRole("button", {name:"Export PDF",exact:true}).click();
    } else {
      await page.click("#files");
      await page.getByRole("button", {name:"Export PDF for Firefox",exact:true}).click();
    }
    const file = await pending;
    assert.equal(file.suggestedFilename(), engine === "firefox" ? "Measurements.pdf" : "Measurements - Firefox.pdf");
    const bytes = await readFile(await file.path());
    const text = await page.evaluate(async data => {
      const {readPDF, pdfTextItems} = await import("./render.mjs");
      const doc = await readPDF(Uint8Array.from(data));
      try {
        const page = await doc.getPage(1);
        const prototype = ReadableStream.prototype;
        const iterator = Object.getOwnPropertyDescriptor(prototype, Symbol.asyncIterator);
        try {
          // Reproduce the WKWebView stream API on iPad.
          Object.defineProperty(prototype, Symbol.asyncIterator, {configurable:true, value:undefined});
          return (await pdfTextItems(page)).map(item => item.str).join("");
        } finally {
          if (iterator) Object.defineProperty(prototype, Symbol.asyncIterator, iterator);
          else delete prototype[Symbol.asyncIterator];
        }
      } finally { await doc.destroy(); }
    }, Array.from(bytes));
    for (const phrase of phrases) assert(text.includes(phrase), phrase);
    const otherDownload = page.waitForEvent("download");
    if (engine === "firefox") {
      await page.click("#files");
      await page.getByRole("button", {name:"Export PDF for Apple Preview",exact:true}).click();
    } else {
      await page.getByRole("button", {name:"Export PDF",exact:true}).click();
    }
    const standard = await otherDownload;
    const original = await readFile(await standard.path());
    const samePage = await page.evaluate(async ([a, b]) => {
      const {readPDF, pdfBitmap} = await import("./render.mjs");
      async function pixels(bytes) {
        const doc = await readPDF(Uint8Array.from(bytes));
        try {
          const canvas = await pdfBitmap(doc, 0, 900, false);
          return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        } finally { await doc.destroy(); }
      }
      const before = await pixels(a), after = await pixels(b);
      return before.length === after.length && before.every((channel, i) => channel === after[i]);
    }, [Array.from(original), Array.from(bytes)]);
    assert(samePage, "Changing PDF text order moved visible page content");
    if (engine === "firefox") await checkClipboard(context, bytes, phrases);
    if (process.env.GRIDNOTE_FIREFOX_PDF) await writeFile(process.env.GRIDNOTE_FIREFOX_PDF, bytes);
    console.log("PASS", engine, "mixed Hebrew, English, decimal measurements, units, punctuation and Hebrew vowel marks");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
