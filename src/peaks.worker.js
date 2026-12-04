// Computes waveform peaks off the main thread, so the UI and the preview never stall.
// Messages in:  { type: "job", id, blob?, url?, rate } | { type: "pause" } | { type: "resume" }
// Messages out: { type: "progress", id, peaks: Uint8Array, length } | { type: "done", id, peaks, length, status }
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, UrlSource } from "mediabunny";

let paused = false;
const queue = [];
let busy = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

self.onmessage = (event) => {
  const message = event.data;
  if (message.type === "pause") paused = true;
  else if (message.type === "resume") paused = false;
  else if (message.type === "job") {
    queue.push(message);
    pump();
  }
};

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      await run(job);
    } catch {
      self.postMessage({ type: "done", id: job.id, peaks: new Uint8Array(0), length: 0, status: "error" });
    }
  }
  busy = false;
}

async function run({ id, blob, url, rate }) {
  const input = new Input({ formats: ALL_FORMATS, source: blob ? new BlobSource(blob) : new UrlSource(url) });
  const track = await input.getPrimaryAudioTrack();
  if (!track) {
    self.postMessage({ type: "done", id, peaks: new Uint8Array(0), length: 0, status: "none" });
    return;
  }
  if (!(await track.canDecode())) {
    self.postMessage({ type: "done", id, peaks: new Uint8Array(0), length: 0, status: "error" });
    return;
  }
  const duration = await track.computeDuration().catch(() => 0);
  let peaks = new Float32Array(Math.ceil((duration || 1) * rate) + 1);
  let length = 0;
  let buffer = new Float32Array(0);
  let reported = performance.now();
  const sink = new AudioSampleSink(track);

  const snapshot = () => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = Math.round(Math.min(1, peaks[i]) * 255);
    return bytes;
  };

  for await (const sample of sink.samples()) {
    while (paused) await sleep(250);
    const frames = sample.numberOfFrames;
    const perFrame = rate / sample.sampleRate;
    const startBucket = sample.timestamp * rate;
    const need = Math.ceil(startBucket + frames * perFrame) + 1;
    if (need > peaks.length) {
      const next = new Float32Array(Math.max(need, peaks.length * 2));
      next.set(peaks);
      peaks = next;
    }
    if (buffer.length < frames) buffer = new Float32Array(frames);
    const channels = Math.min(2, sample.numberOfChannels);
    // Every 4th frame is plenty for a display peak and keeps the work ~4x lighter.
    for (let channel = 0; channel < channels; channel += 1) {
      sample.copyTo(buffer, { planeIndex: channel, format: "f32-planar" });
      for (let i = 0; i < frames; i += 4) {
        const bucket = Math.floor(startBucket + i * perFrame);
        if (bucket < 0) continue;
        const value = buffer[i] < 0 ? -buffer[i] : buffer[i];
        if (value > peaks[bucket]) peaks[bucket] = value;
      }
    }
    length = Math.max(length, Math.min(peaks.length, Math.ceil((sample.timestamp + sample.duration) * rate)));
    sample.close();
    const now = performance.now();
    if (now - reported > 1500) {
      reported = now;
      const bytes = snapshot();
      self.postMessage({ type: "progress", id, peaks: bytes, length }, [bytes.buffer]);
    }
  }
  const bytes = snapshot();
  self.postMessage({ type: "done", id, peaks: bytes, length, status: "ok" }, [bytes.buffer]);
}
