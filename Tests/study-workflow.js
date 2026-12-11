(async function testStudyWorkflow() {
  const { blank, inks, uid, H } = await import(new URL("./engine.mjs", document.baseURI).href);
  const store = await import(new URL("./store.mjs", document.baseURI).href);
  const { settings } = await import(new URL("./devices.mjs", document.baseURI).href);
  const get = (id) => document.getElementById(id);
  const until = async (condition) => {
    for (let i = 0; i < 220; i++) {
      if (await condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error("Timed out: " + condition.toString());
  };
  const command = (name) => {
    const b = [...get("popover").querySelectorAll("button")].find(
      (b) => b.textContent === name,
    );
    if (!b) throw Error("Missing command " + name);
    b.click();
  };
  const copy = blank(),
    name = "Study " + uid();
  copy.minimumPages = 2;
  copy.objects = [
    {
      id: uid(),
      frame: [
        [65, H + 55],
        [190, 36],
      ],
      content: { text: { _0: "2x = 8", _1: inks[0], _2: 14 } },
    },
  ];
  copy.continuation = { x: 10, y: H, zoom: 2, page: 1 };
  const imported = async () => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([JSON.stringify(copy)], name + ".gridnote", {
        type: "application/json",
      }),
    );
    get("file").files = transfer.files;
    get("file").dispatchEvent(new Event("change"));
    await until(
      () =>
        get("name").textContent === name &&
        get("saved").textContent === "Saved",
    );
  };
  await imported();
  if (
    get("zoom").textContent !== "200%" ||
    !get("page").textContent.includes("2")
  )
    throw Error("Transfer lost the writing position");
  const firstID = await store.loadState("last");
  get("solve").click();
  await until(() => get("popover").querySelector(".study-actions"));
  command("Hint");
  if (
    !document.querySelector(".study-answer").textContent.includes("Hint 1") ||
    document.querySelector(".study-answer").textContent.includes("x = 4")
  )
    throw Error("Hint revealed answer");
  command("Solve");
  if (!document.querySelector(".study-answer").textContent.includes("x = 4"))
    throw Error("Missing solution");
  get("solve").click();
  get("sheet").focus();
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      key: "a",
      code: "KeyA",
      metaKey: true,
    }),
  );
  await until(() => !get("selection").hidden);
  await until(() => !get("practice-again").hidden);
  const view = get("view"), before = [view.scrollLeft, view.scrollTop];
  get("practice-again").click();
  await until(
    () =>
      get("selection").textContent === "Compare" &&
      get("saved").textContent === "Saved",
  );
  const saved = (await store.loadRecord(firstID)).book;
  if (
    saved.practiceLinks?.[0]?.source !== 1 ||
    saved.practiceLinks[0].page !== 2 ||
    saved.objects.length !== 2
  )
    throw Error("Practice changed the original or lost the question");
  if (view.scrollLeft > 1) throw Error("Practice opened past the question");
  get("zoomin").click();
  const practiceZoom = get("zoom").textContent;
  get("undo").click();
  if (get("zoom").textContent !== "200%" || Math.abs(view.scrollLeft - before[0]) > 2 ||
      Math.abs(view.scrollTop - before[1]) > 2)
    throw Error("Undo lost the exercise position");
  get("redo").click();
  if (get("zoom").textContent !== practiceZoom || get("selection").textContent !== "Compare")
    throw Error("Redo did not restore the practice page");
  get("selection").click();
  if (!get("popover").querySelector(".practice-sheets"))
    throw Error("Compare is unavailable");
  const preview = get("popover").querySelector(".practice-sheets canvas");
  if (preview.height >= preview.width)
    throw Error("A short exercise should fill the comparison preview");
  command("Back to practice");
  get("tool-brush").click();
  const favorites = get("popover").querySelector(
    '[aria-label="Favorite pens"]',
  );
  if (!favorites) throw Error("Missing favorite pens");
  favorites.value = "1";
  favorites.dispatchEvent(new Event("change"));
  if (
    settings().nib !== "Fineliner" ||
    settings().ink !== 2 ||
    settings().width !== 1
  )
    throw Error("Favorite did not restore settings");
  get("files").click();
  await until(() =>
    [...get("popover").querySelectorAll("button")].some(
      (b) => b.textContent === "Notebook launcher…",
    ),
  );
  command("Notebook launcher…");
  await until(() => !get("welcome").hidden);
  const search = get("notebook-search");
  search.value = "2x = 8";
  search.dispatchEvent(new Event("input"));
  await until(() =>
    [...get("search-results").querySelectorAll("button")].some((b) =>
      b.textContent.includes(name),
    ),
  );
  [...get("search-results").querySelectorAll("button")]
    .find((b) => b.textContent.includes(name))
    .click();
  await until(
    () => get("welcome").hidden && get("page").textContent === "Page 2",
  );
  await imported();
  await until(async () => (await store.loadState("last")) !== firstID);
  if (!(await store.loadRecord(firstID)).book.practiceLinks?.length)
    throw Error("Transfer overwrote the local attempt");
  return true;
})();
