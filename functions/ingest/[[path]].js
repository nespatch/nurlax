// PostHog through our own domain: /ingest/* → PostHog (US). Some in-app browsers (TikTok) and ad blockers
// drop requests to posthog.com, but not requests to the site itself.
const API = "us.i.posthog.com";
const ASSETS = "us-assets.i.posthog.com";

export async function onRequest({ request }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/ingest/, "") || "/";
  url.hostname = path.startsWith("/static/") ? ASSETS : API;
  url.protocol = "https:";
  url.port = "";
  url.pathname = path;

  const headers = new Headers(request.headers);
  headers.delete("cookie"); // the site's cookies are none of PostHog's business
  headers.set("host", url.hostname);
  // Keep the visitor's IP, so PostHog still knows the country.
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("x-forwarded-for", ip);

  return fetch(url.toString(), {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  });
}
