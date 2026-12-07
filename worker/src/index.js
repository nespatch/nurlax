// nurlax search API on Cloudflare Workers AI: the browser never downloads a model.
// Deployed by hand in the Cloudflare dashboard (Edit code → paste → Deploy). Settings there:
//   Bindings: Workers AI named AI.
//   Text: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, ALLOWED_ORIGINS (comma separated), MIN_SCORE (0.45).
//   Secrets: SUPABASE_SECRET_KEY, ADMIN_TOKEN (optional, only for /backfill).
//
// POST /ingest   multipart: path, title, tags (space/comma separated), audio_b64? or audio? (16 kHz mono WAV)
//                → transcribes the audio (Whisper), embeds title+tags and the speech (bge-m3),
//                  inserts the row into public.videos. Auth: the user's Supabase access token.
// GET  /search?q=… → embeds the query and calls public.match_videos (user's token, or as a visitor without one).
// POST /backfill → embeds title+tags for rows that have no meta_emb yet. Auth: Bearer ADMIN_TOKEN.

const WHISPER = "@cf/openai/whisper-large-v3-turbo";
const EMBED = "@cf/baai/bge-m3";
const MAX_AUDIO = 2 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try {
      const { pathname } = new URL(request.url);
      let result;
      if (pathname === "/search" && request.method === "GET") result = await search(request, env);
      else if (pathname === "/ingest" && request.method === "POST") result = await ingest(request, env);
      else if (pathname === "/backfill" && request.method === "POST") result = await backfill(request, env);
      else throw new HttpError(404, "Not found");
      return json(result, 200, cors);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      return json({ error: status === 500 ? "Server error" : err.message }, status, cors);
    }
  },
};

// Open to signed-out visitors too: without a token the query runs as the anon role.
async function search(request, env) {
  const token = optionalBearer(request);
  const q = (new URL(request.url).searchParams.get("q") || "").trim().slice(0, 200);
  if (!q) return { clips: [] };
  const [, [vector]] = await Promise.all([token ? userFrom(token, env) : null, embed(env, [q])]);
  const rows = await rest(env, token || "anon", "rpc/match_videos", {
    method: "POST",
    body: JSON.stringify({
      query_emb: toPg(vector),
      query_text: q,
      min_score: Number(env.MIN_SCORE || 0.45),
      max_rows: 60,
    }),
  });
  return { clips: rows };
}

async function ingest(request, env) {
  const token = bearer(request);
  const user = await userFrom(token, env);
  const form = await request.formData();
  const path = String(form.get("path") || "");
  const title = String(form.get("title") || "").trim().slice(0, 120);
  const tags = parseTags(String(form.get("tags") || ""));
  const audio = form.get("audio");
  const audioBase64 = String(form.get("audio_b64") || ""); // preferred: encoded in the browser, saves Worker CPU
  if (!title) throw new HttpError(400, "Title is required.");
  if (!path.startsWith(user.id + "/") || path.includes("..")) throw new HttpError(403, "Wrong clip path.");

  let transcript = null;
  if (audioBase64) {
    if (audioBase64.length > MAX_AUDIO * 1.37) throw new HttpError(413, "Audio is too large.");
    transcript = await transcribe(env, audioBase64);
  } else if (audio && typeof audio !== "string" && audio.size > 0) {
    if (audio.size > MAX_AUDIO) throw new HttpError(413, "Audio is too large.");
    transcript = await transcribe(env, toBase64(await audio.arrayBuffer()));
  }

  const texts = [metaText(title, tags)];
  if (transcript) texts.push(transcript);
  const [metaEmb, transcriptEmb] = await embed(env, texts);

  const [row] = await rest(env, null, "videos", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      user_id: user.id,
      title,
      path,
      tags,
      transcript,
      meta_emb: toPg(metaEmb),
      transcript_emb: transcriptEmb ? toPg(transcriptEmb) : null,
    }),
  });
  return { path: row.path, title: row.title, tags: row.tags, transcript: row.transcript };
}

async function backfill(request, env) {
  if (!env.ADMIN_TOKEN || bearer(request) !== env.ADMIN_TOKEN) throw new HttpError(401, "Unauthorized");
  const rows = await rest(env, null,
    "videos?select=path,title,tags&meta_emb=is.null&limit=50", { method: "GET" });
  if (!rows.length) return { updated: 0, remaining: false };
  const vectors = await embed(env, rows.map((row) => metaText(row.title, row.tags || [])));
  for (let i = 0; i < rows.length; i += 1) {
    await rest(env, null, "videos?path=eq." + encodeURIComponent(rows[i].path), {
      method: "PATCH",
      body: JSON.stringify({ meta_emb: toPg(vectors[i]) }),
    });
  }
  return { updated: rows.length, remaining: rows.length === 50 };
}

// --- AI ---

async function transcribe(env, base64) {
  const out = await env.AI.run(WHISPER, { audio: base64, vad_filter: true });
  const segments = Array.isArray(out?.segments) ? out.segments : null;
  // Whisper invents text on silence; keep only segments it believes contain speech.
  const text = segments
    ? segments.filter((s) => !(s.no_speech_prob > 0.6)).map((s) => s.text).join(" ")
    : out?.text || "";
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length >= 2 ? clean.slice(0, 2000) : null;
}

async function embed(env, texts) {
  const out = await env.AI.run(EMBED, { text: texts });
  const vectors = out?.data || out?.response;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) throw new Error("Unexpected embedding output");
  return vectors;
}

// --- Supabase ---

async function userFrom(token, env) {
  const res = await fetch(env.SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: publishableKey(env), Authorization: "Bearer " + token },
  });
  if (!res.ok) throw new HttpError(401, "Sign in again.");
  return res.json();
}

// Keys: SUPABASE_PUBLISHABLE_KEY (sb_publishable_…) and SUPABASE_SECRET_KEY (sb_secret_…).
// The legacy names SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are still read as a fallback.
function publishableKey(env) {
  return env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
}

function secretKey(env) {
  return env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
}

// token = the user's access token (JWT), or null to act as the server with the secret key.
// New Supabase keys are not JWTs: they go only in "apikey", never in "Authorization: Bearer".
// token = "anon" for a signed-out visitor: publishable key alone.
async function rest(env, token, route, init) {
  const auth = token === "anon"
    ? { apikey: publishableKey(env), ...(publishableKey(env).startsWith("eyJ") ? { Authorization: "Bearer " + publishableKey(env) } : {}) }
    : token
    ? { apikey: publishableKey(env), Authorization: "Bearer " + token }
    : { apikey: secretKey(env), ...(secretKey(env).startsWith("eyJ") ? { Authorization: "Bearer " + secretKey(env) } : {}) };
  const res = await fetch(env.SUPABASE_URL + "/rest/v1/" + route, {
    ...init,
    headers: {
      ...auth,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error("Supabase " + res.status + ": " + body);
  return body ? JSON.parse(body) : null;
}

// --- helpers ---

function metaText(title, tags) {
  return tags.length ? title + ". " + tags.join(", ") : title;
}

function parseTags(raw) {
  const tags = raw.split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").toLowerCase().trim()).filter(Boolean);
  return [...new Set(tags)].slice(0, 15).map((tag) => tag.slice(0, 40));
}

function toPg(vector) {
  return "[" + vector.join(",") + "]";
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function optionalBearer(request) {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

function bearer(request) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) throw new HttpError(401, "Sign in first.");
  return token;
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((item) => item.trim()).filter(Boolean);
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0] || "",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
