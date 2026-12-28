import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, Quality } from "mediabunny";
import { t } from "./i18n.js";

// Close to HandBrake's "Fast 1080p30" preset, but with a target bitrate instead of RF 22:
//   browser encoders at a constant quantizer made files several times larger than x264.
//   H.264 VBR ~2.5 Mbps at 1080p (scaled by pixel count, at least 0.8 Mbps),
//   fits inside 1920×1080 without upscaling (portrait: 1080×1920), peak 30 fps, AAC stereo 160 kbps.
const MAX_LONG = 1920;
const MAX_SHORT = 1080;
const MAX_FPS = 30;
const BITRATE_1080P = 2_500_000;
const MIN_BITRATE = 800_000;
const AUDIO_QUALITY = new Quality({ bitrate: 160_000 });

// Bitrate for the output size: 2.5 Mbps for 1920×1080, proportionally less for smaller videos.
function videoQuality(width, height) {
  const pixels = width && height ? width * height : 1920 * 1080;
  const bitrate = Math.max(MIN_BITRATE, Math.round((BITRATE_1080P * pixels) / (1920 * 1080) / 1000) * 1000);
  return new Quality({ bitrate, bitrateMode: "variable" });
}

const even = (value) => Math.max(2, Math.round(value / 2) * 2);

// Output size: the source size, scaled down (never up) to fit the box in its own orientation.
function fitSize(width, height) {
  if (!width || !height) return null;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const scale = Math.min(1, MAX_LONG / long, MAX_SHORT / short);
  return { width: even(width * scale), height: even(height * scale) };
}

export async function trimVideo(file, start, end) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const track = await input.getPrimaryVideoTrack();
  const size = track ? fitSize(await track.getDisplayWidth(), await track.getDisplayHeight()) : null;
  let fps = null;
  if (track) {
    const stats = await track.computePacketStats(100).catch(() => null);
    if (stats && stats.averagePacketRate > MAX_FPS + 0.5) fps = MAX_FPS; // peak framerate: lower rates stay as they are
  }
  const conversion = await Conversion.init({
    input,
    output,
    tracks: "all",
    video: {
      codec: "avc",
      quality: videoQuality(size?.width, size?.height),
      forceTranscode: true,
      ...(size ? { width: size.width, height: size.height, fit: "contain" } : {}),
      ...(fps ? { frameRate: fps } : {}),
    },
    audio: { codec: "aac", quality: AUDIO_QUALITY, numberOfChannels: 2, forceTranscode: true },
    trim: { start, end },
  });
  if (!conversion.isValid) throw new Error(t("This video cannot be converted in this browser.", "Этот браузер не может обработать это видео."));
  await conversion.execute();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error(t("The clip is empty.", "Клип получился пустым."));
  return new Blob([buffer], { type: "video/mp4" });
}
