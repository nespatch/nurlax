// Audio peaks for drawing waveforms inside timeline clips.
// Order of lookup: memory -> IndexedDB -> background Web Worker (one file at a time, paused during playback).

export const PEAK_RATE = 200; // peak buckets per second of audio; values are bytes 0..255

const cache = new Map();

function notify(entry) {
  entry.version += 1;
  entry.listeners.forEach((fn) => fn(entry));
}

// ---- Persistent cache (IndexedDB), ~0.7 MB per hour of audio. ----
const DB_NAME = "react-mvp-peaks";
const STORE = "peaks";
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

async function readStored(id) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

async function writeStored(id, bytes, length) {
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).put({ rate: PEAK_RATE, length, bytes }, id);
}

// ---- Worker ----
let worker = null;
const jobs = new Map(); // job id -> { entry, storeId, blob, url }
let pausedState = false;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./peaks.worker.js", import.meta.url), { type: "module" });
  if (pausedState) worker.postMessage({ type: "pause" });
  worker.onmessage = (event) => {
    const { type, id, peaks, length, status } = event.data;
    const job = jobs.get(id);
    if (!job) return;
    const { entry } = job;
    entry.peaks = peaks;
    entry.length = length;
    if (type === "progress") {
      notify(entry);
      return;
    }
    jobs.delete(id);
    if (status === "error") {
      fallback(job);
      return;
    }
    writeStored(job.storeId, peaks, length);
    entry.done = true;
    entry.failed = status !== "ok";
    notify(entry);
  };
  return worker;
}

// Main-thread fallback for formats the worker can't decode; only for smallish files.
async function fallback({ entry, storeId, blob }) {
  try {
    const bytes = blob && blob.size < 60 * 1024 * 1024 ? await blob.arrayBuffer() : null;
    if (!bytes) throw new Error("too big");
    const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);
    const length = Math.ceil(audio.duration * PEAK_RATE);
    const peaks = new Uint8Array(length);
    const perBucket = audio.sampleRate / PEAK_RATE;
    for (let channel = 0; channel < Math.min(2, audio.numberOfChannels); channel += 1) {
      const data = audio.getChannelData(channel);
      for (let i = 0; i < data.length; i += 4) {
        const bucket = Math.floor(i / perBucket);
        const value = Math.min(255, Math.round(Math.abs(data[i]) * 255));
        if (value > peaks[bucket]) peaks[bucket] = value;
      }
    }
    entry.peaks = peaks;
    entry.length = length;
    writeStored(storeId, peaks, length);
    entry.done = true;
    entry.failed = false;
  } catch {
    entry.done = true;
    entry.failed = true;
  }
  notify(entry);
}

// Pause background decoding while the project is playing, so playback gets the whole device.
export function setWaveformPaused(paused) {
  if (pausedState === paused) return;
  pausedState = paused;
  if (worker) worker.postMessage({ type: paused ? "pause" : "resume" });
}

let serial = 0;

// Returns a shared peak entry for a media file; listeners are notified as it fills in.
export function peaksFor(key, { blob, url }) {
  if (!key || (!blob && !url)) return null;
  let entry = cache.get(key);
  if (entry) return entry;
  entry = { peaks: new Uint8Array(0), length: 0, version: 0, done: false, failed: false, listeners: new Set() };
  cache.set(key, entry);
  const storeId = key + "|" + (blob ? blob.size : url);
  (async () => {
    const stored = await readStored(storeId).catch(() => null);
    if (stored && stored.rate === PEAK_RATE && stored.bytes instanceof Uint8Array) {
      entry.peaks = stored.bytes;
      entry.length = stored.length;
      entry.done = true;
      entry.failed = stored.length === 0;
      notify(entry);
      return;
    }
    serial += 1;
    const id = "w" + serial;
    jobs.set(id, { entry, storeId, blob, url });
    getWorker().postMessage({ type: "job", id, blob: blob || null, url: blob ? null : url, rate: PEAK_RATE });
  })();
  return entry;
}
