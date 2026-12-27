// Product analytics (PostHog). Turned on only when VITE_POSTHOG_KEY is set in .env.
// Events (the whole list, keep it small). Main funnel: site_visited → clip_viewed → clip_downloaded.
//   site_visited      { page: "library" | "watch" | "author" }                  once per page load ($pageview is captured too)
//   feed_scrolled     { page, search }                     the next page of clips was loaded (how deep people scroll)
//   search_performed  { query, results, mode: "keywords" }
//   hashtag_clicked   { tag }
//   extra_shown → extra_more_clicked   the row of other clips under a poor search
//                     { query, results, extra }   what was typed, how many clips it found, what the row shows ("bmw m5" | "feed" = the main feed or a mix)
//   clip_viewed       { clip, source: "library_sound", context: "feed" | "search" | "hashtag" | "extra" | "author" }   sound turned on
//   clip_downloaded   { clip, title, tags: [...], url, source: "feed" | "search" | "hashtag" | "extra" | "author" | "watch" }   extra = the row under a search that found little
//   clip_download_inapp { same as clip_downloaded }   Download tapped inside TikTok/Instagram on iPhone (sent to Safari instead)
//   upload_clicked    { signed_in, source: "button" | "empty_search" | "few_search" }   →   upload_started { seconds, mb }   →   clip_uploaded { clip, seconds, tags }
//   signed_in / signed_out
//   tab_clicked       { tab: "home" | "profile", signed_in }   the bar at the bottom on phones
//   author_link_copied { author, own }   "Copy link" on an author page; own = the author did it
//   clip_shared       { clip, via: "system" | "copy" }
// Visits from a Share link: every event of that session also carries came_from: "share".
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

// Marks every event of this session with where the visitor came from ("share").
export function setCameFrom(source) {
  if (!enabled) return;
  try { posthog.register_for_session({ came_from: source }); } catch { /* ignore */ }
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
