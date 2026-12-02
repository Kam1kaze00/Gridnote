const assert = require("node:assert/strict");
const engines = require("playwright");
const waitForStoredValue = require("./wait-for-storage.cjs");

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await engines[engine].launch(engine === "chromium" && process.env.BROWSER_BIN
    ? {executablePath: process.env.BROWSER_BIN} : {});
  try {
    const page = await browser.newPage({viewport: {width:1024, height:768}, hasTouch:true});
    await page.goto(process.env.GRIDNOTE_URL);
    await page.click("#new");
    const sheet = page.locator("#sheet");
    const box = await sheet.boundingBox();
    const scale = box.width / (210 * 72 / 25.4);
    const send = (type, kind, id, x, y, buttons, button = 0) => sheet.dispatchEvent(type, {
      pointerType:kind, pointerId:id, isPrimary:true, buttons, button, pressure:buttons ? 0.6 : 0,
      clientX:box.x + x * scale, clientY:box.y + y * scale,
    });
    const pen = (type, x, y, buttons) => send(type, "pen", 7, x, y, buttons);
    const read = count => waitForStoredValue(page, async n => {
      const s = await import("./store.mjs"), record = await s.loadRecord(await s.loadState("last"));
      return record?.book.objects.length === n && record.book.objects;
    }, count);
    await pen("pointerdown", 40, 100, 1);
    await pen("pointermove", 100, 100, 1);
    // The trackpad moves under the other hand while the pen is still writing.
    await send("pointermove", "mouse", 1, 280, 220, 0, -1);
    await pen("pointermove", 175, 100, 1);
    await pen("pointerup", 180, 100, 0);
    const [stroke] = await read(1);
    assert(stroke.frame[0][0] + stroke.frame[1][0] > 170,
      "trackpad hover cut off the final part of the handwritten line");
    assert(stroke.frame[0][1]+stroke.frame[1][1] < 110, "trackpad coordinates entered the ink");

    await page.click("#tool-eraser");
    await page.getByRole("button", {name:"Regular", exact:true}).click();
    await pen("pointerdown", 240, 75, 1);
    await send("pointerdown", "mouse", 1, 75, 100, 1);
    await send("pointerup", "mouse", 1, 75, 100, 0);
    await pen("pointermove", 150, 100, 1);
    await pen("pointermove", 150, 135, 1);
    await pen("pointerup", 150, 135, 0);
    const fragments = await read(2);
    assert(fragments.every(o => o.content.ink));
    assert(fragments.some(o => o.frame[0][0] > 145), "the cut follows the pen, not the trackpad click");
    await page.click("#undo");
    assert.deepEqual(await read(1), [stroke], "one undo restores the full original stroke");

    // Losing pen capture saves the ink sampled so far and allows the mouse to write next.
    await page.keyboard.press("q");
    await pen("pointerdown", 50, 155, 1);
    await pen("pointermove", 105, 155, 1);
    await send("lostpointercapture", "pen", 7, 105, 155, 0);
    await send("pointerdown", "mouse", 1, 70, 195, 1);
    await send("pointermove", "mouse", 1, 120, 195, 1, -1);
    await send("pointerup", "mouse", 1, 125, 195, 0);
    assert.equal((await read(3)).length, 3);
    // A resting palm can outlast the inverted stylus. Its later lift belongs to
    // the old touch, even if a new mouse stroke is already in progress.
    await send("pointerdown", "touch", 32, 85, 235, 1);
    await send("pointerdown", "pen", 7, 150, 100, 32, 5);
    await send("pointerup", "pen", 7, 150, 100, 0, 5);
    assert.equal(await page.locator("#tool-brush").getAttribute("aria-pressed"), "true");
    await send("pointerdown", "mouse", 1, 52, 260, 1);
    await send("pointerup", "touch", 32, 85, 235, 0);
    await send("pointermove", "mouse", 1, 155, 260, 1, -1);
    await send("pointerup", "mouse", 1, 160, 260, 0);
    const afterPalm = await read(5);
    assert(afterPalm.at(-1).frame[1][0] > 95 && afterPalm.at(-1).frame[0][1] > 250);
    console.log("PASS pen writing, regular and inverted erasing, trackpad and palm isolation, undo and capture-loss recovery");
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
