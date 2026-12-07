import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } from "mediabunny";

export const WATERMARK = "nurlax.pages.dev";

// Draws each frame onto a canvas and puts the site address in the bottom-right corner.
// The canvas is reused: Mediabunny copies it into a new frame right after process() returns.
function watermarker() {
  let canvas = null;
  let ctx = null;
  return (sample) => {
    const width = sample.displayWidth - (sample.displayWidth % 2); // encoders want even sizes
    const height = sample.displayHeight - (sample.displayHeight % 2);
    if (!canvas || canvas.width !== width || canvas.height !== height) {
      canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
      ctx = canvas.getContext("2d");
    }
    sample.draw(ctx, 0, 0, width, height); // applies the video's rotation

    const short = Math.min(width, height);
    const size = Math.max(12, Math.round(short * 0.042));
    const margin = Math.round(size * 0.9);
    ctx.save();
    ctx.font = "600 " + size + "px Inter, 'Helvetica Neue', Arial, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = Math.max(2, size * 0.25);
    ctx.shadowOffsetY = Math.max(1, size * 0.06);
    ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
    ctx.fillText(WATERMARK, width - margin, height - margin);
    ctx.restore();
    return canvas;
  };
}

export async function trimVideo(file, start, end) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const track = await input.getPrimaryVideoTrack();
  const even = (value) => value - (value % 2);
  const fullW = track ? await track.getDisplayWidth() : 0; // after rotation, the way the video is shown
  const fullH = track ? await track.getDisplayHeight() : 0;
  const conversion = await Conversion.init({
    input,
    output,
    tracks: "all",
    video: {
      forceTranscode: true,
      process: watermarker(),
      ...(track ? { processedWidth: even(fullW), processedHeight: even(fullH) } : {}),
    },
    audio: { codec: "aac", forceTranscode: true },
    trim: { start, end },
  });
  await conversion.execute();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("The clip is empty.");
  return new Blob([buffer], { type: "video/mp4" });
}
