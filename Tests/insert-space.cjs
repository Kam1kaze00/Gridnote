const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, firefox, webkit } = require("playwright");
const waitForStoredValue = require("./wait-for-storage.cjs");

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await { chromium, firefox, webkit }[engine].launch(
    engine === "chromium" && process.env.BROWSER_BIN ? {executablePath: process.env.BROWSER_BIN} : {});
  try {
    const compact = await browser.newPage({viewport: {width: 900, height: 700}});
    await compact.goto(process.env.GRIDNOTE_URL);
    await compact.click("#new");
    for (const key of ["q", "w", "e", "r"]) {
      const button = compact.locator('[aria-keyshortcuts="' + key.toUpperCase() + '"]');
      const badge = await button.locator("kbd").boundingBox(), icon = await button.locator("svg").boundingBox();
      const box = await button.boundingBox();
      assert(badge && icon && icon.x >= box.x && badge.x + badge.width <= box.x + box.width,
        "each visible shortcut and icon fits inside its own button");
      await compact.keyboard.press(key);
      assert.equal(await button.getAttribute("aria-pressed"), "true");
    }
    await compact.setViewportSize({width: 700, height: 700});
    assert(await compact.locator("#tool-brush kbd").isHidden());
    await compact.close();
    const page = await browser.newPage({viewport: {width: 820, height: 1000}, hasTouch: true});
    await page.goto(process.env.GRIDNOTE_URL);
    const demo = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/examples/Series circuit.gridnote")));
    const [header, image, text, table, ink] = demo.objects;
    const grid = 5 * 72 / 25.4, pageHeight = 297 * 72 / 25.4;
    table.frame[0][1] = pageHeight - table.frame[1][1] - grid;
    demo.objects = [header, image, text, table, ink];
    await page.setInputFiles("#file", {name: "Spacing.gridnote", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(demo))});
    const tool = page.getByRole("button", { name: "Insert Space", exact: true });
    await tool.click();
    assert(await page.locator("#popover").isHidden());
    const sheet = page.locator("#sheet"), box = await sheet.boundingBox();
    const scale = box.width / (210 * 72 / 25.4);
    async function send(type, y, source) {
      await sheet.dispatchEvent(type, {pointerType: source, pointerId: 6, isPrimary: true,
        button: 0, buttons: type === "pointerup" ? 0 : 1, pressure: 0.5,
        clientX: box.x + 90, clientY: box.y + scale * y});
    }
    async function stored(tableY) {
      return waitForStoredValue(page, async y => {
        const s = await import("./store.mjs");
        const record = await s.loadRecord(await s.loadState("last"));
        const list = record?.book.objects;
        return list?.some(o => o.table && Math.abs(o.frame[0][1] - y) < .001) && list;
      }, tableY);
    }
    const before = await stored(table.frame[0][1]);
    for (const source of ["touch", "pen"]) {
      const cut = source === "touch" ? 90 : 48; // The first cut goes through the image.
      await tool.click();
      await send("pointerdown", cut, source);
      await send("pointermove", cut + 2 * grid, source);
      await send("pointercancel", cut + 2 * grid, source);
      assert(await page.locator("#undo").isDisabled(), "cancel should leave no undo entry");
      await send("pointerdown", cut, source);
      await send("pointerup", cut, source);
      await send("pointerdown", cut, source);
      await send("pointerup", cut - grid, source);
      assert(await page.locator("#undo").isDisabled(), "upward drags and taps are no-ops");
      await send("pointerdown", cut, source);
      await send("pointermove", cut + grid, source);
      await send("pointerup", cut + 2 * grid, source);
      await page.waitForFunction(() => document.querySelector("#tool-brush").getAttribute("aria-pressed") === "true");
      const moved = await stored(table.frame[0][1] + 2 * grid);
      for (const [i, original] of before.entries()) {
        const result = moved[i], gap = original.frame[0][1] >= cut ? 2 * grid : 0;
        assert.equal(result.id, original.id);
        assert(Math.abs(result.frame[0][1] - original.frame[0][1] - gap) < .001, JSON.stringify({source, i, before:original.frame, after:result.frame, gap}));
        if (original.content.ink) {
          for (const [j, point] of original.content.ink._0.entries()) {
            const next = result.content.ink._0[j];
            assert(Math.abs(next.position[1] - point.position[1] - gap) < .001);
            assert.equal(next.radius, point.radius);
          }
        } else assert.deepEqual(result.content, original.content);
        if (original.table) assert.deepEqual(result.table, original.table);
      }
      await page.click("#undo");
      assert.deepEqual(await stored(table.frame[0][1]), before);
      await page.click("#redo");
      assert.deepEqual(await stored(table.frame[0][1] + 2 * grid), moved);
      if (source === "touch") {
        await page.click("#undo");
        await stored(table.frame[0][1]);
      }
    }
    await page.reload();
    await page.click("#continue");
    await page.click("#preview");
    await page.waitForFunction(() => document.querySelector("#pdfcount").textContent === "1 / 2");
    console.log("PASS", engine, "Insert Space with finger and pen, cancel, A4 export, undo, redo and reopening");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
