import { useEffect, useRef, useState } from "react";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import { supabase } from "./supabase.js";
import { identify, resetIdentity, track } from "./analytics.js";
import { trimVideo } from "./trim.js";
import { timecode } from "./timecode.js";
import { AccountMenu, Avatar, nicknameOf, pictureOf } from "./AccountMenu.jsx";
import { TrimSheet, measureVideo } from "./TrimSheet.jsx";
import { extractAudio, ingestClip, searchApiEnabled, searchClips } from "./searchApi.js";

const TELEGRAM_URL = "https://t.me/+TLvXD9rJTKNkNDJi";
const CONTACT_EMAIL = "nurlaxcontact@gmail.com";

function clipFrom(path, title, author = null, userId = null) {
  const { data } = supabase.storage.from("public-media").getPublicUrl(path);
  return { path, url: data.publicUrl, name: title, author, userId };
}

// Full-screen clip library: search, watch, upload. The editor (App.jsx) is switched off in main.jsx for now.
export function Library() {
  const [account, setAccount] = useState(null);
  const [ready, setReady] = useState(!supabase);
  const [query, setQuery] = useState("");
  const [clips, setClips] = useState([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const searchRef = useRef(null);
  const pickRef = useRef(null);

  // Session + analytics identity.
  useEffect(() => {
    if (!supabase) return undefined;
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setAccount(data.session?.user ?? null);
      setReady(true);
      if (data.session?.user) identify(data.session.user.id);
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      setAccount(session?.user ?? null);
      setReady(true);
      if (event === "SIGNED_IN" && session?.user) {
        identify(session.user.id);
        const seen = "ph-signed-in:" + session.user.id;
        if (!sessionStorage.getItem(seen)) {
          sessionStorage.setItem(seen, "1");
          track("signed_in");
        }
      }
      if (event === "SIGNED_OUT") {
        track("signed_out");
        resetIdentity();
        Object.keys(sessionStorage).filter((item) => item.startsWith("ph-signed-in:")).forEach((item) => sessionStorage.removeItem(item));
      }
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);

  // Search (debounced), with authors from the profiles table.
  useEffect(() => {
    if (!account || !supabase) {
      setClips([]);
      return undefined;
    }
    let cancel = false;
    const term = query.trim().replace(/[%_]/g, "");
    setLoading(true);
    const aborter = new AbortController();
    const titleSearch = async () => {
      let request = supabase.from("videos").select("title, path, user_id").order("created_at", { ascending: false }).limit(120);
      if (term) request = request.ilike("title", "%" + term + "%");
      const { data } = await request;
      return data;
    };
    const handle = setTimeout(async () => {
      // With a query: search by meaning (title, tags, speech) through the Worker; plain title match as fallback.
      let data;
      if (term && searchApiEnabled) {
        try {
          data = await searchClips(term, aborter.signal);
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
    }, term ? 350 : 0);
    return () => {
      cancel = true;
      aborter.abort();
      clearTimeout(handle);
    };
  }, [account, query]);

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

  function askSignIn(message = "") {
    setAuthError(supabase ? message : "Sign-in is not connected yet.");
    setAuthOpen(true);
  }

  async function continueWithGoogle() {
    if (!supabase) return askSignIn();
    setAuthBusy(true);
    setAuthError("");
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      setAuthBusy(false);
      setAuthError(error.message);
    }
  }

  function startUpload() {
    if (!supabase || !account) return askSignIn();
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
      askSignIn(err.message || "This video could not be opened.");
    }
  }

  function closeDraft() {
    if (draft) URL.revokeObjectURL(draft.url);
    setDraft(null);
  }

  async function upload({ file, start, end, name, hashtags }) {
    if (!supabase || !account) throw new Error("Sign in before uploading.");
    const clip = await trimVideo(file, start, Math.min(end, start + 5));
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
    track("library_clip_uploaded", { seconds: Math.round((Math.min(end, start + 5) - start) * 10) / 10 });
    const me = { nickname: nicknameOf(account), avatar: pictureOf(account) };
    setClips((current) => [clipFrom(path, name, me, account.id), ...current.filter((item) => item.path !== path)]);
    closeDraft();
  }

  const searching = query.trim().length > 0;

  return (
    <div className="lib">
      <header className="lib-top">
        <div className="lib-inner lib-top-row">
          <a className="lib-brand" href="/">
            <img src="/icon.png" alt="" width="26" height="26" />
            <span>nurlax</span>
          </a>
          <label className="lib-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
            <input
              ref={searchRef}
              type="search"
              placeholder="Search moments"
              aria-label="Search moments"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {searching
              ? <button type="button" className="lib-clear" aria-label="Clear" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
                </button>
              : <kbd>/</kbd>}
          </label>
          <nav className="lib-actions">
            <a className="lib-link" href={"mailto:" + CONTACT_EMAIL} title={CONTACT_EMAIL}>Contact</a>
            <a className="lib-icon" href={TELEGRAM_URL} target="_blank" rel="noreferrer" aria-label="Telegram community" title="Telegram community">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9" fill="#fff" />
                <path fill="#2AABEE" d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
              </svg>
            </a>
            <AccountMenu
              supabase={supabase}
              account={account}
              onNickname={(userId, nickname) => setClips((current) => current.map((clip) => (
                clip.userId === userId ? { ...clip, author: { ...(clip.author || {}), nickname } } : clip
              )))}
              onSignIn={() => askSignIn()}
            />
          </nav>
        </div>
      </header>

      <main className="lib-inner lib-main">
        <div className="lib-head">
          <h1>{searching ? "Results" : "Latest moments"}</h1>
          {account && <span className="lib-count">{loading ? "Loading…" : clips.length + (clips.length === 1 ? " clip" : " clips")}</span>}
        </div>

        {ready && !account ? (
          <div className="lib-empty">
            <h2>Short moments, ready for your edits</h2>
            <p>Sign in to browse the library and share your own clips.</p>
            <button className="lib-primary" type="button" onClick={() => askSignIn()}>Sign in</button>
          </div>
        ) : (
          <div className="lib-grid">
            {!loading && clips.length === 0 && (
              <p className="lib-none">{searching ? "Nothing matches “" + query.trim() + "”." : "No clips yet. Be the first to upload one."}</p>
            )}
            {clips.map((clip) => <ClipCard key={clip.path} clip={clip} />)}
          </div>
        )}
      </main>

      <input ref={pickRef} type="file" accept="video/*" hidden onChange={onPick} />
      <button className="lib-upload" type="button" onClick={startUpload}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6" /><path d="m6.5 11.5 5.5-5.5 5.5 5.5" /></svg>
        Upload
      </button>

      {draft && (
        <TrimSheet file={draft.file} url={draft.url} duration={draft.duration} onClose={closeDraft} onSend={upload} />
      )}

      {authOpen && (
        <div className="export-sheet" role="presentation" onClick={() => { if (!authBusy) setAuthOpen(false); }}>
          <div className="export-card" onClick={(event) => event.stopPropagation()}>
            <h2>Sign in</h2>
            <p>Use Google. The first time this creates your account.</p>
            {authError && <p className="export-error">{authError}</p>}
            <div className="export-actions">
              <button type="button" onClick={() => setAuthOpen(false)} disabled={authBusy}>Cancel</button>
              <button className="export" type="button" onClick={continueWithGoogle} disabled={authBusy || !supabase}>Continue with Google</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// One tile: hover plays silently, click toggles sound.
function ClipCard({ clip }) {
  const [length, setLength] = useState(0);
  const [loud, setLoud] = useState(false);
  const videoRef = useRef(null);

  return (
    <article className="lib-card">
      <div
        className={"lib-media" + (loud ? " loud" : "")}
        onPointerEnter={() => { const video = videoRef.current; if (video && video.paused) video.play().catch(() => {}); }}
        onPointerLeave={() => {
          const video = videoRef.current;
          if (!video) return;
          video.pause();
          video.muted = true;
          setLoud(false);
          try { video.currentTime = 0; } catch { /* not ready */ }
        }}
      >
        <video
          ref={videoRef}
          src={clip.url}
          playsInline
          muted
          loop
          preload="metadata"
          onLoadedMetadata={(event) => setLength(event.currentTarget.duration || 0)}
          onClick={(event) => {
            const video = event.currentTarget;
            video.muted = !video.muted;
            setLoud(!video.muted);
            if (video.paused) video.play().catch(() => {});
          }}
        />
        {length > 0 && <span className="lib-time">{timecode(length)}</span>}
        <span className="lib-sound" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" />
            {loud ? <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /> : <path d="m16 9.5 5 5M21 9.5l-5 5" />}
          </svg>
        </span>
      </div>
      <h3 title={clip.name}>{clip.name}</h3>
      <div className="lib-author">
        {clip.author && (
          <>
            <Avatar picture={clip.author.avatar} name={clip.author.nickname} size={18} />
            <span>{clip.author.nickname}</span>
          </>
        )}
      </div>
    </article>
  );
}
