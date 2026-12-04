import interMedium from "@fontsource/inter/files/inter-latin-500-normal.woff2?url";
export function projectDuration(rows) {
  let end = 0;
  (rows || []).forEach((row) => (row.actions || []).forEach((action) => {
    end = Math.max(end, Number(action.end) || 0);
  }));
  return end;
}

export function mediaInto(clip, time) {
  return Math.max(0, (clip.offset || 0) + time - clip.start);
}

export const TRANSITION_DURATION = {
  "focus-blur": 0.35,
  "strobe-grid": 0.22,
  "torn-paper": 0.45,
  "black-snap": 0.4,
};

function bridgeFor(actions, time, rowId) {
  const sorted = [...actions].sort((a, b) => a.start - b.start);
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const from = sorted[index];
    const to = sorted[index + 1];
    const dur = TRANSITION_DURATION[from.transition];
    if (!dur || to.start - from.end > 0.25) continue;
    const start = from.end - dur;
    if (time < start || time >= from.end) continue;
    return {
      from: { ...from, rowId },
      to: { ...to, rowId },
      t: (time - start) / dur,
      type: from.transition,
    };
  }
  return null;
}

export function visualLayers(rows, time) {
  const tracks = rows.filter((row) => row.id.startsWith("v"));
  const layers = [];
  for (let index = tracks.length - 1; index >= 0; index -= 1) {
    const row = tracks[index];
    const bridge = bridgeFor(row.actions, time, row.id);
    if (bridge) {
      layers.push({ ...bridge.from, bridge });
      continue;
    }
    const action = [...row.actions].sort((a, b) => a.start - b.start).find((item) => time >= item.start && time < item.end);
    if (action) layers.push({ ...action, rowId: row.id });
  }
  return layers;
}

export function objectRect(layer, viewWidth, viewHeight, source) {
  const scale = Number(layer.scale) || 1;
  const shiftX = (Number(layer.x) || 0) * viewWidth;
  if (layer.kind === "text") {
    const size = Math.max(16, viewHeight * 0.055) * scale;
    const width = Math.min(viewWidth * 0.92, Math.max(size * 2, (layer.name || "Text").length * size * 0.52));
    const height = size * 1.35;
    const cx = viewWidth / 2 + shiftX;
    const cy = layer.y == null
      ? viewHeight - size * 0.45 - height / 2
      : viewHeight / 2 + Number(layer.y) * viewHeight;
    return { x: cx - width / 2, y: cy - height / 2, width, height };
  }
  const sourceWidth = source && (source.w || source.videoWidth || source.naturalWidth);
  const sourceHeight = source && (source.h || source.videoHeight || source.naturalHeight);
  if (!sourceWidth || !sourceHeight) return null;
  const fit = Math.min(viewWidth / sourceWidth, viewHeight / sourceHeight) * scale;
  const width = sourceWidth * fit;
  const height = sourceHeight * fit;
  const cx = viewWidth / 2 + shiftX;
  const cy = viewHeight / 2 + (Number(layer.y) || 0) * viewHeight;
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

const ENTER = {
  "fade-in": {},
  "fade-in-fwd": { scale: 0.84 },
  "fade-in-bck": { scale: 1.18 },
  "fade-in-top": { y: -1 },
  "fade-in-right": { x: 1 },
  "fade-in-bottom": { y: 1 },
  "fade-in-left": { x: -1 },
};

const EXIT = {
  "fade-out": {},
  "fade-out-fwd": { scale: 0.84 },
  "fade-out-bck": { scale: 1.18 },
  "fade-out-top": { y: -1 },
  "fade-out-right": { x: 1 },
  "fade-out-bottom": { y: 1 },
  "fade-out-left": { x: -1 },
};

function easeOut(value) {
  return 1 - (1 - value) ** 3;
}

export function motionAt(layer, time) {
  const start = Number(layer.start) || 0;
  const span = Math.max(0.05, (Number(layer.end) || start) - start);
  const local = time - start;
  const window = Math.min(0.6, span / 2);
  let opacity = 1;
  let scale = 1;
  let dx = 0;
  let dy = 0;
  if (ENTER[layer.enter] && local < window) {
    const gone = 1 - easeOut(Math.max(0, Math.min(1, local / window)));
    const spec = ENTER[layer.enter];
    opacity *= 1 - gone;
    if (spec.scale) scale *= spec.scale + (1 - spec.scale) * (1 - gone);
    dx += (spec.x || 0) * 0.28 * gone;
    dy += (spec.y || 0) * 0.28 * gone;
  }
  if (EXIT[layer.exit] && local > span - window) {
    const gone = 1 - easeOut(Math.max(0, Math.min(1, (span - local) / window)));
    const spec = EXIT[layer.exit];
    opacity *= 1 - gone;
    if (spec.scale) scale *= spec.scale + (1 - spec.scale) * (1 - gone);
    dx += (spec.x || 0) * 0.28 * gone;
    dy += (spec.y || 0) * 0.28 * gone;
  }
  return { opacity: Math.max(0, Math.min(1, opacity)), scale, dx, dy };
}

function paintPlaced(ctx, source, viewWidth, viewHeight, layer, motion) {
  const rect = objectRect(layer, viewWidth, viewHeight, source);
  if (!rect) return;
  const effect = motion || { opacity: 1, scale: 1, dx: 0, dy: 0 };
  const width = rect.width * effect.scale;
  const height = rect.height * effect.scale;
  const x = rect.x + rect.width / 2 + effect.dx * rect.width - width / 2;
  const y = rect.y + rect.height / 2 + effect.dy * rect.height - height / 2;
  ctx.save();
  ctx.globalAlpha = effect.opacity;
  ctx.drawImage(source, x, y, width, height);
  ctx.restore();
}

function drawClip(ctx, layer, images, videos, width, height, time, opacity = 1) {
  const motion = time == null ? { opacity, scale: 1, dx: 0, dy: 0 } : motionAt(layer, time);
  if (time != null) motion.opacity *= opacity;
  if (layer.kind === "image" && layer.url) {
    const image = images.get(layer.url);
    if (image && image.complete && image.naturalWidth) paintPlaced(ctx, image, width, height, layer, motion);
  }
  if (layer.kind === "video") {
    const video = videos.get(layer.id);
    if (video && (video.readyState >= 2 || video.videoWidth)) paintPlaced(ctx, video, width, height, layer, motion);
  }
  if (layer.kind === "text") {
    const rect = objectRect(layer, width, height);
    const effect = motion || { opacity: 1, scale: 1, dx: 0, dy: 0 };
    const size = rect.height / 1.35 * effect.scale;
    ctx.save();
    ctx.globalAlpha = effect.opacity;
    ctx.fillStyle = "#fff";
    ctx.font = "600 " + size + "px Helvetica, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(layer.name || "", rect.x + rect.width / 2 + effect.dx * rect.width, rect.y + rect.height / 2 + effect.dy * rect.height, rect.width * effect.scale);
    ctx.restore();
  }
}

function paintBridge(ctx, width, height, bridge, images, videos, time) {
  const { from, to, t, type } = bridge;
  ctx.save();
  ctx.filter = "none";
  ctx.globalAlpha = 1;
  if (type === "focus-blur") {
    const eased = 1 - (1 - t) ** 2;
    ctx.save();
    ctx.filter = "blur(" + (eased * 14) + "px)";
    drawClip(ctx, from, images, videos, width, height, null, 1 - eased);
    ctx.restore();
    ctx.save();
    ctx.filter = "blur(" + ((1 - eased) * 14) + "px)";
    drawClip(ctx, to, images, videos, width, height, null, eased);
    ctx.restore();
    ctx.filter = "none";
    ctx.restore();
    return;
  }
  if (type === "strobe-grid") {
    const at = Math.max(0, t) * 0.22;
    if (at >= 0.21) drawClip(ctx, to, images, videos, width, height, null);
    else if (at < 0.04 || (at >= 0.17 && at < 0.21)) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    } else if (at >= 0.08 && at < 0.13) {
      ctx.fillStyle = "#05040a";
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.fillStyle = "#bdbdbd";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
    return;
  }
  if (type === "torn-paper") {
    const progress = Math.max(0, Math.min(1, t));
    const eased = progress * progress * (3 - 2 * progress);
    if (eased >= 0.995) {
      drawClip(ctx, to, images, videos, width, height, null);
      ctx.restore();
      return;
    }
    const edge = eased * (width + 28);
    const step = Math.max(4, height / 42);
    const jag = (y) => Math.sin(y * 0.075) * 11 + Math.sin(y * 0.21) * 6;
    drawClip(ctx, from, images, videos, width, height, null);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, height);
    for (let y = height; y >= 0; y -= step) ctx.lineTo(edge + jag(y), y);
    ctx.closePath();
    ctx.clip();
    drawClip(ctx, to, images, videos, width, height, null);
    ctx.restore();
    ctx.beginPath();
    for (let y = 0; y <= height; y += step) ctx.lineTo(edge + jag(y), y);
    ctx.lineTo(edge + 22, height);
    ctx.lineTo(edge + 22, 0);
    ctx.closePath();
    ctx.fillStyle = "#f3ead2";
    ctx.fill();
    ctx.restore();
    return;
  }
  if (type === "black-snap") {
    drawClip(ctx, to, images, videos, width, height, null);
    const snap = t < 0.72 ? 0 : (t - 0.72) / 0.28;
    const cover = snap <= 0 ? 0.84 : snap < 0.45 ? 0.84 : snap < 0.75 ? 0.28 : 0;
    if (cover > 0) {
      ctx.fillStyle = "rgba(5, 4, 10, " + cover + ")";
      ctx.fillRect(0, 0, width, height);
    }
  }
  ctx.restore();
}

export function drawFrame(ctx, width, height, layers, images, videos, time) {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  layers.forEach((layer) => {
    if (layer.bridge) {
      paintBridge(ctx, width, height, layer.bridge, images, videos, time);
      return;
    }
    const motion = time == null ? null : motionAt(layer, time);
    if (layer.kind === "image" && layer.url) {
      const image = images.get(layer.url);
      if (image && image.complete && image.naturalWidth) paintPlaced(ctx, image, width, height, layer, motion);
    }
    if (layer.kind === "video") {
      const video = videos.get(layer.id);
      if (video && (video.readyState >= 2 || video.videoWidth)) paintPlaced(ctx, video, width, height, layer, motion);
    }
    if (layer.kind === "text") {
      const rect = objectRect(layer, width, height);
      const effect = motion || { opacity: 1, scale: 1, dx: 0, dy: 0 };
      const size = rect.height / 1.35 * effect.scale;
      ctx.save();
      ctx.globalAlpha = effect.opacity;
      ctx.fillStyle = "#fff";
      ctx.font = "600 " + size + "px Helvetica, Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        layer.name || "",
        rect.x + rect.width / 2 + effect.dx * rect.width,
        rect.y + rect.height / 2 + effect.dy * rect.height,
        rect.width * effect.scale,
      );
      ctx.restore();
    }
  });
  const top = layers[layers.length - 1];
  if (top && top.license) {
    const size = Math.max(11, Math.round(height * 0.028));
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.font = size + "px Helvetica, Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(top.license, 10, 8, Math.max(20, width - 20));
  }
  if (layers.length) drawWatermark(ctx, width, height);
}

export const WATERMARK = "nurlax.pages.dev";

// Inter (open licence, close to Apple's SF Pro), bundled with the app so the mark looks the same everywhere.
const WATERMARK_FONT = "NurlaxMark";
let fontReady = null;
export function loadWatermarkFont() {
  if (!fontReady) {
    fontReady = typeof FontFace === "undefined"
      ? Promise.resolve()
      : new FontFace(WATERMARK_FONT, "url(" + interMedium + ")", { weight: "500" })
        .load()
        .then((face) => { document.fonts.add(face); })
        .catch(() => {});
  }
  return fontReady;
}
if (typeof document !== "undefined") loadWatermarkFont();

// Small, semi-transparent site name in the top-right corner of every frame
// (the stock-licence line, when present, sits top-left, so they never overlap).
export function drawWatermark(ctx, width, height) {
  const size = Math.max(9, Math.round(Math.min(width, height) * 0.022));
  const margin = Math.round(size * 1.2);
  ctx.save();
  ctx.font = "500 " + size + "px " + WATERMARK_FONT + ", 'Helvetica Neue', 'Segoe UI', Arial, sans-serif";
  if ("letterSpacing" in ctx) ctx.letterSpacing = (size * 0.02).toFixed(2) + "px";
  ctx.textBaseline = "top";
  ctx.textAlign = "right";
  ctx.globalAlpha = 0.42;
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = Math.max(1, size * 0.2);
  ctx.fillStyle = "#fff";
  ctx.fillText(WATERMARK, width - margin, margin);
  ctx.restore();
}
