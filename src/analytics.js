// Product analytics (PostHog). Turned on only when VITE_POSTHOG_KEY is set in .env.
// We never send file names, clip titles, nicknames or e-mails — only counts, settings and durations.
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
