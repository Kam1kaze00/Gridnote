const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const engines = require("playwright");

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await engines[engine].launch(engine === "chromium" && process.env.BROWSER_BIN
    ? {executablePath: process.env.BROWSER_BIN} : {});
  try {
    const page = await browser.newPage({viewport: {width: 820, height: 700}, hasTouch: true});
    await page.goto(process.env.GRIDNOTE_URL);
    const demo = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/examples/Series circuit.gridnote")));
    const boundary = 297 * 72 / 25.4;
    demo.objects = demo.objects.slice(0, 2).map((original, i) => ({
      ...demo.objects[0], id: original.id, frame: [[100, boundary + (i ? 55 : -48)], [50, 20]],
    }));
    await page.setInputFiles("#file", {name: "Two pages.gridnote", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(demo))});
    await page.locator("#tool-selector").waitFor({state: "visible"});
    await page.keyboard.press("w");
    const view = page.locator("#view"), sheet = page.locator("#sheet");
    const box = await sheet.boundingBox();
    const scale = box.width / (210 * 72 / 25.4);
    const edge = box.y + box.height - 2;
    const start = Math.round(boundary * scale - box.height);
    const scroll = () => view.evaluate(el => el.scrollTop);
    async function place(y) {
      await view.evaluate((el, top) => { el.scrollTop = top; }, y);
      await page.waitForFunction(top => Math.abs(document.querySelector("#view").scrollTop - top) < 2, y);
    }
    async function pass(y) {
      await page.waitForFunction(top => document.querySelector("#view").scrollTop > top, y, {timeout: 4000});
    }
    async function stopped() {
      const before = await scroll();
      await page.waitForTimeout(100);
      assert.equal(await scroll(), before);
    }
    async function copied() {
      return page.evaluate(() => {
        const data = new DataTransfer(), event = new Event("copy", {bubbles:true, cancelable:true});
        Object.defineProperty(event, "clipboardData", {value:data});
        document.dispatchEvent(event);
        return JSON.parse(data.getData("application/x-gridnote-objects") || "[]");
      });
    }
    await page.click("#tool-selector");
    await page.getByRole("button", {name:"Select All on This Page"}).click();
    assert.deepEqual((await copied()).map(o => o.id), [demo.objects[0].id]);
    await page.keyboard.press("Escape");
    await place(start);
    await page.mouse.move(box.x + 68 * scale, edge - 95 * scale);
    await page.mouse.down();
    await page.mouse.move(box.x + 180 * scale, edge);
    await pass(start + 85 * scale);
    await page.mouse.up();
    assert.deepEqual((await copied()).map(o => o.id), demo.objects.map(o => o.id));
    await stopped();

    // Drag the selected group through the lower edge, then undo the entire move.
    await place(start);
    const left = box.x + 120 * scale;
    await page.mouse.move(left, edge - 36 * scale);
    await page.mouse.down();
    await page.mouse.move(left, edge);
    await pass(start + 80 * scale);
    await page.mouse.up();
    assert((await copied())[0].frame[0][1] > demo.objects[0].frame[0][1] + 90);
    await stopped();
    await page.click("#undo");

    // Drag the group's bottom-right handle. Its fixed upper-left corner stays put.
    await page.keyboard.press("w");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
    await place(start + 175 * scale);
    const cornerY = box.y + (boundary + 75) * scale - await scroll() + 4;
    const right = box.x + 150 * scale + 4;
    await page.mouse.move(right, cornerY);
    await page.mouse.down();
    await page.mouse.move(right + 16, edge);
    await pass(start + 235 * scale);
    await page.mouse.up();
    const resized = await copied();
    assert.equal(resized.length, 2);
    assert(Math.abs(resized[0].frame[0][1] - demo.objects[0].frame[0][1]) < 1);
    assert(resized[0].frame[1][1] > demo.objects[0].frame[1][1] + 3);
    await page.click("#undo");

    await page.keyboard.press("Escape");
    await page.click("#tool-selector");
    await page.getByRole("button", {name:"Lasso", exact:true}).click();
    await page.keyboard.press("Escape");
    await place(start);
    const send = (type, x, y, source, buttons = 1) => sheet.dispatchEvent(type, {
      pointerType:source, pointerId:7, isPrimary:true, clientX:box.x + x * scale, clientY:y,
      button:0, buttons, pressure:buttons ? 0.5 : 0,
    });
    // Follow both sides of an outline across the page break using a pen.
    await send("pointerdown", 70, edge - 85 * scale, "pen");
    await send("pointermove", 175, edge - 85 * scale, "pen");
    await send("pointermove", 175, edge, "pen");
    await pass(start + 100 * scale);
    await send("pointermove", 70, edge, "pen");
    await send("pointerup", 70, edge - 45, "pen", 0);
    assert.equal((await copied()).length, 2);
    await stopped();

    // Holding a touch near the upper edge scrolls in reverse. Returning to
    // the middle pauses it, and cancellation leaves the notebook at rest.
    await page.keyboard.press("Escape");
    await place(start + 180);
    await send("pointerdown", 42, box.y + 140, "touch");
    await send("pointermove", 60, box.y + 2, "touch");
    await page.waitForFunction(top => document.querySelector("#view").scrollTop < top, start + 130);
    await send("pointermove", 65, box.y + box.height / 2, "touch");
    await stopped();
    await send("pointermove", 65, edge, "touch");
    await send("pointercancel", 65, edge, "touch", 0);
    await stopped();

    // A narrow mark near the right margin can be scrolled partly under the toolbar.
    // Tap the actual screen coordinates so another button can't silently steal the tap.
    await place(0);
    await page.keyboard.press("q");
    const mark = (box.width - 18) / scale;
    await send("pointerdown", mark, box.y + 200, "pen");
    await send("pointermove", mark, box.y + 225, "pen");
    await send("pointerup", mark, box.y + 250, "pen", 0);
    await page.keyboard.press("w");
    await page.touchscreen.tap(box.x + box.width - 18, box.y + 225);
    const actions = page.getByRole("button", {name: "Selection actions", exact: true});
    const rotate = page.getByRole("button", {name: "Rotate selection", exact: true});
    await actions.waitFor({timeout: 4000});
    await place(215);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    const buttons = await Promise.all([actions, rotate, page.locator("#practice-again")].map(el => el.boundingBox()));
    for (const [i, b] of buttons.entries()) {
      assert(b, "all three actions fit beside this mark");
      for (const other of buttons.slice(0, i)) {
        assert(b.x + b.width <= other.x || other.x + other.width <= b.x ||
          b.y + b.height <= other.y || other.y + other.height <= b.y, "separate selection targets");
      }
      assert(b.x >= box.x && b.y >= box.y && b.x + b.width <= box.x + box.width &&
        b.y + b.height <= box.y + box.height, "button stays inside the paper viewport");
      if (coarse) assert(b.width >= 44 && b.height >= 44, "full-size touch target");
    }
    for (const [i, title] of ["Selection", "Rotate selection"].entries()) {
      const b = buttons[i];
      await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      assert.equal(await page.locator("#popover-heading").textContent({timeout: 3000}), title);
      await page.keyboard.press("Escape");
    }
    await page.tap("#practice-again", {timeout: 3000});
    await page.getByRole("button", {name: "Compare", exact: true}).waitFor({timeout: 4000});
    assert.equal(await page.locator("#page").textContent(), "Page 3");
    await page.tap("#zoomin");
    await page.tap("#undo");
    assert.equal(await page.locator("#page").textContent(), "Page 1");
    assert(Math.abs(await scroll() - 215) < 2);
    assert.equal(await page.locator("#zoom").textContent(), "100%");
    await page.tap("#redo");
    assert.equal(await page.locator("#page").textContent(), "Page 3");
    assert.equal(await page.locator("#zoom").textContent(), "122%");
    await place(0);
    await page.tap("#undo");
    assert.equal(await scroll(), 0, "undo away from practice leaves the current view alone");
    console.log("PASS separate selection, rotate and practice controls at the paper edge");
    console.log("PASS cross-page selection, move, resize, lasso, reverse scroll, retreat, release and cancel");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
