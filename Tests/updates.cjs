const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("playwright");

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
    await page.goto(process.env.GRIDNOTE_URL);
    const installed = await page.locator('meta[name="gridnote-version"]').getAttribute("content");
    assert.match(installed, /^\d+\.\d+\.\d+$/);
    await page.click("#new");
    assert.equal(requests, 0);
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
    await openCheck(stable("0.0.0"));
    await says("Your build is newer");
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
    console.log("PASS", engine, "manual update states, retry, release links and responsive guide");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
