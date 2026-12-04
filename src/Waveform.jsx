import { memo, useEffect, useRef, useState } from "react";
import { PEAK_RATE, peaksFor } from "./waveform.js";

const MAX_CANVAS = 16384;

// Draws the audio of [offset, offset + span] seconds of a source file, stretched over the clip body.
export const Waveform = memo(function Waveform({ sourceKey, blob, url, offset, span, width, height, color = "rgba(255,255,255,0.75)" }) {
  const canvasRef = useRef(null);
  const [version, setVersion] = useState(0);
  const entry = peaksFor(sourceKey, { blob, url });

  useEffect(() => {
    if (!entry) return undefined;
    const update = (item) => setVersion(item.version);
    entry.listeners.add(update);
    setVersion(entry.version);
    return () => entry.listeners.delete(update);
  }, [entry]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !entry) return;
    const ratio = window.devicePixelRatio || 1;
    const cssWidth = Math.max(1, Math.round(width));
    const pixelWidth = Math.max(1, Math.min(MAX_CANVAS, Math.round(cssWidth * ratio)));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
    if (!entry.length || span <= 0) return;
    const peaks = entry.peaks;
    const middle = pixelHeight / 2;
    const bucketsPerPixel = (span * PEAK_RATE) / pixelWidth;
    const first = offset * PEAK_RATE;
    ctx.fillStyle = color;
    for (let x = 0; x < pixelWidth; x += 1) {
      const from = Math.floor(first + x * bucketsPerPixel);
      const to = Math.max(from + 1, Math.floor(first + (x + 1) * bucketsPerPixel));
      if (from >= entry.length) break;
      let peak = 0;
      for (let bucket = Math.max(0, from); bucket < to && bucket < entry.length; bucket += 1) {
        if (peaks[bucket] > peak) peak = peaks[bucket];
      }
      const bar = Math.max(ratio * 0.5, (peak / 255) * middle * 0.95);
      ctx.fillRect(x, middle - bar, 1, bar * 2);
    }
  }, [entry, version, offset, span, width, height, color]);

  if (!entry || (entry.done && entry.failed)) return null;
  return <canvas ref={canvasRef} className={"clip-wave" + (entry.done ? "" : " loading")} style={{ height }} />;
});
