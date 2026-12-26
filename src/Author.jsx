import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";
import { Avatar } from "./AccountMenu.jsx";
import { BottomBar } from "./BottomBar.jsx";
import { ClipCard, SearchBox, TopBar, fetchClips } from "./Library.jsx";
import { SITE_URL, authorHref } from "./share.jsx";
import { SignInSheet } from "./SignInSheet.jsx";
import { authorStats, clipStats, countText } from "./stats.js";
import { useAccount } from "./useAccount.js";

// /?u=me: where sign-in from the Profile tab returns to. Opens the person's own page.
export function MyPage() {
  const { account, ready } = useAccount();
  useEffect(() => {
    if (ready) window.location.replace(account ? authorHref(account.id) : "/");
  }, [account, ready]);
  return <div className="lib" />;
}

// Author page (/?u=<user id>): who it is, total views and downloads, and all their clips.
export function Author({ id }) {
  const { account } = useAccount();
  const [author, setAuthor] = useState(undefined); // undefined = loading, null = no such author
  const [totals, setTotals] = useState(null);
  const [clips, setClips] = useState([]);
  const [stats, setStats] = useState({});
  const [count, setCount] = useState(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [signIn, setSignIn] = useState(null);
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);

  useEffect(() => {
    if (!supabase) return setFailed(true);
    supabase.from("profiles").select("nickname, avatar_url").eq("id", id).maybeSingle().then(({ data, error }) => {
      if (error) setFailed(true);
      else setAuthor(data);
    });
    authorStats(id).then(setTotals).catch((err) => console.warn("author_stats failed (was supabase/clip_stats.sql run?):", err.message));
    load(0);
    return () => clearTimeout(timer.current);
  }, [id]);

  useEffect(() => {
    if (author) document.title = author.nickname + " · nurlax";
  }, [author]);

  async function load(from) {
    setLoading(true);
    try {
      const page = await fetchClips([], from, undefined, id);
      setClips((current) => {
        const kept = from === 0 ? [] : current;
        const seen = new Set(kept.map((clip) => clip.path));
        return [...kept, ...page.clips.filter((clip) => !seen.has(clip.path))];
      });
      if (from === 0) setCount(page.count);
      setMore(page.more);
      // The numbers under the clips are extra: without them the page still works.
      clipStats(page.clips.map((clip) => clip.path))
        .then((found) => setStats((current) => ({ ...current, ...found })))
        .catch((err) => console.warn("Loading clip stats failed:", err.message));
    } catch (err) {
      console.warn("Loading the author's clips failed:", err);
      if (from === 0) setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  function search(term) {
    const value = term.trim();
    window.location.href = value ? "/?q=" + encodeURIComponent(value) : "/";
  }

  async function copyLink() {
    const url = SITE_URL + authorHref(id);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt("Copy the link", url);
    }
    track("author_link_copied", { author: id, own: account?.id === id });
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  // Visitors see only numbers above zero; the author sees everything.
  const own = account?.id === id;
  const boxes = totals ? [["Views", totals.views], ["Downloads", totals.downloads]].filter(([, number]) => own || number > 0) : [];
  const message = failed ? "This page could not be loaded. Try again." : author === null ? "There is no such author." : "";

  return (
    <div className={"lib" + (own ? " own-page" : "")}>
      <TopBar account={account} onSignIn={() => setSignIn("")} onNickname={(userId, nickname) => { if (userId === id) setAuthor((current) => ({ ...current, nickname })); }}>
        <SearchBox value={query} onChange={setQuery} onSubmit={search} />
      </TopBar>
      <main className="lib-inner lib-main">
        {message ? <p className="lib-none">{message}</p> : author && (
          <>
            <div className="author-head">
              <Avatar picture={author.avatar_url} name={author.nickname} size={72} />
              <div className="author-text">
                <h1>{author.nickname}</h1>
                {count != null && <span>{countText(count, "clip")}</span>}
              </div>
              <button className="pill" type="button" onClick={copyLink}>{copied ? "Copied" : "Copy link"}</button>
            </div>
            {boxes.length > 0 && (
              <dl className="author-stats">
                {boxes.map(([label, number]) => <div key={label}><dt>{label}</dt><dd>{Number(number).toLocaleString("en-US")}</dd></div>)}
              </dl>
            )}
            {!loading && clips.length === 0 && <p className="lib-none">No clips yet.</p>}
            <div className="lib-grid">
              {clips.map((clip) => (
                <ClipCard key={clip.path} clip={clip} stats={stats[clip.path]} zeros={own} showAuthor={false} context="author" onTag={(tag) => search("#" + tag)} />
              ))}
            </div>
            {more && <button className="author-more" type="button" disabled={loading} onClick={() => load(clips.length)}>{loading ? "Loading…" : "More clips"}</button>}
          </>
        )}
      </main>
      <BottomBar account={account} active={own ? "profile" : ""} />
      {signIn !== null && <SignInSheet message={signIn} onClose={() => setSignIn(null)} />}
    </div>
  );
}
