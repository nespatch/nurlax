// Client for the Cloudflare search Worker (/worker). No models run in the browser.
import { supabase } from "./supabase.js";
import { t } from "./i18n.js";

const API = (import.meta.env.VITE_SEARCH_API_URL || "").replace(/\/$/, "");

export const searchApiEnabled = Boolean(API);

async function token() {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token || "";
}

// Signed-in calls carry the user's token; search also works without one.
async function call(route, init = {}, { needsAccount = false } = {}) {
  const value = await token();
  if (!value && needsAccount) throw new Error(t("Sign in first.", "Сначала войди в аккаунт."));
  const res = await fetch(API + route, {
    ...init,
    headers: { ...(init.headers || {}), ...(value ? { Authorization: "Bearer " + value } : {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || t("Server error ", "Ошибка сервера ") + res.status);
  return body;
}

// Ranked clips: [{ title, path, user_id, tags, transcript, score }].
export async function searchClips(query, signal) {
  const { clips } = await call("/search?q=" + encodeURIComponent(query), { signal });
  return clips || [];
}

// Registers an uploaded clip: the Worker transcribes the audio, embeds everything and inserts the row.
export async function ingestClip({ path, title, tags, audio }) {
  const form = new FormData();
  form.append("path", path);
  form.append("title", title);
  form.append("tags", tags || "");
  if (audio) form.append("audio_b64", await toBase64(audio));
  return call("/ingest", { method: "POST", body: form }, { needsAccount: true });
}

// Base64 without the data: prefix; FileReader does it natively, much faster than a JS loop.
function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// 16 kHz mono WAV of a clip's sound track, or null when it has none / it cannot be decoded.
export async function extractAudio(blob) {
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    const context = new Context();
    let decoded;
    try {
      decoded = await context.decodeAudioData(await blob.arrayBuffer());
    } finally {
      context.close();
    }
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const mono = (await offline.startRendering()).getChannelData(0);
    let peak = 0;
    for (let i = 0; i < mono.length; i += 1) peak = Math.max(peak, Math.abs(mono[i]));
    if (peak < 0.01) return null; // silent
    return toWav(mono, rate);
  } catch {
    return null;
  }
}

function toWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (offset, value) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view.buffer], { type: "audio/wav" });
}
