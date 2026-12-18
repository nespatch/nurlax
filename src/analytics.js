// Product analytics (PostHog). Turned on only when VITE_POSTHOG_KEY is set in .env.
// Events (the whole list, keep it small). Main funnel: site_visited → clip_viewed → clip_downloaded.
//   site_visited      { page: "library" }                  once per page load ($pageview is captured too)
//   feed_scrolled     { page, search }                     the next page of clips was loaded (how deep people scroll)
//   search_performed  { query, results, mode: "keywords" }
//   hashtag_clicked   { tag }
//   model_requested   { model, with_contact }   "Can't find your car?" form under an empty search (no contact sent)
//   clip_viewed       { clip, source: "library_sound", context: "feed" | "search" | "hashtag" }   sound turned on
//   clip_downloaded   { clip, source: "feed" | "search" | "hashtag" }
//   clip_download_inapp { clip, source }   Download tapped inside TikTok/Instagram on iPhone (sent to Safari instead)
//   upload_clicked    { signed_in }   →   upload_started { seconds, mb }   →   clip_uploaded { clip, seconds, tags }
//   signed_in / signed_out, telegram_clicked
//   clip_shared       { clip, via }    (share button is switched off for now)
// "clip" is the clip's storage path (public anyway). No e-mails or nicknames are sent.
import posthog from "posthog-js";

const key = import.meta.env.VITE_POSTHOG_KEY;
// Events go through our own domain (functions/ingest), because TikTok's in-app browser and ad blockers
// drop requests to posthog.com. In dev, vite.config.js forwards /ingest the same way.
const host = "/ingest";

let enabled = false;

export function initAnalytics() {
  if (enabled || !key) return;
  posthog.init(key, {
    api_host: host,
    ui_host: "https://us.posthog.com", // links from the toolbar go to PostHog itself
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
