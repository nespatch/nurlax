import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";

// Public address of the site: shared links always point here, even when shared from localhost or a preview build.
export const SITE_URL = "https://nurlax.pages.dev";

// Watch page on this site (for links inside the app).
export const TELEGRAM_URL = "https://t.me/+TLvXD9rJTKNkNDJi";

export function watchHref(path) {
  return "/?v=" + encodeURIComponent(path);
}

// Watch-page link for sharing: always on the public domain.
export function clipLink(path) {
  return SITE_URL + watchHref(path);
}

export function watchPathFromUrl() {
  const path = new URLSearchParams(window.location.search).get("v") || "";
  return /^[\w-]+\/[^/]+\.mp4$/.test(path) && !path.includes("..") ? path : "";
}

function fileName(title) {
  return (String(title || "clip").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "clip") + ".mp4";
}

const ShareIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="fill">
    <path d="M13.5 4.5 21 11.5l-7.5 7v-4c-4.6 0-7.8 1.4-10.5 4.6.9-5.2 3.9-9.6 10.5-10.6v-4z" />
  </svg>
);

const CheckIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
);

const DownloadIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 4v11" /><path d="m7 10.5 5 5 5-5" /><path d="M5 19.5h14" />
  </svg>
);

// Share: the system share sheet on phones, "copy link" elsewhere. With label it is a pill, without it an icon.
export function ShareButton({ path, title, label = false }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function share() {
    const url = clipLink(path);
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title, url });
        track("clip_shared", { clip: path, via: "system" });
      } catch { /* closed */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt("Copy the link", url);
    }
    track("clip_shared", { clip: path, via: "copy" });
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  const text = copied ? "Link copied" : "Share";
  return (
    <button type="button" className={(label ? "pill" : "icon-btn") + (copied ? " done" : "")} onClick={share} aria-label={text} title={text}>
      {copied ? <CheckIcon /> : <ShareIcon />}
      {label && <span>{text}</span>}
    </button>
  );
}

// Download: Supabase serves the file as an attachment when the public URL asks for it.
export function DownloadButton({ path, title, label = false }) {
  const href = supabase ? supabase.storage.from("public-media").getPublicUrl(path, { download: fileName(title) }).data.publicUrl : "";
  return (
    <a className={label ? "pill" : "icon-btn"} href={href} download={fileName(title)} aria-label="Download" title="Download" onClick={() => track("clip_downloaded", { clip: path })}>
      <DownloadIcon />
      {label && <span>Download</span>}
    </a>
  );
}
