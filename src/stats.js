import { supabase } from "./supabase.js";

// Public counters of a clip (supabase/clip_stats.sql). The database counts a browser once a day per clip.
const VISITOR_KEY = "nurlax-visitor";
let visitor = "";

function visitorId() {
  if (visitor) return visitor;
  try { visitor = localStorage.getItem(VISITOR_KEY) || ""; } catch { /* storage is blocked */ }
  if (!visitor) {
    visitor = crypto.randomUUID();
    try { localStorage.setItem(VISITOR_KEY, visitor); } catch { /* storage is blocked */ }
  }
  return visitor;
}

// hit: "view" | "download". Never breaks the page; local development is not counted.
export async function countClip(path, hit) {
  if (!supabase || !path || window.location.hostname === "localhost") return;
  try {
    const { error } = await supabase.rpc("count_clip", { clip_path: path, hit, visitor_id: visitorId() });
    if (error) console.warn("count_clip failed (was supabase/clip_stats.sql run?):", error.message);
  } catch { /* old browser or no network */ }
}

// { path: { views, downloads } }
export async function clipStats(paths) {
  if (!supabase || !paths.length) return {};
  const { data, error } = await supabase.from("clip_stats").select("path, views, downloads").in("path", paths);
  if (error) throw error;
  const found = Object.fromEntries(data.map((row) => [row.path, row]));
  return Object.fromEntries(paths.map((path) => [path, found[path] || { views: 0, downloads: 0 }]));
}

// Paths of the author's clips that have at least one view (or download), the most popular first. by: "views" | "downloads".
// Every path starts with its owner's id. The database returns at most 1000 rows: clips past that count as the rest.
export async function popularPaths(author, by) {
  const { data, error } = await supabase
    .from("clip_stats")
    .select("path")
    .like("path", author + "/%")
    .gt(by, 0)
    .order(by, { ascending: false })
    .order(by === "views" ? "downloads" : "views", { ascending: false })
    .order("path", { ascending: false });
  if (error) throw error;
  return data.map((row) => row.path);
}

export async function authorStats(id) {
  const { data, error } = await supabase.rpc("author_stats", { author: id });
  if (error) throw error;
  return data[0];
}
