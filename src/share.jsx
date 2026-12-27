import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mediaUrl } from "./media.js";
import { isAdVisit, track } from "./analytics.js";
import { countClip } from "./stats.js";

// Public address of the site: shared links always point here, even when shared from localhost or a preview build.
export const SITE_URL = "https://www.nurlax.xyz";

// Watch page on this site (for links inside the app).
export function watchHref(path) {
  return "/?v=" + encodeURIComponent(path);
}

// The account the library was filled from. Its clips were shot by other people, so they are not signed with its name.
export const LIBRARY_ACCOUNT = "1e707ede-18cc-4933-a1a9-21c78bd5888a";

// Author page on this site.
export function authorHref(userId) {
  return "/?u=" + userId;
}

// The id from /?u=<user id>, or "me".
export function authorFromUrl() {
  const id = new URLSearchParams(window.location.search).get("u") || "";
  if (id === "me") return id;
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : "";
}

// Watch-page link for sharing: always on the public domain.
export function clipLink(path) {
  return SITE_URL + watchHref(path);
}

// The link the Share button gives out: marked, so analytics can tell who came from it.
export function shareLink(path) {
  return clipLink(path) + "&from=share";
}

// The link that takes a person from an in-app browser to Safari, marked so analytics can tell where they came from.
function safariLink(path) {
  return clipLink(path) + "&from=" + (isAdVisit() ? "inapp_ad" : "inapp");
}

// The mark of the link the page was opened from ("share", "inapp", "inapp_ad") or "". It is then removed from the address bar,
// so reloading or copying the address does not count as another such visit.
export function takeFromMark() {
  const url = new URL(window.location.href);
  const mark = url.searchParams.get("from");
  if (!["share", "inapp", "inapp_ad"].includes(mark)) return "";
  url.searchParams.delete("from");
  window.history.replaceState(window.history.state, "", url);
  return mark;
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
    const url = shareLink(path);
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

  const text = copied ? "Copied" : "Share";
  return (
    <button type="button" className={(label ? "pill" : "icon-btn") + (copied ? " done" : "")} onClick={share} aria-label={text} title={text}>
      {copied ? <CheckIcon /> : <ShareIcon />}
      {label && <span>{text}</span>}
    </button>
  );
}

// In-app browsers on iPhone (TikTok, Instagram, Facebook) cannot save files: a download link just opens the player.
export const IN_APP_IOS =
  typeof navigator !== "undefined" &&
  /iPhone|iPad|iPod/i.test(navigator.userAgent) &&
  /musical_ly|Bytedance|TikTok|Instagram|FBAN|FBAV/i.test(navigator.userAgent);

// Ask iOS to reopen this clip's page in Safari (works on some iOS versions; the hint covers the rest).
function openInSafari(path) {
  const url = safariLink(path).replace(/^https:\/\//, "x-safari-https://");
  window.location.href = url;
}

function OpenInBrowserHint({ path, onClose }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    const url = safariLink(path);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("Скопируйте ссылку", url);
    }
  }
  return createPortal(
    <div className="inapp-hint" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="inapp-hint-box" onClick={(e) => e.stopPropagation()}>
        <b>Откройте в Safari, чтобы скачать</b>
        <p>Это приложение не умеет сохранять видео. Нажмите <span className="inapp-dots">•••</span> в правом верхнем углу, выберите <b>Открыть в браузере</b> и снова нажмите кнопку скачивания.</p>
        <button type="button" className="inapp-hint-main" onClick={() => openInSafari(path)}>Открыть в Safari</button>
        <button type="button" className="inapp-hint-alt" onClick={copy}>{copied ? "Ссылка скопирована — вставьте её в Safari" : "Скопировать ссылку"}</button>
        <button type="button" className="inapp-hint-alt" onClick={onClose}>Закрыть</button>
      </div>
    </div>,
    document.body
  );
}

// Eye = views, arrow into a tray = downloads: the counters are clear without knowing the language.
export function StatIcon({ kind }) {
  return (
    <svg className="stat-icon" viewBox="0 0 24 24" aria-hidden="true">
      {kind === "view"
        ? <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>
        : <><path d="M12 4v11" /><path d="m7 10.5 5 5 5-5" /><path d="M4.5 19.5h15" /></>}
    </svg>
  );
}

// Download: the Worker serves the file as an attachment when the URL asks for it (?download=).
export function DownloadButton({ path, title, tags = [], label = false, className = "", context = {} }) {
  const [hint, setHint] = useState(false);
  const href = mediaUrl(path, { download: fileName(title) });
  // Lets us tell in PostHog which clip it was: name, hashtags and a link to open it.
  const details = { clip: path, title, tags: tags || [], url: clipLink(path), ...context };

  function onClick(e) {
    track("download_tapped", { ...details, in_app: IN_APP_IOS });
    if (IN_APP_IOS) {
      e.preventDefault();
      track("clip_download_inapp", details);
      setHint(true);
      openInSafari(path);
      return;
    }
    track("clip_downloaded", details);
    countClip(path, "download");
  }

  return (
    <>
      <a className={className || (label ? "pill" : "icon-btn")} href={href} download={fileName(title)} aria-label="Download" title="Download" onClick={onClick}>
        <DownloadIcon />
        {label && <span>Download</span>}
      </a>
      {hint && <OpenInBrowserHint path={path} onClose={() => setHint(false)} />}
    </>
  );
}
