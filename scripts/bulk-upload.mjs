// Bulk upload: every video in a folder goes to R2 as is (no re-encoding) and gets a row in public.videos.
// Title and hashtags come from the file name: "bmw m5 drift.mp4" → title "bmw m5 drift", #bmw #m5 #drift.
//
//   node scripts/bulk-upload.mjs "C:\path\to\videos" --user <supabase user id> [--tags "#bmw"] [--dry] [--jobs 4]
// --tags: the same hashtags for every file, instead of the ones taken from its name.
// --no-title: leave the title empty (the file name is still used for the stored path).
//
// Needs ADMIN_TOKEN (the Worker secret of the same name) in the environment or in .env.
// The Worker URL is VITE_MEDIA_URL or VITE_SEARCH_API_URL from .env.
// Uploaded files are remembered in <folder>/.nurlax-uploaded.json, so running it again resumes where it stopped.

import { readFileSync, existsSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, extname, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
const MAX_BYTES = 90 * 1024 * 1024; // the Worker's limit
const MAX_TAGS = 15;
// Words that make poor hashtags.
const STOP = new Set(("a an and are as at be but by for from in is it of on or the to with " +
  "и в во на не что это как с со к ко по за из у о об от до для а но же ли бы то так там тут вот").split(" "));

// --- settings ---
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...readEnv(join(root, ".env")), ...process.env };
const args = process.argv.slice(2);
const folder = args.find((arg) => !arg.startsWith("--") && !isValueOf(arg));
const userId = option("--user");
// "#bmw, #m5" → ["bmw", "m5"]
const fixedTags = option("--tags") === undefined ? null
  : [...new Set(option("--tags").toLowerCase().split(/[\s,#]+/).map((tag) => tag.replace(/[^\p{L}\p{N}_]+/gu, "")).filter(Boolean))];
const noTitle = args.includes("--no-title");
const jobs = Math.max(1, Math.min(8, Number(option("--jobs") || 4)));
const dry = args.includes("--dry");
const api = String(env.VITE_MEDIA_URL || env.VITE_SEARCH_API_URL || "").replace(/\/$/, "");
const adminToken = env.ADMIN_TOKEN;

if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) fail("Give the folder with the videos as the first argument.");
if (!dry && !/^[0-9a-f-]{36}$/i.test(userId || "")) fail("Give the uploader with --user <supabase user id>.");
if (!dry && !api) fail("No Worker URL: set VITE_MEDIA_URL or VITE_SEARCH_API_URL in .env.");
if (!dry && !adminToken) fail("No ADMIN_TOKEN: set it in the environment or in .env (same value as the Worker secret).");

// --- files ---
const logPath = join(folder, ".nurlax-uploaded.json");
const done = existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) : {};
const files = readdirSync(folder)
  .filter((name) => TYPES[extname(name).toLowerCase()])
  .sort((a, b) => a.localeCompare(b));
const todo = files.filter((name) => !done[name]);
console.log(`${files.length} videos, ${files.length - todo.length} already uploaded, ${todo.length} to go.`);

if (dry) {
  todo.slice(0, 20).forEach((name) => {
    const { title, tags } = describe(name);
    console.log(`  ${name}\n    title: ${title || "(empty)"}\n    tags:  ${tags.map((tag) => "#" + tag).join(" ") || "(none)"}`);
  });
  if (todo.length > 20) console.log(`  … and ${todo.length - 20} more`);
  process.exit(0);
}

// --- upload ---
let next = 0;
let ok = 0;
const failed = [];
await Promise.all(Array.from({ length: jobs }, worker));
console.log(`\nDone: ${ok} uploaded, ${failed.length} failed.`);
failed.forEach(({ name, error }) => console.log(`  ✗ ${name}: ${error}`));
if (failed.length) console.log("Run the same command again to retry the failed ones.");

async function worker() {
  while (next < todo.length) {
    const index = next++;
    const name = todo[index];
    try {
      const path = await uploadOne(name);
      done[name] = path;
      writeFileSync(logPath, JSON.stringify(done, null, 1));
      ok += 1;
      console.log(`[${index + 1}/${todo.length}] ✓ ${name}`);
    } catch (err) {
      failed.push({ name, error: err.message });
      console.log(`[${index + 1}/${todo.length}] ✗ ${name}: ${err.message}`);
    }
  }
}

async function uploadOne(name) {
  const file = join(folder, name);
  const size = statSync(file).size;
  if (size > MAX_BYTES) throw new Error("larger than 90 MB");
  const { title, tags, pathName } = describe(name);
  const ext = extname(name).toLowerCase();
  // Same path shape as the site: <user id>/<time>-<safe title>.<ext>
  const safe = pathName.replace(/[^\w\-]+/g, " ").trim().slice(0, 60) || "clip";
  const path = `${userId}/${Date.now()}${Math.floor(Math.random() * 1000)}-${safe}${ext}`;
  const body = await readFile(file);

  await retry(() => call("/media/" + path.split("/").map(encodeURIComponent).join("/"), {
    method: "PUT",
    headers: { "Content-Type": TYPES[ext] },
    body,
  }));
  const form = new FormData();
  form.append("path", path);
  form.append("title", title);
  form.append("tags", tags.join(" "));
  try {
    await retry(() => call("/ingest", { method: "POST", body: form }));
  } catch (err) {
    await call("/media/" + path.split("/").map(encodeURIComponent).join("/"), { method: "DELETE" }).catch(() => {});
    throw err;
  }
  return path;
}

async function call(route, init) {
  const res = await fetch(api + route, {
    ...init,
    headers: { ...(init.headers || {}), Authorization: "Bearer " + adminToken, "X-User-Id": userId },
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try { message = JSON.parse(text).error || text; } catch {}
    const error = new Error(`${res.status} ${message}`.slice(0, 200));
    error.status = res.status;
    throw error;
  }
  return text;
}

// Network hiccups and 5xx are retried; 4xx (bad request, already exists, wrong token) are not.
async function retry(fn, tries = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= tries || (err.status && err.status < 500)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

// "BMW_M5-drift (2).mp4" → title "BMW M5 drift", tags ["bmw", "m5", "drift"]
function describe(name) {
  const title = basename(name, extname(name))
    .replace(/[_]+/g, " ")
    .replace(/\s*\(\d+\)\s*$/, "") // copy numbers like "(2)"
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "clip";
  const tags = [...new Set(title.toLowerCase().split(/[\s,#\-.]+/).map((word) => word.replace(/[^\p{L}\p{N}_]+/gu, "")).filter((word) => word && !STOP.has(word)))]
    .slice(0, MAX_TAGS);
  return { title: noTitle ? "" : title, tags: fixedTags || tags, pathName: title };
}

function option(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function isValueOf(arg) {
  const index = args.indexOf(arg);
  return index > 0 && ["--user", "--jobs", "--tags"].includes(args[index - 1]);
}

function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  readFileSync(file, "utf8").split(/\r?\n/).forEach((line) => {
    const match = line.match(/^\s*([\w.]+)\s*=\s*(.*)\s*$/);
    if (match) out[match[1]] = match[2].replace(/^["']|["']$/g, "");
  });
  return out;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
