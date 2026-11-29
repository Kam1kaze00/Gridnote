const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("playwright");

async function installHosted(browser, installed) {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 820, height: 920 } });
  const page = await context.newPage();
  const hosted = "https://kam1kaze00.github.io/Gridnote/";
  const next = (Number(installed.split(".")[0]) + 1) + ".0.0";
  let published = false;
  await context.route(hosted + "**", async route => {
    const path = route.request().url().slice(hosted.length);
    const source = await context.request.get(new URL(path, process.env.GRIDNOTE_URL).href);
    if (published && (path === "" || path === "index.html")) {
      await route.fulfill({ contentType: "text/html", body: (await source.text()).replace(
        'name="gridnote-version" content="' + installed + '"', 'name="gridnote-version" content="' + next + '"') });
    } else await route.fulfill({ response: source });
  });
  let releaseReply;
  const held = new Promise(resolve => { releaseReply = resolve; });
  await context.route("https://api.github.com/repos/Kam1kaze00/Gridnote/releases/latest", async r => {
    await held;
    await r.fulfill({ headers: { "access-control-allow-origin": "*" },
      json: { tag_name: "v" + next, prerelease: false, draft: false } });
  });
  try {
    await page.goto(hosted);
    await page.click("#new");
    await page.keyboard.press("r");
    const box = await page.locator("#sheet").boundingBox();
    await page.mouse.click(box.x + 110, box.y + 100);
    await page.fill("#editor", "Keep this lecture note");
    const before = await page.locator("#sheet").boundingBox();
    releaseReply();
    await page.locator("#editor-update").waitFor();
    assert.equal(await page.locator("#popover").isVisible(), false);
    assert(await page.locator("#editor").evaluate(el => el === document.activeElement));
    assert.deepEqual(await page.locator("#sheet").boundingBox(), before);
    await page.keyboard.press("Control+Enter");
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    const zoom = await page.locator("#zoom").textContent();
    const y = await page.locator("#view").evaluate(el => { el.scrollTop = 555; return el.scrollTop; });
    published = true;
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === "gridnote-update-resume" && !window.permitResume) throw Error("Resume storage is full");
        return write.call(this, key, value);
      };
    });
    await page.click("#editor-update");
    const update = page.locator("#popover").getByRole("button", { name: "Update", exact: true });
    await page.getByRole("status").filter({ hasText: "Update paused." }).waitFor();
    assert.equal(await page.locator("#zoom").textContent(), zoom);
    await page.evaluate(() => { window.permitResume = true; });
    await Promise.all([page.waitForEvent("domcontentloaded"), update.click()]);
    await page.locator("#sheet").waitFor();
    assert.equal(await page.locator('meta[name="gridnote-version"]').getAttribute("content"), next);
    assert.equal(await page.locator("#zoom").textContent(), zoom);
    assert(Math.abs(await page.locator("#view").evaluate(el => el.scrollTop) - y) <= 2);
    assert(await page.evaluate(async () => {
      const s = await import("./store.mjs");
      const record = await s.loadRecord(await s.loadState("last"));
      return !sessionStorage.getItem("gridnote-update-resume") &&
        record.book.objects.some(o => o.content.text?._0 === "Keep this lecture note");
    }));
    published = false;
    await page.goto(hosted);
    await page.locator("#launcher-update").waitFor();
    assert.equal(await page.locator("#popover").isVisible(), false);
    published = true;
    await Promise.all([page.waitForEvent("domcontentloaded"), page.click("#launcher-update")]);
    await page.locator("#continue").waitFor();
    assert.equal(await page.locator('meta[name="gridnote-version"]').getAttribute("content"), next);
    assert.equal(await page.locator("#launcher-update").isVisible(), false);
  } finally { await context.close(); }
}

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await { chromium, firefox, webkit }[engine].launch(
    engine === "chromium" && process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {});
  try {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const api = "https://api.github.com/repos/Kam1kaze00/Gridnote/releases/latest";
    let requests = 0, reply;
    await context.route(api, async route => {
      requests++;
      assert.equal(route.request().method(), "GET");
      assert.equal(route.request().headers().referer, undefined);
      if (!reply) return route.abort("failed");
      await route.fulfill({ headers: { "access-control-allow-origin": "*" }, ...reply });
    });
    const startup = page.waitForRequest(api);
    await page.goto(process.env.GRIDNOTE_URL);
    await startup;
    const installed = await page.locator('meta[name="gridnote-version"]').getAttribute("content");
    assert.match(installed, /^\d+\.\d+\.\d+$/);
    await page.click("#new");
    assert.equal(requests, 1);
    assert.equal(await page.locator("#editor-update").isVisible(), false);
    const pop = page.locator("#popover");
    const stable = version => ({ json: { tag_name: "v" + version, draft: false, prerelease: false } });
    async function openCheck(response) {
      reply = response;
      if (await pop.isVisible()) await page.keyboard.press("Escape");
      await page.click("#files");
      await pop.getByRole("button", { name: "Check for Updates…" }).click();
    }
    async function says(message) {
      await pop.getByRole("status").filter({ hasText: message }).waitFor();
    }
    await openCheck(stable(installed));
    await says("Gridnote is up to date.");
    assert.equal(await pop.getByRole("link").getAttribute("href"),
      "https://github.com/Kam1kaze00/Gridnote/releases/tag/v" + installed);
    const newer = (Number(installed.split(".")[0]) + 1) + ".10.0";
    await openCheck(stable(newer));
    await says("Gridnote " + newer + " is available.");
    assert(await page.locator("#editor-update").isVisible());
    await openCheck(stable("0.0.0"));
    await says("Your build is newer");
    assert.equal(await page.locator("#editor-update").isVisible(), false);
    await openCheck(null);
    await says("Couldn’t check");
    assert.match(await pop.textContent(), /Check your connection/);
    reply = { status: 429, body: "" };
    await pop.getByRole("button", { name: "Try again" }).click();
    await pop.getByText("GitHub is limiting requests.", { exact: false }).waitFor();
    reply = stable(installed);
    await pop.getByRole("button", { name: "Try again" }).click();
    await says("Gridnote is up to date.");
    const preview = stable(newer);
    preview.json.prerelease = true;
    await openCheck(preview);
    await says("Couldn’t check");
    assert.match(await pop.textContent(), /stable release could not be read/);
    await openCheck({ body: "<html>Unavailable</html>" });
    await says("Couldn’t check");
    assert.match(await pop.textContent(), /stable release could not be read/);
    const box = await pop.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= 391);
    await page.goto(new URL("guide.html", process.env.GRIDNOTE_URL).href);
    for (const width of [320, 768, 1200]) {
      await page.setViewportSize({ width, height: 844 });
      assert(await page.evaluate(() => [...document.querySelectorAll("nav a")].every(a =>
        document.getElementById(a.hash.slice(1))) && !!document.querySelector("#ipad-privacy") &&
        document.images[0].naturalWidth > 0 && document.documentElement.scrollWidth <= innerWidth));
    }
    await installHosted(browser, installed);
    console.log("PASS", engine, "manual checks, release links, responsive guide, save failure and update resume");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
