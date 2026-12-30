// Sorts car videos by looking at a few frames of each: into "BMW" and "Остальные".
// Haiku looks at every video; the ones it is unsure about are looked at again by Sonnet (about $4 per 1000 of those).
//
//   node scripts/sort-cars.mjs "C:\path\to\videos" --out "C:\path\to\sorted" [--limit 200] [--bodies] [--frames 3] [--now] [--move] [--jobs 4]
//
// --limit N: only N videos, spread evenly over the folder (for a test).
// --bodies:  also sort the BMWs by model and body (BMW/M5 F90): Sonnet then looks at every BMW too.
// --frames N: frames per video, 3 by default. The price grows with it.
// --now:     ask right away instead of through the Batch API: answers in minutes, but costs twice as much.
// --move:    move the files. Without it they are hard-linked: the originals stay and no disk space is used
//            (links need --out on the same drive, and NTFS: on an exFAT drive use --move).
//
// Needs ANTHROPIC_API_KEY in the environment or in .env, and the packages @anthropic-ai/sdk and ffmpeg-static.
// Progress is kept in <out>/.sort-cars.json: run the same command again to resume or to retry the failed ones.
// The list of all answers is <out>/report.csv.

import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, dirname, extname, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import ffmpegPath from "ffmpeg-static";

// $ per million tokens; the Batch API is half of that
const MODELS = {
  haiku: { id: "claude-haiku-5-5", input: 0.1, output: 0.5 },
  sonnet: { id: "claude-sonnet-5-6", input: 2, output: 10 },
};
const OTHERS = "Остальные";
const NO_BODY = "_кузов не определён";
// Folder name → its body codes. "A|B": B is the name when the car is a real M.
const BODIES = {
  "1 Series": "E81 E87 E88 F20 F21 F40 F70", "1 Series|1M": "E82",
  "2 Series": "F22 F23 F44 F45 F46 F74 G42 U06", M2: "F87 G87",
  "3 Series": "E21 E91 F30 F31 F34 G20 G21", "3 Series|M3": "E30 E36 E46 E90 E92 E93", M3: "F80 G80 G81",
  "4 Series": "F32 F33 F36 G22 G23 G26", M4: "F82 F83 G82 G83",
  "5 Series": "E12 F07 F11 G30 G31 G60 G61", "5 Series|M5": "E28 E34 E39 E60 E61 F10", M5: "F90 G90 G99",
  "6 Series": "G32", "6 Series|M6": "E24 E63 E64 F06 F12 F13",
  "7 Series": "E23 E32 E38 E65 F01 G11 G70", "8 Series": "E31 G14 G15 G16", M8: "F91 F92 F93",
  X1: "E84 F48 U11", X2: "F39 U10", X3: "E83 F25 G01 G45", "X3 M": "F97", X4: "F26 G02", "X4 M": "F98",
  X5: "E53 F15 G05", "X5|X5 M": "E70", "X5 M": "F85 F95", X6: "F16 G06", "X6|X6 M": "E71", "X6 M": "F86 F96",
  X7: "G07", XM: "G09", "Z4|Z4 M": "E85 E86", Z4: "E89 G29", Z8: "E52", i3: "I01", i8: "I12", iX: "I20",
};
const NAME_OF = Object.fromEntries(Object.entries(BODIES).flatMap(([name, codes]) => codes.split(" ").map((code) => [code, name])));
const VIDEO = new Set([".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi"]);
const FRAME_SIZE = 768; // long edge, px
const BATCH_VIDEOS = 1000;
const BATCH_BYTES = 150 * 1024 * 1024; // the API's limit is 256 MB

const PROMPT = `These are frames from one short car video. Decide whether the video is about a BMW.
- "bmw": the main car (the one the video follows, or whose interior is shown) is a BMW, including BMW M and Alpina.
- "other": the main car is another make, or there is no car.
- "unsure": the main car can't be made out.
If there are several cars, judge the one that is most prominent across the frames. Judge by the car itself (grille, lights, badge, body, interior), not by captions or watermarks.
In "car", name the make and model as precisely as you can see, or leave it empty.`;
const PROMPT_BODIES = `${PROMPT}
For a BMW also give:
- "body": the factory body code of the main car, from its shape, lights, grille and interior. Tell M bodies from ordinary ones (M3 G80 or 3 Series G20, M4 G82 or 4 Series G22, M5 F90 or 5 Series G30). Use "unknown" when the frames don't show enough to tell the generation: a wrong code is worse than "unknown".
- "real_m": true only for a full M car (M2, M3, M4, M5, M6, M8, X5 M...), seen from its badge, side vents, quad exhaust or wide body. An M Sport package or an M340i / M550i is false.
For anything else, "body" is "unknown" and "real_m" is false.`;
const FIELDS = {
  car: { type: "string" },
  verdict: { type: "string", enum: ["bmw", "other", "unsure"] },
};
const FIELDS_BODIES = {
  ...FIELDS,
  body: { type: "string", enum: [...Object.keys(NAME_OF), "unknown"] },
  real_m: { type: "boolean" },
};

// --- settings ---
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flags = { limit: undefined, out: undefined, jobs: "4", frames: "3", bodies: false, now: false, move: false };
let source;
for (let i = 0; i < args.length; i += 1) {
  const name = args[i].replace(/^--/, "");
  if (!args[i].startsWith("--")) source = resolve(args[i]);
  else if (!(name in flags)) fail(`Unknown option ${args[i]}.`);
  else flags[name] = typeof flags[name] === "boolean" ? true : args[++i];
}
if (!source || !existsSync(source)) fail("Give the folder with the videos as the first argument.");
if (!flags.out) fail("Give the folder for the result with --out.");
const out = resolve(flags.out);
const jobs = Math.max(1, Math.min(8, Number(flags.jobs) || 4));
const frameCount = Number(flags.frames);
if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > 20) fail("--frames is a number from 1 to 20.");
// Spread from 15% to 85% of the video: 3 → 0.15, 0.5, 0.85
const FRAME_AT = Array.from({ length: frameCount }, (_, i) => (frameCount === 1 ? 0.5 : 0.15 + (0.7 * i) / (frameCount - 1)));
const limit = flags.limit === undefined ? Infinity : Number(flags.limit);
if (!(limit > 0)) fail("--limit needs a number.");
if (!flags.move && parse(source).root.toLowerCase() !== parse(out).root.toLowerCase()) {
  fail("--out is on another drive: hard links don't work there. Choose the same drive or add --move.");
}
const apiKey = process.env.ANTHROPIC_API_KEY || envKey();
if (!apiKey) fail("No ANTHROPIC_API_KEY in the environment or in .env.");
const client = new Anthropic({ apiKey, maxRetries: 5 });

mkdirSync(out, { recursive: true });
if (!flags.move) checkLinks();
const statePath = join(out, ".sort-cars.json");
// second: files waiting for Sonnet's look, done: path → { verdict, type, car, dest }, pending: batches sent but not collected yet
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : { source, done: {}, pending: [], cost: 0 };
if (state.source !== source) fail(`--out already holds the result for ${state.source}. Choose another folder.`);
state.second ??= [];
const failed = new Map();
let shots = 0; // different frames sent, to notice videos that give the same picture again and again
let shotVideos = 0;

// --- run ---
const waiting = new Set(state.pending.flatMap((batch) => Object.values(batch.items)));
const all = findVideos(source);
const second = new Set(state.second);
const todo = spread(all.filter((file) => !state.done[file] && !waiting.has(file) && !second.has(file)), limit);
console.log(`${all.length} videos: ${Object.keys(state.done).length} sorted, ${waiting.size} waiting for an answer, ${todo.length} to do now.`);

await round(todo, "haiku");
const again = state.second.filter((file) => existsSync(join(source, file)));
if (again.length) {
  console.log(`Second look at ${again.length} videos:`);
  await round(again, "sonnet");
}
finish();

async function round(files, model) {
  if (flags.now) await askNow(files, model);
  else await sendBatches(files, model);
  await collectBatches();
}

async function askNow(files, model) {
  let count = 0;
  await pool(files, async (file) => {
    try {
      const message = await client.messages.create(request(await frames(join(source, file)), model));
      accept(file, message, 1, model);
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw err;
      failed.set(file, err.message);
    }
    save();
    count += 1;
    if (count % 25 === 0 || count === files.length) console.log(`  ${count}/${files.length}`);
  });
}

async function sendBatches(files, model) {
  let requests = [];
  let items = {};
  let bytes = 0;
  let count = 0;
  const send = async () => {
    if (!requests.length) return;
    const [body, sent] = [requests, items];
    [requests, items, bytes] = [[], {}, 0];
    const batch = await client.messages.batches.create({ requests: body });
    state.pending.push({ id: batch.id, model, items: sent });
    save();
    console.log(`  sent ${body.length} videos (${count}/${files.length} prepared)`);
  };
  // Small groups, so only one group of frames is on its way when a batch fills up.
  for (let start = 0; start < files.length; start += 40) {
    await pool(files.slice(start, start + 40), async (file) => {
      try {
        const images = await frames(join(source, file));
        const id = `v${count}`;
        count += 1;
        requests.push({ custom_id: id, params: request(images, model) });
        items[id] = file;
        bytes += images.reduce((sum, image) => sum + image.length, 0);
      } catch (err) {
        count += 1;
        failed.set(file, err.message);
      }
    });
    if (requests.length >= BATCH_VIDEOS || bytes >= BATCH_BYTES) await send();
  }
  await send();
}

async function collectBatches() {
  while (state.pending.length) {
    for (const pending of [...state.pending]) {
      const batch = await client.messages.batches.retrieve(pending.id);
      if (batch.processing_status !== "ended") continue;
      for await (const { custom_id, result } of await client.messages.batches.results(pending.id)) {
        const file = pending.items[custom_id];
        if (!file || state.done[file]) continue;
        try {
          if (result.type !== "succeeded") throw new Error(result.error?.error?.message || result.type);
          accept(file, result.message, 0.5, pending.model);
        } catch (err) {
          failed.set(file, err.message);
        }
      }
      state.pending = state.pending.filter((other) => other.id !== pending.id);
      save();
      console.log(`  collected a batch, ${state.pending.length} left`);
    }
    if (state.pending.length) {
      console.log("  waiting for answers (safe to stop with Ctrl+C and run again later)…");
      await new Promise((done) => setTimeout(done, 60_000));
    }
  }
}

function request(images, model) {
  const bodies = flags.bodies && model === "sonnet"; // only the second look asks about bodies
  const properties = bodies ? FIELDS_BODIES : FIELDS;
  const schema = { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
  return {
    model: MODELS[model].id,
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    messages: [{
      role: "user",
      content: [
        ...images.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
        { type: "text", text: bodies ? PROMPT_BODIES : PROMPT },
      ],
    }],
  };
}

// Reads the answer and puts the file into its folder.
function accept(file, message, rate, model) {
  const { input_tokens, output_tokens } = message.usage;
  state.cost += ((input_tokens * MODELS[model].input + output_tokens * MODELS[model].output) / 1e6) * rate;
  if (message.stop_reason !== "end_turn") throw new Error(`no answer (${message.stop_reason})`);
  const { verdict, car, body, real_m } = JSON.parse(message.content.find((block) => block.type === "text").text);
  if (!["bmw", "other", "unsure"].includes(verdict)) throw new Error(`unknown answer ${verdict}`);
  if (model === "haiku" && (verdict === "unsure" || (flags.bodies && verdict === "bmw"))) {
    if (!state.second.includes(file)) state.second.push(file);
    return;
  }
  state.second = state.second.filter((other) => other !== file);
  const type = verdict === "bmw" ? bodyName(body, real_m) : "";
  const bmw = flags.bodies ? join("BMW", type || NO_BODY) : "BMW";
  const folder = verdict === "bmw" ? bmw : OTHERS;
  state.done[file] = { verdict, type, car, dest: place(file, folder) };
}

// "F10", true → "M5 F10"; "" for an unknown body.
function bodyName(code, isM) {
  if (!Object.hasOwn(NAME_OF, code)) return "";
  const [name, nameM = name] = NAME_OF[code].split("|");
  return `${isM ? nameM : name} ${code}`;
}

function place(file, folder) {
  mkdirSync(join(out, folder), { recursive: true });
  const { name, ext } = parse(file);
  for (let n = 1; ; n += 1) {
    const dest = join(out, folder, n === 1 ? name + ext : `${name} (${n})${ext}`);
    if (existsSync(dest)) {
      if (flags.move && !existsSync(join(source, file))) return relative(out, dest);
      // Already put here by a run that was stopped before it saved its progress.
      if (!flags.move && sameFile(join(source, file), dest)) return relative(out, dest);
      continue;
    }
    if (flags.move) renameSync(join(source, file), dest);
    else linkSync(join(source, file), dest);
    return relative(out, dest);
  }
}

// Before anything is paid for: exFAT drives have no hard links.
function checkLinks() {
  const [a, b] = [join(out, ".link-test-a"), join(out, ".link-test-b")];
  let works = true;
  try {
    writeFileSync(a, "");
    linkSync(a, b);
  } catch {
    works = false;
  }
  [a, b].forEach((path) => rmSync(path, { force: true }));
  if (!works) fail("This drive has no hard links (exFAT?). Add --move to move the files instead.");
}

function sameFile(a, b) {
  const [one, two] = [a, b].map((path) => statSync(path, { bigint: true }));
  return one.ino === two.ino && one.dev === two.dev;
}

// --- frames ---
async function frames(path) {
  const info = await ffmpeg(["-i", path]);
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(info.stderr);
  const length = time ? time[1] * 3600 + time[2] * 60 + Number(time[3]) : 0;
  const images = [];
  for (const at of length > 0 ? [...FRAME_AT, 0] : [0]) {
    if (at === 0 && images.length) break; // the very start is only for files where nothing else could be read
    const { stdout } = await ffmpeg([
      // Exact seeking: short clips often have a single key frame, so jumping between key frames gives one picture.
      "-ss", (length * at).toFixed(2), "-i", path, "-frames:v", "1", "-an",
      // Some files have non-square pixels: without the first step their cars come out stretched.
      "-vf", `scale='max(2,iw*if(sar,sar,1))':ih,setsar=1,scale=${FRAME_SIZE}:${FRAME_SIZE}:force_original_aspect_ratio=decrease`,
      "-q:v", "5", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1",
    ]);
    if (stdout.length) images.push(stdout.toString("base64"));
  }
  shots += new Set(images).size;
  shotVideos += 1;
  if (!images.length) throw new Error("can't read the video");
  return images;
}

function ffmpeg(params) {
  return new Promise((done, reject) => {
    const child = spawn(ffmpegPath, ["-hide_banner", "-nostdin", "-threads", "2", ...params], { windowsHide: true, timeout: 60_000 });
    const stdout = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", () => done({ stdout: Buffer.concat(stdout), stderr }));
  });
}

// --- helpers ---
function findVideos(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && VIDEO.has(extname(entry.name).toLowerCase()))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.startsWith(out + sep))
    .map((path) => relative(source, path))
    .sort();
}

function spread(files, count) {
  if (files.length <= count) return files;
  return Array.from({ length: count }, (_, i) => files[Math.floor((i * files.length) / count)]);
}

async function pool(items, work) {
  let next = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

function save() {
  writeFileSync(statePath + ".tmp", JSON.stringify(state));
  renameSync(statePath + ".tmp", statePath);
}

function finish() {
  save();
  const cell = (value) => `"${String(value).replaceAll('"', '""')}"`;
  const rows = Object.entries(state.done).map(([file, { verdict, type, car, dest }]) => [file, verdict, type, car, dest].map(cell).join(";"));
  writeFileSync(join(out, "report.csv"), "\uFEFF" + ["file;verdict;model;car;sorted to", ...rows].join("\r\n"));
  const count = (verdict) => Object.values(state.done).filter((item) => item.verdict === verdict).length;
  console.log(`\nBMW: ${count("bmw")}, others: ${count("other")}, unsure (put with the others): ${count("unsure")}.`);
  if (flags.bodies) {
    const types = {};
    for (const { verdict, type } of Object.values(state.done)) if (verdict === "bmw") types[type || NO_BODY] = (types[type || NO_BODY] || 0) + 1;
    Object.entries(types).sort((a, b) => b[1] - a[1]).forEach(([type, number]) => console.log(`  ${type}: ${number}`));
  }
  if (shotVideos) console.log(`Different frames per video: ${(shots / shotVideos).toFixed(1)}.`);
  console.log(`Spent in total: about $${state.cost.toFixed(4)}. List: ${join(out, "report.csv")}`);
  if (failed.size) {
    console.log(`Not sorted: ${failed.size}. Run the same command again to retry.`);
    [...failed].slice(0, 20).forEach(([file, error]) => console.log(`  ✗ ${basename(file)}: ${error}`));
  }
}

function envKey() {
  const path = join(root, ".env");
  if (!existsSync(path)) return "";
  const line = /^\s*ANTHROPIC_API_KEY\s*=\s*(.*)$/m.exec(readFileSync(path, "utf8"));
  return line ? line[1].trim().replace(/^(["'])(.*)\1$/, "$2") : "";
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
