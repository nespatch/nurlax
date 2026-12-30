import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";
import { Avatar } from "./AccountMenu.jsx";
import { BottomBar } from "./BottomBar.jsx";
import { ClipCard, SearchBox, TopBar, fetchClips } from "./Library.jsx";
import { SITE_URL, StatIcon, authorHref } from "./share.jsx";
import { SignInSheet, useGoogleSignIn } from "./SignInSheet.jsx";
import { authorStats, clipStats } from "./stats.js";
import { useAccount } from "./useAccount.js";
import { countText, formatNumber, t } from "./i18n.js";

// /?u=me: the Profile tab. Signed in: the person's own page (sign-in returns here too).
// Signed out: shows what a profile has, with the sign-in button.
export function MyPage() {
  const { account, ready } = useAccount();
  useEffect(() => {
    if (ready && account) window.history.replaceState(null, "", authorHref(account.id));
  }, [account, ready]);
  if (!ready) return <div className="lib" />;
  return account ? <Author id={account.id} /> : <GuestPage />;
}

function GuestPage() {
  const { busy, error, continueWithGoogle } = useGoogleSignIn({ returnTo: window.location.origin + "/?u=me" });
  const [query, setQuery] = useState("");

  return (
    <div className="lib">
      <TopBar account={null} onSignIn={continueWithGoogle}>
        <SearchBox value={query} onChange={setQuery} onSubmit={searchLibrary} />
      </TopBar>
      <main className="lib-inner lib-main">
        <div className="author-head">
          <span className="guest-avatar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" /></svg>
          </span>
          <div className="author-text">
            <h1>{t("Your profile", "Твой профиль")}</h1>
            <span>{t("You are not signed in", "Ты не в аккаунте")}</span>
          </div>
        </div>
        <dl className="author-stats">
          <div><dt><StatIcon kind="view" />{t("Views", "Просмотры")}</dt><dd>0</dd></div>
          <div><dt><StatIcon kind="download" />{t("Downloads", "Скачивания")}</dt><dd>0</dd></div>
        </dl>
        <div className="guest-sign-in">
          <p>{t("Sign in to add clips and see how many views and downloads they get.", "Войди, чтобы добавлять клипы и видеть, сколько у них просмотров и скачиваний.")}</p>
          {error && <p className="export-error" role="alert">{error}</p>}
          <button type="button" onClick={continueWithGoogle} disabled={busy || !supabase}>{t("Continue with Google", "Войти через Google")}</button>
        </div>
      </main>
      <BottomBar account={null} active="profile" />
    </div>
  );
}

function searchLibrary(term) {
  const value = term.trim();
  window.location.href = value ? "/?q=" + encodeURIComponent(value) : "/";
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

  async function copyLink() {
    const url = SITE_URL + authorHref(id);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt(t("Copy the link", "Скопируй ссылку"), url);
    }
    track("author_link_copied", { author: id, own: account?.id === id });
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  // Visitors see only numbers above zero; the author sees everything.
  const own = account?.id === id;
  const boxes = totals ? [["view", t("Views", "Просмотры"), totals.views], ["download", t("Downloads", "Скачивания"), totals.downloads]].filter(([, , number]) => own || number > 0) : [];
  const message = failed ? t("This page could not be loaded. Try again.", "Страница не загрузилась. Попробуй ещё раз.") : author === null ? t("There is no such author.", "Такого автора нет.") : "";

  return (
    <div className={"lib" + (own ? " own-page" : "")}>
      <TopBar account={account} onSignIn={() => setSignIn("")} onNickname={(userId, nickname) => { if (userId === id) setAuthor((current) => ({ ...current, nickname })); }}>
        <SearchBox value={query} onChange={setQuery} onSubmit={searchLibrary} />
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
              <button className="pill" type="button" onClick={copyLink}>{copied ? t("Copied", "Скопировано") : t("Copy link", "Ссылка")}</button>
            </div>
            {boxes.length > 0 && (
              <dl className="author-stats">
                {boxes.map(([kind, label, number]) => <div key={kind}><dt><StatIcon kind={kind} />{label}</dt><dd>{formatNumber(number)}</dd></div>)}
              </dl>
            )}
            {!loading && clips.length === 0 && <p className="lib-none">{t("No clips yet.", "Клипов пока нет.")}</p>}
            <div className="lib-grid">
              {clips.map((clip) => (
                <ClipCard key={clip.path} clip={clip} stats={stats[clip.path]} zeros={own} showAuthor={false} context="author" onTag={(tag) => searchLibrary("#" + tag)} />
              ))}
            </div>
            {more && <button className="author-more" type="button" disabled={loading} onClick={() => load(clips.length)}>{loading ? t("Loading…", "Загрузка…") : t("More clips", "Ещё клипы")}</button>}
          </>
        )}
      </main>
      <BottomBar account={account} active={own ? "profile" : ""} />
      {signIn !== null && <SignInSheet message={signIn} onClose={() => setSignIn(null)} />}
    </div>
  );
}
