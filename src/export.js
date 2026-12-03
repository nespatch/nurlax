import { ALL_FORMATS, AudioBufferSource, BlobSource, BufferTarget, CanvasSource, Input, MovOutputFormat, Mp4OutputFormat, Output, Quality, UrlSource } from "mediabunny";
import { drawFrame, mediaInto, projectDuration, visualLayers } from "./frame.js";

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
    return false;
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

async function mixAudio(rows, files, muted, duration) {
  const sampleRate = 48000;
  const length = Math.max(1, Math.ceil(duration * sampleRate));
  const context = new OfflineAudioContext(2, length, sampleRate);
  const filesById = new Map(files.map((file) => [file.id, file]));
  const decoded = new Map();
  let any = false;
  for (const row of rows) {
    if (muted[row.id]) continue;
    for (const action of row.actions) {
      if (action.kind !== "audio" && action.kind !== "video") continue;
      const file = filesById.get(action.fileId);
      const key = action.fileId || action.url;
      if (!decoded.has(key)) {
        try {
          const bytes = file && file.blob
            ? await file.blob.arrayBuffer()
            : await (await fetch(action.url || (file && file.url) || "")).arrayBuffer();
          decoded.set(key, await context.decodeAudioData(bytes.slice(0)));
        } catch {
          decoded.set(key, null);
        }
      }
      const buffer = decoded.get(key);
      if (!buffer) continue;
      const offset = Math.max(0, action.offset || 0);
      const clipLength = Math.max(0, action.end - action.start);
      if (offset >= buffer.duration || clipLength <= 0) continue;
      const node = context.createBufferSource();
      const gain = context.createGain();
      const when = Math.max(0, action.start);
      const heard = Math.min(clipLength, buffer.duration - offset);
      const fade = Math.min(0.6, heard / 2);
      node.buffer = buffer;
      node.connect(gain);
      gain.connect(context.destination);
      gain.gain.setValueAtTime(action.enter ? 0 : 1, when);
      if (action.enter) gain.gain.linearRampToValueAtTime(1, when + fade);
      if (action.exit) {
        gain.gain.setValueAtTime(1, when + Math.max(fade, heard - fade));
        gain.gain.linearRampToValueAtTime(0, when + heard);
      }
      node.start(when, offset, heard);
      any = true;
    }
  }
  if (!any) return null;
  return context.startRendering();
}

export async function renderMp4({ rows, files, muted, ratio, resolution = 1080, fps = 30, quality = "recommended", format = "mp4", onProgress }) {
  const lengths = {};
  await Promise.all(files.map(async (file) => {
    const actual = await mediaLength(file.kind, file.blob);
    if (actual) lengths[file.id] = Math.min(actual, Number(file.duration) || actual);
  }));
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
  onProgress?.(0.02);

  const images = new Map();
  const videos = new Map();
  const imageUrls = new Set();
  const videoClips = [];
  fitted.forEach((row) => row.actions.forEach((action) => {
    if (action.kind === "image" && action.url) imageUrls.add(action.url);
    if (action.kind === "video" && action.url) videoClips.push(action);
  }));
  await Promise.all([...imageUrls].map(async (url) => images.set(url, await loadImage(url))));
  for (const action of videoClips) {
    if (!videos.has(action.id)) videos.set(action.id, await loadVideo(action.url));
  }
  const audioBuffer = await mixAudio(fitted, files, muted || {}, duration);
  onProgress?.(0.08);

  const output = new Output({
    format: new (format === "mov" ? MovOutputFormat : Mp4OutputFormat)({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const videoSource = new CanvasSource(canvas, {
    codec: "avc",
    quality: new Quality(level),
  });
  output.addVideoTrack(videoSource, { frameRate: rate });
  const audioSource = audioBuffer
    ? new AudioBufferSource({ codec: "aac", quality: new Quality(level) })
    : null;
  if (audioSource) output.addAudioTrack(audioSource);
  await output.start();

  const frameCount = Math.max(1, Math.ceil(duration * rate - 0.0001));
  for (let index = 0; index < frameCount; index += 1) {
    const time = index / rate;
    const layers = visualLayers(fitted, time);
    const drawn = layers.flatMap((layer) => layer.bridge ? [layer.bridge.from, layer.bridge.to] : [layer]);
    await Promise.all(drawn.filter((layer) => layer.kind === "video").map((layer) => {
      const video = videos.get(layer.id);
      return video ? seekTo(video, mediaInto(layer, time)) : null;
    }));
    drawFrame(ctx, width, height, layers, images, videos, time);
    await videoSource.add(time, 1 / rate);
    onProgress?.(0.08 + 0.9 * ((index + 1) / frameCount));
  }
  if (audioSource && audioBuffer) await audioSource.add(audioBuffer);
  await output.finalize();
  videos.forEach((video) => { video.removeAttribute("src"); video.load(); });
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("The video file is empty.");
  return new Blob([buffer], { type: format === "mov" ? "video/quicktime" : "video/mp4" });
}
