// Clip files live in Cloudflare R2, served and written by the Worker (/worker, routes /media/*).
import { supabase } from "./supabase.js";
import { t } from "./i18n.js";

const API = (import.meta.env.VITE_MEDIA_URL || import.meta.env.VITE_SEARCH_API_URL || "").replace(/\/$/, "");

export const mediaEnabled = Boolean(API);

function route(path) {
  return API + "/media/" + path.split("/").map(encodeURIComponent).join("/");
}

// Public URL of a clip; with download set, the browser saves it under that file name.
export function mediaUrl(path, { download } = {}) {
  if (!API || !path) return "";
  return route(path) + (download ? "?download=" + encodeURIComponent(download) : "");
}

async function call(path, init) {
  if (!API) throw new Error(t("Storage is not connected yet.", "Хранилище ещё не подключено."));
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error(t("Sign in first.", "Сначала войди в аккаунт."));
  const res = await fetch(route(path), { ...init, headers: { ...(init.headers || {}), Authorization: "Bearer " + token } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || t("Storage error ", "Ошибка хранилища ") + res.status);
  return body;
}

export function uploadMedia(path, blob, contentType = "video/mp4") {
  return call(path, { method: "PUT", body: blob, headers: { "Content-Type": contentType } });
}

export function removeMedia(path) {
  return call(path, { method: "DELETE" });
}
