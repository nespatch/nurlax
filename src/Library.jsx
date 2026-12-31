import { useEffect, useRef, useState } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import { supabase } from "./supabase.js";
import { mediaUrl, removeMedia, uploadMedia } from "./media.js";
import { track } from "./analytics.js";
import { AccountMenu, nicknameOf } from "./AccountMenu.jsx";
import { MAX_CLIP_SECONDS, TrimSheet, measureVideo } from "./TrimSheet.jsx";
import { /* extractAudio, */ ingestClip, searchApiEnabled /* , searchClips */ } from "./searchApi.js";
import { BatchSheet, MAX_FILES, ResumeSheet } from "./BatchSheet.jsx";
import { dropPending, savePending, takePending } from "./pendingUpload.js";
import { countClip } from "./stats.js";
import { markSeen, seenBefore, unseenFirst } from "./seen.js";
import { spellings, tagsOf, wordsOf } from "./searchWords.js";
import { useAccount } from "./useAccount.js";
import { SignInSheet } from "./SignInSheet.jsx";
import { BottomBar } from "./BottomBar.jsx";
import { TelegramLink } from "./TelegramLink.jsx";
import { EmptySearch } from "./EmptySearch.jsx";
import { saveClip } from "./EditSheet.jsx";
import { LoadFailed, failureKind } from "./LoadFailed.jsx";
import { DownloadButton, IN_APP_IOS, LIBRARY_ACCOUNT, ShareButton, StatIcon, authorHref } from "./share.jsx";
import { countText, t } from "./i18n.js";

const TELEGRAM_URL = "https://t.me/glooptoop";
const SKELETONS = 12;
let resumeChecked = false; // waiting clips are looked for once per page load
let feedLogged = false; // feed_loaded is sent once per page load

// The video cutter is half of the site's code and only uploads need it, so it is loaded when "Add clip" is pressed.
const loadTrimmer = () => import("./trim.js");

async function trimmer() {
  try {
    return await loadTrimmer();
  } catch {
    throw new Error(t("The video cutter did not load. Check your internet, reload the page and try again.", "Обрезка видео не загрузилась. Проверь интернет, обнови страницу и попробуй ещё раз."));
  }
}

function clipFrom(path, title, userId = null, tags = []) {
  return { path, url: mediaUrl(path), name: title, userId, tags: tags || [] };
}

export const PAGE = 48;
const FEW = 50; // a search with fewer clips than this gets a row of other clips under it
const INVITE = 12; // a search with fewer clips than this ends with an invitation to add your own
const EXTRA = 8; // clips in that row
const SLOW = 10000; // ms without an answer before the page says that the connection is the problem

// The main feed is newest first, but every day it starts from another place: the clips that were on top go down,
// and after the last clip it goes on from the first. Neighbours stay together, so shots of one car are not split.
// The first page is asked for without knowing how many clips there are: that would be one more request to wait for.
// FEED_SIZE is a little less than the real number and only spreads the days over the feed; raise it when the library has grown a lot.
const FEED_SIZE = 1700;
let feed = null; // { start, total }: the same for as long as the page is open

// One page of the main feed.
async function fetchFeed(from, size = PAGE) {
  let page = null; // the page from its beginning to the last clip of the list
  if (!feed) {
    const day = Math.floor(Date.now() / 86400000);
    // Steps of 0.618 of the list (golden ratio) never land near the places of the last days.
    let start = Math.floor(((day * 0.618034) % 1) * FEED_SIZE);
    try {
      page = await fetchClips([], start + from, size, "", true);
    } catch (err) {
      if (err.code !== "PGRST103") throw err;
      start = 0; // there are fewer clips than that
      page = await fetchClips([], from, size, "", true);
    }
    feed = { start, total: page.count };
  }
  const { start, total } = feed;
  const take = Math.min(size, total - from);
  if (take <= 0) return { clips: [], count: total, more: false };
  const at = (start + from) % total;
  const first = Math.min(take, total - at);
  const [head, tail] = await Promise.all([page || fetchClips([], at, first), first < take ? fetchClips([], 0, take - first) : { clips: [] }]);
  return { clips: [...head.clips.slice(0, first), ...tail.clips], count: total, more: from + take < total };
}

// Nicknames under the clips, loaded after the clips are on screen. Clips of the library account are not signed.
const nicknames = new Map(); // user id -> nickname, "" = none

async function loadNicknames(clips) {
  const ids = [...new Set(clips.map((clip) => clip.userId))].filter((id) => id && id !== LIBRARY_ACCOUNT && !nicknames.has(id));
  if (!ids.length) return false;
  const { data, error } = await supabase.from("profiles").select("id, nickname").in("id", ids);
  if (error) return false;
  ids.forEach((id) => nicknames.set(id, data.find((person) => person.id === id)?.nickname || ""));
  return true;
}

// One page of clips, newest first, with the total count (the first page, or when asked for).
// author: only this user's clips.
export async function fetchClips(words, from, size = PAGE, author = "", counted = from === 0 && size === PAGE) {
  let request = supabase
    .from("videos")
    .select("title, path, user_id, tags", counted ? { count: "exact" } : undefined)
    .order("created_at", { ascending: false })
    .order("path", { ascending: true }) // tie-break: bulk uploads share timestamps, pages must not overlap
    .range(from, from + size - 1);
  if (author) request = request.eq("user_id", author);
  const { data, count, error } = await matching(request, words);
  if (error) throw error;
  const clips = (data || []).map((item) => clipFrom(item.path, item.title, item.user_id, item.tags));
  return { clips, count: count ?? null, more: (data || []).length === size };
}

// Adds the words of a search to a request.
function matching(request, words) {
  // Every word must match: "#word" → a hashtag starting with it; "word" → such a hashtag or a title containing it.
  // tags_text = " tag1 tag2" (supabase/tags_search.sql), so "% word%" is the start of any hashtag.
  for (const word of words) {
    const tag = word.replace(/^#/, "");
    if (!tag) continue;
    request = request.or(spellings(tag).flatMap((name) => [
      'tags_text.ilike."* ' + name + '*"',
      ...(word.startsWith("#") ? [] : ["title.ilike.*" + name + "*"]),
    ]).join(","));
  }
  return request;
}

// Paths of all clips a search finds, newest first. The database returns at most 1000 rows at a time.
const ROWS = 1000;
async function fetchPaths(words) {
  const part = async (from) => {
    const { data, count, error } = await matching(supabase
      .from("videos")
      .select("path", from ? undefined : { count: "exact" })
      .order("created_at", { ascending: false })
      .order("path", { ascending: true })
      .range(from, from + ROWS - 1), words);
    if (error) throw error;
    return { paths: data.map((item) => item.path), count };
  };
  const first = await part(0);
  const rest = [];
  for (let from = ROWS; from < first.count; from += ROWS) rest.push(part(from));
  return [...new Set([first, ...await Promise.all(rest)].flatMap((item) => item.paths))];
}

// The first page of a search. Someone who has been here before gets the clips they have not seen first.
// order: all paths of that list, for its next pages; null = the plain list, newest first.
async function fetchSearch(words) {
  const seen = seenBefore();
  if (!seen.size) return { ...await fetchClips(words, 0), order: null };
  const order = unseenFirst(await fetchPaths(words), seen);
  return { ...await fetchOrdered(order, 0), order };
}

async function fetchOrdered(order, from) {
  return { clips: await fetchByPaths(order.slice(from, from + PAGE)), count: order.length, more: from + PAGE < order.length };
}

// The clips with these paths, in the order of the paths; deleted ones are left out.
export async function fetchByPaths(paths) {
  if (!paths.length) return [];
  const { data, error } = await supabase.from("videos").select("title, path, user_id, tags").in("path", paths);
  if (error) throw error;
  const found = new Map(data.map((item) => [item.path, clipFrom(item.path, item.title, item.user_id, item.tags)]));
  return paths.map((path) => found.get(path)).filter(Boolean);
}

// Clips for the row under a search that found little: the same search with words dropped from the end
// ("bmw m5 f90" → "bmw m5" → "bmw"), then from the start, then the main feed.
// Each next search only tops the row up to EXTRA clips. words: the search they all come from; [] = the main feed or a mix.
async function fetchExtra(words, found) {
  const shown = new Set(found.map((clip) => clip.path));
  const attempts = [];
  for (let end = words.length - 1; end > 0; end -= 1) attempts.push(words.slice(0, end));
  for (let start = 1; start < words.length; start += 1) attempts.push(words.slice(start));
  attempts.push([]);
  const clips = [];
  let from = null;
  for (const attempt of attempts) {
    const page = attempt.length ? await fetchClips(attempt, 0, EXTRA + shown.size) : await fetchFeed(0, EXTRA + shown.size);
    const fresh = page.clips.filter((clip) => !shown.has(clip.path)).slice(0, EXTRA - clips.length);
    if (!fresh.length) continue;
    from = from ? [] : attempt;
    clips.push(...fresh);
    fresh.forEach((clip) => shown.add(clip.path));
    if (clips.length === EXTRA) break;
  }
  return clips.length ? { words: from, clips } : null;
}

// Sticky header, one strict row: logo · search · upload · account.
// On phones the search drops to its own full-width row under the others.
export function TopBar({ account, onSignIn, onNickname, onUpload, children }) {
  return (
    <header className="lib-top">
      <div className="lib-inner">
        <div className="lib-top-row">
          <a className="lib-brand" href="/">
            <img src="/logo-domain.png" alt="www.nurlax.xyz" width="155" height="22" />
            <span className="lib-slogan">{t("BMW clips for edits", "Клипы BMW для эдитов")}</span>
          </a>
          {children}
          <TelegramLink href={TELEGRAM_URL} label={t("Support", "Поддержка")} />
          <div className="lib-top-actions">
            {onUpload && (
              <button className="lib-top-upload" type="button" onClick={onUpload}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                {t("Add clip", "Добавить")}
              </button>
            )}
            <AccountMenu supabase={supabase} account={account} onNickname={onNickname} onSignIn={onSignIn} />
          </div>
        </div>
      </div>
    </header>
  );
}

// The full-width search field under the header. Enter submits (the watch page uses that to go to results).
// On phones a tap on it opens a search screen: the field on top of an empty page (.search-open in index.css), nothing is unloaded.
// It has its own step in the browser history, so the phone's Back button closes it instead of leaving the site.
// onCancel: the screen was closed without searching.
export function SearchBox({ value, onChange, onSubmit, onCancel, inputRef, autoFocus = false }) {
  const ownRef = useRef(null);
  const fieldRef = inputRef || ownRef;
  const [open, setOpen] = useState(false);
  const afterClose = useRef(null); // what to do when the history step is gone
  const cancelRef = useRef(null);
  cancelRef.current = onCancel || (() => onChange(""));

  function openScreen() {
    if (open || !window.matchMedia("(max-width: 639px)").matches) return;
    window.history.pushState({ search: true }, "");
    setOpen(true);
  }

  // The history step is removed first: going back would cancel a page that "after" starts to load.
  function closeScreen(after) {
    afterClose.current = after;
    window.history.back();
  }

  useEffect(() => {
    if (!open) return undefined;
    const onBack = () => {
      const after = afterClose.current || cancelRef.current;
      afterClose.current = null;
      fieldRef.current?.blur();
      setOpen(false);
      after();
    };
    window.addEventListener("popstate", onBack);
    document.body.classList.add("search-open");
    playback.hold(true);
    return () => {
      window.removeEventListener("popstate", onBack);
      document.body.classList.remove("search-open");
      playback.hold(false);
    };
  }, [open]);

  function submit(event) {
    event.preventDefault();
    if (!value.trim()) return fieldRef.current?.focus(); // nothing typed yet: open the keyboard instead
    fieldRef.current?.blur(); // hides the phone keyboard so the results are visible
    if (open) closeScreen(() => onSubmit?.(value));
    else onSubmit?.(value);
  }

  return (
    <form className="lib-search" role="search" onSubmit={submit} onKeyDown={(event) => { if (open && event.key === "Escape") closeScreen(null); }}>
      {open && (
        <button type="button" className="lib-search-back" aria-label={t("Back", "Назад")} onClick={() => closeScreen(null)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H5M11 6l-6 6 6 6" /></svg>
        </button>
      )}
      <input
        ref={fieldRef}
        type="search"
        placeholder={t("Search", "Поиск")}
        aria-label={t("Search clips", "Поиск клипов")}
        enterKeyHint="search"
        autoFocus={autoFocus}
        value={value}
        onFocus={openScreen}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button type="button" className="lib-clear" aria-label={t("Clear", "Очистить")} onClick={() => { onChange(""); fieldRef.current?.focus(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
        </button>
      )}
      <button type="submit" className="lib-search-go">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
        <span>{t("Search", "Найти")}</span>
      </button>
    </form>
  );
}

// Clip library: search, watch, share, upload.
export function Library() {
  const { account, ready } = useAccount();
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get("q") || "");
  const [typed, setTyped] = useState(query); // what is in the search field; query = what was searched for
  const [clips, setClips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [extra, setExtra] = useState(null); // { words, clips }: the row under a search that found little
  const [, showNicknames] = useState(0); // they are kept in "nicknames"
  const [failed, setFailed] = useState(""); // "network" | "server": the clips could not be loaded
  const [moreFailed, setMoreFailed] = useState(false); // the next page could not be loaded
  const [attempt, setAttempt] = useState(0); // "Try again" was pressed
  const listRef = useRef({ words: [], id: 0, busy: false, order: null, from: 0 }); // the list being shown, for loading its next pages
  const loggedSearch = useRef(""); // the last search sent to the statistics
  const endRef = useRef(null);
  const [draft, setDraft] = useState(null); // { items: [{ file, url, duration }], batch, hashtags }
  const [signIn, setSignIn] = useState(null);
  const [signInToUpload, setSignInToUpload] = useState(false); // the sign-in window was opened by Upload
  const searchRef = useRef(null);
  const pageRef = useRef(null); // the scrolling page
  const pickRef = useRef(null);
  const preparedRef = useRef(new Map()); // file -> { start, end, clip }: already cut in this window
  const [pending, setPending] = useState(null); // clips that waited for sign-in
  const [notice, setNotice] = useState("");
  const draftTagsRef = useRef(""); // hashtags to start the next upload with

  // Search when there is a query (it starts with "Search", not with every letter: people finish what they wanted to type), the main feed otherwise.
  useEffect(() => {
    if (!ready) return undefined;
    if (!supabase) {
      setClips([]);
      setLoading(false);
      return undefined;
    }
    let cancel = false;
    const term = query.trim().replace(/[%_]/g, "");
    const words = wordsOf(query);
    const aborter = new AbortController();
    let slowTimer = 0;
    setLoading(true);
    setFailed("");
    setMoreFailed(false);
    const handle = setTimeout(async () => {
      const mode = "keywords";
      // Semantic search (embeddings in the Worker) is switched off for now: hashtags and keywords only.
      // if (term && searchApiEnabled) data = await searchClips(term, aborter.signal);
      const id = listRef.current.id + 1;
      listRef.current = { words, id, busy: false, order: null, from: 0 };
      const timing = () => ({ ms: Math.round(performance.now()), context: words.length ? "search" : "feed" });
      let reported = false;
      const fail = (kind, message) => {
        if (cancel) return;
        if (!reported) track("feed_failed", { message: message.slice(0, 200), kind, ...timing() });
        reported = true;
        setClips([]);
        setTotal(null);
        setMore(false);
        setExtra(null);
        setFailed(kind);
        setLoading(false);
      };
      // The Supabase client repeats a failed request by itself (after 1, 2 and 4 s), and a weak connection can hang for minutes.
      // The person is told earlier; the request goes on, and if the clips do arrive they replace the message.
      slowTimer = setTimeout(() => fail("network", "No answer yet"), navigator.onLine === false ? 1500 : SLOW);
      let page;
      try {
        page = words.length ? await fetchSearch(words) : await fetchFeed(0);
      } catch (err) {
        console.warn("Loading clips failed:", err);
        clearTimeout(slowTimer);
        fail(failureKind(err), String(err.message || err));
        return; // not a search without results: nothing is logged as one
      }
      clearTimeout(slowTimer);
      if (cancel) return;
      if (!feedLogged) {
        feedLogged = true;
        track("feed_loaded", { clips: page.clips.length, ...timing() });
      }
      listRef.current.order = page.order || null;
      listRef.current.from = PAGE;
      setClips(page.clips);
      setTotal(page.count);
      setMore(page.more);
      setExtra(null);
      setFailed("");
      setLoading(false);
      // Loading the same search again (after signing in, for example) is not another search.
      if (term && term !== loggedSearch.current) track("search_performed", { query: term, results: page.count ?? page.clips.length, mode });
      loggedSearch.current = term;
      // Not under a hashtag: a link to one (/?q=%23m5f10snow) is a collection and shows nothing else.
      if (words.some((word) => !word.startsWith("#")) && (page.count ?? page.clips.length) < FEW) {
        try {
          const found = await fetchExtra(words, page.clips);
          if (!cancel) setExtra(found);
        } catch (err) {
          console.warn("Loading other clips failed:", err);
        }
      }
    }, 0);
    return () => {
      cancel = true;
      aborter.abort();
      clearTimeout(handle);
      clearTimeout(slowTimer);
    };
  }, [ready, account, query, attempt]);

  useEffect(() => {
    let live = true;
    loadNicknames([...clips, ...(extra?.clips || [])]).then((fresh) => { if (live && fresh) showNicknames((number) => number + 1); }).catch(() => {});
    return () => { live = false; };
  }, [clips, extra]);

  function search(value) {
    setTyped(value);
    if (value !== query) setExtra(null); // the row belongs to the previous search
    setQuery(value);
    pageRef.current?.scrollTo({ top: 0 });
  }

  // "Search" was pressed. The same search again means "try again" when it could not be loaded.
  function submitSearch(value) {
    if (failed && value.trim() === query.trim()) setAttempt((number) => number + 1);
    search(value.trim());
  }

  // Typing changes nothing on the page; an emptied field brings the main feed back.
  function onType(value) {
    setTyped(value);
    if (!value) setQuery("");
  }

  // The connection is back: load what could not be loaded.
  useEffect(() => {
    if (!failed && !moreFailed) return undefined;
    const retry = () => (failed ? setAttempt((number) => number + 1) : setMoreFailed(false));
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed, moreFailed]);

  // Next page when the end of the grid comes near.
  async function loadMore() {
    const list = listRef.current;
    if (list.busy || !more || loading) return;
    list.busy = true;
    setLoadingMore(true);
    try {
      let page;
      if (list.order) page = await fetchOrdered(list.order, list.from);
      else page = list.words.length ? await fetchClips(list.words, clips.length) : await fetchFeed(clips.length);
      if (listRef.current.id !== list.id) return; // the search changed meanwhile
      list.from += PAGE;
      track("feed_scrolled", { page: Math.round(clips.length / PAGE) + 1, search: list.words.length > 0 });
      setClips((current) => {
        const seen = new Set(current.map((clip) => clip.path));
        return [...current, ...page.clips.filter((clip) => !seen.has(clip.path))];
      });
      setMore(page.more);
    } catch (err) {
      console.warn("Loading more clips failed:", err);
      if (listRef.current.id === list.id) setMoreFailed(true); // wait for a tap instead of asking again and again
    } finally {
      list.busy = false;
      if (listRef.current.id === list.id) setLoadingMore(false);
    }
  }

  useEffect(() => {
    const end = endRef.current;
    if (!end || !more || moreFailed) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore();
    }, { rootMargin: "800px 0px" });
    observer.observe(end);
    return () => observer.disconnect();
  });

  // The first sign of interest: a scroll or a tap anywhere in the library.
  useEffect(() => {
    const root = pageRef.current;
    const engaged = (event) => {
      stop();
      track("feed_engaged", { how: event.type === "scroll" ? "scroll" : "tap", ms: Math.round(performance.now()) });
    };
    const stop = () => {
      root.removeEventListener("scroll", engaged);
      root.removeEventListener("click", engaged, true);
    };
    root.addEventListener("scroll", engaged, { passive: true });
    root.addEventListener("click", engaged, true);
    return stop;
  }, []);

  // "/" jumps to the search field.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "/" || event.target.closest?.("input, textarea")) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function startUpload(source = "button", hashtags = "") {
    track("upload_clicked", { signed_in: Boolean(account), source });
    draftTagsRef.current = hashtags;
    loadTrimmer().catch(() => {}); // ready by the time a video is picked
    pickRef.current?.click();
  }

  // One video opens the trimming window, several open the common one. Signing in comes later, when the clips are ready.
  async function onPick(event) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const items = [];
    let problem = "";
    for (const file of files.slice(0, MAX_FILES)) {
      try {
        items.push({ file, ...(await measureVideo(file)) });
      } catch (err) {
        problem = err.message;
      }
    }
    const lost = Math.min(files.length, MAX_FILES) - items.length;
    if (!items.length) return setNotice(problem);
    if (files.length > MAX_FILES) setNotice(t(`Up to ${MAX_FILES} videos at a time: the first ${MAX_FILES} were taken.`, `За раз можно до ${MAX_FILES} видео: взяли первые ${MAX_FILES}.`));
    else if (lost) setNotice(t(`Videos that could not be opened: ${lost}.`, `Не удалось открыть видео: ${lost}.`));
    preparedRef.current = new Map();
    setDraft({ items, batch: items.length > 1, hashtags: draftTagsRef.current });
    track("upload_started", {
      files: items.length,
      seconds: Math.round(items.reduce((sum, item) => sum + item.duration, 0)),
      mb: Math.round(items.reduce((sum, item) => sum + item.file.size, 0) / 1e5) / 10,
      signed_in: Boolean(account),
    });
  }

  function closeDraft() {
    draft?.items.forEach((item) => URL.revokeObjectURL(item.url));
    preparedRef.current = new Map();
    setDraft(null);
  }

  function removeFromDraft(item) {
    if (draft.items.length === 1) return closeDraft();
    URL.revokeObjectURL(item.url);
    setDraft({ ...draft, items: draft.items.filter((other) => other !== item) });
  }

  // Cuts the clips, then uploads them; signed out: keeps them in the browser and asks to sign in.
  // parts: [{ file, start, end }]
  async function submit({ parts, name, hashtags, onProgress }) {
    const clips = [];
    for (const [index, { file, start, end }] of parts.entries()) {
      onProgress?.({ stage: "prepare", index, total: parts.length });
      // A second try does not cut again, and does not send again what has already gone up.
      const ready = preparedRef.current.get(file);
      const same = ready && ready.start === start && ready.end === end;
      const last = Math.min(end, start + MAX_CLIP_SECONDS);
      const clip = same ? ready.clip : { blob: await (await trimmer()).trimVideo(file, start, last), seconds: last - start };
      preparedRef.current.set(file, { start, end, clip });
      clips.push(clip);
    }
    if (account) {
      await sendClips({ clips, name, hashtags }, onProgress);
      closeDraft();
      return;
    }
    try {
      await savePending({ clips, name, hashtags });
    } catch (err) {
      console.warn("Keeping the clips for after sign-in failed:", err);
      throw new Error(t("This browser cannot keep the clips while you sign in. Sign in first, then add them again.", "Браузер не смог сохранить клипы на время входа. Сначала войди, потом добавь их снова."));
    }
    track("upload_sign_in_asked", { clips: clips.length });
    setSignInToUpload(true);
    setSignIn("");
  }

  function closeSignIn() {
    if (signInToUpload) dropPending();
    setSignInToUpload(false);
    setSignIn(null);
  }

  async function sendClips({ clips, name, hashtags }, onProgress) {
    if (!supabase || !account) throw new Error(t("Sign in before uploading.", "Войди, чтобы загрузить клип."));
    for (const [index, clip] of clips.entries()) {
      if (clip.sent) continue;
      onProgress?.({ stage: "upload", index, total: clips.length });
      await sendClip(clip, name, hashtags);
      clip.sent = true;
    }
  }

  async function sendClip({ blob, seconds }, name, hashtags) {
    const safe = name.replace(/[^\w\-]+/g, " ").trim().slice(0, 60) || "clip";
    const path = account.id + "/" + Date.now() + "-" + safe + ".mp4";
    const tagList = tagsOf(hashtags);
    await uploadMedia(path, blob);
    if (searchApiEnabled) {
      // The Worker transcribes, embeds and inserts the row.
      // Transcription of uploads is switched off for now (see worker /ingest).
      // const audio = await extractAudio(blob);
      const audio = null;
      let kept;
      try {
        // The Worker wants a title; a clip without one gets it removed right after.
        kept = await ingestClip({ path, title: name || "clip", tags: hashtags, audio });
      } catch (err) {
        await removeMedia(path).catch(() => {});
        throw err;
      }
      const sameTags = (kept.tags || []).join(" ") === tagList.join(" ");
      if (!sameTags || kept.title !== name) {
        try {
          await saveClip(path, { title: name, tags: tagList });
        } catch (err) {
          console.warn("Correcting the clip failed (was supabase/edit_clips.sql run?):", err.message);
          if (!sameTags) setNotice(t("The clip is uploaded, but its hashtags were not saved. Add them in your profile.", "Клип загружен, но хештеги не сохранились. Добавь их в профиле."));
        }
      }
    } else {
      const { error: rowError } = await supabase.from("videos").insert({ user_id: account.id, title: name, path });
      if (rowError) throw new Error(rowError.message);
    }
    track("clip_uploaded", { clip: path, seconds: Math.round(seconds * 10) / 10, tags: tagList.length });
    setTotal((count) => (count == null ? count : count + 1));
    nicknames.set(account.id, nicknameOf(account));
    setClips((current) => [clipFrom(path, name, account.id, tagList), ...current.filter((item) => item.path !== path)]);
  }

  // Back from Google sign-in: pick up the clips that were waiting for it.
  useEffect(() => {
    if (!ready || !supabase || resumeChecked) return;
    resumeChecked = true;
    takePending().then((found) => {
      if (!found) return;
      track("upload_resumed", { clips: found.clips.length, signed_in: Boolean(account) });
      setPending(found);
    }).catch((err) => console.warn("Reading the waiting clips failed:", err));
  }, [ready, account]);

  async function resumeSignIn() {
    try {
      await savePending(pending);
      const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin + "/" } });
      if (error) throw error;
    } catch (err) {
      setNotice(err.message);
    }
  }

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const searching = query.trim().length > 0;
  const shown = total ?? clips.length;
  // A lone hashtag ("#bmw") gets a hashtag page header.
  const tagPage = /^#[\p{L}\p{N}_-]+$/u.test(query.trim()) ? query.trim().slice(1).toLowerCase() : "";
  function openTag(tag) {
    track("hashtag_clicked", { tag });
    search("#" + tag);
  }
  // The words of the search as hashtags, to start an upload with.
  function searchTags() {
    return wordsOf(query).map((word) => "#" + word.replace(/^#/, "")).join(" ").slice(0, 120);
  }
  function openExtra() {
    search(extra.words.join(" "));
  }
  const showSkeleton = !ready || (loading && clips.length === 0);
  const listContext = tagPage ? "hashtag" : searching ? "search" : "feed";

  return (
    <div className="lib" ref={pageRef}>
      <TopBar
        account={account}
        onSignIn={() => { setSignInToUpload(false); setSignIn(""); }}
        onUpload={() => startUpload()}
        onNickname={(userId, nickname) => { nicknames.set(userId, nickname); showNicknames((number) => number + 1); }}
      >
        <SearchBox value={typed} onChange={onType} onSubmit={submitSearch} onCancel={() => setTyped(query)} inputRef={searchRef} />
      </TopBar>

      <main className="lib-inner lib-main">
        {tagPage ? (
          <div className="tag-head">
            <span className="tag-head-mark" aria-hidden="true">#</span>
            <div className="tag-head-text">
              <h2 className="ph-mask">#{tagPage}</h2>
              <span>{failed ? "" : loading ? "…" : countText(shown, "clip")}</span>
            </div>
          </div>
        ) : searching && (
          <div className="lib-head">
            <h2 className="ph-mask">{t(`Results for “${query.trim()}”`, `Результаты по запросу «${query.trim()}»`)}</h2>
            {!showSkeleton && !loading && clips.length > 0 && <span>{countText(shown, "clip")}</span>}
          </div>
        )}
        <div className={"lib-grid" + (loading && clips.length > 0 ? " refreshing" : "")} aria-busy={loading}>
          {showSkeleton && Array.from({ length: SKELETONS }, (_, index) => <SkeletonCard key={index} />)}
          {failed && !loading && <LoadFailed kind={failed} search={query.trim()} onRetry={() => setAttempt((number) => number + 1)} />}
          {!failed && !showSkeleton && !loading && clips.length === 0 && !searching && (
            <p className="lib-none">{t("No clips yet. Be the first to upload one.", "Клипов пока нет. Загрузи первый.")}</p>
          )}
          {!failed && !showSkeleton && !loading && clips.length === 0 && searching && (
            <EmptySearch
              search={query.trim()}
              onUpload={() => startUpload("empty_search", searchTags())}
            />
          )}
          {!showSkeleton && clips.map((clip) => <ClipCard key={clip.path} clip={clip} onTag={openTag} context={listContext} />)}
          {!showSkeleton && loadingMore && Array.from({ length: 4 }, (_, index) => <SkeletonCard key={"more" + index} />)}
          {!loading && searching && clips.length > 0 && shown < INVITE && (
            <EmptySearch search={query.trim()} results={shown} onUpload={() => startUpload("few_search", searchTags())} />
          )}
        </div>
        {extra && searching && !loading && !more && (
          <ExtraClips search={query.trim()} results={shown} words={extra.words} clips={extra.clips.filter((item) => !clips.some((clip) => clip.path === item.path))} onTag={openTag} onMore={openExtra} />
        )}
        {moreFailed && !loading && (
          <div className="more-failed" role="alert">
            <p>{t("The next clips did not load. Check your internet.", "Следующие клипы не загрузились. Проверь интернет.")}</p>
            <button className="pill" type="button" onClick={() => setMoreFailed(false)}>{t("Try again", "Попробовать снова")}</button>
          </div>
        )}
        {more && !loading && <div ref={endRef} className="lib-end" aria-hidden="true" />}
      </main>

      <input ref={pickRef} type="file" accept="video/*" multiple hidden onChange={onPick} />
      <button className="lib-upload" type="button" onClick={() => startUpload()} aria-label={t("Add clip", "Добавить клип")}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        <span>{t("Add clip", "Добавить клип")}</span>
      </button>
      <BottomBar account={account} active="home" onHome={() => { setTyped(""); setQuery(""); window.history.replaceState(null, "", "/"); pageRef.current?.scrollTo({ top: 0, behavior: "smooth" }); }} />

      {draft && !draft.batch && (
        <TrimSheet file={draft.items[0].file} url={draft.items[0].url} duration={draft.items[0].duration} initialHashtags={draft.hashtags} onClose={closeDraft} onSend={submit} />
      )}
      {draft?.batch && <BatchSheet items={draft.items} initialHashtags={draft.hashtags} onRemove={removeFromDraft} onClose={closeDraft} onSend={submit} />}
      {pending && (
        <ResumeSheet
          pending={pending}
          signedIn={Boolean(account)}
          onSend={async (waiting, onProgress) => {
            await sendClips(waiting, onProgress);
            setPending(null);
            setNotice(t("Uploaded: ", "Загружено: ") + countText(waiting.clips.length, "clip"));
          }}
          onSignIn={resumeSignIn}
          onClose={() => setPending(null)}
        />
      )}
      {notice && <p className="lib-notice" role="status">{notice}</p>}
      {signIn !== null && <SignInSheet message={signIn} upload={signInToUpload} returnTo={signInToUpload ? window.location.origin + "/" : searching ? window.location.origin + "/?q=" + encodeURIComponent(query.trim()) : undefined} onClose={closeSignIn} />}
    </div>
  );
}

function SkeletonCard() {
  return (
    <div className="clip" aria-hidden="true">
      <div className="clip-media skeleton" />
      <p className="clip-caption">
        <span className="skeleton-line" style={{ width: "54%" }} />
      </p>
      <div className="clip-buttons" />
    </div>
  );
}

// Only one tile plays at a time, so phones never decode a dozen videos at once.
// Who plays: the tile whose sound button was pressed last (until it leaves the screen), else the most visible one (top-left on a tie).
// Tiles far off screen drop their video entirely, which frees the decoder and its memory.
const playback = (() => {
  const seen = new Map(); // video -> how much of it is on screen, 0..1
  const nearCallbacks = new Map(); // video -> setNear
  let active = null;
  let chosen = null; // the tile whose sound button was pressed last
  let visible = null;
  let near = null;
  let held = false; // the search screen covers the clips
  const seenClips = new Set(); // clips that were at least half on screen, for clips_seen
  const marks = [3, 10, 20];
  const looking = new Map(); // video -> timer: at least half on screen, but not for a second yet

  // A clip counts as seen (seen.js) after a second on screen; the ones scrolled past do not.
  function look(video, on) {
    if (!on) {
      clearTimeout(looking.get(video));
      looking.delete(video);
    } else if (!looking.has(video) && video.dataset.clip) {
      looking.set(video, setTimeout(() => {
        if (!held && document.visibilityState === "visible") markSeen(video.dataset.clip);
      }, 1000));
    }
  }

  function countSeen(clip) {
    if (!clip || !marks.length) return;
    seenClips.add(clip);
    if (seenClips.size >= marks[0]) track("clips_seen", { count: marks.shift() });
  }

  function observers() {
    if (visible) return;
    visible = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (seen.has(entry.target)) seen.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0);
        const half = entry.isIntersecting && entry.intersectionRatio >= 0.5;
        if (half) countSeen(entry.target.dataset.clip);
        if (seen.has(entry.target)) look(entry.target, half);
      });
      pick();
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
    near = new IntersectionObserver((entries) => {
      entries.forEach((entry) => nearCallbacks.get(entry.target)?.(entry.isIntersecting));
    }, { rootMargin: "300px 0px" });
  }

  function mostVisible() {
    const candidates = [];
    seen.forEach((ratio, video) => {
      if (ratio >= 0.5) candidates.push({ video, ratio: Math.round(ratio * 10), rect: video.getBoundingClientRect() });
    });
    candidates.sort((a, b) => b.ratio - a.ratio || a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    return candidates[0]?.video || null;
  }

  function pick() {
    if (held) return;
    if (chosen && !(seen.get(chosen) > 0)) {
      // The chosen tile scrolled away: silence it and let another one take over.
      chosen.muted = true;
      chosen = null;
    }
    // In TikTok/Instagram on iPhone a play that the user did not start opens the full-screen player
    // and breaks scrolling, so there only a tapped tile plays.
    const next = chosen || (IN_APP_IOS ? null : mostVisible());
    if (next !== active) {
      active?.pause();
      active = next;
    }
    if (active && active.paused) active.play().catch(() => {});
  }

  return {
    register(video, setNear) {
      observers();
      seen.set(video, 0);
      nearCallbacks.set(video, setNear);
      visible.observe(video);
      near.observe(video);
      return () => {
        visible.unobserve(video);
        near.unobserve(video);
        look(video, false);
        seen.delete(video);
        nearCallbacks.delete(video);
        if (active === video) active = null;
        if (chosen === video) chosen = null;
        pick();
      };
    },
    // Sound on: this tile restarts from the beginning with sound, every other tile goes quiet.
    // Sound off: it keeps playing silently; it stays the chosen one until it leaves the screen.
    sound(video, on) {
      if (on) {
        if (video.dataset.clip) track("clip_viewed", { clip: video.dataset.clip, source: "library_sound", context: video.dataset.context });
        if (video.dataset.clip) countClip(video.dataset.clip, "view");
        seen.forEach((_, other) => { if (other !== video) other.muted = true; });
        video.currentTime = 0;
        video.muted = false;
      } else {
        video.muted = true;
      }
      chosen = video;
      pick();
    },
    refresh: () => pick(),
    // Everything stops while the search screen is open, and the clip on screen goes on after it.
    hold(on) {
      held = on;
      if (on) document.querySelectorAll("video").forEach((video) => video.pause());
      else pick();
    },
  };
})();

// The row under a search that found little.
// words: the shortened search these clips come from; empty = the main feed or a mix.
function ExtraClips({ search, results, words, clips, onTag, onMore }) {
  const name = words.join(" ");

  const details = { query: search, results, extra: name || "feed" };

  const logged = useRef("");
  useEffect(() => {
    if (logged.current === search) return;
    logged.current = search;
    track("extra_shown", details);
  }, [search]);

  function more() {
    track("extra_more_clicked", details);
    onMore();
  }

  return (
    <section className="lib-extra">
      <div className="lib-head">
        <h2 className="ph-mask">{name ? t("More clips: ", "Ещё клипы: ") + name : t("Other clips", "Другие клипы")}</h2>
      </div>
      <div className="lib-grid">
        {clips.map((clip) => <ClipCard key={clip.path} clip={clip} onTag={onTag} context="extra" />)}
      </div>
      {clips.length === EXTRA && (
        <button className="lib-extra-more" type="button" onClick={more}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
          <span className="ph-mask">{name ? t("See more: ", "Больше клипов: ") + name : t("See all clips", "Смотреть все клипы")}</span>
        </button>
      )}
    </section>
  );
}

// Title and hashtags, cut to two lines; "more" opens the rest and is there only when something is cut off.
function ClipCaption({ clip, onTag }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const textRef = useRef(null);

  useEffect(() => {
    const text = textRef.current;
    if (!text || open) return undefined; // opened: nothing is cut, but "less" must stay
    let live = true;
    const measure = () => { if (live) setCut(text.scrollHeight > text.clientHeight + 1); };
    measure();
    document.fonts?.ready.then(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [open, clip.name, clip.tags]);

  return (
    <div className={"clip-foot" + (open ? " open" : "")}>
      <p ref={textRef} className="clip-caption" title={clip.name}>
        {clip.name && <span className="clip-title">{clip.name}</span>}
        {(clip.tags || []).map((tag) => (
          <button key={tag} type="button" className="clip-tag" onClick={() => onTag?.(tag)}>#{tag}</button>
        ))}
      </p>
      {cut && (
        <button type="button" className="clip-more" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? t("Hide hashtags", "Скрыть хештеги") : t("Show all hashtags", "Показать все хештеги")}>
          {open ? t("less", "скрыть") : t("… more", "… ещё")}
        </button>
      )}
    </div>
  );
}

// One tile: shows its first frame, plays silently when it is the chosen one; the corner button turns its sound on and off.
// context: where the card was seen ("feed" | "search" | "hashtag" | "extra" = the row under a poor search | "author"), sent with downloads and plays.
// stats: { views, downloads } to show under the clip (author page only); zeros: show them even when they are 0.
// onEdit: shows the "Edit" button (the person's own page).
export function ClipCard({ clip, onTag, context = "feed", stats = null, zeros = false, showAuthor = true, onEdit }) {
  const [loaded, setLoaded] = useState(false);
  const [loud, setLoud] = useState(false);
  const [near, setNear] = useState(false);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const quiet = () => setLoud(!video.muted);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    video.addEventListener("volumechange", quiet);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    const stop = playback.register(video, setNear);
    return () => {
      stop();
      video.removeEventListener("volumechange", quiet);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
    };
  }, []);

  // Far off screen: React has removed src; load() makes the browser let go of the old video.
  useEffect(() => {
    if (near) return;
    const video = videoRef.current;
    if (video && video.networkState !== HTMLMediaElement.NETWORK_EMPTY) video.load();
    setLoaded(false);
  }, [near]);

  function toggleSound() {
    const video = videoRef.current;
    if (video) playback.sound(video, video.muted);
  }

  const numbers = stats ? [["view", stats.views], ["download", stats.downloads]].filter(([, number]) => zeros || number > 0) : [];
  const nickname = showAuthor && clip.userId !== LIBRARY_ACCOUNT ? nicknames.get(clip.userId) : "";

  return (
    <article className="clip">
      <div
        className={"clip-media" + (loaded ? "" : " skeleton")}
      >
        <video
          ref={videoRef}
          data-clip={clip.path}
          data-context={context}
          // #t=0.001 makes iOS Safari draw the first frame of a paused video.
          src={near ? clip.url + "#t=0.001" : undefined}
          playsInline
          webkit-playsinline="true"
          muted
          loop
          preload="metadata"
          onLoadedData={() => { setLoaded(true); playback.refresh(); }}
          // Without autoplay iOS may stop at metadata, so in-app browsers show the tile once that is in.
          onLoadedMetadata={IN_APP_IOS ? () => setLoaded(true) : undefined}
          onClick={toggleSound}
        />
        {IN_APP_IOS && !playing && (
          <span className="clip-play" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" /></svg>
          </span>
        )}
        <button type="button" className={"clip-sound" + (loud ? " on" : "")} onClick={toggleSound} aria-label={loud ? t("Mute", "Выключить звук") : t("Unmute", "Включить звук")}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" />
            {loud ? <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /> : <path d="m16 9.5 5 5M21 9.5l-5 5" />}
          </svg>
        </button>
      </div>
      <ClipCaption clip={clip} onTag={onTag} />
      {nickname && (
        <div className="clip-meta">
          <a className="clip-author" href={authorHref(clip.userId)}><span>{nickname}</span></a>
        </div>
      )}
      {numbers.length > 0 && <p className="clip-stats">{numbers.map(([word, number]) => <span key={word}><StatIcon kind={word} />{countText(number, word)}</span>)}</p>}
      <div className="clip-buttons">
        <DownloadButton path={clip.path} title={clip.name} tags={clip.tags} label context={{ source: context }} />
        <ShareButton path={clip.path} title={clip.name} label />
      </div>
      {onEdit && (
        <button className="pill clip-edit" type="button" onClick={onEdit}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" /></svg>
          {t("Edit", "Изменить")}
        </button>
      )}
    </article>
  );
}
