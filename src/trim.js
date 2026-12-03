import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } from "mediabunny";

export async function trimVideo(file, start, end) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const conversion = await Conversion.init({
    input,
    output,
    tracks: "all",
    audio: { codec: "aac", forceTranscode: true },
    trim: { start, end },
  });
  await conversion.execute();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("The clip is empty.");
  return new Blob([buffer], { type: "video/mp4" });
}
