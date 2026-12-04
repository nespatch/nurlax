const DB = "react-mvp";
const STORE = "project";
const FILES = "files";

// Media blobs live in their own store and are written once per file.
// The project record itself only holds light metadata, so frequent autosaves stay cheap.
const savedBlobs = new Set();

let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB, 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function get(store, key) {
  return new Promise((resolve, reject) => {
    store.get(key).onsuccess = (event) => resolve(event.target.result ?? null);
    store.transaction.addEventListener("error", () => reject(store.transaction.error));
  });
}

export async function loadProject() {
  const db = await openDb();
  const tx = db.transaction([STORE, FILES], "readonly");
  const record = await get(tx.objectStore(STORE), "current");
  if (!record) return null;
  const files = await Promise.all((record.files || []).map(async (file) => {
    if (file.blob) return file; // old format: blob still inside the project record
    const blob = await get(tx.objectStore(FILES), file.id);
    if (blob) savedBlobs.add(file.id);
    return { ...file, blob: blob || null };
  }));
  return { ...record, files };
}

export async function saveProject(project) {
  const db = await openDb();
  const files = project.files || [];
  const fresh = files.filter((file) => file.blob && !savedBlobs.has(file.id));
  if (fresh.length) {
    const tx = db.transaction(FILES, "readwrite");
    fresh.forEach((file) => tx.objectStore(FILES).put(file.blob, file.id));
    await done(tx);
    fresh.forEach((file) => savedBlobs.add(file.id));
  }
  const keep = new Set(files.map((file) => file.id));
  const tx = db.transaction([STORE, FILES], "readwrite");
  tx.objectStore(STORE).put({ ...project, files: files.map(({ blob, ...file }) => file) }, "current");
  [...savedBlobs].forEach((id) => {
    if (keep.has(id)) return;
    tx.objectStore(FILES).delete(id);
    savedBlobs.delete(id);
  });
  await done(tx);
}
