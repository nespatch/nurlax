import { ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSource, Input, MovOutputFormat, Mp4OutputFormat, Output, Quality, StreamTarget, UrlSource, VideoSampleSink } from "mediabunny";
import { drawFrame, loadWatermarkFont, mediaInto, projectDuration, visualLayers } from "./frame.js";

function even(value) {
  const rounded = Math.round(value);
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function frameSize(ratio, resolution) {
  const side = Number(resolution) || 1080;
  if (ratio === "1:1") return { width: side, height: side };
  if (ratio === "9:16") return { width: side, height: even(side * 16 / 9) };
  return { width: even(side * 16 / 9), height: side };
}

export async function mediaHasSound(kind, blob, url) {
  if (kind === "audio") return true;
  if (kind !== "video") return false;
  try {
    const source = blob ? new BlobSource(blob) : (url ? new UrlSource(url) : null);
    if (!source) return false;
    const input = new Input({ formats: ALL_FORMATS, source });
    return !!(await input.getPrimaryAudioTrack());
  } catch {
    return null; // unknown: don't mark the file as silent because of a read error
  }
}

export async function mediaLength(kind, blob) {
  if (!blob || (kind !== "video" && kind !== "audio")) return 0;
  try {
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
    const track = kind === "video" ? await input.getPrimaryVideoTrack() : await input.getPrimaryAudioTrack();
    if (!track) return 0;
    const duration = await track.computeDuration();
    return Number.isFinite(duration) && duration > 0.05 ? duration : 0;
  } catch {
    return 0;
  }
}

export function fitClips(rows, lengths) {
  return (rows || []).map((row) => ({
    ...row,
    actions: (row.actions || []).map((action) => {
      const media = lengths[action.fileId];
      if (!media) return action;
      const available = Math.max(0, media - (Number(action.offset) || 0));
      const span = (Number(action.end) || 0) - (Number(action.start) || 0);
      if (span <= available + 0.05) return action;
      return { ...action, end: (Number(action.start) || 0) + available };
    }).filter((action) => (Number(action.end) || 0) - (Number(action.start) || 0) > 0.05),
  })).filter((row) => row.actions.length);
}

function loadImage(url) {
  const image = new Image();
  image.src = url;
  if (image.decode) return image.decode().then(() => image).catch(() => image);
  return new Promise((resolve) => {
    image.onload = () => resolve(image);
    image.onerror = () => resolve(image);
  });
}

function loadVideo(url) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  return new Promise((resolve, reject) => {
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error("A video file could not be opened."));
  });
}

function seekTo(video, time) {
  const limit = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.001) : time;
  const target = Math.min(Math.max(0, time), limit);
  if (video.readyState >= 2 && Math.abs(video.currentTime - target) < 0.0005) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", fail);
      resolve();
    };
    const fail = () => {
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", fail);
      reject(new Error("A video frame could not be read."));
    };
    video.addEventListener("seeked", done);
    video.addEventListener("error", fail);
    try { video.currentTime = target; } catch { fail(); }
  });
}

// ---------------------------------------------------------------------------------------------
// Streaming export: memory use stays flat no matter how long the video is.
//  * the file is written straight to disk (Save dialog, or the browser's private disk storage);
//  * audio is mixed in short chunks from only the needed parts of each source;
//  * video frames come straight from the decoder, in order, instead of seeking a <video> per frame.
// ---------------------------------------------------------------------------------------------

const AUDIO_RATE = 48000;
const AUDIO_CHUNK = 4; // seconds of audio mixed at a time

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Must be called straight from the click (the Save dialog needs a user gesture).
// Returns { writable, finish, abort } or null when only the in-memory fallback is possible.
export async function openExportTarget(fileName, format) {
  const mov = format === "mov";
  const mime = mov ? "video/quicktime" : "video/mp4";
  const extension = mov ? ".mov" : ".mp4";
  if (typeof window.showSaveFilePicker === "function") {
    const handle = await window.showSaveFilePicker({
      suggestedName: fileName,
      types: [{ description: "Video", accept: { [mime]: [extension] } }],
    }); // throws AbortError if the user cancels
    const writable = await handle.createWritable();
    return {
      writable,
      finish: async () => {},
      abort: async () => { try { await writable.abort(); } catch { /* closed */ } },
    };
  }
  try {
    const root = await navigator.storage.getDirectory();
    const stale = [];
    for await (const name of root.keys()) if (name.startsWith("export-")) stale.push(name);
    await Promise.all(stale.map((name) => root.removeEntry(name).catch(() => {})));
    const tempName = "export-" + Date.now() + extension;
    const handle = await root.getFileHandle(tempName, { create: true });
    if (typeof handle.createWritable !== "function") throw new Error("no writable");
    const writable = await handle.createWritable();
    return {
      writable,
      finish: async () => triggerDownload(await handle.getFile(), fileName),
      abort: async () => {
        try { await writable.abort(); } catch { /* closed */ }
        root.removeEntry(tempName).catch(() => {});
      },
    };
  } catch {
    return null;
  }
}

// One shared demuxer per source file. Remote files are downloaded once:
// not every server supports the partial (Range) reads that streaming from a URL needs.
function inputCache() {
  const inputs = new Map();
  return (file, url) => {
    const key = (file && file.id) || url;
    if (!inputs.has(key)) {
      inputs.set(key, (async () => {
        if (file && file.blob) return new Input({ formats: ALL_FORMATS, source: new BlobSource(file.blob) });
        try {
          const response = await fetch(url);
          if (!response.ok) throw new Error("HTTP " + response.status);
          return new Input({ formats: ALL_FORMATS, source: new BlobSource(await response.blob()) });
        } catch {
          return new Input({ formats: ALL_FORMATS, source: new UrlSource(url) });
        }
      })());
    }
    return inputs.get(key);
  };
}

// Video: for each clip, the exact list of source timestamps it needs, in export order,
// decoded with one sequential pass (samplesAtTimestamps decodes every packet at most once).
async function openFrameStream(input, times) {
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) return null;
  const sink = new VideoSampleSink(track);
  const iterator = sink.samplesAtTimestamps(times)[Symbol.asyncIterator]();
  const holder = document.createElement("canvas");
  const ctx = holder.getContext("2d", { alpha: false });
  holder.readyState = 4;
  let left = times.length;
  return {
    holder,
    async next() {
      const { value: sample, done } = await iterator.next();
      left -= 1;
      if (!done && sample) {
        const width = sample.displayWidth;
        const height = sample.displayHeight;
        if (holder.width !== width || holder.height !== height) {
          holder.width = width;
          holder.height = height;
          holder.videoWidth = width;
          holder.videoHeight = height;
        }
        sample.draw(ctx, 0, 0, width, height);
        sample.close();
      }
      if (left <= 0) await iterator.return?.();
    },
    async close() {
      try { await iterator.return?.(); } catch { /* finished */ }
    },
  };
}

// Audio: decode just [from, to) seconds of a source into an AudioBuffer of the given context.
async function decodeRange(sink, context, from, to) {
  const parts = [];
  let rate = 0;
  let channels = 1;
  for await (const sample of sink.samples(from, to)) {
    rate = sample.sampleRate;
    channels = Math.min(2, sample.numberOfChannels);
    const planes = [];
    for (let channel = 0; channel < channels; channel += 1) {
      const plane = new Float32Array(sample.numberOfFrames);
      sample.copyTo(plane, { planeIndex: channel, format: "f32-planar" });
      planes.push(plane);
    }
    parts.push({ at: sample.timestamp, planes });
    sample.close();
  }
  if (!parts.length || !rate) return null;
  const length = Math.max(1, Math.round((to - from) * rate));
  const buffer = context.createBuffer(channels, length, rate);
  for (let channel = 0; channel < channels; channel += 1) {
    const target = buffer.getChannelData(channel);
    parts.forEach(({ at, planes }) => {
      const plane = planes[Math.min(channel, planes.length - 1)];
      const start = Math.round((at - from) * rate);
      const skip = Math.max(0, -start);
      const count = Math.min(plane.length - skip, length - Math.max(0, start));
      if (count > 0) target.set(plane.subarray(skip, skip + count), Math.max(0, start));
    });
  }
  return buffer;
}

function audioClips(rows, muted, openInput, files) {
  const filesById = new Map(files.map((file) => [file.id, file]));
  const list = [];
  rows.forEach((row) => {
    if (muted[row.id]) return;
    row.actions.forEach((action) => {
      if (action.kind !== "audio" && action.kind !== "video") return;
      const file = filesById.get(action.fileId);
      // No reliance on the saved "sound" flag: if the file has an audio track, it is used.
      const url = action.url || (file && file.url) || "";
      if (!(file && file.blob) && !url) return;
      list.push({ action, input: openInput(file, url), sink: undefined });
    });
  });
  return list;
}

// Mixes [from, to) of the timeline into one AudioSample (stereo, 48 kHz).
async function mixChunk(clips, from, to) {
  const frames = Math.max(1, Math.round((to - from) * AUDIO_RATE));
  const context = new OfflineAudioContext(2, frames, AUDIO_RATE);
  let any = false;
  for (const clip of clips) {
    const { action } = clip;
    const start = Math.max(from, action.start);
    const end = Math.min(to, action.end);
    if (end <= start) continue;
    if (clip.sink === undefined) {
      try {
        const track = await (await clip.input).getPrimaryAudioTrack();
        clip.sink = track && (await track.canDecode()) ? new AudioSampleSink(track) : null;
      } catch {
        clip.sink = null;
      }
    }
    if (!clip.sink) continue;
    const offset = Math.max(0, action.offset || 0);
    const sourceFrom = offset + (start - action.start);
    const buffer = await decodeRange(clip.sink, context, sourceFrom, sourceFrom + (end - start)).catch(() => null);
    if (!buffer) continue;
    const node = context.createBufferSource();
    const gain = context.createGain();
    node.buffer = buffer;
    node.connect(gain);
    gain.connect(context.destination);
    // Fades are defined on the clip's absolute timeline and shifted into this chunk.
    const span = Math.max(0, action.end - action.start);
    const fade = Math.min(0.6, span / 2);
    const level = (t) => {
      let value = 1;
      if (action.enter && t < action.start + fade) value = Math.min(value, (t - action.start) / fade);
      if (action.exit && t > action.end - fade) value = Math.min(value, (action.end - t) / fade);
      return Math.max(0, Math.min(1, value));
    };
    gain.gain.setValueAtTime(level(start), start - from);
    if (action.enter || action.exit) {
      for (let t = start + 0.05; t < end; t += 0.05) gain.gain.linearRampToValueAtTime(level(t), t - from);
      gain.gain.linearRampToValueAtTime(level(end), end - from);
    }
    node.start(start - from);
    any = true;
  }
  const rendered = any ? await context.startRendering() : null;
  const data = new Float32Array(frames * 2);
  if (rendered) {
    data.set(rendered.getChannelData(0), 0);
    data.set(rendered.getChannelData(1), frames);
  }
  return new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: AUDIO_RATE, timestamp: from });
}

export async function renderMp4({ rows, files, muted, ratio, resolution = 1080, fps = 30, quality = "recommended", format = "mp4", onProgress, target = null, signal }) {
  const used = new Set();
  rows.forEach((row) => row.actions.forEach((action) => used.add(action.fileId)));
  const lengths = {};
  for (const file of files) {
    if (!used.has(file.id)) continue;
    const actual = await mediaLength(file.kind, file.blob);
    if (actual) lengths[file.id] = Math.min(actual, Number(file.duration) || actual);
  }
  const fitted = fitClips(rows, lengths);
  const duration = projectDuration(fitted);
  if (duration <= 0.05) throw new Error("There is nothing on the timeline.");
  const rate = Math.max(1, Number(fps) || 30);
  const level = quality === "high" ? "high" : "medium";
  const { width, height } = frameSize(ratio, resolution);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  const frameCount = Math.max(1, Math.ceil(duration * rate - 0.0001));
  const filesById = new Map(files.map((file) => [file.id, file]));
  const openInput = inputCache();
  onProgress?.(0.01);
  await loadWatermarkFont(); // the first frame must already use the right font

  // Plan: which source timestamp every video clip needs at every export frame.
  const plan = new Map(); // clip id -> { action, times: [] }
  const frameLayers = (index) => {
    const time = index / rate;
    const layers = visualLayers(fitted, time);
    return { time, layers, drawn: layers.flatMap((layer) => layer.bridge ? [layer.bridge.from, layer.bridge.to] : [layer]) };
  };
  for (let index = 0; index < frameCount; index += 1) {
    const { time, drawn } = frameLayers(index);
    drawn.forEach((layer) => {
      if (layer.kind !== "video") return;
      if (!plan.has(layer.id)) plan.set(layer.id, { action: layer, times: [] });
      plan.get(layer.id).times.push(mediaInto(layer, time));
    });
  }

  const images = new Map();
  const imageUrls = new Set();
  fitted.forEach((row) => row.actions.forEach((action) => {
    if (action.kind === "image" && action.url) imageUrls.add(action.url);
  }));
  await Promise.all([...imageUrls].map(async (url) => images.set(url, await loadImage(url))));

  const memory = !target;
  const output = new Output({
    format: new (format === "mov" ? MovOutputFormat : Mp4OutputFormat)({ fastStart: memory ? "in-memory" : false }),
    target: memory ? new BufferTarget() : new StreamTarget(target.writable, { chunked: true }),
  });
  const videoSource = new CanvasSource(canvas, { codec: "avc", quality: new Quality(level) });
  output.addVideoTrack(videoSource, { frameRate: rate });
  const clips = audioClips(fitted, muted || {}, openInput, files);
  const audioSource = clips.length ? new AudioSampleSource({ codec: "aac", quality: new Quality(level) }) : null;
  if (audioSource) output.addAudioTrack(audioSource);
  // Invisible credit in the file properties as well.
  output.setMetadataTags({ comment: "Made with nurlax.pages.dev" });
  await output.start();

  const streams = new Map(); // clip id -> frame stream (decoder) or fallback <video>
  const frames = new Map(); // clip id -> drawable for drawFrame
  let mixedUntil = 0;
  try {
    for (let index = 0; index < frameCount; index += 1) {
      if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
      const { time, layers, drawn } = frameLayers(index);

      // Keep audio a little ahead of video, so the muxer can write as it goes.
      while (audioSource && mixedUntil < Math.min(duration, time + AUDIO_CHUNK)) {
        const until = Math.min(duration, mixedUntil + AUDIO_CHUNK);
        const sample = await mixChunk(clips, mixedUntil, until);
        await audioSource.add(sample);
        sample.close();
        mixedUntil = until;
      }

      frames.clear();
      for (const layer of drawn) {
        if (layer.kind !== "video") continue;
        let stream = streams.get(layer.id);
        if (!stream) {
          const file = filesById.get(layer.fileId);
          const times = plan.get(layer.id)?.times || [];
          stream = await openInput(file, layer.url).then((input) => openFrameStream(input, times)).catch(() => null);
          if (!stream) stream = { element: await loadVideo(layer.url) }; // fallback: seek a <video>
          streams.set(layer.id, stream);
        }
        if (stream.element) {
          await seekTo(stream.element, mediaInto(layer, time));
          frames.set(layer.id, stream.element);
        } else {
          await stream.next();
          frames.set(layer.id, stream.holder);
        }
      }
      // Free decoders of clips that are over.
      streams.forEach((stream, id) => {
        const action = plan.get(id)?.action;
        if (action && time >= action.end + 1) {
          if (stream.element) { stream.element.removeAttribute("src"); stream.element.load(); }
          else stream.close();
          streams.delete(id);
        }
      });

      drawFrame(ctx, width, height, layers, images, frames, time);
      await videoSource.add(time, 1 / rate);
      onProgress?.(0.01 + 0.97 * ((index + 1) / frameCount));
    }
    while (audioSource && mixedUntil < duration) {
      const until = Math.min(duration, mixedUntil + AUDIO_CHUNK);
      const sample = await mixChunk(clips, mixedUntil, until);
      await audioSource.add(sample);
      sample.close();
      mixedUntil = until;
    }
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => {});
    await target?.abort();
    throw error;
  } finally {
    streams.forEach((stream) => {
      if (stream.element) { stream.element.removeAttribute("src"); stream.element.load(); }
      else stream.close();
    });
  }

  if (target) {
    await target.finish();
    return null;
  }
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("The video file is empty.");
  return new Blob([buffer], { type: format === "mov" ? "video/quicktime" : "video/mp4" });
}
