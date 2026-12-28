// Clips that are ready to upload but wait for the person to sign in. Google sign-in leaves the page, so they are kept
// in the browser's own database until the person is back. One set at a time, for an hour.
const DB = "nurlax-upload";
const STORE = "pending";
const KEY = "clips";
const KEEP_MS = 60 * 60 * 1000;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(work) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      let result;
      work(tx.objectStore(STORE), (value) => { result = value; });
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Storage failed"));
    });
  } finally {
    db.close();
  }
}

// value: { clips: [{ blob, seconds }], name, hashtags }
// Bytes, not Blobs: Safari has lost stored Blobs before.
export async function savePending({ clips, name, hashtags }) {
  const files = await Promise.all(clips.map(async ({ blob, seconds }) => ({ bytes: await blob.arrayBuffer(), type: blob.type, seconds })));
  await run((store) => store.put({ files, name, hashtags, at: Date.now() }, KEY));
}

export function dropPending() {
  return run((store) => store.delete(KEY)).catch(() => {});
}

// Takes the clips out in one step, so two open tabs never upload the same ones. null: nothing is waiting.
export async function takePending() {
  const saved = await run((store, done) => {
    const request = store.get(KEY);
    request.onsuccess = () => {
      done(request.result);
      if (request.result) store.delete(KEY);
    };
  });
  if (!saved || Date.now() - saved.at > KEEP_MS) return null;
  return {
    name: saved.name,
    hashtags: saved.hashtags,
    clips: saved.files.map(({ bytes, type, seconds }) => ({ blob: new Blob([bytes], { type }), seconds })),
  };
}
