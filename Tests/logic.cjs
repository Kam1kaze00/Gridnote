const waitForStoredValue = require("./wait-for-storage.cjs");
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, firefox, webkit } = require("playwright");

async function deletedWorksheetStorage(page) {
  await page.click("#new");
  await page.setInputFiles("#imagefile", path.join(__dirname, "fixtures/exercise.png"));
  const photo = await waitForStoredValue(page, async () => {
    const store = await import("./store.mjs");
    const id = await store.loadState("last");
    const object = (await store.loadRecord(id))?.book.objects.find(o => o.content.image);
    return object && {id, objectId:object.id, png:object.content.image._0};
  });
  const read = async ({id, objectId}) => {
    const result = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await result(indexedDB.open("gridnote-notebooks"));
    try {
      const tx = db.transaction(["books", "recovery", "assets"]);
      const [current, backup, data] = await Promise.all([
        result(tx.objectStore("books").get(id)), result(tx.objectStore("recovery").get(id)),
        result(tx.objectStore("assets").get(id + "/" + objectId)),
      ]);
      return {objects:current.book.objects, backup:backup?.book.objects, data};
    } finally { db.close(); }
  };
  await page.keyboard.press("Delete");
  const savedCount = n => waitForStoredValue(page, async ({id,n}) => {
    const {loadRecord} = await import("./store.mjs");
    return (await loadRecord(id)).book.objects.length === n;
  }, {id:photo.id,n});
  await savedCount(0);
  const deleted = await page.evaluate(read, photo);
  assert.equal(deleted.backup[0].id, photo.objectId);
  assert.equal(deleted.data, photo.png, "Recovery still owns the worksheet after deletion");

  await page.keyboard.press("q");
  const sheet = await page.locator("#sheet").boundingBox();
  await page.mouse.move(sheet.x + 80, sheet.y + 100);
  await page.mouse.down();
  await page.mouse.move(sheet.x + 120, sheet.y + 115);
  await page.mouse.up();
  await savedCount(1);
  const replaced = await page.evaluate(read, photo);
  assert(replaced.objects[0].content.ink);
  assert(replaced.backup.every(o => !o.content.image));
  assert.equal(typeof replaced.data, "undefined", "Release worksheet bytes after the recovery copy advances");

  await page.keyboard.press("Control+z");
  await savedCount(0);
  await page.keyboard.press("Control+z");
  await savedCount(1);
  await page.reload();
  await page.click("#continue");
  await page.locator("#sheet").waitFor();
  assert.equal((await page.evaluate(read, photo)).data, photo.png, "Undo restores the original image after reopening");
}

async function editHistory(page) {
  await page.click("#new");
  await page.keyboard.press("r");
  const sheet = await page.locator("#sheet").boundingBox();
  await page.mouse.click(sheet.x + 100, sheet.y + 100);
  await page.fill("#editor", "First observation");
  await page.keyboard.press("Control+Enter");
  await page.mouse.click(sheet.x + 100, sheet.y + 170);
  await page.fill("#editor", "Second observation");
  await page.click("#files");
  await page.locator("#popover").getByRole("button", { name: "Undo", exact: true }).click();
  assert(await page.locator("#redo").isEnabled(), "Undoing the open text edit must leave it available for Redo");
  await page.click("#redo");
  await waitForStoredValue(page, async () => {
    const s = await import("./store.mjs");
    const record = await s.loadRecord(await s.loadState("last"));
    return record?.book.objects.some(o => o.content.text?._0 === "Second observation");
  });
}

async function copySelectedNote(page) {
  await page.click("#new");
  const value = "V = IR — measured at 22 °C";
  await page.keyboard.press("r");
  const sheet = page.locator("#sheet"), box = await sheet.boundingBox();
  await page.mouse.click(box.x + 100, box.y + 100);
  await page.fill("#editor", value);
  await page.keyboard.press("Control+Enter");
  await sheet.focus();
  await page.keyboard.press("Control+a");
  const menu = () => page.click("#selection");
  const copy = () => page.locator("#popover").getByRole("button", {name:"Copy", exact:true}).click();

  // Run an actual system paste on the disposable Linux CI runner.
  if (process.env.GITHUB_ACTIONS === "true" && process.platform === "linux" &&
      page.context().browser().browserType().name() === "chromium") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {origin:new URL(page.url()).origin});
    await menu();
    await copy();
    const outside = await page.context().browser().newPage();
    try {
      await outside.setContent("<textarea aria-label='Other app'></textarea>");
      const target = outside.getByRole("textbox");
      await target.focus();
      await outside.keyboard.press("Control+v");
      await outside.waitForFunction(expected => document.querySelector("textarea").value === expected, value);
    } finally {
      await outside.close();
      await page.bringToFront();
    }
  }

  // Exercise both clipboard paths without changing the host's clipboard.
  await page.evaluate(() => {
    let commandAllowed = true;
    const formats = new DataTransfer();
    Object.defineProperty(navigator, "clipboard", {configurable:true, value:{
      writeText: async text => { formats.clearData(); formats.setData("text/plain", text); },
    }});
    document.execCommand = command => {
      if (command !== "copy" || !commandAllowed) return false;
      formats.clearData();
      const e = new Event("copy", {bubbles:true, cancelable:true});
      Object.defineProperty(e, "clipboardData", {value:formats});
      document.activeElement.dispatchEvent(e);
      return e.defaultPrevented;
    };
    window.testClipboard = {
      text: () => formats.getData("text/plain"),
      objects: () => JSON.parse(formats.getData("application/x-gridnote-objects") || "[]"),
      useTextOnly: () => { commandAllowed = false; formats.clearData(); },
    };
  });
  await menu();
  await copy();
  assert.equal(await page.evaluate(() => window.testClipboard.text()), value,
    "a selected note must paste as its actual text outside Gridnote");
  const [source] = await page.evaluate(() => window.testClipboard.objects());
  assert.equal(source.content.text._0, value, "the same copy also contains the editable object");

  await page.evaluate(() => window.testClipboard.useTextOnly());
  await menu();
  await copy();
  assert.equal(await page.evaluate(() => window.testClipboard.text()), value);
  await menu();
  await page.locator("#popover").getByRole("button", {name:"Paste copy", exact:true}).click();
  await waitForStoredValue(page, async expected => {
    const s = await import("./store.mjs");
    const items = (await s.loadRecord(await s.loadState("last")))?.book.objects;
    return items?.length === 2 && items[0].id !== items[1].id &&
      items.every(o => o.content.text?._0 === expected);
  }, value);
}

async function lastPage(page) {
  await page.click("#new");
  await page.click("#page");
  await page.getByRole("button", { name: "Insert page after" }).click();
  await page.waitForFunction(() => document.querySelector("#page").textContent === "Page 2");
  await page.click("#files");
  await page.locator("#popover").getByRole("button", { name: "Delete this page" }).click();
  assert.equal(await page.locator("#page").textContent(), "Page 1", "the menu should land on the remaining page");
  await page.click("#undo");
  await page.getByRole("button", { name: "Go to page 2", exact: true }).waitFor();
}

async function interruptedErase(page) {
  await page.click("#new");
  const sheet = page.locator("#sheet"), box = await sheet.boundingBox();
  const x = box.x + 82, y = box.y + 98;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y);
  await page.mouse.up();
  await page.keyboard.press("e");
  await page.mouse.move(x + 40, y);
  await page.mouse.down();
  await sheet.dispatchEvent("pointercancel", { pointerType: "mouse", pointerId: 1 });
  await page.mouse.up();
  await page.click("#saved");
  const objects = await page.evaluate(async () => {
    const s = await import("./store.mjs");
    return (await s.loadRecord(await s.loadState("last"))).book.objects;
  });
  assert.equal(objects.length, 1);
  assert(objects[0].content.ink);
  await page.click("#undo");
  assert(await page.locator("#undo").isDisabled(), "canceling an erase adds no undo step");
}

async function pageEdgeInk(page) {
  const result = await page.evaluate(async () => {
    const { blank, arrangedPages, H, pageCount, inks, makeInk, transform } = await import("./engine.mjs");
    const { erasePart } = await import("./eraser.mjs");
    const { makePDF } = await import("./render.mjs");
    const original = blank();
    const points = [{position:[50,H-24],radius:4}, {position:[90,H+1],radius:4}];
    const across = makeInk(points, inks[0]);
    const cap = makeInk([{ position: [130,H+2], radius:5 }], inks[0]);
    original.objects = [across, cap];
    const left = arrangedPages(original,[0]);
    const wrongPages = [];
    for (let n = 1; n <= 60; n++) {
      const note = blank();
      note.objects = [makeInk([n*H-12,n*H+10].map(y => ({position:[30,y],radius:3})), inks[0])];
      const keep = Array.from({length:n}, (_,i) => i);
      if (pageCount(arrangedPages(note,keep)) !== n) wrongPages.push(n);
    }
    const cut = erasePart(left.objects[0], [60,H-24], [60,H-9], 1) || [];
    const moved = transform(left.objects[1], [0,0], 1, 20, -20);
    const { PDFDocument } = await import("./vendor/pdf-lib.mjs");
    const pdf = await PDFDocument.load(await makePDF(left, null));
    return { wrongPages, pages: pageCount(left), pdf: pdf.getPageCount(), ids: left.objects.map(o => o.id),
      expected: [across.id, cap.id], cutsStayInside: cut.length > 0 && cut.every(o => o.frame[0][1]+o.frame[1][1] <= H+1e-8),
      capHeight: moved.frame[1][1] };
  });
  assert.deepEqual(result.wrongPages, []);
  assert.equal(result.pages, 1);
  assert.equal(result.pdf, 1);
  assert.deepEqual(result.ids, result.expected);
  assert(result.cutsStayInside);
  assert.equal(result.capHeight, 3);
}

async function backgroundSave(page) {
  const result = await page.evaluate(async () => {
    const { saveRecord, lastNotebookInfo, loadRecord } = await import("./store.mjs");
    const { blank } = await import("./engine.mjs");
    const a = blank(), b = blank();
    await saveRecord(a, "Math", null);
    await saveRecord(b, "Physics", null);
    await saveRecord({...a, revision: a.revision+1}, "Math late edit", a.revision);
    return [(await lastNotebookInfo()).title, (await loadRecord(a.id)).title];
  });
  assert.deepEqual(result, ["Physics", "Math late edit"]);
}

async function croppedExercises(page) {
  const hits = await page.evaluate(async () => {
    const { blank, inks } = await import("./engine.mjs");
    const { scanProblems } = await import("./study.mjs");
    const book = blank();
    book.objects = [{id: crypto.randomUUID(), frame:[[40,140],[180,40]], layoutFrame:[[40,100],[180,80]],
      content:{ text:{_0:"", _1:inks[0], _2:12} }, table:{rows:2, columns:1, cells:["a+2=4","b+3=9"]}}];
    return (await scanProblems(book, null, 0)).found.map(p => p.text);
  });
  assert.deepEqual(hits, ["b+3=9"], "a cropped table offers only its visible exercise");
}

async function thumbnailJump(page) {
  // Build a long notebook in one import, then add an unused sheet beyond its last thumbnail.
  const data = await page.evaluate(async () => ({ ...(await import("./engine.mjs")).blank(), minimumPages: 24 }));
  await page.setInputFiles("#file", {name:"Lecture.gridnote", mimeType:"application/json", buffer: Buffer.from(JSON.stringify(data))});
  await page.click("#page");
  await page.locator("#view").evaluate(async el => {
    const { H, W } = await import("./engine.mjs");
    el.scrollTop = 24 * H * el.clientWidth / W;
  });
  const add = page.getByRole("button", {name: "Add this page", exact:true});
  await add.click();
  const current = page.locator('.page-thumb[aria-current="true"]');
  await current.waitFor();
  assert.equal(await current.getAttribute("data-page"), "24");
  assert(await current.evaluate(el => {
    const row = el.getBoundingClientRect(), list = el.closest(".page-list").getBoundingClientRect();
    return row.top >= list.top-1 && row.bottom <= list.bottom+1;
  }));
}

async function inheritedPaper(page) {
  await page.click("#new");
  await page.click("#paper");
  const options = page.locator("#popover");
  const choose = (name) => options.getByRole("button", { name, exact: true }).click();
  await choose("Grid");
  assert(await page.locator("#undo").isDisabled(), "Choosing the current paper must leave Undo alone");
  await choose("Dotted");
  await choose("Grid");
  await choose("Notebook default");
  await choose("Ruled");
  await page.keyboard.press("Escape");
  assert.match(await page.locator("#paper").textContent(), /Ruled/, "a reset page follows later notebook defaults");
}

async function editDuringPDFOpen(page) {
  const pick = async name => {
    await page.click("#files");
    await page.locator("#popover").getByRole("button", { name, exact: true }).click();
  };
  await page.setInputFiles("#file", path.join(__dirname, "fixtures/exercise.pdf"));
  await waitForStoredValue(page, async () => (await (await import("./store.mjs")).lastNotebookInfo())?.title === "exercise");
  await pick("New notebook");
  await waitForStoredValue(page, async () => (await (await import("./store.mjs")).lastNotebookInfo())?.title === "Untitled Notebook");
  const outgoing = await page.evaluate(async () => {
    // Hold one PDF-worker reply long enough to type in the notebook still on screen.
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message, ...args) {
      if (message?.action === "GetDocRequest" && !window.finishPDFOpen) {
        window.finishPDFOpen = () => send.call(this, message, ...args);
        return;
      }
      return send.call(this, message, ...args);
    };
    return (await import("./store.mjs")).loadState("last");
  });
  await pick("exercise");
  await page.waitForFunction(() => typeof window.finishPDFOpen === "function");
  await page.keyboard.press("r");
  const sheet = await page.locator("#sheet").boundingBox();
  await page.mouse.click(sheet.x + 120, sheet.y + 90);
  await page.locator("#editor").evaluate(input => {
    input.value = "Late observation";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    window.finishPDFOpen();
  });
  await page.waitForFunction(() => document.querySelector("#name").textContent === "exercise");
  assert(await page.locator("#editor").isHidden());
  const record = await page.evaluate(async id => (await import("./store.mjs")).loadRecord(id), outgoing);
  assert(record.book.objects.some(o => o.content.text?._0 === "Late observation"));
}

async function unusedPage(page) {
  await page.setInputFiles("#file", path.join(__dirname, "fixtures/exercise.pdf"));
  await page.locator("#sheet").waitFor();
  await page.click("#page");
  await page.evaluate(async () => {
    const { H, W } = await import("./engine.mjs");
    const view = document.querySelector("#view");
    view.scrollTop = 2 * H * view.clientWidth / W;
  });
  await page.waitForFunction(() => document.querySelector("#page").textContent === "Page 3");
  assert.equal(await page.locator('.page-thumb[aria-current="true"]').count(), 0,
    "An unused sheet must not select the last used page");
  assert(await page.locator('[data-action="delete"]').isDisabled());
  assert(await page.locator('[data-action="up"]').isDisabled());
  await page.getByRole("button", { name: "Add this page", exact: true }).click();
  assert.equal(await page.locator('.page-thumb[aria-current="true"]').getAttribute("data-page"), "2");
  await page.click("#undo");
  assert.equal(await page.locator(".page-thumb").count(), 2);
  await page.getByRole("button", { name: "Go to page 2", exact: true }).click();
  assert(await page.locator('[data-action="delete"]').isEnabled());
}

async function staleView(page) {
  await page.setInputFiles("#file", path.join(__dirname, "../docs/examples/Series circuit.gridnote"));
  await page.waitForFunction(() => document.querySelector("#name").textContent === "Series circuit");
  // A backup can predate the last selected object or the last edited table row.
  const id = await page.evaluate(async () => (await import("./store.mjs")).loadState("last"));
  async function resume(staleCell) {
    await page.reload();
    await page.locator("#continue").waitFor();
    await page.evaluate(async ({id, staleCell}) => {
      const s = await import("./store.mjs");
      const table = (await s.loadRecord(id)).book.objects.find(o => o.table);
      const view = { tool: "selector", selection: ["removed-object"] };
      if (staleCell) Object.assign(view, { editing: table.id, cell: table.table.cells.length + 1 });
      localStorage.setItem("gridnote-view-" + id, JSON.stringify(view));
    }, { id, staleCell });
    await page.click("#continue");
    await page.locator("#sheet").waitFor();
  }
  await resume(false);
  assert(await page.locator("#selection").isHidden(), "Removed objects cannot be selected after recovery");
  await resume(true);
  assert(await page.locator("#editor").isHidden(), "A removed table cell cannot receive typing after recovery");
  const valid = await page.evaluate(async id => {
    const s = await import("./store.mjs");
    const t = (await s.loadRecord(id)).book.objects.find(o => o.table).table;
    return t.cells.length === t.rows * t.columns;
  }, id);
  assert(valid);
}

async function keyboardActions(page) {
  await page.click("#new");
  await page.locator("#page").focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#page").getAttribute("aria-expanded"), "true",
    "Space activates a focused page button");
  await page.keyboard.press("r");
  const sheet = await page.locator("#sheet").boundingBox();
  await page.mouse.click(sheet.x + 100, sheet.y + 80);
  await page.fill("#editor", "Saved mid-sentence");
  await page.locator("#editor").dispatchEvent("keydown", {
    key:"Escape", code:"Escape", isComposing:true, bubbles:true, cancelable:true,
  });
  assert(await page.locator("#editor").isVisible(), "composing text receives Escape before notebook shortcuts");
  const handled = await page.locator("#editor").evaluate(el => !el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true,
  })));
  assert(handled, "Save from inside a note must not open the browser's Save Page dialog");
  assert(await page.locator("#editor").isVisible());
  await page.locator("#editor").press("Control+p");
  await page.locator("#pdfmodal[open]").waitFor({ timeout: 4000 });
  await page.click("#pdfclose");
  await waitForStoredValue(page, async () => {
    const s = await import("./store.mjs");
    return (await s.loadRecord(await s.loadState("last")))?.book.objects.some(o => o.content.text?._0 === "Saved mid-sentence");
  });
}

async function previewClipboard(page) {
  await page.click("#new");
  await page.click("#preview");
  await page.locator("#pdfmodal[open]").waitFor();
  const intercepted = await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "Pasted while reading a PDF");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    document.querySelector("#pdfclose").dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(intercepted, false, "Preview must leave the notebook clipboard handlers inactive");
  await page.click("#pdfclose");
  assert(await page.locator("#undo").isDisabled(), "Preview must not add an undoable notebook edit");
}

async function exportWhileSwitching(page) {
  await page.setInputFiles("#file", path.join(__dirname, "fixtures/exercise.pdf"));
  await page.waitForFunction(() => document.querySelector("#name").textContent === "exercise");
  // Hold PDF creation after Export captures the original notebook.
  await page.evaluate(async () => {
    const { PDFDocument } = await import("./vendor/pdf-lib.mjs");
    const create = PDFDocument.create;
    PDFDocument.create = async function(...args) {
      PDFDocument.create = create;
      await new Promise(resolve => { window.continueExport = resolve; });
      return create.apply(this, args);
    };
  });
  await page.click("#export");
  await page.waitForFunction(() => !!window.continueExport);
  await page.click("#files");
  await page.locator("#popover").getByRole("button", { name: "New notebook", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#name").textContent === "Untitled Notebook");
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: 10000 }),
    page.evaluate(() => window.continueExport()),
  ]);
  assert.equal(file.suggestedFilename(), "exercise - Annotated.pdf");
  const bytes = (await require("node:fs/promises").readFile(await file.path())).toString("base64");
  assert.equal(await page.evaluate(async b64 => {
    const { PDFDocument } = await import("./vendor/pdf-lib.mjs");
    return (await PDFDocument.load(b64)).getPageCount();
  }, bytes), 2);
}

async function partialImageImport(page) {
  await page.click("#new");
  await page.locator("#sheet").waitFor();
  const valid = require("node:fs").readFileSync(path.join(__dirname, "fixtures/exercise.png"));
  await page.setInputFiles("#imagefile", [
    { name: "first.png", mimeType: "image/png", buffer: valid },
    { name: "unreadable.png", mimeType: "image/png", buffer: Buffer.from("Incomplete photo") },
    { name: "last.png", mimeType: "image/png", buffer: valid },
  ]);
  await page.locator("#notice").waitFor();
  assert.match(await page.locator("#notice").textContent(), /unreadable\.png/);
  const frames = await waitForStoredValue(page, async () => {
    const s = await import("./store.mjs");
    const saved = await s.loadRecord(await s.loadState("last"));
    const photos = saved?.book.objects.filter(o => o.content.image);
    return photos?.length === 2 && photos.map(o => o.frame);
  });
  assert(frames[1][0][1] >= frames[0][0][1] + frames[0][1][1] + 1,
    "the next readable image is placed below the first after a file fails");
}

async function imagesWhileSwitching(page) {
  await page.click("#new");
  await page.click("#files");
  await page.locator("#popover").getByRole("button", { name: "Rename notebook…" }).click();
  await page.getByRole("textbox", { name: "Notebook name" }).fill("Original diagrams");
  await page.getByRole("button", { name: "Save name" }).click();
  const original = await waitForStoredValue(page, async () => {
    const s = await import("./store.mjs");
    const info = await s.lastNotebookInfo();
    return info?.title === "Original diagrams" && info.id;
  });
  // Delay the first of two images to force a notebook switch during decoding.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function() {
      HTMLImageElement.prototype.decode = decode;
      await new Promise(resolve => { window.continueImage = resolve; });
      return decode.call(this);
    };
    const files = new DataTransfer();
    for (const name of ["one.png", "two.png"]) files.items.add(new File([png], name, { type: "image/png" }));
    const picker = document.querySelector("#imagefile");
    picker.files = files.files;
    picker.dispatchEvent(new Event("change"));
  });
  await page.waitForFunction(() => !!window.continueImage);
  await page.click("#files");
  await page.locator("#popover").getByRole("button", { name: "New notebook", exact: true }).click();
  await page.evaluate(() => window.continueImage());
  await waitForStoredValue(page, async id => {
    const s = await import("./store.mjs");
    const last = await s.loadState("last");
    return last && last !== id && (await s.loadRecord(last))?.title === "Untitled Notebook"
      && document.querySelector("#name").textContent === "Untitled Notebook"
      && document.querySelector("#saved").textContent === "Saved";
  }, original);
  const counts = await page.evaluate(async id => {
    const s = await import("./store.mjs");
    const count = async key => (await s.loadRecord(key)).book.objects.filter(o => o.content.image).length;
    return [await count(id), await count(await s.loadState("last"))];
  }, original);
  assert.deepEqual(counts, [2, 0], "both images belong to the notebook where the import began");
}

async function backupRecovery(page) {
  await page.click("#new");
  await waitForStoredValue(page, async () => !!await (await import("./store.mjs")).lastNotebookInfo());
  const formula = "E = ½mv²";
  await page.keyboard.press("r");
  const sheet = await page.locator("#sheet").boundingBox();
  await page.mouse.click(sheet.x + 90, sheet.y + 95);
  await page.locator("#editor").fill(formula);
  await page.locator("#editor").press("Control+Enter");
  await waitForStoredValue(page, async text => {
    const s = await import("./store.mjs");
    return (await s.loadRecord(await s.loadState("last")))?.book.objects[0]?.content.text._0 === text;
  }, formula);
  const id = await page.evaluate(async () => {
    const s = await import("./store.mjs");
    const id = await s.loadState("last");
    const { book } = await s.loadRecord(id);
    await s.saveRecord({ ...book, revision: 8 }, "Lab notes", book.revision);
    await s.saveRecord({ ...book, revision: 9 }, "Lab notes", 8);
    return id;
  });
  // Simulate a damaged latest record, followed later by a missing latest record.
  async function damage(remove) {
    await page.evaluate(async ({ id, remove }) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("gridnote-notebooks");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction("books", "readwrite"), books = tx.objectStore("books");
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
          if (remove) books.delete(id);
          else {
            const req = books.get(id);
            req.onsuccess = () => books.put({ ...req.result, book: { ...req.result.book, version: -1 } }, id);
          }
        });
      } finally { db.close(); }
    }, { id, remove });
  }
  await damage(false);
  await page.reload();
  await page.click("#continue");
  await page.waitForSelector("#notice");
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "Saved");
  const restored = await page.evaluate(async id => {
    const s = await import("./store.mjs");
    const { book, title } = await s.loadRecord(id);
    let staleRejected = false;
    try { await s.saveRecord({ ...book, revision: 11 }, "Stale window", 9); }
    catch (error) { staleRejected = /another window/.test(error.message); }
    return { revision: book.revision, title, staleRejected };
  }, id);
  assert.deepEqual(restored, { revision: 10, title: "Lab notes", staleRejected: true });
  await damage(true);
  await page.reload();
  await page.click("#continue");
  await page.waitForSelector("#sheet");
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "Saved");
  assert.equal(await page.locator("#name").textContent(), "Lab notes");
  assert.equal(await page.evaluate(async id => (await (await import("./store.mjs")).loadRecord(id)).book.revision, id), 11);

  // From a different notebook, the recovery copy must still be reachable through Recent.
  await page.click("#files");
  const menu = page.locator("#popover");
  await menu.getByRole("button", {name:"New notebook", exact:true}).click();
  const other = await waitForStoredValue(page, async original => {
    const s = await import("./store.mjs");
    const last = await s.loadState("last");
    return last !== original && last;
  }, id);
  await damage(true);
  await page.click("#files");
  const recent = menu.getByRole("button", {name:"Lab notes", exact:true});
  await menu.getByRole("button", {name:"New notebook", exact:true}).waitFor();
  assert.equal(await recent.count(), 1, "Recent must include a notebook with only its recovery copy");
  await recent.click();
  await waitForStoredValue(page, async ({id, other, formula}) => {
    const s = await import("./store.mjs");
    const recovered = await s.loadRecord(id);
    return (await s.loadState("last")) === id && !recovered?.recovered &&
      recovered?.book.objects[0]?.content.text._0 === formula &&
      (await s.loadRecord(other))?.title === "Untitled Notebook";
  }, {id, other, formula});
  const titles = await page.evaluate(async () => (await (await import("./store.mjs")).library()).map(n => n.title));
  assert.deepEqual(titles, ["Lab notes", "Untitled Notebook"], "the repaired entry is listed once, most recent first");
}

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await { chromium, webkit, firefox }[engine].launch(
    engine === "chromium" && process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {});
  try {
    const failures = [];
    for (const check of [deletedWorksheetStorage, interruptedErase, pageEdgeInk, backgroundSave, thumbnailJump, croppedExercises, editHistory, copySelectedNote, lastPage, inheritedPaper, backupRecovery, editDuringPDFOpen, unusedPage, staleView, keyboardActions, previewClipboard, exportWhileSwitching, imagesWhileSwitching, partialImageImport]) {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
      try {
        await page.goto(process.env.GRIDNOTE_URL);
        await check(page);
        console.log("PASS", engine, check.name);
      } catch (error) {
        failures.push(check.name + ": " + error.message);
      } finally { await page.close(); }
    }
    assert.deepEqual(failures, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
