import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mediaUrl } from "./media.js";
import { isAdVisit, track } from "./analytics.js";
import { countClip } from "./stats.js";
import { dateNow } from "./mp4date.js";
import { t } from "./i18n.js";
import siteShotEn from "./site-en.jpg";
import siteShotRu from "./site-ru.jpg";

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

// A link (it already has a "?") that takes a person from an in-app browser to the real one,
// marked so analytics can tell where they came from.
function browserLink(link) {
  return link + "&from=" + (isAdVisit() ? "inapp_ad" : "inapp");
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

// Many clips share a title ("clip"), and Chrome on Android stops to ask about every file name it already has,
// so the end of the upload time from the path makes the name unique.
function fileName(title, path) {
  const name = String(title || "clip").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "clip";
  const id = /\/(\d+)-/.exec(path)?.[1].slice(-8);
  return name + (id ? " " + id : "") + ".mp4";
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
      window.prompt(t("Copy the link", "Скопируй ссылку"), url);
    }
    track("clip_shared", { clip: path, via: "copy" });
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  const text = copied ? t("Copied", "Скопировано") : t("Share", "Поделиться");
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

// Android in-app browsers (TikTok, Instagram and other web views) can only download plain links, not files made by the page.
const WEB_VIEW = typeof navigator !== "undefined" && /; wv\)|musical_ly|Bytedance|TikTok|Instagram|FBAN|FBAV/i.test(navigator.userAgent);

// Any in-app browser, iPhone or Android: Google refuses to sign people in there.
// On iPhone the others are known by the missing "Safari" (a site added to the Home Screen has none either, but it can sign in).
export const IN_APP = WEB_VIEW ||
  (typeof navigator !== "undefined" && /iPhone|iPad|iPod/i.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent) && !navigator.standalone);

const ANDROID = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

// The address that asks the phone to open a link in Safari, or in the default browser on Android.
// Works in some apps and versions; the hint covers the rest.
function outsideUrl(link) {
  return ANDROID
    ? link.replace(/^https:/, "intent:") + "#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end"
    : link.replace(/^https:\/\//, "x-safari-https://");
}

function openOutside(link) {
  window.location.href = outsideUrl(link);
}

// The same without a tap on the hint's button. An Android app that does not know such addresses shows an error page
// instead of the site, so there it is tried in a hidden frame.
function tryOutside(link) {
  if (!ANDROID) return openOutside(link);
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = outsideUrl(link);
  document.body.append(frame);
  setTimeout(() => frame.remove(), 2000);
}

// The old way to copy, for in-app browsers that refuse navigator.clipboard.
function copyOldWay(text) {
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
  document.body.append(field);
  field.select();
  field.setSelectionRange(0, text.length);
  let done = false;
  try { done = document.execCommand("copy"); } catch { /* not allowed */ }
  field.remove();
  return done;
}

// link: the page to open outside; title and children: why.
// TikTok may silently ignore the request to open Safari. The page is not told, but it stays visible:
// then the hint shows the ways that always work, the app's own menu and copying the link.
function OpenInBrowserHint({ link, title, children, onClose }) {
  const [copied, setCopied] = useState(false);
  const [stuck, setStuck] = useState(false);
  const timer = useRef(0);
  useEffect(() => {
    const onHide = () => { if (document.hidden) clearTimeout(timer.current); };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);
  function onOpen() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStuck(true), 1500);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      if (copyOldWay(link)) setCopied(true);
      else window.prompt(t("Copy the link", "Скопируй ссылку"), link);
    }
  }
  return createPortal(
    <div className="inapp-hint" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="inapp-hint-box" onClick={(e) => e.stopPropagation()}>
        <b>{title}</b>
        {!stuck ? children : t(
          <p role="status">This app did not open the browser. Tap <span className="inapp-dots">•••</span> in the top right corner and choose <b>Open in browser</b>, or copy the link and paste it in {ANDROID ? "your browser" : "Safari"}.</p>,
          <p role="status">Приложение не открыло браузер. Нажми <span className="inapp-dots">•••</span> в правом верхнем углу и выбери <b>Открыть в браузере</b> или скопируй ссылку и вставь её в {ANDROID ? "браузер" : "Safari"}.</p>
        )}
        {/* A real link: some apps let a tapped link out but not a page that changes its own address */}
        {!stuck && <a className="inapp-hint-main" href={outsideUrl(link)} onClick={onOpen}>{ANDROID ? t("Open in browser", "Открыть в браузере") : t("Open in Safari", "Открыть в Safari")}</a>}
        <button type="button" className={stuck ? "inapp-hint-main" : "inapp-hint-alt"} onClick={copy}>{!copied ? t("Copy link", "Скопировать ссылку") : ANDROID ? t("Link copied. Paste it in your browser", "Ссылка скопирована, вставь её в браузер") : t("Link copied. Paste it in Safari", "Ссылка скопирована, вставь её в Safari")}</button>
        <button type="button" className="inapp-hint-alt" onClick={onClose}>{t("Close", "Закрыть")}</button>
      </div>
    </div>,
    document.body
  );
}

// Signing in from an in-app browser: moveToBrowser() opens the Profile tab in the real browser, where the sign-in button
// and then the upload button are. browserHint has to be on the page: it says what to do if the app did not let go.
// source: "sign_in" | "upload".
export function useMoveToBrowser(source) {
  const [link, setLink] = useState("");
  function moveToBrowser() {
    const target = browserLink(SITE_URL + authorHref("me"));
    track("sign_in_inapp", { source });
    setLink(target);
    tryOutside(target);
  }
  const browserHint = link && (
    <OpenInBrowserHint link={link} title={ANDROID ? t("Open in your browser to sign in", "Открой в браузере, чтобы войти") : t("Open in Safari to sign in", "Открой в Safari, чтобы войти")} onClose={() => setLink("")}>
      {t(
        <p>Google does not allow signing in inside this app. If the browser did not open, tap the button below, or the <span className="inapp-dots">•••</span> menu and <b>Open in browser</b>.</p>,
        <p>Google не разрешает входить внутри этого приложения. Если браузер не открылся, нажми кнопку ниже или меню <span className="inapp-dots">•••</span> и <b>Открыть в браузере</b>.</p>
      )}
    </OpenInBrowserHint>
  );
  return { moveToBrowser, browserHint: browserHint || null };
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

// Safari on iPhone and iPad (iPadOS calls itself a Mac) puts downloads into Files. The system share sheet with the file itself
// has "Save Video", which puts the clip straight into Photos.
const IS_IOS =
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

const PHOTO_TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime" };

// The clip as a file for the share sheet; null: this browser or format cannot do it, use the plain link.
function shareableFile(path, title, parts) {
  const ext = path.split(".").pop().toLowerCase();
  const type = PHOTO_TYPES[ext];
  if (!IS_IOS || IN_APP_IOS || !type || !navigator.canShare) return null;
  const file = new File(parts, fileName(title, path).replace(/mp4$/, ext), { type });
  return navigator.canShare({ files: [file] }) ? file : null;
}

// Save a fetched clip through the browser's own downloads.
function saveBlob(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// A screenshot of the site is saved once per browser, together with the third downloaded clip, so people remember where the clips came from.
// iPhone: both are in the share sheet. Elsewhere it is a second download, and Chrome may ask whether to allow several files.
// It never gets in the way of the clip: if it does not load, the next clip brings it.
const SHOT_FROM = 3; // which clip brings it
const SHOT_KEY = "site-shot"; // number of downloaded clips, then "done"
const SHOT_NAME = "nurlax.xyz.jpg";
const siteShot = t(siteShotEn, siteShotRu);
let shotState = "0"; // the copy in memory also covers blocked storage

function readShotState() {
  try { shotState = localStorage.getItem(SHOT_KEY) || shotState; } catch { /* storage is blocked */ }
  return shotState;
}

function writeShotState(value) {
  shotState = String(value);
  try { localStorage.setItem(SHOT_KEY, shotState); } catch { /* storage is blocked */ }
}

function countForShot() {
  const now = readShotState();
  if (now !== "done") writeShotState((Number(now) || 0) + 1);
}

// Is the clip being downloaded now the one that brings the screenshot (or a later one, if that did not work out)?
function shotDue() {
  const now = readShotState();
  return now !== "done" && (Number(now) || 0) + 1 >= SHOT_FROM;
}

function markShotDone() {
  writeShotState("done");
}

// The screenshot as a file, or null: not now or did not load.
async function loadShot() {
  if (!shotDue()) return null;
  try {
    const res = await fetch(siteShot);
    if (!res.ok) return null;
    return new File([await res.blob()], SHOT_NAME, { type: "image/jpeg" });
  } catch {
    return null;
  }
}

// The clip is ready: give the screenshot a moment more, but do not hold the clip back for it.
function soon(shot) {
  return Promise.race([shot, new Promise((resolve) => setTimeout(resolve, 500, null))]);
}

// Before a plain link is counted: is the file there? "ok" | "unknown" (the page could not ask, the link may still work) | an error.
async function checkLink(path) {
  try {
    const res = await fetch(mediaUrl(path), { method: "HEAD", cache: "no-store" });
    return res.ok ? "ok" : "http_" + res.status;
  } catch {
    return navigator.onLine === false ? "offline" : "unknown";
  }
}

// Download. It is counted when the clip was fetched and handed over to be saved ("share", "file").
// Where the page cannot do that (web views, a failed fetch) the browser gets the plain link ("link"): what it does with it
// is invisible to the page, so it is counted when the file is there to download. Only a closed share sheet leaves a tap without a second event.
// On iPhone the clip is fetched first and handed to the share sheet ("Save Video"). iOS opens the sheet only shortly
// after a tap, so when the clip took too long to load the button turns into "Save" and waits for one more tap.
export function DownloadButton({ path, title, tags = [], label = false, className = "", context = {} }) {
  const [hint, setHint] = useState(false);
  const [stage, setStage] = useState("idle"); // "idle" | "loading" | "ready" | "done"
  const loaded = useRef(null); // { path, file, shot }: kept until saved, so a second tap opens the sheet at once
  const busy = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const href = mediaUrl(path, { download: fileName(title, path) });
  // Lets us tell in PostHog which clip it was: name, hashtags and a link to open it.
  const details = { clip: path, title, tags: tags || [], url: clipLink(path), ...context };

  function downloaded(how, extra) {
    track("clip_downloaded", { ...details, how, ...extra });
    countClip(path, "download");
    countForShot();
  }

  // Counts a download through the plain link. false: there is nothing to download.
  async function countLink(reason) {
    const check = await checkLink(path);
    const there = check === "ok" || check === "unknown";
    if (there) downloaded("link", { reason, check });
    else track("clip_download_failed", { ...details, reason, check });
    return there;
  }

  function showDone() {
    setStage("done");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStage((now) => (now === "done" ? "idle" : now)), 2500);
  }

  // The browser is already following the plain link (web views). "Done" here means that the file is there and was handed
  // to the browser: the page cannot see it being saved. More taps are ignored meanwhile, so the clip is not saved twice.
  async function followLink(reason) {
    busy.current = true;
    setStage("loading");
    try {
      if (await countLink(reason)) {
        showDone();
        await new Promise((resolve) => setTimeout(resolve, 2500));
      } else setStage("idle");
    } finally {
      busy.current = false;
    }
  }

  async function saveToPhotos() {
    if (busy.current) return;
    busy.current = true;
    let shot = null;
    try {
      if (loaded.current?.path !== path) {
        setStage("loading");
        const shotLoading = loadShot();
        const res = await fetch(mediaUrl(path));
        if (!res.ok) throw new Error("Storage error " + res.status);
        const file = shareableFile(path, title, [await dateNow(await res.blob())]);
        if (!file) throw new Error("Cannot share this file");
        loaded.current = { path, file, shot: await soon(shotLoading) };
      }
      const { file } = loaded.current;
      // Another clip may have brought the screenshot while this one waited for a tap.
      if (shotDue() && loaded.current.shot && navigator.canShare({ files: [file, loaded.current.shot] })) shot = loaded.current.shot;
      await navigator.share({ files: shot ? [file, shot] : [file] });
      loaded.current = null;
      if (shot) markShotDone();
      downloaded("share", shot ? { site_shot: true } : {});
      showDone(); // iOS says nothing after "Save Video", so the button does
    } catch (err) {
      if (loaded.current && err.name === "AbortError") setStage("idle"); // closed the sheet
      else if (loaded.current && err.name === "NotAllowedError") setStage("ready"); // too long since the tap
      else {
        // Could not load or share it: the usual download into Files.
        if (shot) markShotDone(); // perhaps because of the screenshot: do not try it with the next clip
        loaded.current = null;
        setStage("idle");
        if (await countLink("share_failed")) window.location.href = href;
      }
    } finally {
      busy.current = false;
    }
  }

  async function saveFile() {
    busy.current = true;
    setStage("loading");
    let saved = false;
    try {
      const shotLoading = loadShot();
      const res = await fetch(mediaUrl(path));
      if (!res.ok) throw new Error("Storage error " + res.status);
      saveBlob(await res.blob(), fileName(title, path));
      saved = true;
      const loadedShot = await soon(shotLoading);
      const shot = shotDue() ? loadedShot : null; // another clip may have brought it meanwhile
      if (shot) {
        markShotDone();
        saveBlob(shot, shot.name);
      }
      downloaded("file", shot ? { site_shot: true } : {});
    } catch {
      if (await countLink("fetch_failed")) window.location.href = href;
    } finally {
      if (saved) showDone();
      else setStage("idle");
      busy.current = false;
    }
  }

  function onClick(e) {
    if (busy.current) {
      e.preventDefault();
      return;
    }
    track("download_tapped", { ...details, in_app: IN_APP_IOS });
    if (IN_APP_IOS) {
      e.preventDefault();
      track("clip_download_inapp", details);
      setHint(true);
      openOutside(browserLink(clipLink(path)));
      return;
    }
    if (shareableFile(path, title, [""])) {
      e.preventDefault();
      saveToPhotos();
      return;
    }
    if (IS_IOS || WEB_VIEW) { // the plain link
      followLink(WEB_VIEW ? "webview" : "no_share");
      return;
    }
    e.preventDefault();
    saveFile();
  }

  const text = stage === "loading" ? t("Loading…", "Загрузка…")
    : stage === "ready" ? t("Save", "Сохранить")
    : stage === "done" ? t("Done", "Готово")
    : t("Download", "Скачать");
  return (
    <>
      <a className={(className || (label ? "pill" : "icon-btn")) + (stage === "ready" || stage === "done" ? " done" : "")} href={href} download={fileName(title, path)} aria-label={text} aria-busy={stage === "loading"} title={text} onClick={onClick}>
        {stage === "done" ? <CheckIcon /> : <DownloadIcon />}
        {label && <span>{text}</span>}
      </a>
      {hint && (
        <OpenInBrowserHint link={browserLink(clipLink(path))} title={t("Open in Safari to download", "Открой в Safari, чтобы скачать")} onClose={() => setHint(false)}>
          {t(
            <p>This app cannot save videos. Tap <span className="inapp-dots">•••</span> in the top right corner, choose <b>Open in browser</b> and tap Download again.</p>,
            <p>Это приложение не умеет сохранять видео. Нажми <span className="inapp-dots">•••</span> в правом верхнем углу, выбери <b>Открыть в браузере</b> и снова нажми «Скачать».</p>
          )}
        </OpenInBrowserHint>
      )}
    </>
  );
}
