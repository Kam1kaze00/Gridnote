import { validate, kind } from "./engine.mjs";

const database = new Promise((resolve, reject) => {
  const open = indexedDB.open("gridnote-notebooks", 1);
  open.onupgradeneeded = () => {
    for (const key of ["books", "recovery", "assets", "state"])
      open.result.createObjectStore(key);
  };
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});
const request = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const finish = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || Error("Save interrupted."));
  });
async function get(store, key) {
  const db = await database;
  return request(db.transaction(store).objectStore(store).get(key));
}
export const loadState = (key) => get("state", key);
export async function lastNotebookInfo() {
  const id = await loadState("last");
  if (!id) return null;
  const cached = await loadState("last-title");
  if (cached?.id === id) return cached;
  const previous = await get("books", id) ?? await get("recovery", id);
  return previous ? { id, title: previous.title } : null;
}
export async function saveState(key, value) {
  const db = await database,
    tx = db.transaction("state", "readwrite");
  tx.objectStore("state").put(value, key);
  await finish(tx);
}
export async function rememberNotebook(id, title) {
  const db = await database, tx = db.transaction("state", "readwrite");
  const state = tx.objectStore("state");
  state.put(id, "last");
  state.put({ id, title }, "last-title");
  await finish(tx);
}
const known = new Set();
function assetKey(id, field) {
  return id + "/" + field;
}
export async function saveRecord(book, title, previousRevision, repairing = false) {
  const db = await database,
    tx = db.transaction(["books", "recovery", "assets", "state"], "readwrite");
  const done = finish(tx);
  const record = { ...book },
    pending = new Set();
  const saveAsset = (key, data) => {
    if (!known.has(key)) {
      tx.objectStore("assets").put(data, key);
      pending.add(key);
    }
    return key;
  };
  if (record.sourcePDF) {
    record.pdfRef = saveAsset(assetKey(book.id, "pdf"), record.sourcePDF);
    delete record.sourcePDF;
  }
  record.objects = book.objects.map((o) =>
    kind(o) !== "image"
      ? o
      : {
          ...o,
          content: {
            image: {
              ref: saveAsset(assetKey(book.id, o.id), o.content.image._0),
            },
          },
        },
  );
  const files = tx.objectStore("books");
  const state = tx.objectStore("state");
  const [prior, last] = await Promise.all([request(files.get(book.id)), request(state.get("last"))]);
  if ((prior?.book?.revision ?? null) !== previousRevision) {
    tx.abort();
    try {
      await done;
    } catch {}
    throw Error(
      "This notebook was changed in another window. Download an editable copy before reopening it.",
    );
  }
  const saved = { book: record, title, updated: Date.now() };
  if (repairing || prior) tx.objectStore("recovery").put(repairing ? saved : prior, book.id);
  files.put(saved, book.id);
  // A late autosave from another window must preserve the last opened notebook.
  if (!prior && !repairing) state.put(book.id, "last");
  if ((!prior && !repairing) || last === book.id) state.put({ id: book.id, title }, "last-title");
  await done;
  for (const key of pending) known.add(key);
  return book.revision;
}
async function expand(record) {
  if (!record) return null;
  const book = { ...record.book };
  if (book.pdfRef) {
    book.sourcePDF = await get("assets", book.pdfRef);
    if (!book.sourcePDF) throw Error("Missing PDF");
    known.add(book.pdfRef);
    delete book.pdfRef;
  }
  book.objects = await Promise.all(
    book.objects.map(async (o) => {
      const ref = o.content.image?.ref;
      if (!ref) return o;
      const data = await get("assets", ref);
      if (!data) throw Error("Missing image");
      known.add(ref);
      return { ...o, content: { image: { _0: data } } };
    }),
  );
  return { ...record, book: validate(book) };
}
export async function loadRecord(id) {
  const current = await get("books", id);
  let problem;
  if (current) {
    try {
      const record = await expand(current);
      return { ...record, storedRevision: record.book.revision };
    } catch (error) { problem = error; }
  }
  const backup = await expand(await get("recovery", id));
  if (!backup) {
    if (problem) throw problem;
    return null;
  }
  const storedRevision = current?.book?.revision ?? null;
  // Advance beyond both versions, even when the backup is several edits older.
  // Other open windows must detect the repair as a new change.
  const revision = Math.max(backup.book.revision, Number.isSafeInteger(storedRevision) ? storedRevision : 0);
  return { ...backup, book: { ...backup.book, revision }, storedRevision, recovered: true };
}
export async function library() {
  const db = await database;
  const tx = db.transaction(["books", "recovery"]);
  const recovery = tx.objectStore("recovery");
  const [primary, backupIds] = await Promise.all([
    request(tx.objectStore("books").getAll()),
    request(recovery.getAllKeys()),
  ]);
  const usable = primary.filter(record => typeof record?.book?.id === "string");
  const ids = new Set(usable.map(record => record.book.id));
  // Read a full backup only if its notebook cannot be listed from the primary store.
  const backups = await Promise.all(backupIds.filter(id => !ids.has(id)).map(async id => {
    const record = await request(recovery.get(id));
    return record?.book?.id === id ? record : null;
  }));
  return usable.concat(backups.filter(Boolean))
    .map(({ title, book, updated }) => ({ title, id: book.id, updated }))
    .sort((a, b) => b.updated - a.updated);
}
