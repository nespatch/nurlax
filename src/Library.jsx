import { useEffect, useRef, useState } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import { supabase } from "./supabase.js";
import { trimVideo } from "./trim.js";
import { mediaUrl, removeMedia, uploadMedia } from "./media.js";
import { track } from "./analytics.js";
import { AccountMenu, nicknameOf } from "./AccountMenu.jsx";
import { MAX_CLIP_SECONDS, TrimSheet, measureVideo } from "./TrimSheet.jsx";
import { /* extractAudio, */ ingestClip, searchApiEnabled /* , searchClips */ } from "./searchApi.js";
import { countClip, countText } from "./stats.js";
import { useAccount } from "./useAccount.js";
import { SignInSheet } from "./SignInSheet.jsx";
import { BottomBar } from "./BottomBar.jsx";
import { TelegramLink } from "./TelegramLink.jsx";
import { EmptySearch } from "./EmptySearch.jsx";
import { DownloadButton, IN_APP_IOS, LIBRARY_ACCOUNT, ShareButton, StatIcon, authorHref } from "./share.jsx";

const TELEGRAM_URL = "https://t.me/glooptoop";
const SKELETONS = 12;
let feedLogged = false; // feed_loaded is sent once per page load

function clipFrom(path, title, author = null, userId = null, tags = []) {
  return { path, url: mediaUrl(path), name: title, author, userId, tags: tags || [] };
}

const PAGE = 48;
const FEW = 50; // a search with fewer clips than this gets a row of other clips under it
const INVITE = 12; // a search with fewer clips than this ends with an invitation to add your own
const EXTRA = 8; // clips in that row

// Keywords: letters/digits only, so they are safe inside the PostgREST filter. "#bmw" = hashtag only.
function wordsOf(query) {
  const term = query.trim().replace(/[%_]/g, "");
  return [...new Set((term.toLowerCase().match(/#?[\p{L}\p{N}_-]+/gu) || []))].slice(0, 5);
}

// The main feed is newest first, but every day it starts from another place: the clips that were on top go down,
// and after the last clip it goes on from the first. Neighbours stay together, so shots of one car are not split.
let feedStart = null; // { total, start }, a promise: the same for as long as the page is open

function startOfFeed() {
  feedStart ||= supabase.from("videos").select("path", { count: "exact", head: true }).then(({ count, error }) => {
    if (error) feedStart = null; // try again next time
    const total = count || 0;
    const day = Math.floor(Date.now() / 86400000);
    // Steps of 0.618 of the list (golden ratio) never land near the places of the last days.
    return { total, start: Math.floor(((day * 0.618034) % 1) * total) };
  });
  return feedStart;
}

// One page of the main feed.
async function fetchFeed(from, size = PAGE) {
  const { total, start } = await startOfFeed();
  if (!total) return fetchClips([], from, size);
  const take = Math.min(size, total - from);
  if (take <= 0) return { clips: [], count: total, more: false };
  const at = (start + from) % total;
  const first = Math.min(take, total - at);
  const parts = await Promise.all([fetchClips([], at, first), first < take ? fetchClips([], 0, take - first) : { clips: [] }]);
  return { clips: parts.flatMap((part) => part.clips), count: total, more: from + take < total };
}

// Rows of videos → clips with their authors.
async function withAuthors(rows) {
  const ids = [...new Set(rows.map((item) => item.user_id).filter(Boolean))];
  const authors = {};
  if (ids.length) {
    const { data: people } = await supabase.from("profiles").select("id, nickname, avatar_url").in("id", ids);
    (people || []).forEach((person) => { authors[person.id] = { nickname: person.nickname, avatar: person.avatar_url }; });
  }
  return rows.map((item) => clipFrom(item.path, item.title, authors[item.user_id] || null, item.user_id, item.tags));
}

// One page of clips, newest first, with the total count (first page only) and authors filled in.
// author: only this user's clips.
export async function fetchClips(words, from, size = PAGE, author = "") {
  let request = supabase
    .from("videos")
    .select("title, path, user_id, tags", from === 0 && size === PAGE ? { count: "exact" } : undefined)
    .order("created_at", { ascending: false })
    .order("path", { ascending: true }) // tie-break: bulk uploads share timestamps, pages must not overlap
    .range(from, from + size - 1);
  if (author) request = request.eq("user_id", author);
  // Every word must match: "#word" → a hashtag starting with it; "word" → such a hashtag or a title containing it.
  // tags_text = " tag1 tag2" (supabase/tags_search.sql), so "% word%" is the start of any hashtag.
  for (const word of words) {
    const tag = word.replace(/^#/, "");
    if (!tag) continue;
    request = word.startsWith("#")
      ? request.ilike("tags_text", "% " + tag + "%")
      : request.or('tags_text.ilike."* ' + tag + '*",title.ilike.*' + tag + "*");
  }
  const { data, count, error } = await request;
  if (error) throw error;
  const clips = await withAuthors(data || []);
  return { clips, count: count ?? null, more: (data || []).length === size };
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
            <span className="lib-slogan">BMW clips for edits</span>
          </a>
          {children}
          <TelegramLink href={TELEGRAM_URL} label="Telegram" />
          <div className="lib-top-actions">
            {onUpload && (
              <button className="lib-top-upload" type="button" onClick={onUpload}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                Add clip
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
export function SearchBox({ value, onChange, onSubmit, inputRef, autoFocus = false }) {
  const ownRef = useRef(null);
  const fieldRef = inputRef || ownRef;

  function submit(event) {
    event.preventDefault();
    if (!value.trim()) return fieldRef.current?.focus(); // nothing typed yet: open the keyboard instead
    fieldRef.current?.blur(); // hides the phone keyboard so the results are visible
    onSubmit?.(value);
  }

  return (
    <form className="lib-search" role="search" onSubmit={submit}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
      <input
        ref={fieldRef}
        type="search"
        placeholder="Search"
        aria-label="Search moments"
        enterKeyHint="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button type="button" className="lib-clear" aria-label="Clear" onClick={() => { onChange(""); fieldRef.current?.focus(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
        </button>
      )}
      <button type="submit" className="lib-search-go">Search</button>
    </form>
  );
}

// Clip library: search, watch, share, upload.
export function Library() {
  const { account, ready } = useAccount();
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get("q") || "");
  const [clips, setClips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [extra, setExtra] = useState(null); // { words, clips }: the row under a search that found little
  const listRef = useRef({ words: [], id: 0, busy: false }); // the list being shown, for loading its next pages
  const endRef = useRef(null);
  const [draft, setDraft] = useState(null);
  const [signIn, setSignIn] = useState(null);
  const searchRef = useRef(null);
  const pageRef = useRef(null); // the scrolling page
  const pickRef = useRef(null);
  const draftTagsRef = useRef(""); // hashtags to start the next upload with

  // Search (debounced) when there is a query, the main feed otherwise.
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
    let logTimer = 0;
    setLoading(true);
    const handle = setTimeout(async () => {
      const mode = "keywords";
      // Semantic search (embeddings in the Worker) is switched off for now: hashtags and keywords only.
      // if (term && searchApiEnabled) data = await searchClips(term, aborter.signal);
      const id = listRef.current.id + 1;
      listRef.current = { words, id, busy: false };
      let page;
      let failure = null;
      try {
        page = words.length ? await fetchClips(words, 0) : await fetchFeed(0);
      } catch (err) {
        console.warn("Loading clips failed:", err);
        failure = err;
        page = { clips: [], count: 0, more: false };
      }
      if (cancel) return;
      const timing = { ms: Math.round(performance.now()), context: words.length ? "search" : "feed" };
      if (failure) track("feed_failed", { message: String(failure.message || failure).slice(0, 200), ...timing });
      else if (!feedLogged) {
        feedLogged = true;
        track("feed_loaded", { clips: page.clips.length, ...timing });
      }
      setClips(page.clips);
      setTotal(page.count);
      setMore(page.more);
      setExtra(null);
      setLoading(false);
      // Logged once the person stops typing for a moment, so "c", "ca", "cat" count as one search.
      if (term) logTimer = setTimeout(() => track("search_performed", { query: term, results: page.count ?? page.clips.length, mode }), 1200);
      if (words.length && (page.count ?? page.clips.length) < FEW) {
        try {
          const found = await fetchExtra(words, page.clips);
          if (!cancel) setExtra(found);
        } catch (err) {
          console.warn("Loading other clips failed:", err);
        }
      }
    }, term ? 350 : 0);
    return () => {
      cancel = true;
      aborter.abort();
      clearTimeout(handle);
      clearTimeout(logTimer);
    };
  }, [ready, account, query]);

  // Next page when the end of the grid comes near.
  async function loadMore() {
    const list = listRef.current;
    if (list.busy || !more || loading) return;
    list.busy = true;
    setLoadingMore(true);
    try {
      const page = list.words.length ? await fetchClips(list.words, clips.length) : await fetchFeed(clips.length);
      if (listRef.current.id !== list.id) return; // the search changed meanwhile
      track("feed_scrolled", { page: Math.round(clips.length / PAGE) + 1, search: list.words.length > 0 });
      setClips((current) => {
        const seen = new Set(current.map((clip) => clip.path));
        return [...current, ...page.clips.filter((clip) => !seen.has(clip.path))];
      });
      setMore(page.more);
    } catch (err) {
      console.warn("Loading more clips failed:", err);
    } finally {
      list.busy = false;
      if (listRef.current.id === list.id) setLoadingMore(false);
    }
  }

  useEffect(() => {
    const end = endRef.current;
    if (!end || !more) return undefined;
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
    if (!supabase || !account) return setSignIn("");
    pickRef.current?.click();
  }

  async function onPick(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const measured = await measureVideo(file);
      setDraft({ file, url: measured.url, duration: measured.duration, hashtags: draftTagsRef.current });
      track("upload_started", { seconds: Math.round(measured.duration), mb: Math.round(file.size / 1e5) / 10 });
    } catch (err) {
      setSignIn(err.message || "This video could not be opened.");
    }
  }

  function closeDraft() {
    if (draft) URL.revokeObjectURL(draft.url);
    setDraft(null);
  }

  async function upload({ file, start, end, name, hashtags }) {
    if (!supabase || !account) throw new Error("Sign in before uploading.");
    const clip = await trimVideo(file, start, Math.min(end, start + MAX_CLIP_SECONDS));
    const safe = name.replace(/[^\w\-]+/g, " ").trim().slice(0, 60) || "clip";
    const path = account.id + "/" + Date.now() + "-" + safe + ".mp4";
    await uploadMedia(path, clip);
    if (searchApiEnabled) {
      // The Worker transcribes, embeds and inserts the row.
      // Transcription of uploads is switched off for now (see worker /ingest).
      // const audio = await extractAudio(clip);
      const audio = null;
      try {
        await ingestClip({ path, title: name, tags: hashtags, audio });
      } catch (err) {
        await removeMedia(path).catch(() => {});
        throw err;
      }
    } else {
      const { error: rowError } = await supabase.from("videos").insert({ user_id: account.id, title: name, path });
      if (rowError) throw new Error(rowError.message);
    }
    track("clip_uploaded", { clip: path, seconds: Math.round((Math.min(end, start + MAX_CLIP_SECONDS) - start) * 10) / 10, tags: String(hashtags || "").split(/[\s,]+/).filter(Boolean).length });
    const tagList = [...new Set(String(hashtags || "").split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").toLowerCase()).filter(Boolean))];
    setTotal((count) => (count == null ? count : count + 1));
    setClips((current) => [clipFrom(path, name, { nickname: nicknameOf(account) }, account.id, tagList), ...current.filter((item) => item.path !== path)]);
    closeDraft();
  }

  const searching = query.trim().length > 0;
  const shown = total ?? clips.length;
  // A lone hashtag ("#bmw") gets a hashtag page header.
  const tagPage = /^#[\p{L}\p{N}_-]+$/u.test(query.trim()) ? query.trim().slice(1).toLowerCase() : "";
  function openTag(tag) {
    track("hashtag_clicked", { tag });
    setQuery("#" + tag);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  // The words of the search as hashtags, to start an upload with.
  function searchTags() {
    return wordsOf(query).map((word) => "#" + word.replace(/^#/, "")).join(" ").slice(0, 120);
  }
  function openExtra() {
    setQuery(extra.words.join(" "));
    pageRef.current?.scrollTo({ top: 0 });
  }
  const showSkeleton = !ready || (loading && clips.length === 0);
  const listContext = tagPage ? "hashtag" : searching ? "search" : "feed";

  return (
    <div className="lib" ref={pageRef}>
      <TopBar
        account={account}
        onSignIn={() => setSignIn("")}
        onUpload={() => startUpload()}
        onNickname={(userId, nickname) => setClips((current) => current.map((clip) => (
          clip.userId === userId ? { ...clip, author: { ...(clip.author || {}), nickname } } : clip
        )))}
      >
        <SearchBox value={query} onChange={setQuery} onSubmit={() => pageRef.current?.scrollTo({ top: 0 })} inputRef={searchRef} />
      </TopBar>

      <main className="lib-inner lib-main">
        {tagPage ? (
          <div className="tag-head">
            <span className="tag-head-mark" aria-hidden="true">#</span>
            <div className="tag-head-text">
              <h2 className="ph-mask">#{tagPage}</h2>
              <span>{loading ? "…" : shown + " " + (shown === 1 ? "clip" : "clips")}</span>
            </div>
          </div>
        ) : searching && (
          <div className="lib-head">
            <h2 className="ph-mask">{"Results for “" + query.trim() + "”"}</h2>
            {!showSkeleton && !loading && clips.length > 0 && <span>{shown} {shown === 1 ? "clip" : "clips"}</span>}
          </div>
        )}
        <div className={"lib-grid" + (loading && clips.length > 0 ? " refreshing" : "")} aria-busy={loading}>
          {showSkeleton && Array.from({ length: SKELETONS }, (_, index) => <SkeletonCard key={index} />)}
          {!showSkeleton && !loading && clips.length === 0 && !searching && (
            <p className="lib-none">No clips yet. Be the first to upload one.</p>
          )}
          {!showSkeleton && !loading && clips.length === 0 && searching && (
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
        {more && !loading && <div ref={endRef} className="lib-end" aria-hidden="true" />}
      </main>

      <input ref={pickRef} type="file" accept="video/*" hidden onChange={onPick} />
      <button className="lib-upload" type="button" onClick={() => startUpload()} aria-label="Add clip">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        <span>Add clip</span>
      </button>
      <BottomBar account={account} active="home" onHome={() => { setQuery(""); window.history.replaceState(null, "", "/"); pageRef.current?.scrollTo({ top: 0, behavior: "smooth" }); }} />

      {draft && (
        <TrimSheet file={draft.file} url={draft.url} duration={draft.duration} initialHashtags={draft.hashtags} onClose={closeDraft} onSend={upload} />
      )}
      {signIn !== null && <SignInSheet message={signIn} returnTo={searching ? window.location.origin + "/?q=" + encodeURIComponent(query.trim()) : undefined} onClose={() => setSignIn(null)} />}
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
  const seenClips = new Set(); // clips that were at least half on screen, for clips_seen
  const marks = [3, 10, 20];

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
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) countSeen(entry.target.dataset.clip);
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
  };
})();

// The row under a search that found little.
// words: the shortened search these clips come from; empty = the main feed or a mix.
function ExtraClips({ search, results, words, clips, onTag, onMore }) {
  const name = words.join(" ");

  const details = { query: search, results, extra: name || "feed" };

  // Logged once the person stops typing for a moment, like search_performed.
  useEffect(() => {
    const timer = setTimeout(() => track("extra_shown", details), 1200);
    return () => clearTimeout(timer);
  }, [search]);

  function more() {
    track("extra_more_clicked", details);
    onMore();
  }

  return (
    <section className="lib-extra">
      <div className="lib-head">
        <h2 className="ph-mask">{name ? "Ещё клипы: " + name : "Другие клипы"}</h2>
      </div>
      <div className="lib-grid">
        {clips.map((clip) => <ClipCard key={clip.path} clip={clip} onTag={onTag} context="extra" />)}
      </div>
      {clips.length === EXTRA && (
        <button className="lib-extra-more" type="button" onClick={more}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
          <span className="ph-mask">{name ? "Больше клипов: " + name : "Смотреть все клипы"}</span>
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
        <button type="button" className="clip-more" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? "Hide hashtags" : "Show all hashtags"}>
          {open ? "less" : "… more"}
        </button>
      )}
    </div>
  );
}

// One tile: shows its first frame, plays silently when it is the chosen one; the corner button turns its sound on and off.
// context: where the card was seen ("feed" | "search" | "hashtag" | "extra" = the row under a poor search | "author"), sent with downloads and plays.
// stats: { views, downloads } to show under the clip (author page only); zeros: show them even when they are 0.
export function ClipCard({ clip, onTag, context = "feed", stats = null, zeros = false, showAuthor = true }) {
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
  const nickname = showAuthor && clip.userId !== LIBRARY_ACCOUNT ? clip.author?.nickname : "";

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
        <button type="button" className={"clip-sound" + (loud ? " on" : "")} onClick={toggleSound} aria-label={loud ? "Mute" : "Unmute"}>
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
    </article>
  );
}
