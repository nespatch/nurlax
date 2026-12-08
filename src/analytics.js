// Product analytics (PostHog). Turned on only when VITE_POSTHOG_KEY is set in .env.
// Events (the whole list, keep it small):
//   site_visited      { page: "library" | "watch" }       once per page load ($pageview is captured too)
//   clip_viewed       { clip, source: "watch" | "library_sound" }
//   search_performed  { query, results, mode: "semantic" | "title" }
//   clip_shared       { clip, via: "system" | "copy" }
//   clip_downloaded   { clip }
//   clip_uploaded     { clip, seconds, tags }
//   telegram_clicked  {}
//   signed_in / signed_out
// "clip" is the clip's storage path (public anyway). No e-mails or nicknames are sent.
import posthog from "posthog-js";

const key = import.meta.env.VITE_POSTHOG_KEY;
const host = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";

let enabled = false;

export function initAnalytics() {
  if (enabled || !key) return;
  posthog.init(key, {
    api_host: host,
    person_profiles: "identified_only", // anonymous visitors don't create person profiles
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: false, // only the events below, nothing else from the page
    disable_session_recording: true,
  });
  enabled = true;
}

export function track(event, properties) {
  if (!enabled) return;
  try { posthog.capture(event, properties); } catch { /* analytics must never break the app */ }
}

// Links events to the signed-in account by its id only.
export function identify(userId) {
  if (!enabled || !userId) return;
  try { posthog.identify(userId); } catch { /* ignore */ }
}

export function resetIdentity() {
  if (!enabled) return;
  try { posthog.reset(); } catch { /* ignore */ }
}
