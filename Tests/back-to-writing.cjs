const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const engines = require("playwright");

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await engines[engine].launch(engine === "chromium" && process.env.BROWSER_BIN
    ? {executablePath: process.env.BROWSER_BIN} : {});
  try {
    const page = await browser.newPage({viewport: {width: 810, height: 720}, hasTouch: true});
    await page.goto(process.env.GRIDNOTE_URL);
    await page.locator("#new").waitFor();
    const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/examples/Series circuit.gridnote")));
    sample.minimumPages = 5;
    await page.setInputFiles("#file", {name: "Exercise.gridnote", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(sample))});
    const sidebar = page.locator("#pages-panel");
    const back = sidebar.getByRole("button", {name: "Back to writing", exact: true});
    const visit = n => sidebar.getByRole("button", {name: "Go to page " + n, exact: true}).click();
    const view = page.locator("#view");
    const snapshot = () => page.evaluate(() => {
      const view = document.getElementById("view");
      const scale = document.getElementById("world").getBoundingClientRect().width / (210 * 72 / 25.4);
      return {x:view.scrollLeft / scale, y:view.scrollTop / scale, zoom:document.getElementById("zoom").textContent};
    });
    async function expectView(original) {
      const restored = await snapshot();
      assert.equal(restored.zoom, original.zoom);
      assert(Math.abs(restored.x - original.x) < 2 && Math.abs(restored.y - original.y) < 2,
        JSON.stringify({original, restored}));
      assert(await page.locator("#back-to-writing").isDisabled());
    }
    await page.click("#page");
    assert(await back.isDisabled());
    await page.click("#zoomin");
    await page.click("#zoomin");
    await view.evaluate(el => el.scrollTo(105, 319));
    const original = await snapshot();
    await visit(3);
    await page.click("#fit");
    await visit(5);
    await page.click("#page");
    await page.click("#page");
    await visit(2);
    assert.equal(await back.getAttribute("title"), "Return to your writing on page 1");
    await back.tap();
    await expectView(original);

    // Changing the panel width and reopening the notebook both preserve paper coordinates.
    await visit(4);
    await page.click("#fit");
    await page.setViewportSize({width: 650, height: 780});
    await page.waitForFunction(() => Object.keys(localStorage).filter(k => k.startsWith("gridnote-view-"))
      .some(k => JSON.parse(localStorage[k]).writingSpot?.page === 0));
    await page.reload();
    await page.click("#continue");
    if (await sidebar.isHidden()) await page.click("#page");
    await back.tap();
    await expectView(original);

    await page.click("#page");
    await view.evaluate(el => el.scrollTo(el.scrollWidth - el.clientWidth, 385));
    const fullWidth = await snapshot();
    await page.click("#page");
    await visit(5);
    await page.click("#fit");
    await back.tap();
    assert(await sidebar.isHidden());
    await expectView(fullWidth);
    await page.click("#page");

    // Insert before the origin, undo and redo, then remove the saved page itself.
    const H = 297 * 72 / 25.4;
    await view.evaluate(el => {
      const scale = document.getElementById("world").getBoundingClientRect().width / (210 * 72 / 25.4);
      el.scrollTo(60, scale * (2 * 297 * 72 / 25.4 + 105));
    });
    const thirdPage = await snapshot();
    await visit(1);
    await sidebar.getByRole("button", {name:"Insert page after", exact:true}).click();
    assert.match(await back.getAttribute("title"), /page 4$/);
    await page.click("#undo");
    assert.match(await back.getAttribute("title"), /page 3$/);
    await page.click("#redo");
    await back.tap();
    await expectView({...thirdPage, y:thirdPage.y + H});
    await visit(2);
    await visit(4);
    await sidebar.getByRole("button", {name:"Delete selected page", exact:true}).click();
    assert(await back.isDisabled());
    console.log("PASS Back to writing restores both scroll axes and zoom after multiple jumps, resize, reopen and page edits");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
