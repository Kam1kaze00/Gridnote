const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { readFileSync } = require("node:fs");
const engines = require("playwright");
async function checkDivider(p) {
  await p.click("#new");
  await p.click("#references");
  const divider = p.getByRole("separator",{name:"Resize Reference photos"});
  const panel = p.locator("#reference-panel"), view = p.locator("#view");
  async function drag(dx,dy) {
    const r = await divider.boundingBox(), x = r.x + r.width/2, y = r.y + r.height/2;
    await p.mouse.move(x,y); await p.mouse.down();
    await p.mouse.move(x+dx,y+dy,{steps:6}); await p.mouse.up();
  }
  const width = async () => Math.round((await panel.boundingBox()).width);
  const height = async () => Math.round((await panel.boundingBox()).height);
  const normal = await width();
  await drag(-100,0);
  const preferred = await width();
  assert.equal(preferred,normal+100);
  await p.click("#references"); await p.click("#references");
  assert.equal(await width(),preferred);
  await divider.focus(); await p.keyboard.press("ArrowRight");
  assert.equal(await width(),preferred-16);
  await p.setViewportSize({width:390,height:844});
  await p.waitForFunction(() => document.getElementById("reference-divider").getAttribute("aria-orientation")==="horizontal");
  const small = await height();
  await p.click("#page");
  const insert = p.getByRole("button", {name:"Insert page after"});
  async function pagesReachable() {
    const shelf = await panel.boundingBox(), pages = await p.locator("#pages-panel").boundingBox();
    assert(Math.abs(pages.y - shelf.y - shelf.height) <= 1, "Pages starts below References in split view");
    assert(await insert.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), "the page action receives a tap");
  }
  await pagesReachable();
  await insert.click();
  await p.getByRole("button", {name:"Go to page 2",exact:true}).waitFor();
  await drag(0,60);
  await pagesReachable();
  await p.click("#page");
  assert.equal(await height(),small+60);
  assert((await view.boundingBox()).height >= 200);
  await p.click("#saved");
  await p.waitForFunction(async ([w,h]) => {
    const {lastNotebookInfo,loadRecord} = await import("./store.mjs");
    const shelf = (await loadRecord((await lastNotebookInfo()).id)).book.referenceShelf;
    return shelf?.panelWidth === w && shelf.panelHeight === h;
  },[preferred-16,small+60]);
  await p.reload(); await p.click("#continue"); await panel.waitFor();
  assert.equal(await height(),small+60);
  await p.setViewportSize({width:1024,height:768});
  await p.waitForFunction(() => document.getElementById("reference-divider").getAttribute("aria-orientation")==="vertical");
  assert.equal(await width(),preferred-16);
  await divider.focus(); await p.keyboard.press("End");
  assert((await view.boundingBox()).width>=319);
  await p.click("#saved"); await p.reload(); await p.click("#new"); await p.click("#references");
  assert.equal(await width(),normal,"another notebook starts at its own default");
  await p.reload();
}
(async () => {
  const engine = process.env.ENGINE || "chromium",
    browser = await engines[engine].launch(
      engine === "chromium" && process.env.BROWSER_BIN
        ? { executablePath: process.env.BROWSER_BIN }
        : {},
    );
  try {
    const p = await browser.newPage({
      viewport: { width: 1024, height: 768 },
      hasTouch: true,
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(process.env.GRIDNOTE_URL);
    const clipped = await p.evaluate(async () => {
      const { turned } = await import("./rotation.mjs");
      const piece = {
        frame: [
          [10, 20],
          [80, 12],
        ],
        layoutFrame: [
          [10, 20],
          [80, 36],
        ],
        content: { text: { _0: "sample" } },
      };
      const first = turned(piece, 90),
        back = turned(first, 0);
      return [first.frame[1], back.frame[1], first.rotationMask.length];
    });
    assert(
      Math.abs(clipped[0][0] - 12) < 0.001 &&
        Math.abs(clipped[0][1] - 80) < 0.001 &&
        Math.abs(clipped[1][1] - 12) < 0.001 &&
        clipped[2] === 4,
    );
    await checkDivider(p);
    await p.click("#new");
    const file = resolve(__dirname, "fixtures/exercise.png");
    await p.locator("#imagefile").setInputFiles(file);
    const corner = p.locator("#selection-corner"),
      handle = p.locator("#rotation-handle");
    await corner.click();
    await p
      .getByRole("button", { name: "Keep as reference", exact: true })
      .click();
    const panel = p.locator("#reference-panel"),
      rows = panel.locator(".ref-rows button"),
      ref = panel.locator(".ref-view canvas"),
      rb = (k) => panel.locator('[data-r="' + k + '"]');
    await rows.first().waitFor();
    await p.waitForFunction(
      () => document.querySelector(".ref-view canvas").width > 5,
    );
    const pixels = () => ref.evaluate((c) => c.toDataURL());
    const original = await pixels();
    const fit = rb("fit");
    const fitted = await ref.boundingBox();
    await rb("plus").click();
    assert.equal(await fit.textContent(), "125%");
    await fit.click();
    assert.equal(await fit.textContent(), "100%");
    assert.equal(Math.round((await ref.boundingBox()).width), Math.round(fitted.width));
    await rb("clip").click();
    await panel.getByLabel("Keep clipping this photo").check();
    // Losing capture during a crop must not commit it when the pen returns.
    const bounds = await ref.boundingBox();
    await ref.evaluate(c => c.addEventListener("gotpointercapture", e => c.releasePointerCapture(e.pointerId), {once:true}));
    await p.mouse.move(bounds.x + 4, bounds.y + 4);
    await p.mouse.down();
    await p.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, {steps:5});
    await p.mouse.up();
    assert.equal(await rows.count(),1,"an interrupted crop leaves the original alone");
    for (const x of [0.1, 0.4]) {
      const r = await ref.boundingBox();
      await p.mouse.move(r.x + x * r.width, r.y + r.height * 0.1);
      await p.mouse.down();
      await p.mouse.move(r.x + (x + 0.3) * r.width, r.y + r.height * 0.75, {
        steps: 8,
      });
      await p.mouse.up();
    }
    await rows.nth(2).waitFor();
    await rb("clip").click();
    assert.equal(await rows.nth(2).getAttribute("aria-pressed"), "true");
    assert.notEqual(await pixels(), original);
    await rb("up").click();
    assert.equal(await rows.nth(1).textContent(), "Clip 2");
    await rb("turn").click();
    await p.waitForFunction(() => {
      const c = document.querySelector(".ref-view canvas");
      return c.height > c.width;
    });
    const rotated = await pixels();
    await rows.first().click();
    await p.evaluate(() => {
      // Exercise the browser clipboard format without touching the runner's system clipboard.
      let item;
      Object.defineProperty(navigator, "clipboard", {configurable:true,value:{
        write: async items => { item = items[0]; await item.getType("image/png"); },
        read: async () => item ? [item] : []
      }});
    });
    await rows.nth(1).click({button:"right"});
    await panel.getByRole("menuitem",{name:"Copy"}).click();
    await p.waitForFunction(() => document.querySelector(".ref-message").textContent === "Copied.");
    await ref.click({button:"right"});
    await panel.getByRole("menuitem",{name:"Paste"}).click();
    await rows.nth(3).waitFor();
    assert.equal(await rows.nth(3).textContent(),"Pasted photo");
    const copiedMatches = await ref.evaluate(async (c, expected) => {
      const img = new Image();
      img.src = expected;
      await img.decode();
      // Wait for the pasted row's full-size preview, then compare decoded pixels.
      for (let i = 0; i < 100 && (c.width !== img.width || c.height !== img.height); i++)
        await new Promise(resolve => requestAnimationFrame(resolve));
      if (c.width !== img.width || c.height !== img.height) return false;
      const check = document.createElement("canvas");
      check.width = c.width; check.height = c.height;
      const ctx = check.getContext("2d");
      ctx.drawImage(img,0,0);
      const a = ctx.getImageData(0,0,c.width,c.height).data;
      const b = c.getContext("2d").getImageData(0,0,c.width,c.height).data;
      return a.every((v,i) => Math.abs(v-b[i]) <= 2);
    },rotated);
    assert(copiedMatches,"Copying an inactive, rotated clip pastes that crop at full resolution");
    await rb("remove").click();
    await rows.nth(1).click();
    await rb("insert").click();
    await panel.locator("input[type=file]").setInputFiles([
      {
        name: "Another.png",
        mimeType: "image/png",
        buffer: readFileSync(file),
      },
    ]);
    await rows.nth(3).waitFor();
    await rb("hide").click();
    const knob = await handle.boundingBox();
    await p.mouse.move(knob.x + knob.width / 2, knob.y + knob.height / 2);
    await p.mouse.down();
    await p.mouse.move(
      knob.x + knob.width / 2 + 35,
      knob.y + knob.height / 2 + 20,
      { steps: 6 },
    );
    await p.locator("#rotation-angle").waitFor();
    await p.mouse.up();
    await handle.click();
    await p.getByRole("spinbutton", { name: "Angle in degrees" }).fill("35");
    await p.getByRole("button", { name: "Done", exact: true }).click();
    await corner.click();
    assert.equal(
      await p
        .locator("#popover")
        .getByRole("button", { name: "Rotate", exact: true })
        .count(),
      0,
    );
    await p
      .getByRole("button", { name: "Remove paper background", exact: true })
      .click();
    await p.click("#saved");
    await p.waitForFunction(async () => {
      const { lastNotebookInfo, loadRecord } = await import("./store.mjs");
      const record = await loadRecord((await lastNotebookInfo()).id);
      return record.book.objects.some(
        (o) => o.originalImage && o.content.image?._0 !== o.originalImage,
      );
    });
    await p.reload();
    await p.click("#continue");
    await corner.click();
    await p
      .getByRole("button", { name: "Restore paper background", exact: true })
      .click();
    await corner.click();
    await p.getByRole("button", { name: "Layer order" }).click();
    const down = p.getByRole("button", { name: "Move Photo backward" }).first();
    await down.click();
    await p.keyboard.press("Escape");
    await p.click("#saved");
    await p.reload();
    await p.click("#continue");
    await p.click("#references");
    assert.deepEqual(await rows.allTextContents(), [
      "Page selection",
      "Clip 2",
      "Clip 1",
      "Another",
    ]);
    await rows.first().click();
    await p.waitForFunction(
      () => document.querySelector(".ref-view canvas").width > 5,
    );
    assert.equal(await pixels(), original);
    await rb("remove").click();
    await rb("cancel").click();
    assert.equal(await rows.count(), 4);
    await rb("remove").click();
    await rb("confirm").click();
    assert.deepEqual(await rows.allTextContents(), ["Another"]);
    await rb("hide").click();
    await p.click("#preview");
    await p.locator("#pdfcanvas").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "PASS reference clipping, ordering, rotation, background, persistence, family deletion and PDF",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
