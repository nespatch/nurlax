// Product analytics (PostHog). Turned on only when VITE_POSTHOG_KEY is set in .env.
// Events (the whole list, keep it small).
// Main funnel: site_visited → feed_loaded → feed_engaged → clips_seen → download_tapped → clip_downloaded (or clip_download_inapp, clip_download_failed).
//   site_visited      { page: "library" | "watch" | "author" }                  once per visit (a PostHog session): Profile, Home and other pages that load anew are not new visits; $pageview counts every load
//   feed_loaded       { clips, ms, context: "feed" | "search" }   the first clips arrived, once per page load; ms = since the page was opened
//   feed_failed       { message, kind: "network" | "server", ms, context }   the person was told that the clips could not be loaded
//                     (a very slow connection too: feed_loaded can still follow). Such a search is not logged as search_performed.
//   feed_engaged      { how: "scroll" | "tap", ms }       the first scroll or tap on the library, once per page load
//   clips_seen        { count: 3 | 10 | 20 }              that many different clips were at least half on screen
//   time_on_site      { seconds: 5 | 15 | 30 | 60 }       the site has been open and visible that long, all pages of the visit together
//   feed_scrolled     { page, search }                     the next page of clips was loaded (how deep people scroll)
//   search_performed  { query, results, mode: "keywords" }   "Search" was pressed or a hashtag tapped; query = exactly what was typed
//   hashtag_clicked   { tag }
//   extra_shown → extra_more_clicked   the row of other clips under a poor search
//                     { query, results, extra }   what was typed, how many clips it found, what the row shows ("bmw m5" | "feed" = the main feed or a mix)
//   clip_viewed       { clip, source: "library_sound", context: "feed" | "search" | "hashtag" | "extra" | "author" }   sound turned on
//   download_tapped   { same as clip_downloaded, in_app }   every tap on Download, finished or not
//   clip_downloaded   { clip, title, tags: [...], url, source: "feed" | "search" | "hashtag" | "extra" | "author" | "watch", how, site_shot }   extra = the row under a search that found little; site_shot: true = the screenshot of the site was handed over with it (the browser may still have blocked the second file)
//                     how: "share" (iPhone: an action was chosen in the share sheet) | "file" (fetched by the page and handed to the browser) |
//                     "link" (the browser got the plain link: the file was there, but the page cannot see whether it was saved);
//                     link also has reason: "webview" | "fetch_failed" | "share_failed" | "no_share", check: "ok" | "unknown"
//   clip_download_failed { same as clip_downloaded, reason, check: "http_404" | "offline" | … }   the plain link had nothing to give
//   clip_download_inapp { same as clip_downloaded }   Download tapped inside TikTok/Instagram on iPhone (sent to Safari instead)
//   upload_clicked    { signed_in, source: "button" | "profile" | "empty_search" | "few_search" }   →   upload_started { files, seconds, mb, signed_in }   →   clip_uploaded { clip, seconds, tags } for every clip
//   upload_sign_in_asked { clips }   signed out: the clips are cut and wait for Google sign-in   →   upload_resumed { clips, signed_in }   the person is back
//   sign_in_inapp     { source: "sign_in" | "upload" }   sign-in needed inside TikTok/Instagram and the like (sent to the real browser instead)
//   signed_in / signed_out
//   tab_clicked       { tab: "home" | "profile", signed_in }   the bar at the bottom on phones
//   author_sorted     { author, own, sort: "new" | "views" | "downloads" }   the order of clips on an author page was changed
//   clip_edited       { clip, tags: number }   title or hashtags changed on the person's own page
//   clip_deleted      { clip }   the person deleted their own clip   (clip_file_left { clip }: its file could not be removed from the storage)
//   author_link_copied { author, own }   "Copy link" on an author page; own = the author did it
//   clip_shared       { clip, via: "system" | "copy" }
// Where the visit came from, on every event of that session: came_from: "share" (a Share link), "tiktok_ad" (an ad),
//   "inapp" | "inapp_ad" (sent to Safari or Chrome from TikTok/Instagram to download or sign in; "_ad" = that person had come from an ad).
//   Safari does not know the visitor of the in-app browser, so this is a new person in PostHog.
// Whether the visitor has been here before, on every event: returning: true | false, visit_number: 1, 2, 3…,
//   days_since_last_visit: 0 (earlier the same day), 1, 2… (calendar days; null = the first visit, or the date is not known).
//   Known per browser (localStorage). People seen before visits were counted start from visit_number 2.
// Session recordings: only visits from ads. What is typed (and search words shown on the page) is masked, the account is hidden.
//   They also have to be turned on in PostHog: Settings → Session replay.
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
    scroll_root_selector: ".lib", // the page scrolls inside .lib, not the window
    autocapture: false, // only the events below, nothing else from the page
    disable_session_recording: true, // started by recordAdVisit()
    session_recording: { maskAllInputs: true, maskTextSelector: ".ph-mask" },
  });
  enabled = true;
  // After 30 idle minutes PostHog starts a new session only at the next event, and until then get_session_id() returns the old id.
  // Start it now: otherwise trackVisit() takes a visitor who came back for the same visit.
  try { posthog.sessionManager?.checkAndGetSessionAndWindowId(); } catch { /* ignore */ }
}

export function track(event, properties) {
  if (!enabled) return;
  try { posthog.capture(event, properties); } catch { /* analytics must never break the app */ }
}

// True when this visit began with a click on a TikTok ad; remembered while the tab is open.
const AD_KEY = "nurlax-ad";
let ad = null;

export function isAdVisit() {
  if (ad !== null) return ad;
  const params = new URLSearchParams(window.location.search);
  ad = params.has("ttclid") || /^tiktok/i.test(params.get("utm_source") || "") || params.get("from") === "inapp_ad";
  try {
    if (ad) sessionStorage.setItem(AD_KEY, "1");
    else ad = sessionStorage.getItem(AD_KEY) === "1";
  } catch { /* storage is blocked */ }
  return ad;
}

export function recordAdVisit() {
  if (!enabled || !isAdVisit()) return;
  try { posthog.startSessionRecording(); } catch { /* ignore */ }
}

// The current visit: { id: PostHog's session, seconds: how long the site was visible, number: which visit it is in this browser,
// at: when it began, days: since the visit before (null = not known) }. Shared by all page loads of the visit.
const VISIT_KEY = "nurlax-visit";
let visit = null;

function saveVisit() {
  try { localStorage.setItem(VISIT_KEY, JSON.stringify(visit)); } catch { /* storage is blocked */ }
}

// Calendar days between two moments, in the visitor's time zone.
function daysBetween(from, to) {
  const days = Math.round((new Date(to).setHours(0, 0, 0, 0) - new Date(from).setHours(0, 0, 0, 0)) / 86400000);
  return Math.max(0, days);
}

// Marks every event with whether the visitor is new or has come back.
function markVisit() {
  try {
    posthog.register({ returning: visit.number > 1, visit_number: visit.number, days_since_last_visit: visit.days });
  } catch { /* ignore */ }
}

export function trackVisit(page) {
  if (!enabled) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(VISIT_KEY)); } catch { /* storage is blocked */ }
  let id = "";
  try { id = posthog.get_session_id(); } catch { /* ignore */ }
  if (id && saved?.id === id) {
    visit = { id, seconds: Number(saved.seconds) || 0, number: saved.number || 1, at: saved.at || Date.now(), days: saved.days ?? null };
    saveVisit();
    markVisit();
    return;
  }
  const now = Date.now();
  visit = { id, seconds: 0, number: saved ? (saved.number || 1) + 1 : 1, at: now, days: saved?.at ? daysBetween(saved.at, now) : null };
  saveVisit();
  markVisit();
  track("site_visited", { page });
}

// time_on_site: counts only the seconds when the page is visible. Called after trackVisit.
export function trackTimeOnSite() {
  if (!enabled) return;
  let { seconds } = visit;
  const marks = [5, 15, 30, 60].filter((mark) => mark > seconds);
  if (!marks.length) return;
  const timer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    seconds += 1;
    visit.seconds = seconds;
    saveVisit();
    if (seconds < marks[0]) return;
    track("time_on_site", { seconds: marks.shift() });
    if (!marks.length) clearInterval(timer);
  }, 1000);
}

// Marks every event of this session with where the visitor came from.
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
  try {
    posthog.reset();
    if (!visit) return;
    // reset() starts a new session and forgets the marks, but signing out is not a new visit.
    visit.id = posthog.get_session_id();
    saveVisit();
    markVisit();
  } catch { /* ignore */ }
}
