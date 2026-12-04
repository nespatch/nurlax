// Speech-to-text with word timestamps, fully in the browser (Whisper via transformers.js).
// The model is downloaded once from Hugging Face and then cached by the browser.
// In:  { type: "run", id, blob?, url?, model: "base" | "small", language: "auto" | "russian" | ... } | { type: "cancel", id }
// Out: { type: "progress", id, stage: "model" | "text", value: 0..1 } | { type: "done", id, words, device } | { type: "error", id, message }
import { env, pipeline } from "@huggingface/transformers";
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from "mediabunny";

env.allowLocalModels = false;

const MODELS = {
  base: "onnx-community/whisper-base_timestamped",
  small: "onnx-community/whisper-small_timestamped",
};
const RATE = 16000; // Whisper input sample rate
const SEGMENT = 60; // seconds of audio per step: frequent progress, small memory
const OVERLAP = 2; // seconds read on both sides of a step, so words on the seams are not cut

let loaded = { key: "", pipe: null, device: "" };
const cancelled = new Set();

async function hasWebGPU() {
  try {
    return !!(self.navigator && navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

async function getPipe(model, report) {
  const gpu = await hasWebGPU();
  const tries = gpu ? ["webgpu", "wasm"] : ["wasm"];
  for (const device of tries) {
    const key = model + ":" + device;
    if (loaded.key === key) return loaded;
    try {
      if (loaded.pipe) await loaded.pipe.dispose?.();
      loaded = { key: "", pipe: null, device: "" };
      const pipe = await pipeline("automatic-speech-recognition", MODELS[model] || MODELS.small, {
        device,
        dtype: device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8",
        progress_callback: (info) => {
          if (info.status === "progress_total") report("model", (info.progress || 0) / 100);
        },
      });
      loaded = { key, pipe, device };
      return loaded;
    } catch (error) {
      if (device === tries[tries.length - 1]) throw error;
    }
  }
  throw new Error("Speech model could not be loaded.");
}

// Decodes [from, to) seconds of the audio track into 16 kHz mono (box-filter downsampling).
async function segmentAudio(sink, from, to) {
  const length = Math.max(1, Math.ceil((to - from) * RATE));
  const sum = new Float32Array(length);
  const count = new Uint16Array(length);
  let buffer = new Float32Array(0);
  for await (const sample of sink.samples(from, to)) {
    const frames = sample.numberOfFrames;
    const channels = Math.min(2, sample.numberOfChannels);
    const step = RATE / sample.sampleRate;
    if (buffer.length < frames) buffer = new Float32Array(frames);
    for (let channel = 0; channel < channels; channel += 1) {
      sample.copyTo(buffer, { planeIndex: channel, format: "f32-planar" });
      const base = (sample.timestamp - from) * RATE;
      for (let i = 0; i < frames; i += 1) {
        const index = Math.floor(base + i * step);
        if (index < 0 || index >= length) continue;
        sum[index] += buffer[i];
        count[index] += 1;
      }
    }
    sample.close();
  }
  let last = 0;
  for (let i = 0; i < length; i += 1) {
    if (count[i]) last = sum[i] / count[i];
    sum[i] = last; // also fills gaps when the source rate is below 16 kHz
  }
  return sum;
}

async function run({ id, blob, url, model, language }) {
  let device = "";
  const report = (stage, value) => self.postMessage({ type: "progress", id, stage, value, device });
  report("model", 0);
  const loadedPipe = await getPipe(model, report);
  const pipe = loadedPipe.pipe;
  device = loadedPipe.device;
  let source = blob;
  if (!source) source = await (await fetch(url)).blob();
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(source) });
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error("This clip has no sound.");
  if (!(await track.canDecode())) throw new Error("This audio format can't be decoded in the browser.");
  const duration = await track.computeDuration();
  const sink = new AudioSampleSink(track);
  const words = [];
  report("text", 0);
  for (let from = 0; from < duration; from += SEGMENT) {
    if (cancelled.has(id)) throw new Error("cancelled");
    const to = Math.min(duration, from + SEGMENT);
    const windowFrom = Math.max(0, from - OVERLAP);
    const windowTo = Math.min(duration, to + OVERLAP);
    const audio = await segmentAudio(sink, windowFrom, windowTo);
    const output = await pipe(audio, {
      return_timestamps: "word",
      chunk_length_s: 30,
      stride_length_s: 5,
      task: "transcribe",
      ...(language && language !== "auto" ? { language } : {}),
    });
    (output.chunks || []).forEach((chunk) => {
      const text = String(chunk.text || "");
      if (!text.trim()) return;
      const [start, end] = chunk.timestamp || [];
      if (!Number.isFinite(start)) return;
      const s = windowFrom + start;
      // Each word belongs to the step in which it starts; the overlap only gives context.
      if (s < from || (s >= to && to < duration)) return;
      const e = windowFrom + (Number.isFinite(end) && end > start ? end : start + 0.3);
      words.push({ w: text, s: Math.round(s * 1000) / 1000, e: Math.round(Math.min(e, windowTo) * 1000) / 1000 });
    });
    report("text", to / duration);
  }
  words.sort((a, b) => a.s - b.s);
  return { words, device };
}

self.onmessage = async (event) => {
  const message = event.data;
  if (message.type === "cancel") {
    cancelled.add(message.id);
    return;
  }
  if (message.type !== "run") return;
  try {
    const { words, device } = await run(message);
    self.postMessage({ type: "done", id: message.id, words, device });
  } catch (error) {
    self.postMessage({ type: "error", id: message.id, message: String((error && error.message) || error) });
  } finally {
    cancelled.delete(message.id);
  }
};
