// Transcripts (word timestamps in SOURCE-file seconds) and text-based cutting.

// ---- Cache (IndexedDB) ----
const DB_NAME = "react-mvp-text";
const STORE = "words";
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(() => null);
  }
  return dbPromise;
}

const cacheKey = (file) => file.id + "|" + (file.blob ? file.blob.size : file.remote || file.url || "");

export async function loadTranscript(file) {
  const db = await openDb();
  if (!db || !file) return null;
  return new Promise((resolve) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(cacheKey(file));
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

async function saveTranscript(file, record) {
  const db = await openDb();
  if (!db) return;
  db.transaction(STORE, "readwrite").objectStore(STORE).put(record, cacheKey(file));
}

// ---- Worker ----
let worker = null;
const jobs = new Map();
let serial = 0;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./transcribe.worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (event) => {
    const { type, id } = event.data;
    const job = jobs.get(id);
    if (!job) return;
    if (type === "progress") {
      job.onProgress?.(event.data.stage, event.data.value, event.data.device);
      return;
    }
    jobs.delete(id);
    if (type === "done") job.resolve(event.data);
    else job.reject(new Error(event.data.message));
  };
  return worker;
}

// Transcribes a whole media file. Resolves with { words, model, language, device }.
export function transcribeFile(file, { model = "small", language = "auto", onProgress } = {}) {
  serial += 1;
  const id = "t" + serial;
  const promise = new Promise((resolve, reject) => {
    jobs.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ type: "run", id, blob: file.blob || null, url: file.blob ? null : (file.url || file.remote), model, language });
  }).then(async ({ words, device }) => {
    const record = { words, model, language, device, at: Date.now() };
    await saveTranscript(file, record);
    return record;
  });
  promise.cancel = () => worker?.postMessage({ type: "cancel", id });
  return promise;
}

// ---- Text-based editing ----

function merge(ranges) {
  const sorted = ranges.filter(([s, e]) => e - s > 0.01).sort((a, b) => a[0] - b[0]);
  const out = [];
  sorted.forEach(([s, e]) => {
    const last = out[out.length - 1];
    if (last && s <= last[1] + 0.01) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  });
  return out;
}

// Removes source ranges from clips of ONE track and closes the gaps (ripple).
// removals: Map(clipId -> [[sourceStart, sourceEnd], ...]). Clips keep their order and the gaps between them.
export function applyCuts(actions, removals, makeId) {
  const sorted = [...actions].sort((a, b) => a.start - b.start);
  const out = [];
  let shift = 0;
  sorted.forEach((clip) => {
    const offset = clip.offset || 0;
    const span = clip.end - clip.start;
    const start = clip.start - shift;
    const cuts = merge((removals.get(clip.id) || []).map(([s, e]) => [Math.max(offset, s), Math.min(offset + span, e)]));
    if (!cuts.length) {
      out.push({ ...clip, start, end: start + span });
      return;
    }
    const pieces = [];
    let cursor = offset;
    cuts.forEach(([s, e]) => {
      if (s - cursor > 0.04) pieces.push([cursor, s]);
      cursor = Math.max(cursor, e);
    });
    if (offset + span - cursor > 0.04) pieces.push([cursor, offset + span]);
    let at = start;
    let kept = 0;
    pieces.forEach(([s, e], index) => {
      const last = index === pieces.length - 1;
      const piece = { ...clip, id: index === 0 ? clip.id : makeId(), start: at, end: at + (e - s), offset: s };
      if (index > 0) delete piece.enter;
      if (!last) {
        delete piece.exit;
        delete piece.transition;
      }
      out.push(piece);
      at += e - s;
      kept += e - s;
    });
    shift += span - kept;
  });
  return out;
}

// Ranges of silence longer than `minimum` seconds inside a clip, as source ranges (with a little air left around words).
export function pausesIn(clip, words, minimum, pad = 0.12) {
  const offset = clip.offset || 0;
  const end = offset + (clip.end - clip.start);
  const inside = words.filter((word) => (word.s + word.e) / 2 >= offset && (word.s + word.e) / 2 <= end);
  if (!inside.length) return [];
  const ranges = [];
  let cursor = offset;
  let first = true;
  inside.forEach((word) => {
    const gapStart = first ? cursor : cursor + pad;
    if (word.s - cursor > minimum) ranges.push([gapStart, word.s - pad]);
    cursor = Math.max(cursor, word.e);
    first = false;
  });
  if (end - cursor > minimum) ranges.push([cursor + pad, end]);
  return ranges.filter(([s, e]) => e - s > 0.05);
}
