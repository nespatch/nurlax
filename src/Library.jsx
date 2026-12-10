import { useEffect, useRef, useState } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";
import { trimVideo } from "./trim.js";
import { AccountMenu, nicknameOf } from "./AccountMenu.jsx";
import { MAX_CLIP_SECONDS, TrimSheet, measureVideo } from "./TrimSheet.jsx";
import { extractAudio, ingestClip, searchApiEnabled, searchClips } from "./searchApi.js";
import { useAccount } from "./useAccount.js";
import { SignInSheet } from "./SignInSheet.jsx";
import { DownloadButton, ShareButton, TELEGRAM_URL, watchHref } from "./share.jsx";

const SKELETONS = 12;

function clipFrom(path, title, author = null, userId = null) {
  const { data } = supabase.storage.from("public-media").getPublicUrl(path);
  return { path, url: data.publicUrl, name: title, author, userId };
}

// Sticky header, one strict row: logo · search · upload · telegram · account.
// On phones the search drops to its own full-width row under the others.
export function TopBar({ account, onSignIn, onNickname, onUpload, children }) {
  return (
    <header className="lib-top">
      <div className="lib-inner">
        <div className="lib-top-row">
          <a className="lib-brand" href="/">
            <img src="/logo.png" alt="nurlax" width="80" height="22" />
          </a>
          {children}
          <div className="lib-top-actions">
            {onUpload && (
              <button className="lib-top-upload" type="button" onClick={onUpload}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6" /><path d="m6.5 11.5 5.5-5.5 5.5 5.5" /></svg>
                Upload
              </button>
            )}
            <a className="telegram" href={TELEGRAM_URL} target="_blank" rel="noreferrer" aria-label="Telegram community" title="Telegram community" onClick={() => track("telegram_clicked")}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9" fill="#fff" />
                <path fill="#2AABEE" d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
              </svg>
            </a>
            <AccountMenu supabase={supabase} account={account} onNickname={onNickname} onSignIn={onSignIn} />
          </div>
        </div>
      </div>
    </header>
  );
}

// The full-width search field under the header. Enter submits (the watch page uses that to go to results).
export function SearchBox({ value, onChange, onSubmit, inputRef, autoFocus = false }) {
  return (
    <form className="lib-search" role="search" onSubmit={(event) => { event.preventDefault(); onSubmit?.(value); inputRef?.current?.blur(); }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
      <input
        ref={inputRef}
        type="search"
        placeholder="Search"
        aria-label="Search moments"
        enterKeyHint="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button type="button" className="lib-clear" aria-label="Clear" onClick={() => { onChange(""); inputRef?.current?.focus(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
        </button>
      )}
    </form>
  );
}

// Clip library: search, watch, share, upload.
export function Library() {
  const { account, ready } = useAccount();
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get("q") || "");
  const [clips, setClips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState(null);
  const [signIn, setSignIn] = useState(null);
  const searchRef = useRef(null);
  const pickRef = useRef(null);

  // Search (debounced): by meaning through the Worker when there is a query, newest first otherwise.
  useEffect(() => {
    if (!ready) return undefined;
    if (!supabase) {
      setClips([]);
      setLoading(false);
      return undefined;
    }
    let cancel = false;
    const term = query.trim().replace(/[%_]/g, "");
    const aborter = new AbortController();
    let logTimer = 0;
    setLoading(true);
    const titleSearch = async () => {
      let request = supabase.from("videos").select("title, path, user_id").order("created_at", { ascending: false }).limit(120);
      if (term) request = request.ilike("title", "%" + term + "%");
      const { data } = await request;
      return data;
    };
    const handle = setTimeout(async () => {
      let data;
      let mode = "title";
      if (term && searchApiEnabled) {
        try {
          data = await searchClips(term, aborter.signal);
          mode = "semantic";
        } catch (err) {
          if (cancel) return;
          console.warn("Semantic search failed, falling back to titles:", err);
          data = await titleSearch();
        }
      } else {
        data = await titleSearch();
      }
      if (cancel) return;
      const ids = [...new Set((data || []).map((item) => item.user_id).filter(Boolean))];
      const authors = {};
      if (ids.length) {
        const { data: people } = await supabase.from("profiles").select("id, nickname, avatar_url").in("id", ids);
        (people || []).forEach((person) => { authors[person.id] = { nickname: person.nickname, avatar: person.avatar_url }; });
      }
      if (cancel) return;
      setClips((data || []).map((item) => clipFrom(item.path, item.title, authors[item.user_id] || null, item.user_id)));
      setLoading(false);
      // Logged once the person stops typing for a moment, so "c", "ca", "cat" count as one search.
      if (term) logTimer = setTimeout(() => track("search_performed", { query: term, results: (data || []).length, mode }), 1200);
    }, term ? 350 : 0);
    return () => {
      cancel = true;
      aborter.abort();
      clearTimeout(handle);
      clearTimeout(logTimer);
    };
  }, [ready, account, query]);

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

  function startUpload() {
    if (!supabase || !account) return setSignIn("");
    pickRef.current?.click();
  }

  async function onPick(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const measured = await measureVideo(file);
      setDraft({ file, url: measured.url, duration: measured.duration });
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
    const { error } = await supabase.storage.from("public-media").upload(path, clip, { contentType: "video/mp4", upsert: false });
    if (error) throw new Error(error.message);
    if (searchApiEnabled) {
      // The Worker transcribes, embeds and inserts the row.
      const audio = await extractAudio(clip);
      try {
        await ingestClip({ path, title: name, tags: hashtags, audio });
      } catch (err) {
        await supabase.storage.from("public-media").remove([path]);
        throw err;
      }
    } else {
      const { error: rowError } = await supabase.from("videos").insert({ user_id: account.id, title: name, path });
      if (rowError) throw new Error(rowError.message);
    }
    track("clip_uploaded", { clip: path, seconds: Math.round((Math.min(end, start + MAX_CLIP_SECONDS) - start) * 10) / 10, tags: String(hashtags || "").split(/[\s,]+/).filter(Boolean).length });
    setClips((current) => [clipFrom(path, name, { nickname: nicknameOf(account) }, account.id), ...current.filter((item) => item.path !== path)]);
    closeDraft();
  }

  const searching = query.trim().length > 0;
  const showSkeleton = !ready || (loading && clips.length === 0);

  return (
    <div className="lib">
      <TopBar
        account={account}
        onSignIn={() => setSignIn("")}
        onUpload={startUpload}
        onNickname={(userId, nickname) => setClips((current) => current.map((clip) => (
          clip.userId === userId ? { ...clip, author: { ...(clip.author || {}), nickname } } : clip
        )))}
      >
        <SearchBox value={query} onChange={setQuery} inputRef={searchRef} />
      </TopBar>

      <main className="lib-inner lib-main">
        <div className="lib-head">
          <h2>{searching ? "Results for “" + query.trim() + "”" : "Latest moments"}</h2>
          {!showSkeleton && !loading && clips.length > 0 && <span>{clips.length} {clips.length === 1 ? "clip" : "clips"}</span>}
        </div>
        <div className={"lib-grid" + (loading && clips.length > 0 ? " refreshing" : "")} aria-busy={loading}>
          {showSkeleton && Array.from({ length: SKELETONS }, (_, index) => <SkeletonCard key={index} />)}
          {!showSkeleton && !loading && clips.length === 0 && (
            <p className="lib-none">{searching ? "Nothing matches “" + query.trim() + "”." : "No clips yet. Be the first to upload one."}</p>
          )}
          {!showSkeleton && clips.map((clip) => <ClipCard key={clip.path} clip={clip} />)}
        </div>
      </main>

      <input ref={pickRef} type="file" accept="video/*" hidden onChange={onPick} />
      <button className="lib-upload" type="button" onClick={startUpload} aria-label="Upload">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6" /><path d="m6.5 11.5 5.5-5.5 5.5 5.5" /></svg>
        <span>Upload</span>
      </button>

      {draft && (
        <TrimSheet file={draft.file} url={draft.url} duration={draft.duration} onClose={closeDraft} onSend={upload} />
      )}
      {signIn !== null && <SignInSheet message={signIn} onClose={() => setSignIn(null)} />}
    </div>
  );
}

function SkeletonCard() {
  return (
    <div className="clip" aria-hidden="true">
      <div className="clip-media skeleton" />
      <div className="clip-meta">
        <div className="clip-text">
          <span className="skeleton-line" style={{ width: "72%" }} />
          <span className="skeleton-line short" style={{ width: "40%" }} />
        </div>
      </div>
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

  function observers() {
    if (visible) return;
    visible = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (seen.has(entry.target)) seen.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0);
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
    const next = chosen || mostVisible();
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
        if (video.dataset.clip) track("clip_viewed", { clip: video.dataset.clip, source: "library_sound" });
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

// One tile: shows its first frame, plays silently when it is the chosen one; the corner button turns its sound on and off.
function ClipCard({ clip }) {
  const [loaded, setLoaded] = useState(false);
  const [loud, setLoud] = useState(false);
  const [near, setNear] = useState(false);
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const quiet = () => setLoud(!video.muted);
    video.addEventListener("volumechange", quiet);
    const stop = playback.register(video, setNear);
    return () => {
      stop();
      video.removeEventListener("volumechange", quiet);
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

  const nickname = clip.author?.nickname || "";

  return (
    <article className="clip">
      <div
        className={"clip-media" + (loaded ? "" : " skeleton")}
      >
        <video
          ref={videoRef}
          data-clip={clip.path}
          // #t=0.001 makes iOS Safari draw the first frame of a paused video.
          src={near ? clip.url + "#t=0.001" : undefined}
          playsInline
          muted
          loop
          preload="metadata"
          onLoadedData={() => { setLoaded(true); playback.refresh(); }}
          onClick={toggleSound}
        />
        <button type="button" className={"clip-sound" + (loud ? " on" : "")} onClick={toggleSound} aria-label={loud ? "Mute" : "Unmute"}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" />
            {loud ? <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /> : <path d="m16 9.5 5 5M21 9.5l-5 5" />}
          </svg>
        </button>
      </div>
      <div className="clip-meta">
        <div className="clip-text">
          <a className="clip-title" href={watchHref(clip.path)} title={clip.name}>{clip.name}</a>
          {nickname && <span className="clip-author">{nickname}</span>}
        </div>
        <div className="clip-actions">
          <DownloadButton path={clip.path} title={clip.name} />
          <ShareButton path={clip.path} title={clip.name} />
        </div>
      </div>
    </article>
  );
}
